'use strict';

// Пароль не попадает в журнал, файл сессии закрыт, API воркера требует секрет.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('redact прячет пароль, логин, секрет и номер телефона в любом формате', () => {
  process.env.KASPI_PASSWORD = 'Pa$$w0rd-xyz';
  process.env.KASPI_LOGIN = '+7 701 123 45 67';
  process.env.KASPI_WORKER_SECRET = 'worker-secret-123';
  delete require.cache[require.resolve('../src/log')];
  const { redact, addSecret } = require('../src/log');
  const line = 'fill("Pa$$w0rd-xyz") login=87011234567 phone +7 (701) 123-45-67 auth worker-secret-123';
  const out = redact(line);
  assert.ok(!out.includes('Pa$$w0rd-xyz'));
  assert.ok(!out.includes('87011234567'));
  assert.ok(!out.includes('123-45-67'));
  assert.ok(!out.includes('worker-secret-123'));
  addSecret('482913');
  assert.equal(redact('code 482913'), 'code ***');
});

test('console.* после installConsoleGuard не выводит пароль', () => {
  process.env.KASPI_PASSWORD = 'Another#Secret9';
  delete require.cache[require.resolve('../src/log')];
  const { installConsoleGuard } = require('../src/log');
  const original = console.error;
  const seen = [];
  console.error = (...args) => seen.push(args.join(' '));
  try {
    installConsoleGuard();
    console.error(new Error('locator.fill(Another#Secret9) timed out'));
  } finally {
    console.error = original;
  }
  assert.ok(seen.length);
  assert.ok(!seen.join('\n').includes('Another#Secret9'));
});

test('DEBUG=pw:api снимается до загрузки Playwright', () => {
  process.env.DEBUG = 'pw:api';
  process.env.PWDEBUG = '1';
  const { scrubPlaywrightDebug } = require('../src/config');
  assert.deepEqual(scrubPlaywrightDebug(), ['DEBUG', 'PWDEBUG']);
  assert.equal(process.env.DEBUG, undefined);
});

test('credentials() требует обе переменные и не показывает значения в ошибке', () => {
  const { credentials } = require('../src/config');
  const saved = process.env.KASPI_PASSWORD;
  delete process.env.KASPI_PASSWORD;
  assert.throws(() => credentials(), (e) => e.code === 'no_credentials' && !e.message.includes(String(process.env.KASPI_LOGIN)));
  process.env.KASPI_PASSWORD = saved;
});

test('файл сессии пишется с правами 600 и читается обратно', async () => {
  const { createSessionStore } = require('../src/session-store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaspi-session-'));
  const store = createSessionStore(path.join(dir, 'data', 'state.json'));
  assert.equal(await store.load(), null);
  await store.save({ cookies: [{ name: 'a', value: 'b' }], origins: [] });
  assert.equal(fs.statSync(store.file).mode & 0o777, 0o600);
  assert.deepEqual(await store.load(), { cookies: [{ name: 'a', value: 'b' }], origins: [] });
  await assert.rejects(store.save({ nope: true }));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('API воркера: без секрета 401, /status без секретов, /code передаёт код', async () => {
  const { createServer } = require('../src/server');
  const { createLoginGate } = require('../src/login-gate');
  const gate = createLoginGate();
  let relogins = 0;
  let pushed = null;
  const server = createServer({ secret: 's3cret-value', gate, onRelogin: () => { relogins += 1; }, onSession: async (s) => { pushed = s; } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = { Authorization: 'Bearer s3cret-value', 'Content-Type': 'application/json' };
  try {
    assert.equal((await fetch(`${base}/health`)).status, 200);
    assert.equal((await fetch(`${base}/status`)).status, 401);
    assert.equal((await fetch(`${base}/status`, { headers: { Authorization: 'Bearer wrong' } })).status, 401);

    const idle = await (await fetch(`${base}/code`, { method: 'POST', headers: auth, body: JSON.stringify({ code: '1234' }) })).json();
    assert.equal(idle.ok, false); // код сейчас не нужен

    const waiting = gate.waitForCode({ timeoutMs: 5_000 });
    const status = await (await fetch(`${base}/status`, { headers: auth })).json();
    assert.equal(status.status, 'code_needed');
    const sent = await (await fetch(`${base}/code`, { method: 'POST', headers: auth, body: JSON.stringify({ code: '4321' }) })).json();
    assert.equal(sent.ok, true);
    assert.equal(await waiting, '4321');
    assert.ok(!JSON.stringify(sent).includes('4321'));

    assert.equal((await fetch(`${base}/relogin`, { method: 'POST', headers: auth })).status, 202);
    assert.equal(relogins, 1);

    const bad = await fetch(`${base}/session`, { method: 'POST', headers: auth, body: JSON.stringify({ storageState: { x: 1 } }) });
    assert.equal(bad.status, 400);
    const ok = await fetch(`${base}/session`, { method: 'POST', headers: auth, body: JSON.stringify({ storageState: { cookies: [], origins: [] } }) });
    assert.equal(ok.status, 200);
    assert.deepEqual(pushed, { cookies: [], origins: [] });
  } finally {
    server.close();
  }
});

test('без KASPI_WORKER_SECRET API закрыто', async () => {
  const { createServer } = require('../src/server');
  const { createLoginGate } = require('../src/login-gate');
  const server = createServer({ secret: '', gate: createLoginGate(), onRelogin() {}, async onSession() {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/status`, { headers: { Authorization: 'Bearer ' } });
    assert.equal(res.status, 503);
  } finally {
    server.close();
  }
});

test('секрет воркера из GB_ACCESS_CODE совпадает с сайтом', () => {
  const { workerSecret } = require('../src/config');
  const { kaspiWorkerSecret } = require('../../vercel-site/lib/kaspi-worker-secret');
  const saved = { a: process.env.GB_ACCESS_CODE, s: process.env.KASPI_WORKER_SECRET };
  process.env.GB_ACCESS_CODE = 'site-code-1';
  delete process.env.KASPI_WORKER_SECRET;
  const derived = workerSecret();
  assert.equal(derived.length, 64);
  assert.equal(derived, kaspiWorkerSecret(process.env));
  assert.notEqual(derived, 'site-code-1');
  process.env.KASPI_WORKER_SECRET = 'explicit';
  assert.equal(workerSecret(), 'explicit');
  assert.equal(kaspiWorkerSecret(process.env), 'explicit');
  if (saved.a === undefined) delete process.env.GB_ACCESS_CODE; else process.env.GB_ACCESS_CODE = saved.a;
  if (saved.s === undefined) delete process.env.KASPI_WORKER_SECRET; else process.env.KASPI_WORKER_SECRET = saved.s;
});
