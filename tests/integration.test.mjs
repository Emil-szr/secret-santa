import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.mjs';

const day = 24 * 60 * 60 * 1000;
const originalPassword = 'Winter-2032-pass!';
const appUrl = 'http://localhost:3000';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'santa-integration-'));
  let currentTime = Date.parse('2032-12-01T10:00:00Z');
  const sent = [];
  const app = createApp({
    dbPath: join(directory, 'integration.sqlite'),
    appUrl,
    now: () => currentTime,
    mailer: async message => {
      sent.push(message);
    },
    scheduler: false,
    serveStatic: false
  });
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const base = 'http://127.0.0.1:' + app.server.address().port;

  const client = () => {
    const cookies = new Map();
    return {
      async request(path, { method = 'GET', body, status, allowed } = {}) {
        const headers = { origin: appUrl };
        if (cookies.size) {
          headers.cookie = [...cookies].map(([key, value]) => key + '=' + value).join('; ');
        }
        if (body !== undefined) headers['content-type'] = 'application/json';
        const response = await fetch(base + path, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        for (const header of response.headers.getSetCookie()) {
          const pair = header.split(';', 1)[0];
          const delimiter = pair.indexOf('=');
          const name = pair.slice(0, delimiter);
          const value = pair.slice(delimiter + 1);
          if (!value || /max-age=0(?:;|$)/i.test(header)) cookies.delete(name);
          else cookies.set(name, value);
        }
        const text = await response.text();
        let data;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = text;
        }
        const context = method + ' ' + path + ' → ' + response.status + ' ' + text;
        if (status !== undefined) assert.equal(response.status, status, context);
        else if (allowed) assert.ok(allowed.includes(response.status), context);
        else assert.ok(response.ok, context);
        return data;
      },
    };
  };

  function tokenFrom(address, predicate = () => true) {
    const message = sent.findLast(mail => mail.to === address && predicate(mail));
    assert.ok(message, 'No matching mail for ' + address);
    const url = message.url ?? message.text?.match(/https?:\/\/[^\s<>]+/)?.[0];
    assert.ok(url, 'No URL in the mail for ' + address);
    const token = new URL(url, appUrl).searchParams.get('token');
    assert.ok(token, 'No token in ' + url);
    return token;
  }

  return {
    client, sent, tokenFrom,
    now: () => currentTime,
    async tick(time = currentTime) {
      currentTime = time;
      await app.tick(currentTime);
    },
    async person(firstName) {
    const session = client();
    const email = firstName.toLowerCase() + '@example.test';

    await session.request('/api/auth/register', {
      method: 'POST',
      body: { name: firstName, email, password: originalPassword }
    });

    await session.request('/api/auth/login', {
      method: 'POST',
      body: { email, password: originalPassword }
    });

    const { user } = await session.request('/api/me');
    assert.ok(user?.id, 'Login establishes a session');
    assert.equal(user.name, firstName);
    return { user, email, session };
  }
  };
}

const roomPath = roomId => '/api/rooms/' + roomId;
const getRoom = async (person, id) => (await person.session.request(roomPath(id))).room;
const change = (person, id, action, body = {}, method = 'POST') =>
  person.session.request(roomPath(id) + '/' + action, { method, body });

