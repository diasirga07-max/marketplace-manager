'use strict';

// Характеристики товара со страницы https://kaspi.kz/shop/p/-<код>/ (отдельная вкладка).
// Кэш на 6 часов, чтобы не открывать одну и ту же карточку на каждый вопрос.
const { kc } = require('./chat/kc');

function createProductInfo({ getContext, ttlMs = 6 * 3_600_000, now = () => Date.now() }) {
  const cache = new Map();
  let aux = null;

  async function page() {
    const ctx = getContext();
    if (!ctx) throw new Error('Кабинет не открыт');
    if (!aux || aux.isClosed() || aux.context() !== ctx) aux = await ctx.newPage();
    return aux;
  }

  return async function productInfo(code) {
    const hit = cache.get(code);
    if (hit && now() - hit.at < ttlMs) return hit.value;
    const p = await page();
    await p.goto(`https://kaspi.kz/shop/p/-${encodeURIComponent(code)}/`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await p.waitForTimeout(2500);
    const info = await kc(p, 'productFacts');
    const value = { name: info.title || '', facts: info.facts || '' };
    cache.set(code, { at: now(), value });
    return value;
  };
}

module.exports = { createProductInfo };
