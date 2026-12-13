'use strict';

// Тонкая обёртка над страницей Playwright. Логика входа (kaspi-auth.js) работает
// только через эти методы, поэтому её можно проверить тестом без настоящего браузера.
// Значения полей ни здесь, ни в kaspi-auth.js не печатаются.

const SELECTORS = require('./selectors');

function createPlaywrightDriver(page, selectors = SELECTORS) {
  async function firstVisible(locator, limit = 5) {
    const count = await locator.count().catch(() => 0);
    for (let i = 0; i < Math.min(count, limit); i += 1) {
      const item = locator.nth(i);
      if (await item.isVisible().catch(() => false)) return item;
    }
    return null;
  }

  async function find(kind) {
    for (const selector of selectors[kind] || []) {
      const found = await firstVisible(page.locator(selector));
      if (found) return found;
    }
    return null;
  }

  // Поле телефона в Kaspi может быть с маской: если fill() не лёг, вводим посимвольно.
  async function fill(handle, value, { masked = false } = {}) {
    await handle.click({ timeout: 5_000 }).catch(() => {});
    await handle.fill(value, { timeout: 10_000 });
    if (!masked) return;
    const digits = String(value).replace(/\D/g, '');
    const shown = String(await handle.inputValue().catch(() => '')).replace(/\D/g, '');
    if (digits && !shown.endsWith(digits.slice(-10))) {
      await handle.fill('', { timeout: 5_000 }).catch(() => {});
      await handle.pressSequentially(digits.slice(-10), { delay: 40, timeout: 15_000 });
    }
  }

  async function clickText(pattern, { roles = ['button', 'tab', 'link'] } = {}) {
    for (const role of roles) {
      const found = await firstVisible(page.getByRole(role, { name: pattern }));
      if (found) {
        await found.click({ timeout: 5_000 });
        return true;
      }
    }
    return false;
  }

  async function submit() {
    if (await clickText(selectors.submitText, { roles: ['button'] })) return true;
    const button = await firstVisible(page.locator('button[type="submit"], input[type="submit"]'));
    if (button) {
      await button.click({ timeout: 5_000 });
      return true;
    }
    await page.keyboard.press('Enter');
    return true;
  }

  // Нажать кнопку отправки именно той формы, в которой поле (на странице входа две кнопки «Продолжить»).
  async function submitFrom(handle) {
    const form = handle.locator('xpath=ancestor::form[1]');
    if (await form.count().catch(() => 0)) {
      const button = await firstVisible(form.locator('button[type="submit"], input[type="submit"]'));
      if (button) {
        await button.click({ timeout: 5_000 });
        return true;
      }
    }
    await handle.press('Enter', { timeout: 5_000 });
    return true;
  }

  async function tick(kind) {
    const box = await find(kind);
    if (!box) return false;
    const isInput = await box.evaluate((el) => el.tagName === 'INPUT').catch(() => false);
    if (isInput) await box.check({ timeout: 3_000, force: true }).catch(() => {});
    else await box.click({ timeout: 3_000 }).catch(() => {});
    return true;
  }

  return {
    submitFrom,
    tick,
    goto: (url) => page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 }).then(() => page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {})),
    url: () => page.url(),
    find,
    fill,
    clickText,
    submit,
    bodyText: () => page.locator('body').innerText({ timeout: 5_000 }).catch(() => ''),
    wait: (ms) => page.waitForTimeout(ms),
  };
}

module.exports = { createPlaywrightDriver };
