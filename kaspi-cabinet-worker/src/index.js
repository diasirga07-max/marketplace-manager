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
const { createGmailCodeReader } = require('./gmail-code');
const { createNotifier } = require('./notify');
const { createSiteApi } = require('./site-api');
const { createRobotState } = require('./robot-state');
const { createChatRobot } = require('./chat/robot');
const { createReviewsRobot } = require('./reviews-robot');
const { createProductInfo } = require('./product-info');
const { createSummary } = require('./summary');
const { createPostpone } = require('./postpone');
const { createProductPage } = require('./product-page');
const { createProductsBarcodes } = require('./products-barcodes');
const { createBarcodesUpload } = require('./barcodes-upload');
const { createNktProxy } = require('./nkt-proxy');
const fs = require('node:fs');

const BLOCK_TEXT = {
  captcha_needed: 'Kaspi попросил капчу',
  login_failed: 'Kaspi не принял логин или пароль',
  paused: 'слишком много попыток входа за час',
  code_expired: 'код подтверждения не пришёл вовремя',
  error: 'вход не удался',
};

async function main() {
  if (removedDebug.length) log.warn(`Сняты ${removedDebug.join(', ')}: в этом режиме Playwright печатает введённые значения`);
  const cfg = config.settings();
  if (!cfg.workerSecret) log.warn('Не задан GB_ACCESS_CODE (или KASPI_WORKER_SECRET): сайт не сможет показать «Нужен код»');
  try {
    config.credentials();
  } catch (error) {
    log.warn(error.message);
  }

  const gate = createLoginGate();
  const store = createSessionStore(cfg.sessionFile);
  const mail = createGmailCodeReader({ user: cfg.gmailUser, password: cfg.gmailAppPassword });
  if (!mail.configured) log.warn('Не заданы GMAIL_USER и GMAIL_APP_PASSWORD: код подтверждения придётся вводить на сайте');
  const notifier = createNotifier({ user: cfg.gmailUser, password: cfg.gmailAppPassword, to: cfg.notifyTo });
  const notify = (m) => notifier.notify(m);
  const site = createSiteApi({ baseUrl: cfg.siteUrl, accessCode: cfg.accessCode });
  if (!site.configured) log.warn('Не задан GB_ACCESS_CODE: робот чатов и отзывов не работает');

  // Вход остановился → письмо владельцу (не чаще раза в 6 часов на одну причину).
  gate.onChange((snap, previous) => {
    if (!gate.BLOCKING.has(snap.status) || snap.status === previous) return;
    notify({
      key: `login:${snap.status}`,
      subject: `Kaspi: автовход остановлен (${BLOCK_TEXT[snap.status] || snap.status})`,
      text: `${snap.message || BLOCK_TEXT[snap.status]}\n\nРобот сам больше не входит, чтобы Kaspi не заблокировал вход. Откройте ${cfg.siteUrl} и нажмите «Повторить вход» в баннере вверху.`,
    });
  });

  const browser = await chromium.launch({ headless: cfg.headless });
  // Браузер умер целиком — новый контекст в нём уже не открыть. Выходим с ошибкой:
  // Railway (restart policy «On failure») сам перезапустит воркер, сессия на диске /data.
  let stopping = false;
  browser.on('disconnected', () => {
    if (stopping) return;
    log.error('Chromium завершился — перезапуск воркера');
    process.exit(1);
  });
  const session = createCabinetSession({
    browser,
    gate,
    store,
    cfg,
    mail,
    credentials: config.credentials,
    makeDriver: (page) => createPlaywrightDriver(page),
  });

  const state = createRobotState(cfg.robotStateFile);
  state.load();
  const productInfo = createProductInfo({ getContext: () => { const p = session.getPage(); return p ? p.context() : null; } });
  const chats = createChatRobot({ cfg, state, site, notify, log, productInfo });
  const reviews = createReviewsRobot({ cfg, state, site, log });
  const summary = createSummary({ cfg, state, site, notify, gate, log });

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

  // Страница кабинета для запросов сайта: если сессия истекла, сначала вход.
  async function withCabinetPage(fn) {
    const result = await check('запрос сайта');
    if (!result.ok) {
      const status = gate.snapshot().status;
      throw Object.assign(new Error(`Воркер не вошёл в кабинет Kaspi (${BLOCK_TEXT[status] || status}). Откройте баннер входа на сайте.`), { status: 503 });
    }
    return serial(() => fn(result.page));
  }
  // «Приёмка заказов»: даты переноса и перенос даты прибытия предзаказа.
  const postpone = createPostpone({
    withCabinetPage,
    cabinetUrl: cfg.cabinetUrl,
    getContext: () => { const p = session.getPage(); return p ? p.context() : null; },
    ensureLogin: () => check('перенос дат'),
    log,
  });

  // «Копирование карточек» сайта: страница товара витрины Kaspi в настоящем браузере (серверам Kaspi её не отдаёт).
  const productPage = createProductPage({
    getContext: () => { const p = session.getPage(); return p ? p.context() : null; },
    newContext: () => browser.newContext({ locale: 'ru-RU' }),
    log,
  });

  // «🏷 NTIN / Штрихкоды» сайта: товары кабинета со штрихкодами и запасной путь к НКТ.
  const productsBarcodes = createProductsBarcodes({ withCabinetPage, cabinetUrl: cfg.cabinetUrl, log });
  const barcodesUpload = createBarcodesUpload({ withCabinetPage, cabinetUrl: cfg.cabinetUrl, log });
  const nktProxy = createNktProxy();

  const server = createServer({
    secret: cfg.workerSecret,
    gate,
    onRelogin: () => {
      gate.cancel('Запрошен новый вход'); // если ждали старый код — бросаем
      session.unblock();
      check('повторить вход').catch((e) => log.error('Вход:', e.message));
    },
    onSession: async (storageState) => {
      await serial(() => session.replaceState(storageState));
      check('сессия после ручного входа').catch((e) => log.error('Вход:', e.message));
    },
    routes: {
      'GET /summary': async () => ({
        ...summary.current(),
        robot: { enabled: cfg.robot && site.configured, dryRun: cfg.dryRun, chats: chats.status(), reviews: reviews.status(), everyMinutes: cfg.chatEveryMinutes },
      }),
      'GET /probe': async () => {
        try {
          return JSON.parse(fs.readFileSync(cfg.probeFile, 'utf8'));
        } catch {
          return { probe: null };
        }
      },
      'POST /kaspi-product': async (body) => productPage(body),
      'GET /products-barcodes': async () => productsBarcodes(),
      'POST /nkt': nktProxy,
      'POST /barcodes-upload': barcodesUpload,
      'POST /postpone/dates': async (body) => postpone.dates(body),
      'POST /orders/arrival': async (body) => postpone.arrival(body),
      'POST /postpone': async (body) => postpone.postpone(body),
      'POST /release': async (body) => {
        const released = state.release(String(body.name || ''));
        state.save();
        return { released };
      },
    },
  });
  server.listen(cfg.port, () => log.info(`Воркер слушает порт ${cfg.port}`));

  // Каждые 2 минуты: проверить вход → ответить в чатах → отзывы → итог дня.
  let running = false;
  async function tick(reason) {
    if (running) return;
    running = true;
    try {
      const result = await check(reason);
      if (cfg.robot && site.configured && result.ok) {
        await serial(async () => {
          const page = session.getPage();
          const c = await chats.run(page).catch((e) => ({ error: e.message }));
          if (c.error) log.warn('Чаты:', c.error);
          else if (c.checked) log.info(`Чаты: открыто ${c.checked}`);
          if (cfg.reviews) {
            const r = await reviews.run(page).catch((e) => ({ error: e.message }));
            if (r.error) log.warn('Отзывы:', r.error);
          }
          await page.goto(cfg.cabinetUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
        });
      }
      await summary.maybeSend().catch((e) => log.warn('Итог дня:', e.message));
      state.save();
    } catch (error) {
      log.error('Проход робота:', error.message);
    } finally {
      running = false;
    }
  }

  tick('запуск');
  const timer = setInterval(() => tick('по таймеру'), cfg.chatEveryMinutes * 60_000);

  async function shutdown() {
    stopping = true;
    clearInterval(timer);
    state.save();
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
  module.exports.withCabinetPage = withCabinetPage;
}

if (require.main === module) {
  main().catch((error) => {
    log.error('Воркер остановился:', error && error.message ? error.message : String(error));
    process.exit(1);
  });
}

module.exports = { main };