test('email registration, profile, password reset and account deletion', async t => {
  const f = await fixture(t);
  const guest = f.client();
  assert.equal((await guest.request('/api/me')).user, null);

  await guest.request('/api/auth/register', {
    method: 'POST', body: { name: 'Nina', email: 'nina@example.test', password: originalPassword }
  });
  assert.equal((await guest.request('/api/me')).user, null);
  await f.tick();
  assert.equal(
    f.sent.some(message => message.to === 'nina@example.test'),
    false
  );

  await guest.request('/api/auth/login', {
    method: 'POST',
    body: { email: 'nina@example.test', password: originalPassword }
  });
  assert.equal((await guest.request('/api/me')).user.name, 'Nina');

  const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0bgAAAAASUVORK5CYII=';
  await guest.request('/api/me', { method: 'PATCH', body: { name: 'Nina Winter', avatar } });
  const profile = (await guest.request('/api/me')).user;
  assert.equal(profile.name, 'Nina Winter');
  assert.equal(profile.avatar, avatar);
  await guest.request('/api/auth/logout', { method: 'POST', body: {} });
  assert.equal((await guest.request('/api/me')).user, null);

  await guest.request('/api/auth/forgot', { method: 'POST', body: { email: 'nina@example.test' } });
  await f.tick();
  const resetToken = f.tokenFrom('nina@example.test', message => /\/reset\?/.test(message.url ?? message.text));
  const newPassword = 'Winter-2032-second-pass!';
  await guest.request('/api/auth/reset', { method: 'POST', body: { token: resetToken, password: newPassword } });
  await guest.request('/api/auth/reset', {
    method: 'POST', body: { token: resetToken, password: originalPassword }, allowed: [400, 403, 404, 410]
  });
  await guest.request('/api/auth/login', {
    method: 'POST', body: { email: 'nina@example.test', password: originalPassword }, allowed: [400, 401, 403]
  });
  await guest.request('/api/auth/login', { method: 'POST', body: { email: 'nina@example.test', password: newPassword } });

  await guest.request('/api/me/delete-request', { method: 'POST', body: {} });
  await f.tick();
  const deleteToken = f.tokenFrom('nina@example.test', message => /\/delete-account\?/.test(message.url ?? message.text));
  await guest.request('/api/me', { method: 'DELETE', body: { token: deleteToken } });
  assert.equal((await guest.request('/api/me')).user, null);
  await guest.request('/api/auth/login', {
    method: 'POST', body: { email: 'nina@example.test', password: newPassword }, allowed: [400, 401, 403, 404]
  });
});

