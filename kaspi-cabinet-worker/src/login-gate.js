'use strict';

// Состояние входа, которое видит сайт, и ожидание кода от человека.
//
// status:
//   starting        воркер запускается
//   checking        проверяем сохранённую сессию
//   ok              кабинет открыт
//   logging_in      вводим логин и пароль
//   code_needed     Kaspi прислал код (SMS / почта) — ждём ввод на сайте
//   checking_code   код получен, проверяем
//   captcha_needed  Kaspi показал капчу — воркер её не трогает, нужен ручной вход
//   login_failed    Kaspi не принял логин или пароль
//   paused          слишком много попыток входа подряд
//   code_expired    код не пришёл и не введён вовремя; новый вход только по «Повторить вход»
//   error           другая ошибка при входе (текст в message), тоже ждём «Повторить вход»
//
// В snapshot() нет ни пароля, ни логина, ни кода.

const { addSecret, forgetSecret } = require('./log');

// После любой неудачи сами не входим по кругу: ждём «Повторить вход» на сайте.
const BLOCKING = new Set(['captcha_needed', 'login_failed', 'paused', 'code_expired', 'error']);

class CodeWaitError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function createLoginGate({ now = () => Date.now() } = {}) {
  let state = { status: 'starting', message: '', updatedAt: now(), sessionSavedAt: 0, codeAttempt: 0, expiresAt: 0 };
  let waiter = null;
  const listeners = [];

  function set(status, extra = {}) {
    const previous = state.status;
    state = { ...state, message: '', expiresAt: 0, ...extra, status, updatedAt: now() };
    const snap = snapshot();
    for (const fn of listeners) {
      try { fn(snap, previous); } catch {}
    }
    return snap;
  }

  // fn(snapshot, previousStatus) после каждой смены состояния.
  function onChange(fn) {
    listeners.push(fn);
  }

  function snapshot() {
    return { ...state, waitingForCode: Boolean(waiter) };
  }

  // Ждём код с сайта. Разрешается submitCode(), отклоняется по таймауту или cancel().
  function waitForCode({ timeoutMs, message = '', attempt = 1, timeoutMessage } = {}) {
    if (waiter) waiter.reject(new CodeWaitError('Ожидание кода заменено новым', 'replaced'));
    const expiresAt = now() + timeoutMs;
    set('code_needed', { message, codeAttempt: attempt, expiresAt });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiter = null;
        set('code_expired', { message: timeoutMessage || 'Код не введён вовремя. Нажмите «Повторить вход», когда будете готовы получить новый код.' });
        reject(new CodeWaitError('Код не введён вовремя', 'code_timeout'));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      waiter = {
        resolve: (code) => { clearTimeout(timer); waiter = null; resolve(code); },
        reject: (error) => { clearTimeout(timer); waiter = null; reject(error); },
      };
    });
  }

  // Код с сайта или из письма. source: 'site' | 'mail'.
  function submitCode(raw, { source = 'site' } = {}) {
    const code = String(raw == null ? '' : raw).replace(/\s+/g, '');
    if (!waiter) return { ok: false, error: 'Сейчас код не нужен' };
    if (!/^[0-9A-Za-z]{3,12}$/.test(code)) return { ok: false, error: 'Код должен быть из 3–12 цифр или букв' };
    addSecret(code); // не попадёт в журнал
    const done = waiter;
    set('checking_code', { codeAttempt: state.codeAttempt, codeSource: source });
    done.resolve(code);
    setTimeout(() => forgetSecret(code), 10 * 60_000).unref?.();
    return { ok: true };
  }

  function cancel(reason = 'Отменено') {
    if (waiter) waiter.reject(new CodeWaitError(reason, 'cancelled'));
  }

  // После капчи, неверного пароля или паузы сами не входим: ждём «Повторить вход».
  function blocked() {
    return BLOCKING.has(state.status);
  }

  return { set, snapshot, waitForCode, submitCode, cancel, blocked, onChange, BLOCKING };
}

module.exports = { createLoginGate, CodeWaitError, BLOCKING };
