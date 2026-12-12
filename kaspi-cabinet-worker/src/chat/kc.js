'use strict';

// Вызов помощников из page-script.js на странице Playwright (с повторной вставкой после перехода).
const { pageScript } = require('./page-script');

async function kc(page, name, args = {}) {
  const ready = await page.evaluate(() => Boolean(window.__GB_KC__ && window.__GB_KC__.version === 1)).catch(() => false);
  if (!ready) await page.evaluate(pageScript);
  return page.evaluate(([n, a]) => window.__GB_KC__[n](a), [name, args]);
}

module.exports = { kc };
