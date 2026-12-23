'use strict';

// «Демпинг»: общий кэш компактного каталога «Прайс KASPI» (лист только читается).
//   память инстанса → Vercel Runtime Cache (один ключ для всех инстансов региона) → Google Sheets.
// Свежий 30 минут; старше — отдаётся сразу и обновляется в фоне (stale-while-revalidate).
// Cron демпинга каждые 15 минут перестраивает его, поэтому в Sheets почти никогда не ходит пользователь.
//
// Запись кэша: { builtAt, updatedAt, minProfit, sheet, missing, rows, internal }
//   rows     — то, что уходит в браузер: окно «Добавить товары» и вкладка «Все товары» (FIELDS);
//   internal — то, что нужно серверу: ссылка Kaspi и себестоимость (для рек. мин. цены и прибыли).

const zlib = require('node:zlib');
const sheets = require('../google-sheets');
const { resolveColumns } = require('../column-map');
const { almatyDateIso, detectSkuColumn } = require('../sales-core');
const engine = require('./engine');
const costs = require('./costs');

const PRICE_SHEET = process.env.GOOGLE_SHEET_NAME || 'Прайс KASPI';
const NAMESPACE = 'grants-book-demping-v1';
const KEY = 'catalog:v4'; // v4: упаковка из «Расходников»; v3: + категория, низкая цена Kaspi, место GRANTS BOOK, прибыль при базовой цене
const PACKAGING_WAIT_MS = 8_000;
const TTL_MS = 30 * 60_000;
const RC_TTL_S = 7 * 86_400; // a stale copy stays available for a week
const MEMORY_CHECK_MS = 60_000; // how often an instance looks for a newer copy built elsewhere
const LOCK_S = 120;
const PART_CHARS = 1_500_000; // keep every Runtime Cache entry well under its item size limit
// New fields go to the end: indexes of the old ones stay (setMinProfit rewrites index 4).
const FIELDS = Object.freeze(['sku', 'name', 'basePrice', 'kaspiCode', 'recommendedMin', 'quantity', 'deliveryDays', 'photo', 'reason', 'category', 'lowPrice', 'place', 'profit']);
const INTERNAL = Object.freeze(['kaspiUrl', 'cost', 'tax', 'commission', 'pack', 'delivery', 'ads']);

const STATE = globalThis.__GB_DEMPING_CATALOG || (globalThis.__GB_DEMPING_CATALOG = {
  entry: null,
  checkedAt: 0,
  building: null,
  functionsPromise: null,
  body: null,
  view: null,
  lastBuild: null,
});

function colLetter(index) {
  let n = index + 1;
  let s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function cleanSku(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f ​-‍⁠﻿]/g, '').trim();
}

