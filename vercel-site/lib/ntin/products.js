'use strict';

// «🏷 NTIN»: откуда берутся товары и данные о них.
//
// Список товаров:
//   1) кабинет продавца Kaspi через kaspi-cabinet-worker (GET /products-barcodes): [{ sku, name, barcode|null, kaspiUrl, imageUrl }].
//      Снимок хранится в GB_Ntin (ключ cabinet) и обновляется cron'ом раз в 12 часов или кнопкой на сайте.
//   2) «Прайс KASPI» из общего кэша каталога «Демпинга» (lib/demping/catalog.js) — из него же строится XML-прайс
//      (sku, название, ссылка Kaspi, код товара, фото). Без кабинета товар считается «без штрихкода», пока Kaspi
//      не ответил OK / ALREADY_ADDED по этому артикулу.
//
// Данные о товаре (ISBN, автор, издательство, язык, страна, фото):
//   карточка Kaspi (lib/cards/kaspi-card.js — тот же разбор, что у «Kaspi → WB / Flip») →
//   иначе WB по ссылке из колонки «ВБ ссылка» листа «Прайс KASPI» (lib/cards/wb.js) → иначе только название.

const sheets = require('../google-sheets');
const { resolveColumns } = require('../column-map');
const isbnLib = require('../cards/isbn');
const { kaspiWorkerSecret } = require('../kaspi-worker-secret');
const codes = require('./codes');

const PRICE_SHEET = process.env.GOOGLE_SHEET_NAME || 'Прайс KASPI';
const WB_LINKS_TTL_MS = 30 * 60_000;
const CABINET_TIMEOUT_MS = 170_000;

const STATE = globalThis.__GB_NTIN_PRODUCTS || (globalThis.__GB_NTIN_PRODUCTS = { wb: null, wbAt: 0, generated: null, generatedAt: 0 });

function catalogModule() { return require('../demping/catalog'); }
function kaspiCard() { return require('../cards/kaspi-card'); }
function wbModule() { return require('../cards/wb'); }

// «Прайс KASPI» → [{ sku, name, kaspiUrl, kaspiCode, photo }]
async function fromCatalog() {
  const catalog = catalogModule();
  const { entry } = await catalog.get();
  return catalog.view(entry).products.map((p) => ({ sku: p.sku, name: p.name, kaspiUrl: p.kaspiUrl || '', kaspiCode: p.kaspiCode || '', photo: p.photo || '', category: p.category || '' }));
}

function workerConfig(env = process.env) {
  const url = String(env.KASPI_WORKER_URL || '').trim().replace(/\/+$/, '');
  const secret = kaspiWorkerSecret(env);
  return url && secret && /^https?:\/\//i.test(url) ? { url, secret } : null;
}

