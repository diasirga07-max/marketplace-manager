'use strict';

// Вход в кабинет продавца Kaspi и повторное использование сессии.
//
// ensure():
//   1. Открывает кабинет с сохранённой сессией (storageState).
//   2. Если кабинет открылся — обновляет файл сессии и больше ничего не делает.
//   3. Если сессия истекла — вводит KASPI_LOGIN / KASPI_PASSWORD и нажимает «Войти».
//   4. Если Kaspi просит код — сам читает его из письма noreply@kaspi.kz в Gmail
//      (gmail-code.js). Пока письма нет, код можно ввести и на сайте (login-gate).
//   5. Если Kaspi показывает капчу — останавливается и ничего на ней не нажимает.
//   6. После любой неудачи (капча, неверный пароль, код не пришёл, другая ошибка)
//      сам больше не входит, пока на сайте не нажмут «Повторить вход».
//
// Пароль передаётся только в driver.fill() поля пароля и нигде больше не хранится.

const S = require('./selectors');
const { redact, log } = require('./log');
const { isDeadTarget } = require('./dead-target');

class LoginStop extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const isLoginUrl = (url) => /idmc\.|\/login|\/auth|\/signin|\/sign-in/i.test(String(url || ''));

async function isLoggedIn(driver, cfg) {
  const url = driver.url();
  if (!url || isLoginUrl(url)) return false;
  let here;
  let cabinet;
  try {
    here = new URL(url);
    cabinet = new URL(cfg.cabinetUrl);
  } catch {
    return false;
  }
  const base = cabinet.pathname.replace(/\/+$/, '');
  if (here.host !== cabinet.host || !here.pathname.startsWith(base)) return false;
  if (await driver.find('passwordInput')) return false;
  return true;
}

async function waitFor(driver, kind, timeoutMs, step = 500) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await driver.find(kind);
    if (found || Date.now() >= deadline) return found;
    await driver.wait(step);
  }
}

// Что Kaspi показал после нажатия кнопки.
// phase: 'login' (ввели только логин), 'password' (ввели пароль), 'code' (ввели код).
async function waitOutcome(driver, cfg, { phase, timeoutMs = cfg.outcomeTimeoutMs || 45_000, step = 700 }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await driver.wait(step);
    if (await driver.find('captcha')) return 'captcha';
    if (await isLoggedIn(driver, cfg)) return 'ok';
    const text = await driver.bodyText();
    const code = await driver.find('codeInput');
    const password = await driver.find('passwordInput');
    if (phase === 'code') {
      if (code && S.codeRejectedText.test(text)) return 'code_rejected';
      continue;
    }
    if (code && !password) return 'code';
    if (phase === 'login' && password) return 'password';
    if (S.badCredentialsText.test(text) && (password || (await driver.find('loginInput')))) return 'bad_credentials';
  }
  if (phase === 'code' && (await driver.find('codeInput'))) return 'code_rejected';
  return 'timeout';
}

const STOP_CAPTCHA = 'Kaspi просит пройти капчу. Воркер капчу не проходит: войдите вручную командой «npm run login:manual -- --push», затем нажмите «Повторить вход».';
const STOP_BAD_CREDENTIALS = 'Kaspi не принял логин или пароль. Проверьте KASPI_LOGIN и KASPI_PASSWORD, затем нажмите «Повторить вход».';

// Ждём код: письмо из Gmail или ввод на сайте, что придёт раньше.
// Письмо отдаёт код в тот же gate.submitCode(), поэтому дальше путь общий.
async function obtainCode({ gate, mail, cfg, attempt, since }) {
  const minutes = cfg.codeWaitMinutes;
  const mailOn = Boolean(mail && mail.configured);
  const message = attempt > 1
    ? (mailOn ? 'Код не подошёл. Жду новое письмо от Kaspi или введите код здесь.' : 'Код не подошёл. Введите новый код от Kaspi.')
    : (mailOn ? 'Kaspi запросил код подтверждения. Читаю его из почты; можно ввести и здесь.' : 'Kaspi прислал код подтверждения (SMS или почта). Введите его здесь.');
  const waiting = gate.waitForCode({
    timeoutMs: minutes * 60_000,
    attempt,
    message,
    timeoutMessage: `Код подтверждения не пришёл за ${minutes} мин. Вход остановлен; нажмите «Повторить вход», чтобы запросить новый код.`,
  });
  if (!mailOn) return waiting;

  const stop = new AbortController();
  mail.waitForCode({ since, timeoutMs: minutes * 60_000, signal: stop.signal })
    .then((code) => {
      if (!stop.signal.aborted) gate.submitCode(code, { source: 'mail' });
    })
    .catch((error) => {
      if (error && error.code === 'mail_error' && gate.snapshot().status === 'code_needed') {
        const { codeAttempt, expiresAt } = gate.snapshot();
        gate.set('code_needed', { codeAttempt, expiresAt, message: `${error.message}. Введите код от Kaspi здесь.` });
      }
    });
  try {
    return await waiting;
  } finally {
    stop.abort();
  }
}

