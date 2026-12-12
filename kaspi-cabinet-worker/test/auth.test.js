'use strict';

// Логика входа на поддельной странице: без браузера и без обращения к Kaspi.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCabinetSession } = require('../src/kaspi-auth');
const { createLoginGate } = require('../src/login-gate');

const PASSWORD = 'Secret-Pass-777';
const LOGIN = 'seller@example.com';
const CABINET = 'https://kaspi.kz/mc/';
const LOGIN_URL = 'https://idmc.shop.kaspi.kz/login';

const cfg = { cabinetUrl: CABINET, loginUrl: LOGIN_URL, codeWaitMinutes: 1, maxLoginsPerHour: 3, outcomeTimeoutMs: 30, fieldTimeoutMs: 30 };
const creds = () => ({ login: LOGIN, password: PASSWORD });

// Поддельный Kaspi. after: что показать после ввода пароля — 'ok' | 'code' | 'captcha' | 'bad'.
function fakeKaspi({ sessionValid = false, after = 'ok', twoStep = false, captchaOnLoad = false } = {}) {
  const site = { loggedIn: sessionValid, page: 'blank', fills: [], submits: 0, text: '' };
  const visible = () => {
    if (site.page === 'login') return { loginInput: true, passwordInput: !twoStep || site.step === 2, captcha: captchaOnLoad };
    if (site.page === 'code') return { codeInput: true };
    if (site.page === 'captcha') return { captcha: true, passwordInput: true, loginInput: true };
    if (site.page === 'bad') return { passwordInput: true, loginInput: true };
    return {};
  };
  const driver = {
    async goto(url) {
      if (url === CABINET) site.page = site.loggedIn ? 'cabinet' : 'login';
      else site.page = 'login';
      site.url = site.page === 'cabinet' ? `${CABINET}#/orders` : `${LOGIN_URL}?continue=mc`;
      site.step = 1;
      site.text = '';
    },
    url: () => site.url,
    async find(kind) { return visible()[kind] ? { kind } : null; },
    async fill(handle, value) { site.fills.push({ kind: handle.kind, value }); },
    async clickText() { return false; },
    async submit() {
      site.submits += 1;
      if (site.page === 'login' && twoStep && site.step === 1) { site.step = 2; return true; }
      if (site.page === 'login') {
        if (after === 'ok') { site.loggedIn = true; site.page = 'cabinet'; site.url = `${CABINET}#/main`; }
        if (after === 'code') site.page = 'code';
        if (after === 'captcha') site.page = 'captcha';
        if (after === 'bad') { site.page = 'bad'; site.text = 'Неверный логин или пароль'; }
        return true;
      }
      if (site.page === 'code') {
        const code = site.fills.filter((f) => f.kind === 'codeInput').at(-1).value;
        if (code === '123456') { site.loggedIn = true; site.page = 'cabinet'; site.url = `${CABINET}#/main`; site.text = ''; }
        else site.text = 'Неверный код';
      }
      return true;
    },
    async bodyText() { return site.text; },
    async wait() { await new Promise((r) => setImmediate(r)); },
  };
  return { site, driver };
}

function setup(options = {}) {
  const { site, driver } = fakeKaspi(options);
  const saved = [];
  const store = {
    load: async () => (options.saved ? { cookies: [{ name: 'old' }], origins: [] } : null),
    save: async (state) => { saved.push(state); return { savedAt: 42 }; },
  };
  const contexts = [];
  const browser = {
    async newContext(opts) {
      contexts.push(opts);
      return { newPage: async () => ({}), storageState: async () => ({ cookies: [{ name: 'session' }], origins: [] }), close: async () => {} };
    },
  };
  const gate = createLoginGate();
  let now = 1_000_000;
  const session = createCabinetSession({ browser, gate, store, cfg, credentials: creds, makeDriver: () => driver, now: () => now });
  return { site, gate, session, saved, contexts, tick: (ms) => { now += ms; } };
}

test('действующая сессия используется повторно, логин и пароль не вводятся', async () => {
  const t = setup({ sessionValid: true, saved: true });
  const result = await t.session.ensure();
  assert.equal(result.ok, true);
  assert.equal(result.reused, true);
  assert.deepEqual(t.site.fills, []);
  assert.deepEqual(t.contexts[0].storageState, { cookies: [{ name: 'old' }], origins: [] });
  assert.equal(t.saved.length, 1);
  assert.equal(t.gate.snapshot().status, 'ok');
});

