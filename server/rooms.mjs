import { randomInt, randomUUID } from 'node:crypto';
import { ApiError, DAY, iso, parseDate, parsePublicUrl, publicUser, randomKey, string } from './http.mjs';
import { drawAssignments } from './draw.mjs';

const beforeDraw = room => ['scheduled', 'blocked'].includes(room.status);
const closed = room => ['completed', 'incomplete', 'cancelled'].includes(room.status);
const missingRoom = () => new ApiError(404, 'Комната не найдена.', 'ROOM_NOT_FOUND');
const userLookup = 'SELECT * FROM users WHERE id=? AND revoked_at IS NULL';
const activePeople = 'SELECT u.* FROM members m JOIN users u ON u.id=m.user_id WHERE m.room_id=? AND u.revoked_at IS NULL ORDER BY m.joined_at,u.id';

export function makeRooms(db, mail, { now }) {
  function roomAt(id) {
    const row = db.get('SELECT * FROM rooms WHERE id=?', id);
    if (!row) throw missingRoom();
    return row;
  }

  function member(room, user) {
    return db.get('SELECT * FROM members WHERE room_id=? AND user_id=?', room.id, user.id);
  }

  function requireMember(room, user) {
    if (!member(room, user)) throw new ApiError(403, 'Сначала вступи в комнату.', 'MEMBERSHIP_REQUIRED');
  }

  function requireOwner(room, user) {
    if (room.owner_id !== user.id) throw new ApiError(403, 'Это действие доступно организатору.', 'OWNER_REQUIRED');
  }

  function members(room) {
    return db.all('SELECT u.id,u.name,u.avatar FROM members m JOIN users u ON u.id=m.user_id WHERE m.room_id=? ORDER BY m.joined_at,u.id',
      room.id).map(publicUser);
  }

  function info(room, user) {
    const organizer = db.get('SELECT name FROM users WHERE id=?', room.owner_id);
    const count = db.get('SELECT COUNT(*) AS count FROM members WHERE room_id=?', room.id).count;
    return {
      id: room.id, name: room.name, budget: room.budget / 100, drawAt: iso(room.draw_at), deliveryAt: iso(room.delivery_at),
      status: room.status, organizerName: organizer.name, memberCount: count, isMember: !!member(room,user), isOrganizer: room.owner_id === user.id,
    };
  }

  function wishlist(roomId, userId) {
    const row = db.get('SELECT avoid FROM members WHERE room_id=? AND user_id=?', roomId, userId);
    return {
      items: db.all('SELECT id,title,comment,url FROM wishes WHERE room_id=? AND user_id=? ORDER BY position', roomId,userId),
      avoid: row?.avoid || '',
    };
  }

  function summary(roomId) {
    return db.get('SELECT COUNT(*) AS total,COALESCE(SUM(bought),0) AS bought,COALESCE(SUM(received),0) AS received FROM assignments WHERE room_id=?', roomId);
  }

  function openReveal(room, time) {
    if (!['completed', 'incomplete'].includes(room.status)) return false;
    return !!room.revealed_at || !db.get(
      'SELECT 1 FROM members m JOIN users u ON u.id=m.user_id WHERE m.room_id=? AND u.revoked_at IS NOT NULL LIMIT 1', room.id,
    );
  }

  function details(room, user) {
    const result = info(room, user);
    if (!result.isMember) return result;
    const owner = result.isOrganizer;
    const alreadyDrawn = !beforeDraw(room) && room.status !== 'cancelled';
    const outgoing = alreadyDrawn ? db.get('SELECT * FROM assignments WHERE room_id=? AND giver=?', room.id,user.id) : null;
    const incoming = alreadyDrawn ? db.get('SELECT received FROM assignments WHERE room_id=? AND recipient=?', room.id,user.id) : null;
    const vote = db.get('SELECT agree FROM votes WHERE room_id=? AND user_id=?', room.id,user.id);
    // Keep room-wide assignments inside this conditional, even for the organizer.
    const allPairs = room.revealed_at && vote?.agree === 1 ? db.all(
      'SELECT g.id AS giver_id,g.name AS giver_name,r.id AS recipient_id,r.name AS recipient_name FROM assignments a '+
      'JOIN users g ON g.id=a.giver JOIN users r ON r.id=a.recipient WHERE a.room_id=? ORDER BY g.name,g.id', room.id,
    ).map(pair => ({
      giver: { id:pair.giver_id,name:pair.giver_name }, recipient: { id:pair.recipient_id,name:pair.recipient_name },
    })) : [];
    return {
      ...result,
      code: owner && beforeDraw(room) ? room.code : null,
      invite: owner && beforeDraw(room) ? room.invite : null,
      members: members(room),
      wishlist: wishlist(room.id,user.id),
      outgoing: outgoing ? {
        recipient: (() => {
        const recipient = db.get(
          'SELECT id,name,avatar,phone,address FROM users WHERE id=?',
          outgoing.recipient
        );
        return {
          ...publicUser(recipient),
          phone: recipient.phone || '',
          address: recipient.address || '',
        };
      })(),
        wishlist: wishlist(room.id,outgoing.recipient), bought: !!outgoing.bought, received: !!outgoing.received,
      } : null,
      incoming: incoming ? { received:!!incoming.received } : null,
      progress: owner && alreadyDrawn ? summary(room.id) : null,
      exclusions: owner ? db.all('SELECT a,b FROM exclusions WHERE room_id=? ORDER BY a,b', room.id) : [],
      drawError: owner ? room.draw_error : null,
      myVote: vote ? !!vote.agree : null,
      canReveal: openReveal(room,now()),
      revealedPairs: allPairs,
    };
  }

  function issueCode() {
    for (let attempt = 0; attempt < 32; attempt++) {
      const code = String(randomInt(10_000)).padStart(4,'0');
      if (!db.get('SELECT 1 FROM rooms WHERE code=?', code)) return code;
    }
    const used = new Set(db.all('SELECT code FROM rooms').map(row => row.code));
    for (let num = 0; num < 10_000; num++) {
      const code = String(num).padStart(4,'0');
      if (!used.has(code)) return code;
    }
    throw new ApiError(503,'Сейчас нет свободных кодов комнат.','NO_ROOM_CODE');
  }

  const userById = id => db.get(userLookup, id);
  const event = (room, user, key, subject, text, unique = user.id) => mail.queue({
    unique: 'room:'+room.id+':'+key+':'+unique, user, subject, text, href: '/rooms/'+room.id, notification: true,
  });

  function participantState(room, status) {
    db.run('UPDATE rooms SET status=?,draw_error=NULL WHERE id=?', status,room.id);
    const complete = status === 'completed';
    const cancelled = status === 'cancelled';
    const title = cancelled ? 'Обмен отменён' : complete ? 'Обмен завершён' : 'Дата вручения прошла';
    const text = cancelled ? 'Обмен в комнате «'+room.name+'» отменён.' : complete
      ? 'Все в комнате «'+room.name+'» получили подарки. После даты вручения можно проголосовать за раскрытие пар.'
      : 'В комнате «'+room.name+'» часть подарков так и не отмечена полученной.';
    for (const person of db.all(activePeople,room.id)) event(room, person, status, title, text);
  }

  function firstEvent(roomId, kind, time) {
    return db.run('INSERT OR IGNORE INTO room_events(room_id,kind,occurred_at) VALUES (?,?,?)',
      roomId,kind,time).changes > 0;
  }

  function runScheduled(time) {
    db.transaction(() => {
      const open = db.all('SELECT * FROM rooms WHERE status IN (?,?) AND draw_at<=? ORDER BY draw_at,id',
        'scheduled','blocked',time+DAY);
      for (const room of open) {
        const people = db.all(activePeople,room.id);
        if (time < room.draw_at) {
          if (!firstEvent(room.id,'wishlist-reminder',time)) continue;
          for (const person of people) {
            const wish = db.get('SELECT 1 FROM wishes WHERE room_id=? AND user_id=? LIMIT 1', room.id,person.id);
            const avoid = member(room,person).avoid;
            if (!wish && !avoid) event(room,person,'wishlist-reminder','Твой вишлист пока пуст',
              'До жеребьёвки в «'+room.name+'» остался день. Если хочешь, добавь пожелания. Если список останется пустым, даритель увидит пустой вишлист.');
          }
          continue;
        }
        const exclusions = db.all('SELECT a,b FROM exclusions WHERE room_id=? ORDER BY a,b', room.id);
        const signature = JSON.stringify([people.map(person => person.id),exclusions]);
        const previous = room.status==='blocked'
          ? db.get('SELECT detail FROM room_events WHERE room_id=? AND kind=?',room.id,'draw-blocked')
          : null;
        if (previous?.detail===signature) continue;
        const pairs = drawAssignments(people.map(person => person.id),exclusions);
        if (!pairs) {
          const message = people.length < 3
            ? 'Для жеребьёвки нужно хотя бы три участника. Пригласи ещё людей.'
            : 'С текущими исключениями нельзя распределить подарки. Пересмотри исключения.';
          db.run('UPDATE rooms SET status=?,draw_error=? WHERE id=?', 'blocked',message,room.id);
          db.run('INSERT INTO room_events(room_id,kind,occurred_at,detail) VALUES (?,?,?,?) '+
            'ON CONFLICT(room_id,kind) DO UPDATE SET occurred_at=excluded.occurred_at,detail=excluded.detail',
            room.id,'draw-blocked',time,signature);
          const owner = userById(room.owner_id);
          if (owner) event(room,owner,'draw-blocked','Не удалось провести жеребьёвку',message);
          continue;
        }
        for (const { giver, recipient } of pairs) {
          db.run('INSERT INTO assignments(room_id,giver,recipient) VALUES (?,?,?)',room.id,giver,recipient);
        }
        db.run('UPDATE rooms SET status=?,draw_error=NULL WHERE id=?','active',room.id);
        for (const person of people) event(room,person,'drawn','Жеребьёвка прошла',
          'Открой комнату «'+room.name+'», чтобы узнать, кому ты даришь подарок.');
      }

      const active = db.all('SELECT * FROM rooms WHERE status=? AND delivery_at<=?','active',time+DAY);
      for (const room of active) {
        if (time >= room.delivery_at) {
          const status = summary(room.id);
          participantState(room,status.received === status.total ? 'completed' : 'incomplete');
          continue;
        }
        if (!firstEvent(room.id,'delivery-reminder',time)) continue;
        for (const person of db.all(activePeople,room.id)) {
          const bought = db.get('SELECT bought FROM assignments WHERE room_id=? AND giver=?',room.id,person.id)?.bought;
          const received = db.get('SELECT received FROM assignments WHERE room_id=? AND recipient=?',room.id,person.id)?.received;
          if (!bought || !received) {
            const tasks = [!bought && 'отметь покупку своего подарка', !received && 'подтверди получение, если подарок уже у тебя'].filter(Boolean).join(' и ');
            event(room,person,'delivery-reminder','Скоро вручение подарков',
              'До вручения в «'+room.name+'» остался день. Проверь статусы в комнате: '+tasks+'.');
          }
        }
      }
    });
  }

  return {
    runScheduled,
    list(user, params) {
      const mine = params.get('mine') === '1';
      const text = (params.get('q') || '').toLocaleLowerCase('ru').trim().slice(0,100);
      const candidates = mine
        ? db.all('SELECT r.* FROM rooms r JOIN members m ON r.id=m.room_id WHERE m.user_id=? ORDER BY r.created_at DESC,r.id', user.id)
        : db.all('SELECT * FROM rooms WHERE status IN (?,?) ORDER BY created_at DESC,id','scheduled','blocked');
      return { rooms: candidates.map(room => info(room,user))
        .filter(room => !text || (room.name+' '+room.organizerName).toLocaleLowerCase('ru').includes(text)).slice(0,200) };
    },
    create(user, { name, budget, drawAt, deliveryAt }) {
      name = string(name,'Название комнаты',80);
      const cents = Math.round(Number(budget)*100);
      if (!Number.isSafeInteger(cents) || cents < 100 || cents > 100_000_000) {
        throw new ApiError(400,'Укажи бюджет от 1 до 1 000 000 ₸','INVALID_BUDGET');
      }
      const draw = parseDate(drawAt,'дату жеребьёвки');
      const delivery = parseDate(deliveryAt,'дату вручения');
      if (draw <= now()) throw new ApiError(400,'Дата жеребьёвки должна быть в будущем.','INVALID_DRAW_DATE');
      if (delivery <= draw) throw new ApiError(400,'Вручение должно быть после жеребьёвки.','INVALID_DELIVERY_DATE');
      const id = randomUUID();
      db.transaction(() => {
        db.run('INSERT INTO rooms(id,name,owner_id,budget,draw_at,delivery_at,code,invite,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
          id,name,user.id,cents,draw,delivery,issueCode(),randomKey(),now());
        db.run('INSERT INTO members(room_id,user_id,joined_at) VALUES (?,?,?)',id,user.id,now());
      });
      return { room: details(roomAt(id),user) };
    },
    view(user, id) { return { room: details(roomAt(id),user) }; },
    invite(invite) {
      const room = db.get('SELECT name,status,draw_at FROM rooms WHERE invite=?', invite);
      if (!room || !beforeDraw(room) || (room.status==='scheduled' && room.draw_at<=now())) throw missingRoom();
      return { room: { name: room.name } };
    },
    join(user, { code, invite }) {
      code = code == null ? '' : String(code).trim();
      invite = invite == null ? '' : String(invite).trim();
      if ((!code && !invite) || (code && !/^\d{4}$/.test(code)) || invite.length>128) {
        throw new ApiError(400,'Введи четырёхзначный код или открой ссылку-приглашение.','INVALID_INVITE');
      }
      let room;
      db.transaction(() => {
        room = invite ? db.get('SELECT * FROM rooms WHERE invite=?', invite) : db.get('SELECT * FROM rooms WHERE code=?',code);
        if (!room || (code && room.code!==code)) throw new ApiError(404,'Проверь код комнаты или ссылку.','INVALID_INVITE');
        if (member(room,user)) return;
        if (db.get(
          'SELECT 1 FROM room_events WHERE room_id=? AND kind=?',
          room.id, 'removed:' + user.id
        )) {
          throw new ApiError(403, 'Организатор удалил тебя из этой комнаты.', 'MEMBER_REMOVED');
        }
        if (!beforeDraw(room) || (room.status==='scheduled' && room.draw_at<=now())) {
          throw new ApiError(409,'В эту комнату уже нельзя вступить.','ROOM_CLOSED');
        }
        if (db.get('SELECT COUNT(*) AS count FROM members WHERE room_id=?',room.id).count >= 30) {
          throw new ApiError(409,'В комнате уже 30 участников.','ROOM_FULL');
        }
        db.run('INSERT INTO members(room_id,user_id,joined_at) VALUES (?,?,?)',room.id,user.id,now());
      });
      return { room: details(room,user) };
    },
    removeMember(user, id, memberId) {
      db.transaction(() => {
        const room = roomAt(id);
        requireOwner(room, user);

        if (!beforeDraw(room) || (room.status === 'scheduled' && room.draw_at <= now())) {
          throw new ApiError(409, 'После жеребьёвки удалять участников нельзя.', 'DRAW_ALREADY_HELD');
        }

        const targetId = Number(memberId);
        if (!Number.isSafeInteger(targetId) || targetId <= 0 || targetId === user.id) {
          throw new ApiError(400, 'Нельзя удалить этого участника.', 'INVALID_MEMBER');
        }
        if (!db.get('SELECT 1 FROM members WHERE room_id=? AND user_id=?', id, targetId)) {
          throw new ApiError(404, 'Участник не найден в комнате.', 'MEMBER_NOT_FOUND');
        }

        db.run(
          'INSERT OR IGNORE INTO room_events(room_id,kind,occurred_at) VALUES (?,?,?)',
          id, 'removed:' + targetId, now()
        );
        db.run('DELETE FROM members WHERE room_id=? AND user_id=?', id, targetId);
      });
      return { ok: true };
    },
    saveWishlist(user, id, { items, avoid }) {
      if (!Array.isArray(items) || items.length>30) {
        throw new ApiError(400,'В один вишлист помещается до 30 пожеланий.','INVALID_WISHLIST');
      }
      avoid = string(avoid,'Что не дарить',500,{ optional:true });
      const cleaned = items.map((item,position) => ({
        id: item?.id,
        position,
        title: string(item?.title,'Пожелание',100),
        comment: string(item?.comment,'Комментарий',500,{ optional:true }),
        url: parsePublicUrl(string(item?.url,'Ссылка',1000,{ optional:true })),
      }));
      db.transaction(() => {
        const room = roomAt(id);
        requireMember(room,user);
        if (!beforeDraw(room)) throw new ApiError(409,'Вишлист можно менять до жеребьёвки.','DRAW_ALREADY_HELD');
        const existing = new Set(wishlist(id,user.id).items.map(item => item.id));
        db.run('UPDATE members SET avoid=? WHERE room_id=? AND user_id=?',avoid,id,user.id);
        db.run('DELETE FROM wishes WHERE room_id=? AND user_id=?',id,user.id);
        for (const item of cleaned) {
          const itemId = existing.delete(item.id) ? item.id : randomUUID();
          db.run('INSERT INTO wishes(id,room_id,user_id,position,title,comment,url) VALUES (?,?,?,?,?,?,?)',
            itemId,id,user.id,item.position,item.title,item.comment,item.url);
        }
      });
      return { ok:true, wishlist:wishlist(id,user.id) };
    },
    saveExclusions(user,id,{ exclusions }) {
      if (!Array.isArray(exclusions) || exclusions.length>435) {
        throw new ApiError(400,'Проверь исключения.','INVALID_EXCLUSIONS');
      }
      db.transaction(() => {
        const room=roomAt(id);
        requireOwner(room,user);
        if (!beforeDraw(room)) throw new ApiError(409,'Исключения можно менять до жеребьёвки.','DRAW_ALREADY_HELD');
        const ids = new Set(members(room).map(person => person.id));
        const values = exclusions.map(pair => {
          const a=Number(pair?.a), b=Number(pair?.b);
          if (a===b || !ids.has(a) || !ids.has(b)) throw new ApiError(400,'В исключении должны быть два разных участника этой комнаты.','INVALID_EXCLUSIONS');
          return [Math.min(a,b),Math.max(a,b)];
        });
        db.run('DELETE FROM exclusions WHERE room_id=?',id);
        for (const [a,b] of values) db.run('INSERT OR IGNORE INTO exclusions(room_id,a,b) VALUES (?,?,?)',id,a,b);
      });
      return { ok:true };
    },
    chat(user,id,side,input) {
      return db.transaction(() => {
        const room=roomAt(id);
        requireMember(room,user);
        if (room.status==='cancelled') throw new ApiError(409,'Обмен отменён.','ROOM_CLOSED');
        const pair = side==='outgoing'
          ? db.get('SELECT * FROM assignments WHERE room_id=? AND giver=?',id,user.id)
          : db.get('SELECT * FROM assignments WHERE room_id=? AND recipient=?',id,user.id);
        if (!pair) throw new ApiError(404,'Чат откроется после жеребьёвки.','CHAT_NOT_FOUND');
        if (input) {
          const text = string(input.text,'Сообщение',3000);
          const other = userById(side==='outgoing'?pair.recipient:pair.giver);
          if (!other) throw new ApiError(409,'Собеседник удалил аккаунт.','CHAT_CLOSED');
          const messageId = randomUUID();
          db.run('INSERT INTO messages(id,room_id,giver,sender,text,created_at) VALUES (?,?,?,?,?,?)',
            messageId,id,pair.giver,user.id,text,now());
          event(room,other,'chat','Новое сообщение','В комнате «'+room.name+'» есть новое сообщение в анонимном чате.',messageId);
        }
        const messages = db.all(
          'SELECT id,text,sender,created_at FROM messages WHERE room_id=? AND giver=? ORDER BY created_at DESC,rowid DESC LIMIT 300',
          id,pair.giver,
        ).reverse().map(message => ({
          id:message.id,text:message.text,sender:message.sender===user.id?'me':'other',createdAt:iso(message.created_at),
        }));
        return { messages };
      });
    },
    gift(user,id,action) {
      db.transaction(() => {
        const room=roomAt(id);
        requireMember(room,user);
        const pair = action==='bought'
          ? db.get('SELECT * FROM assignments WHERE room_id=? AND giver=?',id,user.id)
          : db.get('SELECT * FROM assignments WHERE room_id=? AND recipient=?',id,user.id);
        if (room.status==='cancelled' || !pair) throw new ApiError(409,'Статус изменится после жеребьёвки.','STATUS_UNAVAILABLE');
        if (pair[action]) return;
        if (room.status!=='active') throw new ApiError(409,'Обмен уже завершён.','ROOM_CLOSED');
        if (action==='bought') db.run('UPDATE assignments SET bought=1 WHERE room_id=? AND giver=?',id,user.id);
        else {
          db.run('UPDATE assignments SET received=1 WHERE room_id=? AND recipient=?',id,user.id);
          const giver=userById(pair.giver);
          if (giver) event(room,giver,'received','Подарок получен','Твой получатель из комнаты «'+room.name+'» подтвердил вручение.');
        }
      });
      return { ok:true };
    },
    drawNow(user, id) {
      db.transaction(() => {
        const room = roomAt(id);
        requireOwner(room, user);
        if (!['scheduled', 'blocked'].includes(room.status)) {
          throw new ApiError(409, 'Жеребьёвка уже проведена или обмен закрыт.', 'DRAW_UNAVAILABLE');
        }
        db.run('UPDATE rooms SET draw_at=? WHERE id=?', now(), id);
      });
      runScheduled(now());
      return { ok: true };
    },
    close(user,id,action) {
      db.transaction(() => {
        const room=roomAt(id);
        requireOwner(room,user);
        if (action==='cancel') {
          if (room.status==='cancelled') return;
          if (closed(room)) throw new ApiError(409,'Обмен уже завершён.','ROOM_CLOSED');
          participantState(room,'cancelled');
          return;
        }
        if (closed(room)) throw new ApiError(409, 'Обмен уже закрыт.', 'ROOM_CLOSED');
        if (room.status !== 'active') {
          throw new ApiError(409, 'Сначала проведи жеребьёвку.', 'DRAW_REQUIRED');
        }
        const progress = summary(id);
        participantState(
          room,
          progress.total > 0 && progress.received === progress.total
            ? 'completed'
            : 'incomplete'
        );
      });
      return { ok:true };
    },
    vote(user,id,{ agree }) {
      if (typeof agree!=='boolean') throw new ApiError(400,'Выбери вариант голосования.','INVALID_VOTE');
      db.transaction(() => {
        const room=roomAt(id);
        requireMember(room,user);
        if (!openReveal(room, now())) throw new ApiError(409, 'Голосование откроется после завершения обмена.', 'REVEAL_UNAVAILABLE');
        db.run('INSERT INTO votes(room_id,user_id,agree) VALUES (?,?,?) ON CONFLICT(room_id,user_id) DO UPDATE SET agree=excluded.agree',
          id,user.id,Number(agree));
        const total=db.get('SELECT COUNT(*) AS count FROM members WHERE room_id=?',id).count;
        const yes=db.get('SELECT COUNT(*) AS count FROM votes WHERE room_id=? AND agree=1',id).count;
        if (yes > total / 2 && !room.revealed_at) {
          db.run('UPDATE rooms SET revealed_at=? WHERE id=?',now(),id);
          for (const person of db.all(
            'SELECT u.* FROM members m ' +
            'JOIN users u ON u.id=m.user_id ' +
            'JOIN votes v ON v.room_id=m.room_id AND v.user_id=m.user_id ' +
            'WHERE m.room_id=? AND u.revoked_at IS NULL AND v.agree=1',
            id
          )) {
            event(room, person, 'revealed', 'Пары открылись',
              'Большинство участников «' + room.name + '» согласилось показать результаты.');
          }
        }
      });
      return { ok:true };
    },
  };
}
