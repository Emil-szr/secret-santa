// Run after a successful build: node tests/browser-flow.spec.mjs
// It accepts PLAYWRIGHT_MODULE and CHROMIUM_EXECUTABLE for local browser installations.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const day = 86_400_000;
const password = 'Browser-check-2032!';
const host = '127.0.0.1';

async function availablePort() {
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  return port;
}

async function fromBrowser(page, path) {
  return page.evaluate(async url => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(url + ' returned ' + response.status);
    return response.json();
  }, path);
}

async function open(page, url) {
  await page.goto(url);
  const clipped = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(clipped, false, 'Mobile layout should fit at ' + url);
}

async function run() {
  const directory = await mkdtemp(join(tmpdir(), 'santa-browser-'));
  const port = await availablePort();
  const base = 'http://' + host + ':' + port;
  let time = Date.now();
  const drawAt = Math.ceil((time + 3 * day) / 60_000) * 60_000;
  const deliveryAt = drawAt + 3 * day;
  const sent = [];
  const app = createApp({
    dbPath: join(directory, 'browser.sqlite'),
    appUrl: base,
    now: () => time,
    mailer: async message => { sent.push(message); },
    scheduler: false,
  });
  let browser;
  try {
    app.server.listen(port, host);
    await once(app.server, 'listening');
    browser = await chromium.launch({
      headless: true,
      ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {})
    });
    const runtimeErrors = [];
    async function newPage() {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'UTC' });
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      page.on('pageerror', error => runtimeErrors.push(error.message));
      return page;
    }
    async function register(page, name) {
      const email = name.toLowerCase() + '@example.test';
      await page.getByLabel('Как тебя зовут').fill(name);
      await page.getByLabel('Электронная почта').fill(email);
      await page.getByLabel('Пароль').fill(password);
      await page.getByRole('button', { name: 'Зарегистрироваться', exact: true }).click();
      await page.getByRole('heading', { name: 'Проверь почту', exact: true }).waitFor();
      await app.tick(time);
      const mail = sent.findLast(message => message.to === email && message.url.includes('/verify?'));
      assert.ok(mail?.url, 'Verification mail should exist for ' + email);
      await open(page, mail.url);
      return email;
    }

    const organizer = await newPage();
    await open(organizer, base + '/');
    await organizer.getByText('Тайный Санта', { exact: true }).first().waitFor();
    await open(organizer, base + '/register');
    await register(organizer, 'Arina');
    await organizer.waitForURL(base + '/rooms');
    await organizer.getByRole('link', { name: 'Создать комнату', exact: true }).click();
    await organizer.getByLabel('Название комнаты').fill('Обмен подарками в браузере');
    await organizer.getByLabel('Бюджет подарка, ₽').fill('1800');
    await organizer.getByLabel('Дата и время жеребьёвки').fill(new Date(drawAt).toISOString().slice(0, 16));
    await organizer.getByLabel('Дата и время вручения').fill(new Date(deliveryAt).toISOString().slice(0, 16));
    await organizer.getByRole('button', { name: 'Создать комнату', exact: true }).click();
    await organizer.getByRole('heading', { name: 'Обмен подарками в браузере', exact: true }).waitFor();
    const roomUrl = new URL(organizer.url());
    const roomPath = roomUrl.pathname;
    await organizer.getByText('Пригласить участников', { exact: true }).click();
    const joinUrl = await organizer.getByLabel('Ссылка на приглашение').inputValue();
    const code = (await organizer.locator('.invite-code').textContent()).trim();
    assert.match(code, /^\d{4}$/);
    await organizer.getByRole('img', { name: 'QR-код приглашения' }).waitFor();

    const participants = [organizer];
    for (const name of ['Kira', 'Pavel']) {
      const page = await newPage();
      await open(page, joinUrl);
      await page.getByRole('link', { name: 'Создать аккаунт', exact: true }).click();
      await register(page, name);
      await page.waitForURL(joinUrl);
      const input = page.getByLabel('Код комнаты');
      if (name === 'Kira') {
        await input.fill(code === '5328' ? '5329' : '5328');
        await page.getByRole('button', { name: 'Вступить по коду', exact: true }).click();
        await page.getByRole('button', { name: 'Повторить ввод', exact: true }).waitFor();
      }
      await input.fill(code);
      await page.getByRole('button', { name: /Вступить по коду|Повторить ввод/ }).click();
      await page.waitForURL(roomUrl.href);
      await page.getByRole('heading', { name: /Участники/ }).waitFor();
      participants.push(page);
    }
    await organizer.getByRole('link', { name: 'Мой вишлист', exact: true }).click();
    await organizer.getByRole('button', { name: 'Добавить желание', exact: true }).click();
    await organizer.getByLabel('Название', { exact: true }).fill('Ёлочная игрушка');
    await organizer.getByLabel('Комментарий', { exact: true }).fill('Красная или зелёная');
    await organizer.getByRole('button', { name: 'Сохранить вишлист', exact: true }).click();
    await organizer.getByText('Вишлист сохранён.', { exact: true }).waitFor();
    const saved = await fromBrowser(organizer, '/api' + roomPath);
    assert.equal(saved.room.wishlist.items[0].title, 'Ёлочная игрушка');

    time = drawAt - day;
    await app.tick(time);
    const reminders = sent.filter(message => /вишлист/i.test(message.subject));
    assert.deepEqual(new Set(reminders.map(message => message.to)), new Set(['kira@example.test', 'pavel@example.test']));
    assert.equal(reminders.length, 2);

    time = drawAt;
    await app.tick(time);
    const roles = await Promise.all(participants.map(async page => {
      const { user } = await fromBrowser(page, '/api/me');
      const { room } = await fromBrowser(page, '/api' + roomPath);
      return { user, recipientId: room.outgoing.recipient.id, page };
    }));
    const giver = roles[0];
    const recipient = roles.find(role => role.user.id === giver.recipientId);
    assert.ok(recipient);
    await open(giver.page, base + roomPath + '/recipient');
    await giver.page.getByText(/Вишлист пуст/).waitFor();
    await open(giver.page, base + roomPath + '/chat/outgoing');
    const text = 'Привет из браузера!';
    await giver.page.getByLabel('Написать сообщение').fill(text);
    await giver.page.getByRole('button', { name: 'Отправить', exact: true }).click();
    await open(recipient.page, base + roomPath + '/chat/incoming');
    await recipient.page.getByRole('heading', { name: 'Тайный Санта', exact: true }).waitFor();
    await recipient.page.getByRole('log').getByText(text, { exact: true }).waitFor();
    assert.equal(await recipient.page.getByRole('log').getByText(giver.user.name, { exact: true }).count(), 0);

    const horizontalOverflow = await Promise.all(participants.map(page =>
      page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    ));
    assert.ok(horizontalOverflow.every(value => !value));
    assert.deepEqual(runtimeErrors, []);
    if (process.env.SANTA_SMOKE_SCREENSHOT) {
      await open(recipient.page, roomUrl.href);
      await recipient.page.getByRole('heading', { name: 'Обмен подарками в браузере', exact: true }).waitFor();
      await recipient.page.screenshot({ path: process.env.SANTA_SMOKE_SCREENSHOT, fullPage: true });
    }
    console.log('Mobile browser: registration, invitation return, wrong code retry, wishlist, automatic draw, anonymous chat.');
  } finally {
    await browser?.close();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
}

await run();
