'use strict';

// «Kaspi → Flip»: есть ли товар уже на Flip — до создания новой карточки.
//
// 1. У меня на Flip — по данным, которые сайт уже получает из подтверждённых методов API:
//      GET /orders            → produceId, article, partnerCodes (снимок заказов, ключ orders-current в GB_Flip);
//      GET /statistics/sales  → строки продаж: barcode, supplierCodes, name (последние 90 дней, до 3 страниц).
//    Метода «список моих товаров» среди подтверждённых нет, поэтому товар без заказов и продаж здесь не найдётся —
//    UI так и пишет. Индекс кэшируется на 6 часов (память инстанса), запросы к Flip — последовательно, с паузой.
// 2. В каталоге Flip — поиск на публичной витрине https://www.flip.kz/search?search=<ISBN|штрихкод> (это не API):
//    из выдачи берутся ссылки /catalog?prod=<produceId> и названия. Совпадение выдачи нужно проверить глазами.

const client = require('./client');
const sales = require('./sales');
const flipStore = require('./store');
const { almatyDateIso } = require('../sales-core');
const periods = require('../analytics/periods');

const STOREFRONT = 'https://www.flip.kz';
const INDEX_TTL_MS = 6 * 3600_000;
const SALES_DAYS = 90;
const SALES_PAGES = 3;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MEM = globalThis.__GB_FLIP_MINE || (globalThis.__GB_FLIP_MINE = { index: null, at: 0 });

const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const upper = (s) => String(s == null ? '' : s).trim().toUpperCase();
const codesOf = (v) => (Array.isArray(v) ? v : String(v == null ? '' : v).split(/[,;]\s*/)).map(upper).filter(Boolean);

function productUrl(produceId) {
  return produceId ? `${STOREFRONT}/catalog?prod=${encodeURIComponent(produceId)}` : '';
}

// ---------- 1. мои товары на Flip ----------

function fromOrders(snapshot) {
  const out = [];
  for (const group of (snapshot && snapshot.groups) || []) {
    for (const item of group.items || []) {
      out.push({ from: 'заказы', produceId: String(item.produceId || ''), title: String(item.title || ''), article: upper(item.article), codes: codesOf(item.partnerCodes), barcode: '' });
    }
  }
  return out;
}

function fromSales(rows) {
  return rows.map((r) => ({ from: 'продажи', produceId: '', title: r.name, article: '', codes: codesOf(r.supplierCodes), barcode: digits(r.barcode) }));
}

async function buildIndex({ fetchImpl, pauseMs = 700 } = {}) {
  const items = [];
  const errors = [];
  try {
    items.push(...fromOrders(await flipStore.getValue('orders-current', null)));
  } catch (error) {
    errors.push(`заказы Flip: ${error.message}`);
  }
  if (client.configured()) {
    const to = almatyDateIso();
    const from = periods.addDays(to, -(SALES_DAYS - 1));
    try {
      for (let page = 1; page <= SALES_PAGES; page += 1) {
        const body = await client.serial('/statistics/sales', { dateFrom: from, dateTo: to, include: 'items', page, limit: 500 }, { fetchImpl, pauseMs });
        const part = sales.normalizeItems(body);
        items.push(...fromSales(part.rows));
        if (page >= part.pagination.pages) break;
      }
    } catch (error) {
      errors.push(`продажи Flip: ${error.message}`);
    }
  } else {
    errors.push('FLIP_API_KEY не настроен — свои товары на Flip не проверены');
  }
  return { builtAt: Date.now(), items, errors };
}

async function myIndex(options = {}) {
  if (!options.fresh && MEM.index && Date.now() - MEM.at < INDEX_TTL_MS) return MEM.index;
  const index = await buildIndex(options);
  MEM.index = index;
  MEM.at = Date.now();
  return index;
}

