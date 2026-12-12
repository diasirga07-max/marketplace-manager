'use strict';

// Постоянно работающий воркер: держит открытый кабинет Kaspi для автоответчика.
// Запуск: npm start (локально берёт .env, на сервере — переменные окружения).

const config = require('./config');

const removedDebug = config.scrubPlaywrightDebug(); // до загрузки Playwright
config.loadDotEnv();
config.scrubPlaywrightDebug();

const { log, installConsoleGuard } = require('./log');
installConsoleGuard();

const { chromium } = require('playwright');
const { createLoginGate } = require('./login-gate');
const { createSessionStore } = require('./session-store');
const { createCabinetSession } = require('./kaspi-auth');
const { createPlaywrightDriver } = require('./playwright-driver');
const { createServer } = require('./server');

async function main() {
  if (removedDebug.length) log.warn(`Сняты ${removedDebug.join(', ')}: в этом режиме Playwright печатает введённые значения`);
  const cfg = config.settings();
  if (!cfg.workerSecret) log.warn('Не задан KASPI_WORKER_SECRET: сайт не сможет показать «Нужен код»');
  try {
    config.credentials();
  } catch (error) {
    log.warn(error.message);
  }

  const gate = createLoginGate();
  const store = createSessionStore(cfg.sessionFile);
  const browser = await chromium.launch({ headless: cfg.headless });
  const session = createCabinetSession({
    browser,
    gate,
    store,
    cfg,
    credentials: config.credentials,
    makeDriver: (page) => createPlaywrightDriver(page),
  });

  // Один вход за раз: проверка по таймеру, «Повторить вход» и автоответчик ждут друг друга.
  let chain = Promise.resolve();
  function serial(task) {
    const run = chain.then(task, task);
    chain = run.catch(() => {});
    return run;
  }

  async function check(reason) {
    return serial(async () => {
      const result = await session.ensure();
      log.info(`Проверка сессии (${reason}): ${result.ok ? (result.reused ? 'сессия действует' : 'вошли заново') : gate.snapshot().status}`);
      return result;
    });
  }

  const server = createServer({
    secret: cfg.workerSecret,
    gate,
    onRelogin: () => {
      gate.cancel('Запрошен новый вход'); // если ждали старый код — бросаем
      session.unblock();
      check('повторить вход').catch((e) => log.error('Вход:', e.message));
    },
    onSession: async (state) => {
      await serial(() => session.replaceState(state));
      check('сессия после ручного входа').catch((e) => log.error('Вход:', e.message));
    },
  });
  server.listen(cfg.port, () => log.info(`Воркер слушает порт ${cfg.port}`));

  check('запуск').catch((e) => log.error('Вход:', e.message));
  const timer = setInterval(() => check('по таймеру').catch((e) => log.error('Вход:', e.message)), cfg.checkMinutes * 60_000);

  async function shutdown() {
    clearInterval(timer);
    gate.cancel('Воркер остановлен');
    server.close();
    await session.close();
    await browser.close().catch(() => {});
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Для автоответчика: withCabinetPage(async (page) => { ... }) даёт страницу,
  // где кабинет уже открыт. Если сессия истекла, сначала выполняется вход.
  module.exports.withCabinetPage = async (fn) => {
    const result = await check('автоответчик');
    if (!result.ok) throw new Error(`Кабинет Kaspi недоступен: ${gate.snapshot().status}`);
    return serial(() => fn(result.page));
  };
}

if (require.main === module) {
  main().catch((error) => {
    log.error('Воркер остановился:', error && error.message ? error.message : String(error));
    process.exit(1);
  });
}

module.exports = { main };