test('истёкшая сессия: вход по логину и паролю, сессия сохраняется', async () => {
  const t = setup({ after: 'ok' });
  const result = await t.session.ensure();
  assert.equal(result.ok, true);
  assert.equal(result.reused, false);
  assert.deepEqual(t.site.fills.map((f) => f.kind), ['loginInput', 'passwordInput']);
  assert.equal(t.site.fills.find((f) => f.kind === 'passwordInput').value, PASSWORD);
  assert.equal(t.saved.length, 1);
  assert.equal(t.gate.snapshot().status, 'ok');
});

test('вход в два шага: логин → «Продолжить» → пароль', async () => {
  const t = setup({ after: 'ok', twoStep: true });
  const result = await t.session.ensure();
  assert.equal(result.ok, true);
  assert.deepEqual(t.site.fills.map((f) => f.kind), ['loginInput', 'passwordInput']);
});

test('Kaspi просит код: ждём ввод на сайте и продолжаем', async () => {
  const t = setup({ after: 'code' });
  const running = t.session.ensure();
  for (let i = 0; i < 50 && t.gate.snapshot().status !== 'code_needed'; i += 1) await new Promise((r) => setImmediate(r));
  const waiting = t.gate.snapshot();
  assert.equal(waiting.status, 'code_needed');
  assert.equal(waiting.waitingForCode, true);

  assert.equal(t.gate.submitCode('12').ok, false); // слишком короткий
  assert.equal(t.gate.submitCode('123 456').ok, true);
  const result = await running;
  assert.equal(result.ok, true);
  assert.equal(t.gate.snapshot().status, 'ok');
  assert.equal(t.site.fills.at(-1).value, '123456');
});

test('неверный код: просим ещё раз', async () => {
  const t = setup({ after: 'code' });
  const running = t.session.ensure();
  const until = async (pred) => { for (let i = 0; i < 200 && !pred(); i += 1) await new Promise((r) => setImmediate(r)); };
  await until(() => t.gate.snapshot().status === 'code_needed');
  t.gate.submitCode('000000');
  await until(() => t.gate.snapshot().status === 'code_needed' && t.gate.snapshot().codeAttempt === 2);
  assert.match(t.gate.snapshot().message, /не подошёл/);
  t.gate.submitCode('123456');
  assert.equal((await running).ok, true);
});

test('капча: воркер останавливается и сам больше не входит', async () => {
  const t = setup({ after: 'captcha' });
  const result = await t.session.ensure();
  assert.equal(result.ok, false);
  assert.equal(t.gate.snapshot().status, 'captcha_needed');
  const fillsBefore = t.site.fills.length;
  const submitsBefore = t.site.submits;
  const again = await t.session.ensure();
  assert.equal(again.ok, false);
  assert.equal(t.site.fills.length, fillsBefore);
  assert.equal(t.site.submits, submitsBefore);
});

test('капча сразу на странице входа: поля не заполняются', async () => {
  const t = setup({ captchaOnLoad: true });
  const result = await t.session.ensure();
  assert.equal(result.ok, false);
  assert.equal(t.gate.snapshot().status, 'captcha_needed');
  assert.deepEqual(t.site.fills, []);
});

test('неверный пароль: статус login_failed, без повторов', async () => {
  const t = setup({ after: 'bad' });
  const result = await t.session.ensure();
  assert.equal(result.ok, false);
  assert.equal(t.gate.snapshot().status, 'login_failed');
  assert.ok(t.gate.blocked());
});

test('после 3 неудачных попыток за час воркер ставит паузу', async () => {
  // Kaspi ничего не отвечает: статус error, автоматические повторы по таймеру.
  const t = setup({ after: 'none' });
  for (let i = 0; i < 3; i += 1) {
    const r = await t.session.ensure();
    assert.equal(r.status, 'error');
    t.tick(60_000);
  }
  const fills = t.site.fills.length;
  const paused = await t.session.ensure();
  assert.equal(paused.status, 'paused');
  assert.equal(t.site.fills.length, fills);
  t.tick(3_600_000); // через час — снова можно, но только после «Повторить вход»
  assert.equal((await t.session.ensure()).status, 'paused');
  t.session.unblock();
  assert.equal((await t.session.ensure()).status, 'error');
});

test('в состоянии для сайта нет пароля и логина', async () => {
  const t = setup({ after: 'bad' });
  await t.session.ensure();
  const text = JSON.stringify(t.gate.snapshot());
  assert.ok(!text.includes(PASSWORD));
  assert.ok(!text.includes(LOGIN));
});