test('scheduled exchange sends one reminder only to empty wishlists and keeps assignments private until unanimous reveal', async t => {
  const f = await fixture(t);
  const organizer = await f.person('Alex');
  const bela = await f.person('Bela');
  const cleo = await f.person('Cleo');
  const dima = await f.person('Dima');
  const outsider = await f.person('Eve');
  const members = [organizer, bela, cleo, dima];
  const drawAt = f.now() + 3 * day;
  const deliveryAt = drawAt + 3 * day;
  const { room: roomCreated } = await organizer.session.request('/api/rooms', {
    method: 'POST',
    body: {
      name: 'Тепло и снежинки', budget: 1800,
      drawAt: new Date(drawAt).toISOString(), deliveryAt: new Date(deliveryAt).toISOString()
    }
  });
  const { id, code, invite } = roomCreated;
  assert.ok(id);
  assert.match(String(code), /^\d{4}$/);
  assert.ok(invite);
  assert.equal(roomCreated.status, 'scheduled');
  assert.equal(roomCreated.isOrganizer, true);

  const publicInvite = (await f.client().request('/api/invites/' + encodeURIComponent(invite))).room;
  assert.equal(publicInvite.name, roomCreated.name);
  assert.equal(publicInvite.code, undefined);
  assert.equal(publicInvite.members, undefined);

  const wrongCode = code === '5328' ? '5329' : '5328';
  await bela.session.request('/api/rooms/join', {
    method: 'POST', body: { code: wrongCode, invite }, allowed: [400, 403, 404]
  });
  for (const person of [bela, cleo, dima]) {
    const body = person === bela ? { code, invite } : { code };
    const { room } = await person.session.request('/api/rooms/join', { method: 'POST', body });
    assert.equal(room.id, id);
    assert.equal(room.isMember, true);
    assert.equal(room.isOrganizer, false);
  }
  await bela.session.request('/api/rooms/join', { method: 'POST', body: { code, invite } });
  const roomBeforeDraw = await getRoom(organizer, id);
  assert.equal(roomBeforeDraw.memberCount, 4);
  assert.equal(roomBeforeDraw.members.length, 4);
  for (const member of roomBeforeDraw.members) {
    assert.deepEqual(Object.keys(member).sort(), ['avatar', 'id', 'name']);
  }
  assert.ok((await bela.session.request('/api/rooms?mine=1')).rooms.some(room => room.id === id));
  assert.ok((await outsider.session.request('/api/rooms?q='+encodeURIComponent('снежинки'))).rooms.some(room => room.id === id));
  assert.ok(!(await outsider.session.request('/api/rooms?mine=1')).rooms.some(room => room.id === id));

  const newRoom = await organizer.session.request('/api/rooms', {
    method: 'POST',
    body: {
      name: 'Вторая комната', budget: 600,
      drawAt: new Date(deliveryAt + 5 * day).toISOString(), deliveryAt: new Date(deliveryAt + 8 * day).toISOString()
    }
  });
  assert.ok(newRoom.room.id !== id);
  const mine = (await organizer.session.request('/api/rooms?mine=1')).rooms;
  assert.deepEqual(new Set(mine.map(room => room.id)), new Set([id, newRoom.room.id]));

  const exclusions = [
    { a: organizer.user.id, b: bela.user.id },
    { a: cleo.user.id, b: dima.user.id },
  ];
  await change(organizer, id, 'exclusions', { exclusions }, 'PUT');
  await bela.session.request(roomPath(id)+'/exclusions', {
    method: 'PUT', body: { exclusions: [] }, allowed: [403, 404]
  });

  const wishes = new Map([
    [organizer.user.id, { items: [{ title: 'Кружка', comment: 'Снежинки на белом', url: 'https://example.test/mug' }], avoid: 'Парфюм' }],
    [cleo.user.id, { items: [{ title: 'Книга', comment: 'На русском', url: '' }], avoid: 'Блокноты' }],
    [dima.user.id, { items: [{ title: 'Носки', comment: '41–42', url: '' }], avoid: '' }],
  ]);
  for (const person of [organizer, cleo, dima]) {
    await change(person, id, 'wishlist', wishes.get(person.user.id), 'PUT');
  }

  await f.tick(drawAt - day - 1);
  const previousMailCount = f.sent.length;
  assert.equal((await getRoom(organizer, id)).outgoing, null);

  await f.tick(drawAt - day);
  const wishlistMails = f.sent.slice(previousMailCount).filter(message =>
    /вишлист/i.test((message.subject ?? '') + ' ' + (message.text ?? ''))
  );
  assert.deepEqual(wishlistMails.map(message => message.to), [bela.email]);
  const afterReminder = f.sent.length;
  await f.tick(drawAt - day);
  assert.equal(f.sent.length, afterReminder, 'A second tick sends no duplicate mail');
  assert.equal((await getRoom(bela, id)).status, 'scheduled');

  await f.tick(drawAt);
  const drawMails = f.sent.slice(afterReminder);
  assert.deepEqual(new Set(drawMails.map(message => message.to)), new Set(members.map(person => person.email)));
  const afterDraw = f.sent.length;
  await f.tick(drawAt);
  assert.equal(f.sent.length, afterDraw, 'A second tick sends no duplicate draw mail');
  const assignments = new Map();
  for (const person of members) {
    const room = await getRoom(person, id);
    assert.equal(room.status, 'active');
    assert.ok(room.outgoing?.recipient?.id);
    assert.notEqual(room.outgoing.recipient.id, person.user.id);
    assert.ok(!exclusions.some(exclusion =>
      (exclusion.a === person.user.id && exclusion.b === room.outgoing.recipient.id) ||
      (exclusion.b === person.user.id && exclusion.a === room.outgoing.recipient.id)
    ));
    const expected = wishes.get(room.outgoing.recipient.id) ?? { items: [], avoid: '' };
    assert.deepEqual(room.outgoing.wishlist.items.map(({ title, comment, url }) => ({ title, comment, url })), expected.items);
    assert.equal(room.outgoing.wishlist.avoid, expected.avoid);
    assert.deepEqual(room.incoming, { received: false });
    assert.ok(!(room.revealedPairs?.length));
    assert.deepEqual(room.progress, person === organizer ? { bought: 0, received: 0, total: 4 } : null);
    assignments.set(person.user.id, room.outgoing.recipient.id);
  }
  assert.equal(new Set(assignments.values()).size, members.length);
  assert.ok([...assignments.values()].includes(bela.user.id), 'An empty wishlist still participates in the draw');
  for (const [giver, recipient] of assignments) {
    assert.notEqual(assignments.get(recipient), giver, 'Assignments are not reciprocal');
  }

  const limited = await outsider.session.request(roomPath(id), { allowed: [200, 403, 404] });
  for (const key of ['outgoing', 'incoming', 'progress', 'revealedPairs', 'exclusions']) {
    assert.ok(!limited.room?.[key] || !Object.keys(limited.room[key]).length, 'Outsider cannot see ' + key);
  }
  await outsider.session.request(roomPath(id)+'/chat/incoming', { allowed: [403, 404] });
  await outsider.session.request(roomPath(id)+'/received', { method: 'POST', body: {}, allowed: [403, 404] });

  const matchingRecipient = members.find(person => person.user.id === assignments.get(organizer.user.id));
  const note = 'Нравятся ли тебе подарки ручной работы?';
  await change(organizer, id, 'chat/outgoing', { text: note });
  const received = (await matchingRecipient.session.request(roomPath(id)+'/chat/incoming')).messages;
  const seen = received.find(message => message.text === note);
  assert.ok(seen);
  assert.deepEqual(Object.keys(seen).sort(), ['createdAt','id','sender','text']);
  assert.equal(seen.sender, 'other');
  const reply = 'Да, они прекрасны!';
  const preReplyMails = f.sent.length;
  await change(matchingRecipient, id, 'chat/incoming', { text: reply });
  const dialog = (await organizer.session.request(roomPath(id)+'/chat/outgoing')).messages;
  assert.deepEqual(dialog.map(({ sender, text }) => [sender, text]), [['me', note], ['other', reply]]);
  await f.tick();
  const chatMails = f.sent.slice(preReplyMails).filter(message => /сообщени/i.test(message.subject ?? ''));
  assert.ok(chatMails.some(message => message.to === organizer.email));

  for (const person of members) {
    await change(person, id, 'bought');
  }
  for (const person of members) {
    await change(person, id, 'received');
  }
  const metrics = (await getRoom(organizer, id)).progress;
  assert.deepEqual(metrics, { bought: 4, received: 4, total: 4 });
  assert.equal((await getRoom(organizer, id)).outgoing.received, true);
  await change(organizer, id, 'finish');
  assert.equal((await getRoom(organizer, id)).status, 'completed');

  assert.equal((await getRoom(organizer, id)).canReveal, true);

  await change(organizer, id, 'vote', { agree: true });
  await change(bela, id, 'vote', { agree: true });
  assert.equal((await getRoom(organizer, id)).revealedPairs.length, 0);

  await change(cleo, id, 'vote', { agree: true });
  assert.deepEqual(
    new Map((await getRoom(bela, id)).revealedPairs.map(pair => [pair.giver.id, pair.recipient.id])),
    assignments
  );
  assert.equal((await getRoom(dima, id)).revealedPairs.length, 0);

  await change(dima, id, 'vote', { agree: false });
  assert.equal((await getRoom(dima, id)).revealedPairs.length, 0);
});