async function login({ driver, cfg, gate, creds, mail = null, now = () => Date.now() }) {
  if (await driver.find('captcha')) throw new LoginStop('captcha_needed', STOP_CAPTCHA);

  const isEmail = creds.login.includes('@');
  await driver.clickText(isEmail ? S.emailTab : S.phoneTab, { roles: ['tab', 'button'] }).catch(() => false);

  // Ждём, пока загрузится форма, и берём именно поле выбранной вкладки (email или телефон).
  const anyField = await waitFor(driver, 'loginInput', cfg.fieldTimeoutMs || 20_000);
  const loginField = (await driver.find(isEmail ? 'emailInput' : 'phoneInput')) || anyField;
  const codeRequestedAt = now(); // письма с кодом раньше этой минуты не считаются
  if (!loginField) throw new Error('На странице входа Kaspi не найдено поле логина (src/selectors.js)');
  await driver.fill(loginField, creds.login, { masked: !isEmail });
  // Кнопка той же формы, что и поле: на странице две «Продолжить» (телефон и email).
  const submitFrom = (field) => (driver.submitFrom && field ? driver.submitFrom(field) : driver.submit());

  let outcome;
  let passwordField = await driver.find('passwordInput');
  if (!passwordField) {
    // Вход в два шага: сначала логин и «Продолжить», потом пароль.
    await submitFrom(loginField);
    outcome = await waitOutcome(driver, cfg, { phase: 'login' });
    if (outcome === 'password') passwordField = await driver.find('passwordInput');
  }
  if (passwordField) {
    await driver.fill(passwordField, creds.password);
    await submitFrom(passwordField);
    outcome = await waitOutcome(driver, cfg, { phase: 'password' });
  }

  let attempt = 0;
  for (;;) {
    if (outcome === 'ok') return;
    if (outcome === 'captcha') throw new LoginStop('captcha_needed', STOP_CAPTCHA);
    if (outcome === 'bad_credentials') throw new LoginStop('login_failed', STOP_BAD_CREDENTIALS);
    if (outcome === 'code' || outcome === 'code_rejected') {
      attempt += 1;
      if (attempt > 3) throw new LoginStop('login_failed', 'Код подтверждения не подошёл 3 раза. Нажмите «Повторить вход», чтобы начать заново.');
      const code = await obtainCode({ gate, mail, cfg, attempt, since: codeRequestedAt });
      const codeField = await driver.find('codeInput');
      if (!codeField) throw new Error('Поле для кода пропало со страницы Kaspi');
      await driver.fill(codeField, code);
      if (driver.tick) await driver.tick('rememberDevice').catch(() => false);
      await submitFrom(codeField);
      outcome = await waitOutcome(driver, cfg, { phase: 'code' });
      continue;
    }
    throw new Error('Kaspi не ответил после нажатия «Войти»: ни кабинета, ни кода, ни ошибки');
  }
}

