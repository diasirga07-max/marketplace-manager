'use strict';

// Страница входа idmc.shop.kaspi.kz/login (декабрь 2026): вкладки «Телефон» и «Email» стоят рядом,
// у обоих полей name="username", у каждой формы своя кнопка «Продолжить».
// Воркер должен заполнить поле нужной вкладки и нажимать кнопку его формы.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCabinetSession } = require('../src/kaspi-auth');
const { createLoginGate } = require('../src/login-gate');
const S = require('../src/selectors');

const CABINET = 'https://kaspi.kz/mc/';
const cfg = { cabinetUrl: CABINET, loginUrl: 'https://idmc.shop.kaspi.kz/login', codeWaitMinutes: 1, maxLoginsPerHour: 3, outcomeTimeoutMs: 30, fieldTimeoutMs: 30 };

function kaspiLoginPage(login) {
  const log = [];
  let step = 'email'; // email → password → cabinet
  let url = CABINET;
  const driver = {
    async goto(u) { url = u === CABINET && step === 'cabinet' ? `${CABINET}#/main` : 'https://idmc.shop.kaspi.kz/login'; },
    url: () => url,
    async find(kind) {
      if (url.includes('idmc')) {
        if (kind === 'loginInput' || kind === 'phoneInput') return { kind: 'phoneInput' }; // первое в DOM — телефон
        if (kind === 'emailInput') return { kind: 'emailInput' };
        if (kind === 'passwordInput' && step === 'password') return { kind: 'passwordInput' };
      }
      return null;
    },
    async fill(handle, value) { log.push(['fill', handle.kind, value === login ? 'LOGIN' : 'PASSWORD']); },
    async clickText(re) { log.push(['tab', String(re).includes('mail') ? 'email' : 'other']); return true; },
    async submit() { log.push(['submit-any']); },
    async submitFrom(handle) {
      log.push(['submit', handle.kind]);
      if (handle.kind === 'emailInput') step = 'password';
      else if (handle.kind === 'passwordInput') { step = 'cabinet'; url = `${CABINET}#/main`; }
    },
    async bodyText() { return ''; },
    async wait() { await new Promise((r) => setImmediate(r)); },
  };
  return { driver, log };
}

test('email: поле вкладки «Email», кнопка его формы, затем пароль — и кабинет', async () => {
  const login = 'seller@example.com';
  const { driver, log } = kaspiLoginPage(login);
  const browser = { newContext: async () => ({ newPage: async () => ({}), storageState: async () => ({ cookies: [], origins: [] }), close: async () => {} }) };
  const store = { load: async () => null, save: async () => ({ savedAt: 1 }) };
  const session = createCabinetSession({ browser, gate: createLoginGate(), store, cfg, credentials: () => ({ login, password: 'p' }), makeDriver: () => driver });
  const result = await session.ensure();
  assert.equal(result.ok, true);
  assert.deepEqual(log.filter((x) => x[0] !== 'tab'), [
    ['fill', 'emailInput', 'LOGIN'],
    ['submit', 'emailInput'],
    ['fill', 'passwordInput', 'PASSWORD'],
    ['submit', 'passwordInput'],
  ]);
});

test('селекторы: точные id полей Kaspi стоят первыми, код — name="security-code"', () => {
  assert.deepEqual(S.emailInput.slice(0, 2), ['input#user_email_field', '#user_email_field input']);
  assert.deepEqual(S.phoneInput.slice(0, 2), ['input#user_phone_field', '#user_phone_field input']);
  assert.deepEqual(S.passwordInput.slice(0, 2), ['input#password_field', '#password_field input']);
  assert.equal(S.codeInput[0], 'input[name="security-code"]');
  assert.ok(S.emailTab.test('Email') && S.phoneTab.test('Телефон'));
});