// Воркер: список товаров кабинета со штрихкодами. → { ok, field, items } | { ok:false, error, sample? }
async function fromCabinet({ fetchImpl = fetch, timeoutMs = CABINET_TIMEOUT_MS } = {}) {
  const cfg = workerConfig();
  if (!cfg) return { ok: false, error: 'Воркер кабинета не подключён (нет KASPI_WORKER_URL)' };
  let r;
  try {
    r = await fetchImpl(`${cfg.url}/products-barcodes`, { headers: { Authorization: `Bearer ${cfg.secret}` }, cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return { ok: false, error: timeout ? `воркер не ответил за ${Math.round(timeoutMs / 1000)} с` : 'воркер недоступен' };
  }
  const j = await r.json().catch(() => null);
  if (r.status === 404 && (!j || j.error === 'Not found')) return { ok: false, error: 'старая версия воркера без /products-barcodes — обновите воркер на Railway (Redeploy)' };
  if (!r.ok || !j || j.ok === false) return { ok: false, error: String((j && j.error) || `HTTP ${r.status}`).slice(0, 1000), sample: j && j.sample };
  const fileError = String((j && j.fileError) || '').slice(0, 900);
  if (!j.field) return { ok: false, error: fileError ? `Файл штрихкодов из кабинета не получен: ${fileError}` : 'В ответах кабинета Kaspi не найдено поле штрихкода — используется «Прайс KASPI»', sample: j.sample, total: Array.isArray(j.items) ? j.items.length : 0 };
  const items = (Array.isArray(j.items) ? j.items : [])
    .map((x) => ({ sku: String(x.sku || '').trim(), name: String(x.name || ''), barcode: x.barcode ? String(x.barcode) : null, kaspiUrl: String(x.kaspiUrl || ''), imageUrl: String(x.imageUrl || '') }))
    .filter((x) => x.sku);
  // Файл «артикулы моих товаров» (#/barcodes/upload) — полный список магазина.
  const complete = String(j.source || '').includes('barcodes/upload');
  return { ok: true, field: String(j.field), items, pages: j.pages || 0, complete, fileError: complete ? '' : fileError };
}

// Запись штрихкодов в Kaspi через кабинет (воркер: «Штрихкоды» → Excel → «Загрузить»).
// items: [{ sku, barcode }] → { uploaded, accepted, status, result, responses, message }.
async function uploadViaWorker(items, { fetchImpl = fetch, timeoutMs = 170_000 } = {}) {
  const cfg = workerConfig();
  if (!cfg) throw Object.assign(new Error('Воркер кабинета не подключён (нет KASPI_WORKER_URL)'), { code: 'not_configured' });
  let r;
  try {
    r = await fetchImpl(`${cfg.url}/barcodes-upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new Error(timeout ? `воркер не ответил за ${Math.round(timeoutMs / 1000)} с` : 'воркер недоступен');
  }
  const j = await r.json().catch(() => null);
  if (r.status === 404 || (r.status === 401 && !j)) throw Object.assign(new Error('старая версия воркера без /barcodes-upload'), { code: 'old_worker' });
  if (!r.ok || !j || j.ok === false) throw new Error(String((j && j.error) || `HTTP ${r.status}`).slice(0, 500));
  return j;
}

// Каталог ∪ кабинет → [{ sku, name, kaspiUrl, kaspiCode, photo, barcode }].
// complete — список кабинета полный (файл штрихкодов): товары только из «Прайс KASPI» не берутся,
// из каталога — лишь название, ссылка и фото.
function merge(catalogList, cabinetItems, { complete = false } = {}) {
  const bySku = new Map();
  if (complete && cabinetItems && cabinetItems.length) {
    const catalog = new Map((catalogList || []).map((p) => [p.sku, p]));
    return cabinetItems.map((c) => {
      const p = catalog.get(c.sku);
      if (p) return { ...p, barcode: c.barcode || null, kaspiUrl: p.kaspiUrl || c.kaspiUrl, photo: p.photo || c.imageUrl, name: p.name || c.name };
      return { sku: c.sku, name: c.name, kaspiUrl: c.kaspiUrl, kaspiCode: kaspiCard().parseCode(c.kaspiUrl), photo: c.imageUrl, category: '', barcode: c.barcode || null };
    });
  }
  for (const p of catalogList || []) bySku.set(p.sku, { ...p, barcode: null });
  for (const c of cabinetItems || []) {
    const was = bySku.get(c.sku);
    if (was) bySku.set(c.sku, { ...was, barcode: c.barcode || null, kaspiUrl: was.kaspiUrl || c.kaspiUrl, photo: was.photo || c.imageUrl, name: was.name || c.name });
    else bySku.set(c.sku, { sku: c.sku, name: c.name, kaspiUrl: c.kaspiUrl, kaspiCode: kaspiCard().parseCode(c.kaspiUrl), photo: c.imageUrl, category: '', barcode: c.barcode || null });
  }
  return [...bySku.values()];
}

// ---------- ссылки WB из «Прайс KASPI» ----------

// Общая таблица бывает перегружена: ссылки WB — только запасной источник данных, поэтому ждём их не дольше
// WB_WAIT_MS, а после неудачи 10 минут не спрашиваем (чтобы поиск не стоял по 40 с на каждом товаре).
const WB_WAIT_MS = 6_000;
const WB_RETRY_MS = 10 * 60_000;

async function wbLinks() {
  if (STATE.wb && Date.now() - STATE.wbAt < WB_LINKS_TTL_MS) return STATE.wb;
  if (STATE.wbFailAt && Date.now() - STATE.wbFailAt < WB_RETRY_MS) return STATE.wb || new Map();
  if (!sheets.configured()) return new Map();
  let timer;
  try {
    return await Promise.race([readWbLinks(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`ссылки WB: таблица не ответила за ${WB_WAIT_MS} мс`)), WB_WAIT_MS); })]);
  } catch (error) {
    STATE.wbFailAt = Date.now();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function readWbLinks() {
  const map = new Map();
  const headerRows = await sheets.getValues(PRICE_SHEET, '1:1', { timeoutMs: WB_WAIT_MS, attempts: 1 });
  const headers = (headerRows[0] || []).map((v) => String(v ?? ''));
  const cols = resolveColumns(headers, 'catalog');
  if (cols.sku < 0 || cols.wbUrl < 0) { STATE.wb = map; STATE.wbAt = Date.now(); return map; }
  const letter = (i) => { let n = i + 1; let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
  const [skuCol, wbCol] = await sheets.batchGetValues(PRICE_SHEET, [`${letter(cols.sku)}2:${letter(cols.sku)}`, `${letter(cols.wbUrl)}2:${letter(cols.wbUrl)}`], { timeoutMs: WB_WAIT_MS, attempts: 1 });
  const n = Math.max(skuCol ? skuCol.length : 0, wbCol ? wbCol.length : 0);
  for (let i = 0; i < n; i += 1) {
    const sku = String((skuCol[i] && skuCol[i][0]) || '').replace(/\s+/g, '').trim();
    const url = String((wbCol && wbCol[i] && wbCol[i][0]) || '').trim();
    if (sku && /wildberries|wb\.ru/i.test(url)) map.set(sku, url);
  }
  STATE.wb = map;
  STATE.wbAt = Date.now();
  STATE.wbFailAt = 0;
  return map;
}

// ISBN, которые раздел «Копирование карточек» сгенерировал сам (978-601-…): их нельзя отправлять в НКТ.
// null — список прочитать не удалось (тогда codes.realIsbn отбрасывает 978-601 с нашей карточки Kaspi).
async function generatedIsbns() {
  if (STATE.generated && Date.now() - STATE.generatedAt < WB_LINKS_TTL_MS) return STATE.generated;
  try {
    // Карточки живут в Vercel Blob (cards/blob-store; без Blob он сам читает лист GB_Cards).
    const cardsStore = require('../cards/blob-store');
    const cards = await cardsStore.getValue('cards', []);
    const set = new Set();
    for (const c of Array.isArray(cards) ? cards : []) {
      if (c && c.isbnSource === 'generated' && c.isbn) { const d = codes.toEan13(c.isbn); if (d) set.add(d); }
    }
    STATE.generated = set;
    STATE.generatedAt = Date.now();
    return set;
  } catch {
    return null;
  }
}

// ---------- данные карточки ----------

const pick = (fields, specs, re) => {
  const s = (specs || []).find((x) => re.test(x.name) || re.test(String(x.code || '').split('*').pop()));
  return s ? s.value : '';
};

function looksLikeBook({ name, category, isbn, categoryPath }) {
  if (isbn) return true;
  return /книг|кітап|book|роман|повест|рассказ|сказк|учебник|энциклопед|комикс|манга|словар|пособи|раскраск/i.test([name, category, ...(categoryPath || [])].join(' '));
}

function fromKaspiCard(card, { generated } = {}) {
  const specs = card.specs || [];
  const f = card.fields || {};
  const isbnRaw = f.isbn || f.barcode || '';
  const isbn = codes.realIsbn(isbnRaw, { generated, source: 'kaspi' });
  return {
    title: card.title || '',
    author: f.author || '',
    publisher: f.publisher || card.brand || '',
    brand: card.brand || '',
    language: f.language || '',
    country: pick(f, specs, /страна|country/i),
    isbn,
    isbnRaw: codes.toEan13(isbnRaw),
    isbnSource: isbn ? 'kaspi' : '',
    images: (card.images || []).slice(0, 3),
    categoryTitle: (card.category && card.category.title) || '',
    categoryPath: (card.category && card.category.path) || [],
  };
}

function fromWbCard(card, { generated } = {}) {
  const opts = card.options || [];
  const opt = (re) => { const o = opts.find((x) => re.test(String(x.name || ''))); return o ? String(o.value || '').trim() : ''; };
  const isbnRaw = isbnLib.fromOptions(opts);
  const isbn = codes.realIsbn(isbnRaw, { generated, source: 'wb' });
  return {
    title: card.title || '',
    author: isbnLib.authorFrom(opts),
    publisher: opt(/издательств/i) || card.brand || '',
    brand: card.brand || '',
    language: opt(/^язык/i),
    country: opt(/страна производ|^страна/i),
    isbn,
    isbnRaw,
    isbnSource: isbn ? 'wb' : '',
    images: (card.images || []).slice(0, 1),
    categoryTitle: card.subject || '',
    categoryPath: [card.subjectRoot, card.subject].filter(Boolean),
  };
}

// Товар → недостающие данные. Ничего не бросает: ошибки — в enrichError.
async function enrich(product, { generated, budgetMs = 30_000 } = {}) {
  const started = Date.now();
  const left = () => budgetMs - (Date.now() - started);
  const out = { enrichedAt: Date.now(), enrichVia: 'name', enrichError: '' };
  const errors = [];
  const code = product.kaspiCode || (product.kaspiUrl ? kaspiCard().parseCode(product.kaspiUrl) : '');
  if (code && left() > 8_000) {
    try {
      const card = await kaspiCard().fetchProduct(code, { budgetMs: Math.min(30_000, left() - 2_000) });
      Object.assign(out, fromKaspiCard(card, { generated }), { enrichVia: 'kaspi' });
    } catch (error) {
      errors.push(`Kaspi: ${String(error && error.message || error).slice(0, 160)}`);
    }
  }
  if (!out.isbn && left() > 6_000) {
    try {
      const url = (await wbLinks()).get(product.sku);
      if (url) {
        const card = await wbModule().parse(url);
        const wb = fromWbCard(card, { generated });
        for (const [k, v] of Object.entries(wb)) if (v && (!out[k] || (Array.isArray(out[k]) && !out[k].length))) out[k] = v;
        if (out.enrichVia === 'name') out.enrichVia = 'wb';
        else out.enrichVia += '+wb';
      }
    } catch (error) {
      errors.push(`WB: ${String(error && error.message || error).slice(0, 160)}`);
    }
  }
  out.isBook = looksLikeBook({ name: product.name, category: product.category || out.categoryTitle, isbn: out.isbn || out.isbnRaw, categoryPath: out.categoryPath });
  if (!out.images || !out.images.length) out.images = product.photo ? [product.photo] : [];
  out.enrichError = errors.join('; ');
  return out;
}

// Главное фото для НКТ → JPEG ≤ 5 МБ (WB отдаёт webp, НКТ его может не принять).
async function photoBytes(url) {
  if (!url) return null;
  let buf = null;
  const kc = kaspiCard();
  if (kc.isKaspiImage(url)) {
    const got = await kc.fetchImages([url]);
    const v = [...got.values()][0];
    if (v instanceof Error) throw v;
    buf = v;
  } else if (wbModule().isWbImage(url)) {
    buf = await wbModule().image(url);
  } else {
    const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`фото HTTP ${r.status}`);
    buf = Buffer.from(await r.arrayBuffer());
  }
  if (!buf || !buf.length) return null;
  const sharp = require('sharp');
  const jpeg = await sharp(Buffer.from(buf)).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 88 }).toBuffer();
  if (jpeg.length > 5 * 1024 * 1024) throw new Error('фото больше 5 МБ');
  return jpeg;
}

module.exports = { enrich, fromCabinet, fromCatalog, fromKaspiCard, fromWbCard, generatedIsbns, looksLikeBook, merge, photoBytes, uploadViaWorker, wbLinks, workerConfig };