// browser: Playwright Browser. makeDriver(page) → driver. credentials() → { login, password }.
function createCabinetSession({ browser, gate, store, cfg, credentials, makeDriver, mail = null, now = () => Date.now() }) {
  let context = null;
  let page = null;
  let driver = null;
  let broken = false; // вкладка кабинета упала (Chromium: «Page crashed»)
  let openedAt = 0;
  let attempts = [];

  // Упавшую вкладку не оживить: закрываем контекст, open() создаст новый из сохранённой сессии.
  // Закрытие контекста освобождает и память, накопленную вкладкой и Playwright за часы работы.
  async function reset(reason, { planned = false } = {}) {
    const old = context;
    context = null;
    page = null;
    driver = null;
    broken = false;
    (planned ? log.info : log.warn)(`Вкладка кабинета Kaspi пересоздаётся (${reason})`);
    if (old) await old.close().catch(() => {});
  }

  async function open() {
    if (context && broken) await reset('вкладка упала');
    else if (context && page && typeof page.isClosed === 'function' && page.isClosed()) await reset('вкладка закрыта');
    if (context) return;
    const saved = await store.load();
    context = await browser.newContext({ locale: 'ru-RU', ...(saved ? { storageState: saved } : {}) });
    page = await context.newPage();
    openedAt = now();
    if (page && typeof page.on === 'function') page.on('crash', () => { broken = true; });
    driver = makeDriver(page);
  }

  // Открыть кабинет; если вкладка или контекст мертвы — один раз пересоздать и повторить.
  async function gotoCabinet() {
    try {
      await driver.goto(cfg.cabinetUrl);
    } catch (error) {
      if (!isDeadTarget(error)) throw error;
      await reset(String(error.message || error).split('\n')[0]);
      await open();
      await driver.goto(cfg.cabinetUrl);
    }
  }

  async function saveSession() {
    const { savedAt } = await store.save(await context.storageState());
    gate.set('ok', { sessionSavedAt: savedAt });
  }

  async function ensure() {
    if (gate.blocked()) return { ok: false, status: gate.snapshot().status };
    // Сессия сохраняется на диск при каждой успешной проверке, поэтому новая вкладка входит без пароля.
    if (context && cfg.contextMaxAgeMs && now() - openedAt >= cfg.contextMaxAgeMs) {
      await reset('плановое обновление, чтобы не копилась память', { planned: true });
    }
    await open();
    const before = gate.snapshot().status;
    if (before !== 'ok') gate.set('checking');

    await gotoCabinet();
    if (await isLoggedIn(driver, cfg)) {
      await saveSession();
      return { ok: true, page, reused: true };
    }

    const hourAgo = now() - 3_600_000;
    attempts = attempts.filter((t) => t > hourAgo);
    if (attempts.length >= cfg.maxLoginsPerHour) {
      gate.set('paused', { message: `За последний час было ${attempts.length} попытки входа. Чтобы Kaspi не заблокировал вход, воркер ждёт: нажмите «Повторить вход» позже.` });
      return { ok: false, status: 'paused' };
    }
    attempts.push(now());

    gate.set('logging_in');
    try {
      if (!isLoginUrl(driver.url())) await driver.goto(cfg.loginUrl);
      await login({ driver, cfg, gate, creds: credentials(), mail, now });
    } catch (error) {
      if (error instanceof LoginStop) {
        gate.set(error.status, { message: error.message });
        return { ok: false, status: error.status };
      }
      if (error && ['code_timeout', 'cancelled', 'replaced'].includes(error.code)) {
        return { ok: false, status: gate.snapshot().status };
      }
      if (error && error.code === 'no_credentials') {
        gate.set('login_failed', { message: error.message });
        return { ok: false, status: 'login_failed' };
      }
      gate.set('error', { message: `Вход не удался: ${redact(error && error.message ? error.message : String(error))}. Нажмите «Повторить вход».` });
      return { ok: false, status: 'error' };
    }

    await driver.goto(cfg.cabinetUrl);
    if (!(await isLoggedIn(driver, cfg))) {
      gate.set('error', { message: 'После входа кабинет Kaspi не открылся. Нажмите «Повторить вход».' });
      return { ok: false, status: 'error' };
    }
    await saveSession();
    return { ok: true, page, reused: false };
  }

  // «Повторить вход» на сайте: снимаем блокировку и одну попытку из счётчика.
  function unblock() {
    attempts = attempts.slice(1);
    gate.set('checking');
  }

  // Сессия, полученная ручным входом (npm run login:manual -- --push).
  async function replaceState(state) {
    await store.save(state);
    if (context) await context.close().catch(() => {});
    context = null;
    page = null;
    driver = null;
    broken = false;
    gate.set('checking');
  }

  async function close() {
    if (context) await context.close().catch(() => {});
    context = null;
  }

  // Упавшую вкладку наружу не отдаём: перенос дат тогда идёт через ensure(), который её пересоздаст.
  const getPage = () => (broken || (page && typeof page.isClosed === 'function' && page.isClosed()) ? null : page);

  return { ensure, unblock, replaceState, close, getPage };
}

module.exports = { createCabinetSession, login, obtainCode, isLoggedIn, waitOutcome, isLoginUrl, LoginStop };
