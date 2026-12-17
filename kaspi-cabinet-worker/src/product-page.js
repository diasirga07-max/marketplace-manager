'use strict';

// Данные товара со страницы витрины https://kaspi.kz/shop/p/-<код>/ для «Копирования карточек» сайта
// (вкладки «Kaspi → WB» и «Kaspi → Flip»). Серверам (Vercel, Google) Kaspi отдаёт страницу без данных товара,
// а настоящему браузеру — обычную, поэтому страницу открывает Chromium воркера.
// Ответ — тот же HTML-фрагмент, что собирает закладка «→ WB» в браузере пользователя:
// <title> + JSON-LD + «BACKEND.components.item = {…};» — сайт разбирает его своим parseHtml.
// Открывается одна отдельная вкладка; запросы идут по одному. Вход в кабинет не нужен.

const CODE_RE = /^\d{5,15}$/;
const PAGE_TIMEOUT_MS = 30_000;
const ITEM_WAIT_MS = 10_000;

// Выполняется в странице Kaspi (page.evaluate). Без замыканий — только то, что есть в браузере.
function collectScript() {
  const B = typeof BACKEND !== 'undefined' ? BACKEND : window.BACKEND; // eslint-disable-line no-undef
  const it = B && B.components && B.components.item;
  const end = '</scr' + 'ipt>';
  const esc = (s) => String(s).replace(/<\/script/gi, '<\\/script');
  let html = '<title>' + String(document.title || '').replace(/</g, '') + '</title>';
  document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
    html += '<script type="application/ld+json">' + esc(s.textContent) + end;
  });
  if (it) html += '<script>BACKEND.components.item = ' + esc(JSON.stringify(it)) + ';' + end;
  return {
    html,
    hasItem: Boolean(it),
    captcha: Boolean(B && B.components && B.components.reCAPTCHA && !it) || /captcha/i.test(String(document.title || '')),
    title: String(document.title || '').slice(0, 200),
  };
}

function createProductPage({ getContext, newContext, log, timeoutMs = PAGE_TIMEOUT_MS, itemWaitMs = ITEM_WAIT_MS }) {
  let page = null;
  let own = null;
  let chain = Promise.resolve();

  async function tab() {
    let ctx = getContext ? getContext() : null;
    if (!ctx) {
      if (!own) own = await newContext();
      ctx = own;
    }
    if (!page || page.isClosed() || page.context() !== ctx) page = await ctx.newPage();
    return page;
  }

  async function load(code) {
    const p = await tab();
    const response = await p.goto(`https://kaspi.kz/shop/p/-${code}/`, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    const status = response ? response.status() : 0;
    if (status === 404) return { code, status, found: false, error: 'Товар не найден на Kaspi (404)' };
    await p.waitForFunction(() => {
      const B = typeof BACKEND !== 'undefined' ? BACKEND : window.BACKEND; // eslint-disable-line no-undef
      return Boolean(B && B.components && B.components.item);
    }, null, { timeout: itemWaitMs }).catch(() => {});
    const data = await p.evaluate(collectScript);
    if (!data.hasItem) log && log.warn && log.warn(`Kaspi ${code}: на странице нет данных товара (HTTP ${status}, «${data.title}»)`);
    return { code, status, found: data.hasItem, url: p.url(), html: data.html, title: data.title, captcha: data.captcha };
  }

  // POST /kaspi-product {code} → { code, status, found, html, title }
  return function productPage(body = {}) {
    const code = String((body && body.code) || '').trim();
    if (!CODE_RE.test(code)) return Promise.reject(Object.assign(new Error('Нужен код товара Kaspi (только цифры)'), { status: 400 }));
    const run = chain.then(() => load(code), () => load(code));
    chain = run.catch(() => {});
    return run;
  };
}

module.exports = { createProductPage, collectScript, CODE_RE };
