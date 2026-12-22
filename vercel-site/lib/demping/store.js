'use strict';

// Хранилище раздела «Демпинг».
//   Лист «ДЕМПИНГ» (видимый) — строка = товар. Колонки ищутся по заголовкам
//   (lib/column-map.js, группа demping), поэтому их можно переставлять:
//   Артикул | Включён | Мин. цена | Макс. цена | Шаг | Снижение | Поднятие |
//   Цена демпинга | Моё место | Всего продавцов | Цена 1 места | Кто на 1 месте |
//   Проверено | Статус | Код товара Kaspi
//   Настройки товара (Включён…Поднятие) — источник правды лист: их можно менять и прямо в таблице.
//   Результаты проверок (Цена демпинга…Статус) — копия; источник правды для бота и фида — GB_Demping.
// GB_Demping (lib/sheet-kv.js, скрытый лист): общие настройки, результаты по товарам,
// история изменений цены (последние 3000), курсор cron и готовый ответ для op=feed.

const sheets = require('../google-sheets');
const { createSheetStore } = require('../sheet-kv');
const { createBlobKv } = require('../blob-kv');
const { resolveColumns } = require('../column-map');
const { DEFAULT_CITY } = require('./offers');

const TAB = 'ДЕМПИНГ';
const FIELDS = ['sku', 'enabled', 'min', 'max', 'step', 'lower', 'raise', 'price', 'place', 'total', 'leaderPrice', 'leaderName', 'checkedAt', 'status', 'kaspiCode'];
const HEADER = ['Артикул', 'Включён', 'Мин. цена', 'Макс. цена', 'Шаг', 'Снижение', 'Поднятие', 'Цена демпинга', 'Моё место', 'Всего продавцов', 'Цена 1 места', 'Кто на 1 месте', 'Проверено', 'Статус', 'Код товара Kaspi'];
const SETTING_FIELDS = ['enabled', 'min', 'max', 'step', 'lower', 'raise'];
const RESULT_FIELDS = ['price', 'place', 'total', 'leaderPrice', 'leaderName', 'checkedAt', 'status'];
const BOOL_FIELDS = new Set(['enabled', 'lower', 'raise']);
const MAX_HISTORY = 3000;
const OWN_MERCHANT_ID = '30418106'; // GRANTS BOOK (merchantid в XML-прайсе)

const DEFAULT_SETTINGS = Object.freeze({
  botEnabled: false,
  mode: 'test',
  cityId: DEFAULT_CITY,
  merchantId: OWN_MERCHANT_ID,
  minProfit: 0,
});

const sheetKv = createSheetStore({
  tab: 'GB_Demping',
  namespace: 'grants-book-demping-v1',
  globalKey: '__GB_DEMPING_KV',
  tag: 'grants-book-demping',
  label: 'Демпинг',
});

// Основное хранилище — Vercel Blob (lib/blob-kv.js), если задан BLOB_READ_WRITE_TOKEN: скрытый лист
// GB_Demping в общей Google Таблице упирался в квоту чтений — чтение «results» шло по минуте, cron
// не успевал за 300 с. Первое чтение ключа переносит его из листа; дальше лист не читается и не пишется.
// Без токена — как раньше (память → Runtime Cache → лист). Блокировки — в Runtime Cache (как раньше).
// feed отвечает прокси прайса: держим его в памяти 20 с, чтобы не делать list() на каждый запрос.
const blobKv = globalThis.__GB_DEMPING_BLOB_KV || (globalThis.__GB_DEMPING_BLOB_KV = createBlobKv({
  ns: 'demping',
  salt: 'gb-demping',
  label: 'Демпинг',
  memMs: (key) => (key === 'feed' ? 20_000 : 3000),
  migrate: migrateFromSheet,
}));

const onBlob = () => blobKv.configured();

