'use strict';

// Настройки воркера. Логин и пароль Kaspi читаются ТОЛЬКО из переменных окружения
// KASPI_LOGIN / KASPI_PASSWORD (локально — из файла .env рядом с package.json).
// Значения нигде не печатаются: credentials() отдаёт их только в шаг входа.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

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

// Общий секрет сайта и воркера: KASPI_WORKER_SECRET, а если его нет — HMAC от GB_ACCESS_CODE
// (та же формула на сайте: vercel-site/lib/kaspi-worker-secret.js).
function workerSecret() {
  const explicit = env('KASPI_WORKER_SECRET', '');
  if (explicit) return explicit;
  const access = env('GB_ACCESS_CODE', '');
  return access ? crypto.createHmac('sha256', access).update('kaspi-cabinet-worker').digest('hex') : '';
}

function list(name) {
  return env(name, '').split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
}

function settings() {
  const cabinetUrl = env('KASPI_CABINET_URL', 'https://kaspi.kz/mc/');
  return {
    cabinetUrl,
    cabinetBase: cabinetUrl.replace(/#.*$/, ''),
    loginUrl: env('KASPI_LOGIN_URL', 'https://idmc.shop.kaspi.kz/login'),
    sessionFile: path.resolve(ROOT, env('KASPI_SESSION_FILE', 'data/kaspi-storage-state.json')),
    port: positive('PORT', 8787),
    workerSecret: workerSecret(),
    headless: env('KASPI_HEADLESS', '1') !== '0',
    checkMinutes: positive('KASPI_SESSION_CHECK_MINUTES', 15),
    codeWaitMinutes: positive('KASPI_CODE_WAIT_MINUTES', 3),
    maxLoginsPerHour: positive('KASPI_MAX_LOGINS_PER_HOUR', 3),
    // Вкладка кабинета, открытая сутками, копит память (на Railway Trial лимит 1 ГБ) и падает.
    // Раз в столько часов открываем её заново из сохранённой сессии — без повторного входа.
    contextMaxAgeMs: positive('KASPI_TAB_REFRESH_HOURS', 6) * 3_600_000,

    // Почта: код подтверждения из Gmail и письма владельцу.
    gmailUser: env('GMAIL_USER', ''),
    gmailAppPassword: env('GMAIL_APP_PASSWORD', '').replace(/\s+/g, ''),
    notifyTo: env('KASPI_NOTIFY_TO', ''),

    // Сайт GRANTS BOOK: черновики ответов (Gemini), отзывы, итог дня.
    siteUrl: env('GB_SITE_URL', 'https://grants-book-kaspi-assistant.vercel.app'),
    accessCode: env('GB_ACCESS_CODE', ''),

    // Робот чатов и отзывов.
    robot: env('KASPI_ROBOT', '1') !== '0',
    dryRun: env('KASPI_DRY_RUN', '0') === '1',
    chatEveryMinutes: positive('KASPI_CHAT_EVERY_MINUTES', 2),
    chatsPerRun: positive('KASPI_CHATS_PER_RUN', 10),
    workFrom: env('KASPI_WORK_FROM', ''),
    workUntil: env('KASPI_WORK_UNTIL', ''),
    holdNames: list('KASPI_CHAT_HOLD_NAMES'),
    skipNames: list('KASPI_CHAT_SKIP_NAMES'),
    reviews: env('KASPI_REVIEWS', '1') !== '0',
    reviewsFrom: env('KASPI_REVIEWS_FROM', ''),
    reviewsUntil: env('KASPI_REVIEWS_UNTIL', ''),
    reviewsPerRun: positive('KASPI_REVIEWS_PER_RUN', 2),
    reviewsPauseMs: () => 20_000 + Math.floor(Math.random() * 40_000),
    summaryAt: env('KASPI_SUMMARY_AT', '17:00'),
    robotStateFile: path.resolve(ROOT, env('KASPI_ROBOT_STATE_FILE', 'data/robot-state.json')),
    probeFile: path.resolve(ROOT, env('KASPI_CHAT_PROBE_FILE', 'data/chat-probe.json')),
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

module.exports = { ROOT, scrubPlaywrightDebug, loadDotEnv, settings, credentials, workerSecret };
