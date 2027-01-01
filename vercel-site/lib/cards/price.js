'use strict';

// «Прайс KASPI» (Google Sheet GRANTS BOOK) — the source of the XML at /api/kaspi.
// Columns: A Артикул, B Название, C Цена оптовая, D Налог, E Комиссия, F Упаковка, G Доставка, H Реклама, I Маржа,
// J–Q formulas (J…O price maths, P количество, Q = W), R Kaspi link, S Категория, T WB link, W Дней доставки.
// The Kaspi price (N) is derived from the wholesale price (C), so the base price is converted back into C.

const sheets = require('../google-sheets');

const SHEET = process.env.GOOGLE_SHEET_NAME || 'Прайс KASPI';
const XML_URL = process.env.KASPI_XML_URL || 'https://grants-book-kaspi.vercel.app/api/kaspi';
const DEFAULTS = { tax: 0.03, commission: 0.125, pack: 40, delivery: 10, ads: 0, margin: 0.2 };
const PREORDER_DAYS = 2;

function deliveryK(j) {
  return j <= 1000 ? 49 : j <= 3000 ? 149 : j <= 5000 ? 199 : j <= 10000 ? 799 : 1299;
}
function deliveryL(j, k) {
  if (j > 10000) return 1299;
  const s = j + k;
  return s <= 1000 ? 49 : s <= 3000 ? 149 : s <= 5000 ? 199 : s <= 10000 ? 799 : 1299;
}

// Same maths as the sheet formulas J…O.
function compute(wholesale, p = DEFAULTS) {
  const c = Number(wholesale) || 0;
  const j = (c + p.pack + p.delivery + p.ads) / (1 - (p.tax + p.commission + p.margin));
  const k = deliveryK(j);
  const l = deliveryL(j, k);
  const m = j + l;
  const n = Math.ceil(m / 10) * 10;
  const profit = m * (1 - p.tax - p.commission) - (c + p.pack + p.delivery + p.ads + l);
  return { j: Math.round(j), delivery: l, kaspiPrice: n, profit: Math.round(profit) };
}

// Wholesale price C that gives Kaspi price N ≈ target (never above it).
function wholesaleFor(target, p = DEFAULTS) {
  const t = Number(target) || 0;
  if (t <= 0) return 0;
  const keep = 1 - (p.tax + p.commission + p.margin);
  let best = 0;
  for (const l of [49, 149, 199, 799, 1299]) {
    const j = t - l;
    if (j <= 0) continue;
    const c = Math.floor(j * keep - (p.pack + p.delivery + p.ads));
    if (c > 0 && compute(c, p).kaspiPrice <= t && c > best) best = c;
  }
  while (best > 0 && compute(best + 1, p).kaspiPrice <= t) best += 1;
  return best;
}

function preview(card, wholesaleOverride) {
  const wholesale = wholesaleOverride ? Math.round(Number(wholesaleOverride)) : wholesaleFor(card.price);
  const calc = compute(wholesale);
  return {
    sheet: SHEET,
    columns: {
      A: card.sku,
      B: card.title,
      C: wholesale,
      D: DEFAULTS.tax,
      E: DEFAULTS.commission,
      F: DEFAULTS.pack,
      G: DEFAULTS.delivery,
      H: DEFAULTS.ads,
      I: DEFAULTS.margin,
      S: card.categoryTitle || '',
      T: card.sourceUrl || '',
      W: PREORDER_DAYS,
    },
    basePrice: Number(card.price) || 0,
    wholesale,
    kaspiPrice: calc.kaspiPrice,
    profit: calc.profit,
    deliveryDays: PREORDER_DAYS,
  };
}

// Column A of «Прайс KASPI». Article generation uses a 2-minute copy (a batch of 100 links must not read
// the big spreadsheet every time; cards made on the site come via `extra`). Writing a row always reads fresh.
const SKU_CACHE = globalThis.__GB_PRICE_SKUS || (globalThis.__GB_PRICE_SKUS = { at: 0, list: null, pending: null });
async function skuColumn({ cached = false } = {}) {
  if (cached && SKU_CACHE.list && Date.now() - SKU_CACHE.at < 120_000) return SKU_CACHE.list;
  if (!cached) {
    const rows = await sheets.getValues(SHEET, 'A:A');
    SKU_CACHE.list = rows.map((r) => String((r && r[0]) || '').trim()); SKU_CACHE.at = Date.now();
    return SKU_CACHE.list;
  }
  if (!SKU_CACHE.pending) {
    SKU_CACHE.pending = sheets.getValues(SHEET, 'A:A')
      .then((rows) => { SKU_CACHE.list = rows.map((r) => String((r && r[0]) || '').trim()); SKU_CACHE.at = Date.now(); return SKU_CACHE.list; })
      .finally(() => { SKU_CACHE.pending = null; });
  }
  return SKU_CACHE.pending;
}

