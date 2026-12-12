'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGmailCodeReader, extractKaspiCode } = require('../src/gmail-code');
const { createNotifier } = require('../src/notify');
const { redact } = require('../src/log');

test('код из письма Kaspi', () => {
  assert.equal(extractKaspiCode('Ваш код подтверждения: 123456'), '123456');
  assert.equal(extractKaspiCode('<p>Ваш код подтверждения:&nbsp;<b>654321</b></p><p>Не сообщайте его. 2026</p>'), '654321');
  assert.equal(extractKaspiCode('Заказ 1234567890 доставлен'), '');
});

function fakeBox(messages) {
  return async () => ({
    search: async () => messages.map((m) => m.uid),
    fetch: async (uid) => messages.find((m) => m.uid === uid),
    close: async () => {},
  });
}
const msg = (uid, from, at, text) => ({ uid, envelope: { from: [{ address: from }] }, internalDate: new Date(at), text });

test('берётся только свежее письмо от noreply@kaspi.kz, новое первым', async () => {
  const since = Date.UTC(2026, 11, 12, 18, 0);
  const reader = createGmailCodeReader({
    user: 'u', password: 'p',
    parse: async (m) => m.text,
    connect: fakeBox([
      msg(1, 'noreply@kaspi.kz', since - 10 * 60_000, 'Ваш код подтверждения: 111111'), // старое
      msg(2, 'phish@kaspi-kz.com', since + 10_000, 'Ваш код подтверждения: 222222'), // чужой отправитель
      msg(3, 'noreply@kaspi.kz', since + 20_000, 'Ваш код подтверждения: 333333'),
    ]),
  });
  assert.equal(await reader.waitForCode({ since, timeoutMs: 1000, pollMs: 10 }), '333333');
  // то же письмо второй раз не используется
  await assert.rejects(reader.waitForCode({ since, timeoutMs: 50, pollMs: 10 }), { code: 'code_timeout' });
  // код скрывается в журнале
  assert.equal(redact('code 333333'), 'code ***');
});

test('письма нет за отведённое время → code_timeout; отмена → cancelled', async () => {
  const reader = createGmailCodeReader({ user: 'u', password: 'p', parse: async (m) => m.text, connect: fakeBox([]) });
  await assert.rejects(reader.waitForCode({ since: Date.now(), timeoutMs: 40, pollMs: 10 }), { code: 'code_timeout' });
  const stop = new AbortController();
  const waiting = reader.waitForCode({ since: Date.now(), timeoutMs: 5000, pollMs: 10, signal: stop.signal });
  stop.abort();
  await assert.rejects(waiting, { code: 'cancelled' });
});

test('без GMAIL_USER / GMAIL_APP_PASSWORD почта выключена', async () => {
  const reader = createGmailCodeReader({});
  assert.equal(reader.configured, false);
  await assert.rejects(reader.waitForCode({ since: 0 }), { code: 'mail_off' });
});

test('письмо владельцу: без секретов и не чаще раза в 6 часов на одно событие', async () => {
  const sent = [];
  process.env.GMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';
  let now = 0;
  const n = createNotifier({ user: 'me@gmail.com', password: 'x', transport: { sendMail: async (m) => sent.push(m) }, now: () => now });
  await n.notify({ key: 'login:error', subject: 'Вход', text: 'пароль abcdefghijklmnop' });
  await n.notify({ key: 'login:error', subject: 'Вход', text: 'ещё раз' });
  now += 7 * 3_600_000;
  await n.notify({ key: 'login:error', subject: 'Вход', text: 'снова' });
  delete process.env.GMAIL_APP_PASSWORD;
  assert.equal(sent.length, 2);
  assert.equal(sent[0].to, 'me@gmail.com');
  assert.ok(!sent[0].text.includes('abcdefghijklmnop'));
});
