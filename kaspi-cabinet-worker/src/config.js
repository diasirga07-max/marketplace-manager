'use strict';

// Настройки воркера. Логин и пароль Kaspi читаются ТОЛЬКО из переменных окружения
// KASPI_LOGIN / KASPI_PASSWORD (локально — из файла .env рядом с package.json).
// Значения нигде не печатаются: credentials() отдаёт их только в шаг входа.

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

// DEBUG=pw:api заставляет Playwright писать в консоль каждое действие,
// в том числе текст, введённый в поле пароля. Снимаем такие флаги до загрузки Playwright.
function scrubPlaywrightDebug() {
  const removed = [];
  const debug = String(process.env.DEBUG || '');
  if (/pw:|\*/.test(debug)) {
    delete process.env.DEBUG;
    removed.push('DEBUG');
  }
  for (const name of ['PWDEBUG', 'PW_TEST_DEBUG']) {
    if (process.env[name]) {
      delete process.env[name];
      removed.push(name);
    }
  }
  return removed;
}

// Значения из окружения сервера важнее, чем из .env.
function loadDotEnv(file = path.join(ROOT, '.env')) {
  if (!fs.existsSync(file)) return false;
  if (typeof process.loadEnvFile !== 'function') {
    throw new Error('Нужен Node.js 20.12 или новее (process.loadEnvFile)');
  }
  process.loadEnvFile(file);
  return true;
}

function env(name, fallback = '') {
  const value = process.env[name];
  return value == null || String(value).trim() === '' ? fallback : String(value).trim();
}

function positive(name, fallback) {
  const n = Number(env(name, String(fallback)));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function settings() {
  return {
    cabinetUrl: env('KASPI_CABINET_URL', 'https://kaspi.kz/mc/'),
    loginUrl: env('KASPI_LOGIN_URL', 'https://idmc.shop.kaspi.kz/login'),
    sessionFile: path.resolve(ROOT, env('KASPI_SESSION_FILE', 'data/kaspi-storage-state.json')),
    port: positive('PORT', 8787),
    workerSecret: env('KASPI_WORKER_SECRET', ''),
    headless: env('KASPI_HEADLESS', '1') !== '0',
    checkMinutes: positive('KASPI_SESSION_CHECK_MINUTES', 15),
    codeWaitMinutes: positive('KASPI_CODE_WAIT_MINUTES', 10),
    maxLoginsPerHour: positive('KASPI_MAX_LOGINS_PER_HOUR', 3),
  };
}

function credentials() {
  const login = String(process.env.KASPI_LOGIN || '').trim();
  const password = String(process.env.KASPI_PASSWORD || '');
  if (!login || !password) {
    const error = new Error('Не заданы переменные KASPI_LOGIN и KASPI_PASSWORD');
    error.code = 'no_credentials';
    throw error;
  }
  return { login, password };
}

module.exports = { ROOT, scrubPlaywrightDebug, loadDotEnv, settings, credentials };