test('impossible exclusions block the draw without partial assignments, and scheduler can retry revised constraints', async t => {
  const f = await fixture(t);
  const first = await f.person('Mila');
  const second = await f.person('Yana');
  const third = await f.person('Jack');
  const drawAt = f.now() + 2 * day;
  const { room } = await first.session.request('/api/rooms', {
    method: 'POST',
    body: {
      name: 'Праздничная комната', budget: 1800,
      drawAt: new Date(drawAt).toISOString(), deliveryAt: new Date(drawAt + 2 * day).toISOString()
    }
  });
  for (const person of [second, third]) {
    await person.session.request('/api/rooms/join', { method: 'POST', body: { code: room.code } });
  }
  await change(first, room.id, 'exclusions', { exclusions: [
    { a: first.user.id, b: second.user.id }, { a: first.user.id, b: third.user.id },
  ] }, 'PUT');
  await f.tick(drawAt);
  const blocked = await getRoom(first, room.id);
  assert.equal(blocked.status, 'blocked');
  assert.ok(blocked.drawError);
  for (const person of [first, second, third]) {
    assert.equal((await getRoom(person, room.id)).outgoing, null);
  }

  await change(first, room.id, 'exclusions', { exclusions: [] }, 'PUT');
  await f.tick(drawAt + 1);
  for (const person of [first, second, third]) {
    const recovered = await getRoom(person, room.id);
    assert.equal(recovered.status, 'active');
    assert.ok(recovered.outgoing?.recipient?.id);
  }
});