// { article, isbn, barcode } → совпадения в индексе.
function matchMine(index, { article = '', isbn = '', barcode = '' } = {}) {
  const art = upper(article);
  const codes = [...new Set([digits(isbn), digits(barcode)].filter((c) => c.length >= 8))];
  const seen = new Set();
  const out = [];
  for (const it of (index && index.items) || []) {
    let how = '';
    if (art && (it.article === art || it.codes.includes(art))) how = `артикул ${art}`;
    else if (codes.length && it.barcode && codes.includes(it.barcode)) how = `штрихкод ${it.barcode}`;
    else if (codes.length && it.codes.some((c) => codes.includes(digits(c)))) how = 'штрихкод в кодах поставщика';
    if (!how) continue;
    const key = `${it.produceId}|${it.title}|${how}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ how, from: it.from, produceId: it.produceId, title: it.title, url: productUrl(it.produceId) });
  }
  return out.slice(0, 10);
}

// ---------- 2. витрина flip.kz ----------

function decode(s) {
  return String(s || '').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
}

// HTML выдачи → [{ produceId, title, url, image }]. Разметка выдачи (декабрь 2026):
//   <a href="/catalog?prod=5539157" class="product"> … <img class="image" src="//s.f.kz/prod/…_550.jpg" alt="Название"/> …
function parseSearch(html) {
  const text = String(html || '');
  const re = /<a\s+href="\/catalog\?prod=(\d+)"[^>]*class="product"[^>]*>/g;
  const marks = [];
  let m;
  while ((m = re.exec(text))) marks.push({ id: m[1], at: m.index });
  const out = [];
  const seen = new Set();
  marks.forEach((mark, i) => {
    if (seen.has(mark.id)) return;
    seen.add(mark.id);
    const chunk = text.slice(mark.at, i + 1 < marks.length ? marks[i + 1].at : mark.at + 4000);
    const img = chunk.match(/<img[^>]+src="([^"]+)"[^>]*alt="([^"]*)"/i) || chunk.match(/<img[^>]+alt="([^"]*)"[^>]*src="([^"]+)"/i);
    let title = '';
    let image = '';
    if (img) {
      const srcFirst = /src=/.test(img[0].split('alt=')[0]);
      image = srcFirst ? img[1] : img[2];
      title = decode(srcFirst ? img[2] : img[1]);
    }
    out.push({ produceId: mark.id, title, url: productUrl(mark.id), image: image ? (image.startsWith('//') ? `https:${image}` : image) : '' });
  });
  return out;
}

async function searchStorefront(query, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  let r;
  try {
    r = await fetchImpl(`${STOREFRONT}/search?search=${encodeURIComponent(q)}`, {
      headers: { Accept: 'text/html', 'Accept-Language': 'ru-RU,ru;q=0.9', 'User-Agent': USER_AGENT },
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new Error(timeout ? `витрина flip.kz не ответила за ${Math.round(timeoutMs / 1000)} с` : `витрина flip.kz недоступна: ${error && error.message}`);
  }
  if (!r.ok) throw new Error(`витрина flip.kz ответила HTTP ${r.status}`);
  return parseSearch(await r.text()).slice(0, 5);
}

// ---------- проверка черновика ----------

async function check(draft, { fetchImpl, storefrontFetch, pauseMs } = {}) {
  const errors = [];
  let mine = [];
  try {
    const index = await myIndex({ fetchImpl, pauseMs });
    mine = matchMine(index, draft);
    errors.push(...index.errors);
  } catch (error) {
    errors.push(`мои товары на Flip: ${error.message}`);
  }
  const queries = [...new Set([digits(draft.isbn), digits(draft.barcode)].filter((c) => c.length >= 8))];
  const catalog = [];
  if (!queries.length) errors.push('нет штрихкода/ISBN — каталог Flip не проверялся');
  for (const q of queries) {
    try {
      for (const hit of await searchStorefront(q, { fetchImpl: storefrontFetch || fetch })) {
        if (!catalog.some((x) => x.produceId === hit.produceId)) catalog.push({ ...hit, query: q });
      }
    } catch (error) {
      errors.push(`каталог Flip по ${q}: ${error.message}`);
    }
  }
  return { checkedAt: Date.now(), mine, catalog, errors };
}

function reset() {
  MEM.index = null;
  MEM.at = 0;
}

module.exports = { check, matchMine, myIndex, parseSearch, productUrl, searchStorefront, __test: { buildIndex, fromOrders, fromSales, reset } };
