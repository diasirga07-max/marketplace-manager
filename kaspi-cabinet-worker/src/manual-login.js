'use strict';

// Ручной вход, когда Kaspi показал капчу (или просто хочется войти самому).
//   npm run login:manual            открыть окно браузера, войти, сохранить сессию в файл
//   npm run login:manual -- --push  то же + отправить сессию на воркер (KASPI_WORKER_URL)
//
// Скрипт вписывает логин и пароль из переменных окружения, а капчу и код
// вы проходите сами в открывшемся окне. Скрипт на капчу не нажимает.

const config = require('./config');

config.scrubPlaywrightDebug();
config.loadDotEnv();
config.scrubPlaywrightDebug();

const { log, installConsoleGuard } = require('./log');
installConsoleGuard();

const { chromium } = require('playwright');
const { createSessionStore } = require('./session-store');
const { createPlaywrightDriver } = require('./playwright-driver');
const { isLoggedIn } = require('./kaspi-auth');
const S = require('./selectors');

async function pushToWorker(state) {
  const base = String(process.env.KASPI_WORKER_URL || '').replace(/\/+$/, '');
  const secret = String(process.env.KASPI_WORKER_SECRET || '');
  if (!base || !secret) throw new Error('Для --push нужны KASPI_WORKER_URL и KASPI_WORKER_SECRET');
  const response = await fetch(`${base}/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
    body: JSON.stringify({ storageState: state }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error(`Воркер не принял сессию: ${data.error || response.status}`);
}

async function main() {
  const cfg = config.settings();
  const push = process.argv.includes('--push');
  const store = createSessionStore(cfg.sessionFile);
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ locale: 'ru-RU' });
  const page = await context.newPage();
  const driver = createPlaywrightDriver(page);

  await driver.goto(cfg.loginUrl);
  try {
    const creds = config.credentials();
    const isEmail = creds.login.includes('@');
    await driver.clickText(isEmail ? S.emailTab : S.phoneTab, { roles: ['tab', 'button'] }).catch(() => false);
    const loginField = await driver.find('loginInput');
    if (loginField) await driver.fill(loginField, creds.login, { masked: !isEmail });
    const passwordField = await driver.find('passwordInput');
    if (passwordField) await driver.fill(passwordField, creds.password);
  } catch (error) {
    log.warn(`${error.message}. Введите данные в окне сами.`);
  }

  log.info('Завершите вход в открывшемся окне: нажмите «Войти», пройдите капчу и введите код, если Kaspi попросит. Жду до 10 минут.');
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    await page.waitForTimeout(2_000);
    if (await isLoggedIn(driver, cfg)) break;
  }
  if (!(await isLoggedIn(driver, cfg))) {
    await browser.close();
    throw new Error('Вход не завершён за 10 минут');
  }

  const state = await context.storageState();
  await store.save(state);
  log.info(`Сессия сохранена в ${cfg.sessionFile}`);
  if (push) {
    await pushToWorker(state);
    log.info('Сессия отправлена на воркер');
  }
  await browser.close();
}

main().catch((error) => {
  log.error(error && error.message ? error.message : String(error));
  process.exit(1);
});