// «Код товара Kaspi», а если пусто — число в конце ссылки (…-166628759/).
function kaspiCodeFrom(codeCell, url) {
  const direct = String(codeCell ?? '').trim().replace(/\.0+$/, '');
  if (/^\d{3,15}$/.test(direct)) return direct;
  const path = String(url || '').trim().split(/[?#]/)[0];
  const match = path.match(/(\d{3,15})\/?$/);
  return match ? match[1] : '';
}

function httpUrl(value) {
  const text = String(value ?? '').trim();
  return /^https?:\/\//i.test(text) ? text : '';
}

// «Место GRANTS BOOK по цене»: 2, «2», «2 из 5» → 2; пусто, «—», «нет» → null.
function placeFrom(value) {
  if (typeof value === 'number') return Number.isInteger(value) && value > 0 ? value : null;
  const match = String(value ?? '').trim().match(/^(\d{1,4})(?!\d)/);
  const n = match ? Number(match[1]) : 0;
  return n > 0 ? n : null;
}

function profitAtBase(basePrice, c) {
  const value = basePrice ? costs.profitAt(basePrice, c) : null;
  return value == null || !Number.isFinite(value) ? null : Math.round(value);
}

// One «Прайс KASPI» row (fields already picked by header) → product.
function productFrom(raw, row) {
  const sku = cleanSku(raw.sku);
  const basePrice = engine.toPrice(raw.basePrice);
  const kaspiUrl = httpUrl(raw.kaspiUrl);
  const kaspiCode = kaspiCodeFrom(raw.kaspiCode, kaspiUrl);
  const product = {
    row,
    sku,
    name: engine.cleanText(raw.name),
    basePrice,
    quantity: costs.num(raw.quantity),
    deliveryDays: costs.num(raw.deliveryDays),
    kaspiUrl,
    kaspiCode,
    photo: httpUrl(raw.photo),
    category: engine.cleanText(raw.category),
    lowPrice: engine.toPrice(raw.lowPrice),
    place: placeFrom(raw.place),
    costs: costs.costsOf(raw),
  };
  product.reason = !kaspiCode ? engine.STATUS.noCode : !basePrice ? engine.STATUS.noBase : '';
  return product;
}

function catalogFromColumns(headers, columns, fields, cols) {
  const height = Math.max(0, ...columns.map((c) => c.length));
  const products = [];
  const bySku = new Map();
  for (let i = 0; i < height; i += 1) {
    const raw = {};
    fields.forEach((field, j) => { const r = columns[j] && columns[j][i]; raw[field] = r && r.length ? r[0] : ''; });
    const product = productFrom(raw, i + 2);
    if (!product.sku || bySku.has(product.sku)) continue;
    bySku.set(product.sku, product);
    products.push(product);
  }
  return { products, bySku, missing: Object.keys(cols).filter((f) => cols[f] < 0) };
}

// ---------- Runtime Cache ----------

async function vercelFunctions() {
  if (!STATE.functionsPromise) STATE.functionsPromise = import('@vercel/functions').catch(() => null);
  return STATE.functionsPromise;
}

async function runtimeCache() {
  const fns = await vercelFunctions();
  if (!fns || typeof fns.getCache !== 'function') return null;
  try { return fns.getCache({ namespace: NAMESPACE }); } catch { return null; }
}

function background(promise) {
  const guarded = Promise.resolve(promise).catch((error) => console.warn('[DEMPING] catalog refresh failed', error && error.message));
  vercelFunctions().then((fns) => { if (fns && typeof fns.waitUntil === 'function') fns.waitUntil(guarded); }).catch(() => {});
  return guarded;
}

function pack(entry) {
  return zlib.gzipSync(Buffer.from(JSON.stringify(entry)), { level: 6 }).toString('base64');
}

function unpack(text) {
  return JSON.parse(zlib.gunzipSync(Buffer.from(text, 'base64')).toString('utf8'));
}

// The head is tiny ({ builtAt, updatedAt, parts }); the data lives in KEY#0…KEY#n. A copy that is
// not newer than `knownUpdatedAt` is not downloaded at all, so the periodic re-check is cheap.
async function rcRead(knownUpdatedAt = 0) {
  const cache = await runtimeCache();
  if (!cache) return null;
  try {
    const head = await cache.get(KEY);
    if (!head || !head.parts || !head.updatedAt || head.updatedAt <= knownUpdatedAt) return null;
    let text = '';
    for (let i = 0; i < head.parts; i += 1) {
      const part = await cache.get(`${KEY}#${i}`);
      if (!part || part.updatedAt !== head.updatedAt) return null; // a newer copy is being written
      text += part.data;
    }
    return unpack(text);
  } catch (error) {
    console.warn('[DEMPING] catalog cache read failed', error && error.message);
    return null;
  }
}

async function rcWrite(entry) {
  const cache = await runtimeCache();
  if (!cache) return false;
  try {
    const text = pack(entry);
    const parts = [];
    for (let i = 0; i < text.length; i += PART_CHARS) parts.push(text.slice(i, i + PART_CHARS));
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      await cache.set(`${KEY}#${i}`, { updatedAt: entry.updatedAt, data: parts[i] }, { ttl: RC_TTL_S, tags: ['grants-book-demping'] });
    }
    // The head goes last: readers see either the old copy or the complete new one.
    await cache.set(KEY, { builtAt: entry.builtAt, updatedAt: entry.updatedAt, minProfit: entry.minProfit, parts: parts.length, chars: text.length }, { ttl: RC_TTL_S, tags: ['grants-book-demping'] });
    return true;
  } catch (error) {
    console.warn('[DEMPING] catalog cache write failed', error && error.message);
    return false;
  }
}

async function lock() {
  const cache = await runtimeCache();
  if (!cache) return true;
  try {
    const current = await cache.get('catalog:lock');
    if (current && Number(current.until) > Date.now()) return false;
    await cache.set('catalog:lock', { until: Date.now() + LOCK_S * 1000 }, { ttl: LOCK_S });
    return true;
  } catch { return true; }
}

async function unlock() {
  const cache = await runtimeCache();
  if (!cache) return;
  try { await cache.set('catalog:lock', { until: 0 }, { ttl: 1 }); } catch { /* expires anyway */ }
}

// ---------- build ----------

function recommended(internal, minProfit) {
  return costs.recommendedMin({ cost: internal[1], tax: internal[2], commission: internal[3], pack: internal[4], delivery: internal[5], ads: internal[6] }, minProfit);
}

function toEntry(products, { sheet, missing, minProfit, builtAt = Date.now() }) {
  const rows = [];
  const internal = [];
  for (const p of products) {
    const c = p.costs;
    const extra = [p.kaspiUrl, c.cost, c.tax, c.commission, c.pack, c.delivery, c.ads];
    rows.push([p.sku, p.name, p.basePrice, p.kaspiCode, recommended(extra, minProfit), p.quantity, p.deliveryDays, p.photo, p.reason,
      p.category || '', p.lowPrice || null, p.place || null, profitAtBase(p.basePrice, c)]);
    internal.push(extra);
  }
  return { v: 3, builtAt, updatedAt: builtAt, minProfit, sheet, missing, rows, internal };
}

async function currentMinProfit() {
  try {
    const store = require('./store'); // lazy: store → offers, no cycle back here
    return (await store.getSettings()).minProfit || 0;
  } catch { return 0; }
}

// Упаковка — как в «Продажах»: «Расходники» (заказ из 1 шт), а если они не заполнены — колонка прайса.
async function applyPackaging(products) {
  let timer;
  const ctx = await Promise.race([
    require('../profit/ledger').packagingContext(),
    new Promise((resolve) => { timer = setTimeout(() => resolve(null), PACKAGING_WAIT_MS); }),
  ]).finally(() => clearTimeout(timer));
  if (!ctx) return;
  const { orderPackaging } = require('../profit/core');
  const today = almatyDateIso();
  for (const p of products) [p.costs.pack] = orderPackaging(ctx, [{ sku: p.sku, qty: 1 }], today, [p.costs.pack]);
}

async function buildFromSheets() {
  if (!sheets.configured()) throw Object.assign(new Error('GOOGLE_SERVICE_ACCOUNT_JSON не настроен'), { status: 503 });
  const started = Date.now();
  const [headerRows, minProfit] = await Promise.all([sheets.getValues(PRICE_SHEET, '1:1'), currentMinProfit()]);
  const headers = (headerRows[0] || []).map((value) => String(value ?? ''));
  const cols = resolveColumns(headers, 'kaspiPrice');
  const notes = [];
  if (cols.sku < 0) {
    // Header is missing or damaged (e.g. a stray «ч» in A1): find the column by its content, like
    // lib/sales-core.js does. Columns already recognised (код Kaspi, цены…) are not candidates.
    const sample = await sheets.getValues(PRICE_SHEET, '2:201');
    const index = detectSkuColumn(headers, sample, Object.values(cols).filter((i) => i >= 0));
    if (index < 0) throw Object.assign(new Error(`В листе «${PRICE_SHEET}» не найден заголовок «Артикул» и нет столбца, похожего на артикулы`), { status: 500 });
    cols.sku = index;
    notes.push(`В «${PRICE_SHEET}» нет заголовка «Артикул» — столбец артикула определён по содержимому: ${colLetter(index)} («${headers[index] || 'пусто'}»)`);
  }
  const fields = Object.keys(cols).filter((field) => cols[field] >= 0);
  // Only the needed columns: much smaller than the whole sheet.
  const ranges = fields.map((field) => { const l = colLetter(cols[field]); return `${l}2:${l}`; });
  const columns = await sheets.batchGetValues(PRICE_SHEET, ranges);
  const parsed = catalogFromColumns(headers, columns, fields, cols);
  await applyPackaging(parsed.products);
  const entry = toEntry(parsed.products, { sheet: PRICE_SHEET, missing: parsed.missing.filter((f) => f !== 'sku'), minProfit });
  entry.notes = notes;
  if (notes.length) console.warn(`[DEMPING] ${notes[0]}`);
  STATE.lastBuild = { at: entry.builtAt, ms: Date.now() - started, rows: entry.rows.length };
  return entry;
}

function remember(entry) {
  STATE.entry = entry;
  STATE.checkedAt = Date.now();
  return entry;
}

// Builds from Sheets and publishes to Runtime Cache. One build per instance at a time.
async function refresh() {
  if (!STATE.building) {
    STATE.building = (async () => {
      const entry = await buildFromSheets();
      remember(entry);
      await rcWrite(entry);
      console.log(`[DEMPING] catalog built rows=${entry.rows.length} ms=${STATE.lastBuild.ms}`);
      return entry;
    })().finally(() => { STATE.building = null; });
  }
  return STATE.building;
}

function revalidate() {
  return background((async () => {
    if (STATE.building || !(await lock())) return; // another instance is already rebuilding
    try { await refresh(); } finally { await unlock(); }
  })());
}

// → { entry, source: 'memory'|'runtime'|'sheets', stale, ageMs }
async function get({ force = false } = {}) {
  if (force) return { entry: await refresh(), source: 'sheets', stale: false, ageMs: 0 };
  let source = 'memory';
  if (!STATE.entry || Date.now() - STATE.checkedAt >= MEMORY_CHECK_MS) {
    const shared = await rcRead(STATE.entry ? STATE.entry.updatedAt : 0);
    if (shared) { STATE.entry = shared; STATE.body = null; source = 'runtime'; }
    STATE.checkedAt = Date.now();
  }
  if (!STATE.entry) return { entry: await refresh(), source: 'sheets', stale: false, ageMs: 0 };
  const ageMs = Date.now() - STATE.entry.builtAt;
  const stale = ageMs > TTL_MS;
  if (stale) revalidate();
  return { entry: STATE.entry, source, stale, ageMs };
}

// «Мин. прибыль» changed: recompute the recommended minimums from the cached costs (no Sheets).
async function setMinProfit(minProfit) {
  const { entry } = await get();
  const value = Number(minProfit) || 0;
  if (entry.minProfit === value) return entry;
  const next = {
    ...entry,
    minProfit: value,
    updatedAt: Math.max(Date.now(), entry.updatedAt + 1),
    rows: entry.rows.map((row, i) => { const r = row.slice(); r[4] = recommended(entry.internal[i], value); return r; }),
  };
  remember(next);
  await rcWrite(next);
  return next;
}

// Products with costs for the server (state, add, check). Memoised per cache version.
function view(entry) {
  if (STATE.view && STATE.view.updatedAt === entry.updatedAt) return STATE.view.catalog;
  const products = [];
  const bySku = new Map();
  entry.rows.forEach((row, i) => {
    const x = entry.internal[i];
    const product = {
      sku: row[0], name: row[1], basePrice: row[2], kaspiCode: row[3], quantity: row[5], deliveryDays: row[6], photo: row[7], reason: row[8],
      category: row[9] || '', lowPrice: row[10] || null, place: row[11] || null,
      kaspiUrl: x[0], costs: { cost: x[1], tax: x[2], commission: x[3], pack: x[4], delivery: x[5], ads: x[6] },
    };
    products.push(product);
    bySku.set(product.sku, product);
  });
  const catalog = { at: entry.builtAt, sheet: entry.sheet, missing: entry.missing || [], notes: entry.notes || [], minProfit: entry.minProfit, products, bySku };
  STATE.view = { updatedAt: entry.updatedAt, catalog };
  return catalog;
}

// op=catalog body: compact JSON and its gzip, built once per cache version.
function body(entry) {
  if (STATE.body && STATE.body.updatedAt === entry.updatedAt) return STATE.body;
  const json = Buffer.from(JSON.stringify({
    ok: true,
    builtAt: entry.builtAt,
    updatedAt: entry.updatedAt,
    sheet: entry.sheet,
    minProfit: entry.minProfit,
    missing: entry.missing || [],
    notes: entry.notes || [],
    total: entry.rows.length,
    fields: FIELDS,
    rows: entry.rows,
  }));
  STATE.body = { updatedAt: entry.updatedAt, json, gzip: zlib.gzipSync(json, { level: 6 }) };
  return STATE.body;
}

function status() {
  return {
    builtAt: STATE.entry ? STATE.entry.builtAt : 0,
    rows: STATE.entry ? STATE.entry.rows.length : 0,
    lastBuild: STATE.lastBuild,
  };
}

function reset() {
  STATE.entry = null;
  STATE.checkedAt = 0;
  STATE.building = null;
  STATE.body = null;
  STATE.view = null;
}

module.exports = {
  FIELDS,
  INTERNAL,
  PRICE_SHEET,
  TTL_MS,
  body,
  catalogFromColumns,
  get,
  kaspiCodeFrom,
  placeFrom,
  productFrom,
  refresh,
  setMinProfit,
  status,
  view,
  __test: { STATE, pack, reset, toEntry, unpack, KEY },
};
