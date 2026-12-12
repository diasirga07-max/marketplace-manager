'use strict';

// Журнал без секретов. Любая строка перед выводом проходит redact():
// значения KASPI_LOGIN, KASPI_PASSWORD, KASPI_WORKER_SECRET, GMAIL_APP_PASSWORD,
// GB_ACCESS_CODE и коды подтверждения
// заменяются на ***. installConsoleGuard() делает то же для console.* целиком,
// чтобы секрет не попал в вывод даже из чужой ошибки (например, Playwright).

const util = require('node:util');

const extraSecrets = new Set();

function secrets() {
  const list = [
    process.env.KASPI_PASSWORD,
    process.env.KASPI_LOGIN,
    process.env.KASPI_WORKER_SECRET,
    process.env.GMAIL_APP_PASSWORD,
    process.env.GMAIL_APP_PASSWORD ? String(process.env.GMAIL_APP_PASSWORD).replace(/\s+/g, '') : '',
    process.env.GB_ACCESS_CODE,
    ...extraSecrets,
  ]
    .map((s) => (s == null ? '' : String(s)))
    .filter((s) => s.length >= 3);
  // Длинные сначала: пароль может содержать логин и наоборот.
  return list.sort((a, b) => b.length - a.length);
}

// Одноразовые коды тоже скрываем, пока они в ходу.
function addSecret(value) {
  const s = value == null ? '' : String(value);
  if (s.length >= 3) extraSecrets.add(s);
}

function forgetSecret(value) {
  extraSecrets.delete(String(value));
}

function redact(text) {
  let out = String(text);
  for (const secret of secrets()) out = out.split(secret).join('***');
  // Номер телефона в другом формате (+7 / 8 / пробелы) тоже прячем по последним цифрам.
  const login = String(process.env.KASPI_LOGIN || '').replace(/\D/g, '');
  if (login.length >= 10) {
    const tail = login.slice(-10);
    const pattern = tail.split('').join('[\\s()+-]*');
    out = out.replace(new RegExp(pattern, 'g'), '***');
  }
  return out;
}

function format(args) {
  return redact(util.format(...args));
}

let installed = false;
function installConsoleGuard() {
  if (installed) return;
  installed = true;
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace']) {
    const original = console[method].bind(console);
    console[method] = (...args) => original(format(args));
  }
}

const stamp = () => new Date().toISOString();
const log = {
  info: (...args) => console.log(`${stamp()} [kaspi]`, format(args)),
  warn: (...args) => console.warn(`${stamp()} [kaspi]`, format(args)),
  error: (...args) => console.error(`${stamp()} [kaspi]`, format(args)),
};

module.exports = { log, redact, addSecret, forgetSecret, installConsoleGuard };