// Перенос ключа из GB_Demping. Таблица бывает перегружена так, что не отвечает и за минуту, поэтому
// сначала — последнее значение из памяти / Runtime Cache (раздел дублировал туда каждую запись и каждое
// чтение листа, без похода в таблицу). Нет там — лист, но не дольше MIGRATE_SHEET_MS.
// Ни там, ни там не получилось — ошибка (пусто поверх данных не пишется; следующий запуск повторит).
const MIGRATE_SHEET_MS = 25_000;
async function migrateFromSheet(key) {
  const local = await sheetKv.get(key, { local: true }).catch(() => null);
  if (local) return local;
  let timer;
  return Promise.race([
    sheetKv.get(key, { fresh: true }),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Google Таблица не ответила за ${MIGRATE_SHEET_MS / 1000} с`)), MIGRATE_SHEET_MS); }),
  ]).finally(() => clearTimeout(timer));
}

const kv = {
  durable: () => onBlob() || sheetKv.durable(),
  get: (key, options) => (onBlob() ? blobKv.get(key, options) : sheetKv.get(key, options)),
  getValue: (key, fallback, options) => (onBlob() ? blobKv.getValue(key, fallback, options) : sheetKv.getValue(key, fallback, options)),
  set: (key, value, options) => (onBlob() ? blobKv.set(key, value) : sheetKv.set(key, value, options)),
  status: () => (onBlob() ? { ...blobKv.status(), sheetLastError: sheetKv.status().lastError } : sheetKv.status()),
  hasLock: (name) => sheetKv.hasLock(name),
  setLock: (name, ttlMs) => sheetKv.setLock(name, ttlMs),
  releaseLock: (name) => sheetKv.releaseLock(name),
  blob: blobKv,
  sheet: sheetKv,
};

const STATE = globalThis.__GB_DEMPING_STORE || (globalThis.__GB_DEMPING_STORE = { queue: Promise.resolve() });

function httpError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

// ---------- values ----------

function cleanSku(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f ​-‍⁠﻿]/g, '').trim();
}

function yes(value) {
  if (value === true) return true;
  if (value === false || value == null) return false;
  return /^(да|yes|y|true|1|вкл|on|\+)$/i.test(String(value).trim());
}

function intOrNull(value) {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[\s ₸]/g, '').replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n) : null;
}

function cell(field, value) {
  if (BOOL_FIELDS.has(field)) return value ? 'ДА' : 'НЕТ';
  if (value == null) return '';
  return value;
}

function colLetter(index) {
  let n = index + 1;
  let s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function almatyStamp(ms) {
  if (!ms) return '';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Almaty', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms)).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

// ---------- serialisation (in-process) + best-effort cross-instance lock ----------

function serial(fn) {
  const run = STATE.queue.then(fn, fn);
  STATE.queue = run.catch(() => {});
  return run;
}

async function withTableLock(fn) {
  return serial(async () => {
    for (let i = 0; i < 20 && await kv.hasLock('table'); i += 1) await new Promise((r) => setTimeout(r, 400));
    await kv.setLock('table', 30_000);
    try { return await fn(); } finally { await kv.releaseLock('table'); }
  });
}

// ---------- sheet «ДЕМПИНГ» ----------

function requireSheets() {
  if (!sheets.configured()) throw httpError('GOOGLE_SERVICE_ACCOUNT_JSON не настроен — раздел «Демпинг» хранит данные в Google Sheets', 503);
}

// patient: wait for a slow spreadsheet (cron jobs and writes); pages keep the quick 10-second limit.
async function readTable({ patient = false } = {}) {
  requireSheets();
  const read = patient ? sheets.PATIENT : undefined;
  await sheets.ensureSheet(TAB, HEADER, { hidden: false, frozenRows: 1, read });
  const rows = await sheets.getValues(TAB, 'A1:Z', read);
  let header = (rows[0] || []).map((value) => String(value ?? '').trim());
  if (!header.some(Boolean)) header = [];
  let cols = resolveColumns(header, 'demping');
  const missing = FIELDS.filter((field) => cols[field] < 0);
  if (missing.length) {
    // Restore deleted headers at the end of row 1 (existing columns stay where they are).
    header = header.slice();
    for (const field of missing) header.push(HEADER[FIELDS.indexOf(field)]);
    await sheets.putValues(TAB, `A1:${colLetter(header.length - 1)}1`, [header]);
    cols = resolveColumns(header, 'demping');
  }
  const items = [];
  const seen = new Set();
  rows.slice(1).forEach((row, i) => {
    const sku = cleanSku(row[cols.sku]);
    if (!sku || seen.has(sku)) return;
    seen.add(sku);
    const get = (field) => row[cols[field]];
    items.push({
      row: i + 2,
      sku,
      enabled: yes(get('enabled')),
      min: intOrNull(get('min')),
      max: intOrNull(get('max')),
      step: intOrNull(get('step')),
      lower: get('lower') === '' || get('lower') == null ? true : yes(get('lower')),
      raise: get('raise') === '' || get('raise') == null ? true : yes(get('raise')),
      sheetPrice: intOrNull(get('price')),
      kaspiCode: cleanSku(get('kaspiCode')),
      sheetStatus: String(get('status') ?? ''),
    });
  });
  return { header, cols, items, rows };
}

function buildRow(cols, header, values) {
  const out = new Array(Math.max(header.length, FIELDS.length)).fill('');
  for (const field of FIELDS) if (cols[field] >= 0 && field in values) out[cols[field]] = cell(field, values[field]);
  return out.slice(0, header.length);
}

async function appendItems(list) {
  return withTableLock(async () => {
    const table = await readTable({ patient: true });
    const existing = new Set(table.items.map((item) => item.sku));
    const fresh = list.filter((item) => item.sku && !existing.has(item.sku));
    if (!fresh.length) return [];
    const start = Math.max(1, table.rows.length) + 1;
    const values = fresh.map((item) => buildRow(table.cols, table.header, item));
    await sheets.putValues(TAB, `A${start}:${colLetter(table.header.length - 1)}${start + values.length - 1}`, values);
    return fresh.map((item) => item.sku);
  });
}

// updates: [{ sku, fields: { enabled, min, max, step, lower, raise, kaspiCode } }]
async function updateSettings(updates) {
  return withTableLock(async () => {
    const table = await readTable({ patient: true });
    const bySku = new Map(table.items.map((item) => [item.sku, item]));
    const data = [];
    const missing = [];
    for (const { sku, fields } of updates) {
      const item = bySku.get(sku);
      if (!item) { missing.push(sku); continue; }
      for (const [field, value] of Object.entries(fields)) {
        if (![...SETTING_FIELDS, 'kaspiCode'].includes(field) || table.cols[field] < 0) continue;
        data.push({ range: `${colLetter(table.cols[field])}${item.row}`, values: [[cell(field, value)]] });
      }
    }
    for (let i = 0; i < data.length; i += 500) await sheets.batchPutValues(TAB, data.slice(i, i + 500));
    return { written: data.length, missing };
  });
}

async function removeItems(skus) {
  const drop = new Set(skus.map(cleanSku));
  return withTableLock(async () => {
    const table = await readTable({ patient: true });
    const keep = table.rows.slice(1).filter((row) => {
      const sku = cleanSku(row[table.cols.sku]);
      return sku && !drop.has(sku);
    });
    const removed = table.items.filter((item) => drop.has(item.sku)).map((item) => item.sku);
    if (!removed.length) return [];
    const width = Math.max(table.header.length, ...keep.map((row) => row.length), 1);
    await sheets.clearValues(TAB, `A2:${colLetter(Math.max(width, 26) - 1)}`);
    if (keep.length) {
      const padded = keep.map((row) => Array.from({ length: width }, (_, i) => (row[i] == null ? '' : row[i])));
      await sheets.putValues(TAB, `A2:${colLetter(width - 1)}${keep.length + 1}`, padded);
    }
    return removed;
  });
}

// Mirror of the check results into the sheet (columns found by header).
async function writeResults(results) {
  return withTableLock(async () => {
    const table = await readTable({ patient: true });
    const data = [];
    for (const item of table.items) {
      const r = results[item.sku];
      if (!r) continue;
      const values = {
        price: r.price ?? '',
        place: r.place ?? '',
        total: r.total ?? '',
        leaderPrice: r.firstPrice ?? r.leaderPrice ?? '',
        leaderName: r.firstName || r.leaderName || '',
        checkedAt: almatyStamp(r.checkedAt),
        status: r.status ? r.status.text : '',
      };
      for (const field of RESULT_FIELDS) {
        if (table.cols[field] < 0) continue;
        data.push({ range: `${colLetter(table.cols[field])}${item.row}`, values: [[values[field]]] });
      }
    }
    for (let i = 0; i < data.length; i += 700) await sheets.batchPutValues(TAB, data.slice(i, i + 700));
    return data.length;
  });
}

// ---------- GB_Demping (sheet-kv) ----------

function normalizeSettings(value) {
  const v = value && typeof value === 'object' ? value : {};
  const mode = v.mode === 'live' ? 'live' : 'test';
  const cityId = /^\d{6,12}$/.test(String(v.cityId || '').trim()) ? String(v.cityId).trim() : DEFAULT_SETTINGS.cityId;
  const merchantRaw = v.merchantId == null ? DEFAULT_SETTINGS.merchantId : String(v.merchantId).trim();
  const minProfit = Number.isFinite(Number(v.minProfit)) ? Math.round(Number(v.minProfit)) : 0;
  return {
    botEnabled: Boolean(v.botEnabled),
    mode,
    cityId,
    merchantId: /^\d{1,15}$/.test(merchantRaw) ? merchantRaw : '',
    minProfit,
    updatedAt: v.updatedAt || '',
  };
}

async function getSettings(options) {
  return normalizeSettings({ ...DEFAULT_SETTINGS, ...(await kv.getValue('settings', {}, options)) });
}

function validateSettings(input) {
  const errors = {};
  if ('mode' in input && !['test', 'live'].includes(input.mode)) errors.mode = 'Режим: test или live';
  if ('cityId' in input && !/^\d{6,12}$/.test(String(input.cityId || '').trim())) errors.cityId = 'Код города — только цифры (Астана 710000000, Алматы 750000000)';
  if ('merchantId' in input && input.merchantId !== '' && !/^\d{1,15}$/.test(String(input.merchantId || '').trim())) errors.merchantId = 'ID продавца — только цифры';
  if ('minProfit' in input && (!/^-?\d+$/.test(String(input.minProfit).trim()) || Math.abs(Number(input.minProfit)) > 1_000_000)) errors.minProfit = 'Целое число ₸';
  return errors;
}

async function saveSettings(input = {}) {
  const errors = validateSettings(input);
  if (Object.keys(errors).length) throw Object.assign(httpError(Object.values(errors)[0]), { fields: errors });
  const current = await getSettings({ fresh: true });
  const next = normalizeSettings({ ...current, ...pick(input, ['botEnabled', 'mode', 'cityId', 'merchantId', 'minProfit']), updatedAt: new Date().toISOString() });
  const saved = await kv.set('settings', next);
  if (kv.durable() && !saved.persisted) throw httpError(`Настройки не сохранены в таблицу: ${saved.reason}`, 500);
  return next;
}

function pick(obj, keys) {
  return Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));
}

async function getResults(options) {
  const value = await kv.getValue('results', {}, options);
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

// Merges fresh results into the stored map (re-read right before writing).
async function mergeResults(updates, { drop = [] } = {}) {
  return serial(async () => {
    const current = await getResults({ fresh: kv.durable() });
    const next = { ...current, ...updates };
    for (const sku of drop) delete next[sku];
    const saved = await kv.set('results', next);
    if (kv.durable() && !saved.persisted) throw httpError(`Результаты не сохранены: ${saved.reason}`, 500);
    return next;
  });
}

async function getHistory(options) {
  const value = await kv.getValue('history', [], options);
  return Array.isArray(value) ? value : [];
}

async function appendHistory(entries) {
  if (!entries.length) return;
  await serial(async () => {
    const current = await getHistory({ fresh: kv.durable() });
    await kv.set('history', [...entries, ...current].slice(0, MAX_HISTORY));
  });
}

// ★ ТОП: one shared list of SKUs in GB_Demping (key topSkus). Only a mark: it never touches the
// sheet «ДЕМПИНГ» and does not add anything to demping.
const MAX_TOP = 5000;

async function getTop(options) {
  const value = await kv.getValue('topSkus', [], options);
  return Array.isArray(value) ? value.map(cleanSku).filter(Boolean) : [];
}

async function setTop(skus, on) {
  const list = [...new Set((Array.isArray(skus) ? skus : [skus]).map(cleanSku).filter((sku) => sku && sku.length <= 80))];
  if (!list.length) throw httpError('Не указан артикул');
  return serial(async () => {
    const current = await getTop({ fresh: kv.durable() });
    const set = new Set(current);
    for (const sku of list) { if (on) set.add(sku); else set.delete(sku); }
    if (set.size > MAX_TOP) throw httpError(`В ★ ТОП не больше ${MAX_TOP} товаров`);
    const next = [...set];
    const saved = await kv.set('topSkus', next);
    if (kv.durable() && !saved.persisted) throw httpError(`★ ТОП не сохранён: ${saved.reason}`, 500);
    return next;
  });
}

async function getCursor() {
  const value = await kv.getValue('cron', null, { fresh: kv.durable() });
  return value && typeof value === 'object' ? value : { next: 0, cycle: 0 };
}

async function setCursor(value) {
  await kv.set('cron', value);
}

// Снимок листа «ДЕМПИНГ» (строки товаров) — для cron, когда таблица не ответила вовремя.
async function getTableSnapshot() {
  return kv.getValue('table', null).catch(() => null);
}

async function setTableSnapshot(table) {
  const snap = { at: Date.now(), items: table.items.map(({ row, ...rest }) => ({ ...rest, row })) };
  const prev = await getTableSnapshot();
  // пишем, только если строки изменились или снимку больше часа — экономим операции хранилища
  if (prev && Date.now() - (prev.at || 0) < 3600_000 && JSON.stringify(prev.items) === JSON.stringify(snap.items)) return prev;
  await kv.set('table', snap);
  return snap;
}

async function getFeed(options) {
  return kv.getValue('feed', null, options);
}

async function setFeed(snapshot) {
  return kv.set('feed', snapshot);
}

function storageStatus() {
  return { sheet: TAB, ...kv.status() };
}

module.exports = {
  DEFAULT_SETTINGS,
  FIELDS,
  HEADER,
  MAX_HISTORY,
  OWN_MERCHANT_ID,
  TAB,
  almatyStamp,
  appendHistory,
  appendItems,
  cleanSku,
  colLetter,
  getCursor,
  getFeed,
  getHistory,
  getResults,
  getSettings,
  getTop,
  getTableSnapshot,
  kv,
  setTableSnapshot,
  mergeResults,
  normalizeSettings,
  readTable,
  removeItems,
  saveSettings,
  setCursor,
  setFeed,
  setTop,
  storageStatus,
  updateSettings,
  writeResults,
  __test: { almatyStamp, colLetter, intOrNull, validateSettings, yes },
};