async function nextSku(extra = []) {
  let max = 0;
  const all = [...(sheets.configured() ? await skuColumn() : []), ...extra];
  for (const s of all) {
    const m = String(s).trim().toUpperCase().match(/^KITAPENT(\d{5})$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  const taken = new Set(all.map((s) => String(s).trim().toUpperCase()));
  let n = max + 1;
  while (taken.has(`KITAPENT${String(n).padStart(5, '0')}`)) n += 1;
  return `KITAPENT${String(n).padStart(5, '0')}`;
}

// Articles of WB copies: WB00001… for goods, WBBOOK00001… for books. One shared counter for
// both prefixes, so the number never repeats; checked against «Прайс KASPI» (column A) and `extra`
// (every card / Flip draft of the site).
function wbSkuFrom(list, book) {
  const all = list.map((s) => String(s || '').trim().toUpperCase());
  const taken = new Set(all);
  const usedNumbers = new Set();
  let max = 0;
  for (const s of all) {
    const m = s.match(/^WB(?:BOOK)?(\d{5})$/); // only our 5-digit format: WB123456789 (nmId-based) is not a counter
    if (m) { const n = Number(m[1]); usedNumbers.add(n); max = Math.max(max, n); }
  }
  const prefix = book ? 'WBBOOK' : 'WB';
  const make = (x) => `${prefix}${String(x).padStart(5, '0')}`;
  let n = max + 1;
  while (usedNumbers.has(n) || taken.has(make(n))) n += 1;
  return make(n);
}

// «Прайс KASPI» column A for article generation, never longer than 5 s and never failing:
// on a slow / failed read the last known copy is used (or only the site's own articles).
async function wbSkuSources() {
  if (!sheets.configured()) return [];
  try {
    return await Promise.race([skuColumn({ cached: true }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))]);
  } catch (e) {
    console.warn('[cards] «Прайс KASPI» для артикула не прочитан:', e.message, SKU_CACHE.list ? '— взята прошлая копия' : '— только артикулы сайта');
    return SKU_CACHE.list || [];
  }
}

async function nextWbSku({ book = false, extra = [] } = {}) {
  return wbSkuFrom([...(await wbSkuSources()), ...extra], book);
}

// Several articles at once (repair of cards without an article): one read, numbers never repeat.
async function nextWbSkus(books, extra = []) {
  const taken = [...(await wbSkuSources()), ...extra];
  return books.map((book) => { const sku = wbSkuFrom(taken, book); taken.push(sku); return sku; });
}

async function skuExists(sku) {
  const col = await skuColumn();
  return col.some((s) => s.toUpperCase() === String(sku).trim().toUpperCase());
}

async function priceForSku(sku) {
  if (!sheets.configured() || !String(sku || '').trim()) return null;
  const rows = await sheets.getValues(SHEET, 'A:N');
  const wanted = String(sku).trim().toUpperCase();
  const row = rows.find((r) => String((r && r[0]) || '').trim().toUpperCase() === wanted);
  if (!row) return null;
  const value = Number(row[13]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

async function appendRow(card, wholesaleOverride) {
  if (!sheets.configured()) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON не настроен');
  const p = preview(card, wholesaleOverride);
  if (!p.wholesale) throw new Error('Не удалось рассчитать оптовую цену — проверьте базовую цену');
  const col = await skuColumn();
  if (col.some((s) => s.toUpperCase() === String(card.sku).toUpperCase())) {
    const err = new Error(`Артикул ${card.sku} уже есть в «${SHEET}»`);
    err.code = 'bad_request';
    throw err;
  }
  let last = col.length;
  while (last > 1 && !col[last - 1]) last -= 1;
  const row = last + 1;
  const c = p.columns;
  await sheets.putValues(SHEET, `A${row}:I${row}`, [[c.A, c.B, c.C, c.D, c.E, c.F, c.G, c.H, c.I]]);
  await sheets.putValues(SHEET, `S${row}:W${row}`, [[c.S, c.T, '', '', c.W]]);
  // Formulas J…Q are copied from the row above so they stay exactly as the sheet has them.
  const id = await sheets.sheetId(SHEET);
  await sheets.batchUpdate([{
    copyPaste: {
      source: { sheetId: id, startRowIndex: row - 2, endRowIndex: row - 1, startColumnIndex: 9, endColumnIndex: 17 },
      destination: { sheetId: id, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: 9, endColumnIndex: 17 },
      pasteType: 'PASTE_FORMULA',
    },
  }], 'Google Sheets copy formulas');
  return { row, ...p };
}

async function xmlHasSku(sku) {
  const r = await fetch(`${XML_URL}${XML_URL.includes('?') ? '&' : '?'}t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(30000) });
  const text = await r.text();
  const found = text.includes(`sku="${sku}"`);
  return { url: XML_URL, status: r.status, found };
}

module.exports = { appendRow, compute, nextSku, nextWbSku, nextWbSkus, wbSkuFrom, preview, priceForSku, skuExists, wholesaleFor, xmlHasSku, PREORDER_DAYS, __testNextWbSku: ({ book, extra = [], sheet = [] }) => wbSkuFrom([...sheet, ...extra], book) };
