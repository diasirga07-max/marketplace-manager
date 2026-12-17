'use strict';

// Server-side storage for «Расходники», same approach as lib/analytics/store.js:
//   config        -> hidden tab GB_Расходники (key | value JSON | updatedAt)
//   price history -> hidden tab GB_Расходники_Цены (one row per price change)
//   journal       -> hidden tab GB_Расходники_Журнал (приходы и инвентаризации)
// Vercel Runtime Cache + memory are used as a fallback when the sheet is not writable.

const crypto = require('node:crypto');
const sheets = require('../google-sheets');
const { almatyDateIso } = require('../sales-core');
const calc = require('./calc');

const TAB_CONFIG = 'GB_Расходники';
const TAB_PRICES = 'GB_Расходники_Цены';
const TAB_JOURNAL = 'GB_Расходники_Журнал';
const PRICE_HEADER = ['id', 'item', 'from', 'packPrice', 'packUnits', 'unitPrice', 'createdAt'];
const JOURNAL_HEADER = ['id', 'at', 'item', 'type', 'qty', 'stockQty', 'comment'];
const CACHE_NAMESPACE = 'grants-book-consumables-v1';
const MEMORY_TTL_MS = 30_000;
const MAX_JOURNAL = 3000;
const CONFIG_CHUNK = 45_000; // a Google Sheets cell holds at most 50 000 characters
const CONFIG_ROWS = 40;

const STATE = globalThis.__GB_CONSUMABLES_STORE || (globalThis.__GB_CONSUMABLES_STORE = {
  value: null,
  at: 0,
  functionsPromise: null,
  lastError: '',
  listeners: new Set(),
});

function noteError(context, error) {
  STATE.lastError = `${context}: ${error && error.message ? error.message : String(error)}`;
  console.warn('Consumables storage', STATE.lastError);
}

async function vercelFunctions() {
  if (!STATE.functionsPromise) STATE.functionsPromise = import('@vercel/functions').catch(() => null);
  return STATE.functionsPromise;
}

async function runtimeCache() {
  const functions = await vercelFunctions();
  if (!functions || typeof functions.getCache !== 'function') return null;
  try { return functions.getCache({ namespace: CACHE_NAMESPACE }); } catch { return null; }
}

async function rcGet(key) {
  const cache = await runtimeCache();
  if (!cache) return null;
  try { return (await cache.get(key)) || null; } catch { return null; }
}

async function rcSet(key, value, ttlSeconds = 365 * 86_400) {
  const cache = await runtimeCache();
  if (!cache) return;
  try { await cache.set(key, value, { ttl: ttlSeconds, tags: ['grants-book-consumables'] }); } catch (error) { noteError('Runtime Cache', error); }
}

function storageStatus() {
  return {
    sheet: sheets.configured() ? 'google-sheets' : 'нет GOOGLE_SERVICE_ACCOUNT_JSON',
    spreadsheetId: sheets.SPREADSHEET_ID,
    tabs: [TAB_CONFIG, TAB_PRICES, TAB_JOURNAL],
    lastError: STATE.lastError,
  };
}

function version(value) {
  return crypto.createHash('sha1')
    .update(JSON.stringify([value.config, value.history]))
    .digest('hex')
    .slice(0, 12);
}

function finalize(raw) {
  const { config } = calc.normalizeConfig(raw.config || {});
  const value = {
    config,
    history: calc.normalizeHistory(raw.history),
    journal: (Array.isArray(raw.journal) ? raw.journal : []).slice(0, MAX_JOURNAL),
  };
  value.version = version(value);
  return value;
}

async function readSheets() {
  await Promise.all([
    sheets.ensureSheet(TAB_CONFIG, ['key', 'value', 'updatedAt']),
    sheets.ensureSheet(TAB_PRICES, PRICE_HEADER),
    sheets.ensureSheet(TAB_JOURNAL, JOURNAL_HEADER),
  ]);
  const [configRows, priceRows, journalRows] = await Promise.all([
    sheets.getValues(TAB_CONFIG, `A2:C${CONFIG_ROWS + 1}`),
    sheets.getValues(TAB_PRICES, 'A2:G5000'),
    sheets.getValues(TAB_JOURNAL, `A2:G${MAX_JOURNAL + 1}`),
  ]);
  // Config JSON is split over rows config#0, config#1… (артикулов в привязках может быть тысячи).
  let config = {};
  const parts = configRows
    .filter(([key]) => /^config(#\d+)?$/.test(String(key || '')))
    .map(([key, value]) => [Number(String(key).split('#')[1] || 0), String(value || '')])
    .sort((a, b) => a[0] - b[0]);
  if (parts.length) {
    try { config = JSON.parse(parts.map(([, text]) => text).join('')); } catch (error) { noteError('config parse', error); }
  }
  const history = priceRows.filter((row) => row[1] && row[2]).map((row) => ({
    id: row[0], item: row[1], from: row[2], packPrice: Number(row[3]) || 0,
    packUnits: Number(row[4]) || 0, unitPrice: Number(row[5]) || 0, createdAt: row[6] || '',
  }));
  const journal = journalRows.filter((row) => row[0] && row[2]).map((row) => ({
    id: row[0], at: Number(row[1]) || Date.parse(row[1]) || 0, item: row[2], type: row[3],
    qty: Number(row[4]) || 0, stockQty: row[5] === '' || row[5] == null ? null : Number(row[5]), comment: row[6] || '',
  }));
  return { config, history, journal };
}

async function getState(force = false) {
  if (!force && STATE.value && Date.now() - STATE.at < MEMORY_TTL_MS) return STATE.value;
  let raw = null;
  if (sheets.configured()) {
    try { raw = await readSheets(); } catch (error) { noteError('read', error); }
  }
  if (!raw) raw = (await rcGet('state')) || STATE.value || {};
  STATE.value = finalize(raw);
  STATE.at = Date.now();
  return STATE.value;
}

async function writeAll(value, parts = { config: true, prices: true, journal: true }) {
  const next = finalize(value);
  STATE.value = next;
  STATE.at = Date.now();
  await rcSet('state', { config: next.config, history: next.history, journal: next.journal });
  for (const listener of STATE.listeners) {
    try { listener(next); } catch { /* listeners must not break saving */ }
  }
  if (!sheets.configured()) return next;
  try {
    const now = new Date().toISOString();
    if (parts.config) {
      await sheets.ensureSheet(TAB_CONFIG, ['key', 'value', 'updatedAt']);
      const text = JSON.stringify(next.config);
      const rows = [];
      for (let i = 0; i < text.length; i += CONFIG_CHUNK) rows.push([`config#${rows.length}`, text.slice(i, i + CONFIG_CHUNK), now]);
      if (rows.length > CONFIG_ROWS) throw new Error('справочник расходников слишком большой для листа');
      await sheets.clearValues(TAB_CONFIG, `A2:C${CONFIG_ROWS + 1}`);
      await sheets.putValues(TAB_CONFIG, `A2:C${rows.length + 1}`, rows);
    }
    if (parts.prices) {
      await sheets.ensureSheet(TAB_PRICES, PRICE_HEADER);
      await sheets.clearValues(TAB_PRICES, 'A2:G5000');
      if (next.history.length) {
        await sheets.putValues(TAB_PRICES, `A2:G${next.history.length + 1}`,
          next.history.map((r) => [r.id, r.item, r.from, r.packPrice, r.packUnits, r.unitPrice, r.createdAt]));
      }
    }
    if (parts.journal) {
      await sheets.ensureSheet(TAB_JOURNAL, JOURNAL_HEADER);
      await sheets.clearValues(TAB_JOURNAL, `A2:G${MAX_JOURNAL + 1}`);
      if (next.journal.length) {
        await sheets.putValues(TAB_JOURNAL, `A2:G${next.journal.length + 1}`,
          next.journal.map((r) => [r.id, r.at, r.item, r.type, r.qty, r.stockQty == null ? '' : r.stockQty, r.comment]));
      }
    }
  } catch (error) {
    noteError('write', error);
    throw new Error(`Расходники сохранены только во временный кэш: ${error.message}`);
  }
  return next;
}

// Saves the reference book. Price changes are appended to the history with
// their start date (default: today), so past reports keep their old prices.
async function saveConfig(input = {}) {
  const current = await getState(true);
  const merged = { ...current.config, ...(input.config || {}) };
  merged.stock = current.config.stock; // stock is changed only through receipt/inventory
  merged.cells = current.config.cells; // штрихкоды ячеек меняются только через op=cells
  merged.cellSeq = current.config.cellSeq;
  const { config } = calc.normalizeConfig(merged, { strict: true });
  config.stock = calc.convertTapeStock(current.config, config); // см ↔ рулоны при смене режима скотча
  config.updatedAt = new Date().toISOString();
  const today = almatyDateIso();
  const effectiveFrom = input.priceFrom && typeof input.priceFrom === 'object' ? input.priceFrom : {};
  for (const [key, from] of Object.entries(effectiveFrom)) {
    if (from && (!/^\d{4}-\d{2}-\d{2}$/.test(String(from)) || from > today)) {
      const error = new Error(`Дата начала цены «${calc.itemTitle(config, key)}» должна быть в формате ГГГГ-ММ-ДД и не позже сегодняшней`);
      error.status = 400;
      throw error;
    }
  }
  const changes = calc.priceChanges(config, current.history, { today, effectiveFrom });
  const history = calc.mergeHistory(current.history, changes);
  const next = await writeAll({ config, history, journal: current.journal }, { config: true, prices: changes.length > 0, journal: false });
  return { state: next, changes };
}

function toBaseUnits(config, item, qty, unit) {
  const n = Number(String(qty ?? '').replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) {
    const error = new Error('Количество должно быть числом ≥ 0');
    error.status = 400;
    throw error;
  }
  if (unit === 'pack') return n * calc.packUnits(config, item);
  // Stretch and «см на заказ» tape are entered in metres, stored in centimetres.
  return calc.unitKind(config, item) === 'cm' ? n * 100 : n;
}

// type: 'receipt' (приход, добавить количество) | 'inventory' (фактический остаток).
async function stockOperation(input = {}) {
  const current = await getState(true);
  const config = { ...current.config, stock: { ...current.config.stock } };
  const item = String(input.item || '');
  if (!calc.itemKeys(config).includes(item)) {
    const error = new Error('Неизвестная позиция расходников');
    error.status = 400;
    throw error;
  }
  const type = input.type === 'inventory' ? 'inventory' : 'receipt';
  const qty = toBaseUnits(config, item, input.qty, input.unit);
  if (type === 'receipt' && !(qty > 0)) {
    const error = new Error('Количество прихода должно быть больше 0');
    error.status = 400;
    throw error;
  }
  const at = Date.now();
  if (type === 'inventory' || !config.stock[item]) config.stock[item] = { qty, at };
  const entry = {
    id: crypto.randomUUID(),
    at,
    item,
    type,
    qty,
    stockQty: type === 'inventory' ? qty : null,
    comment: String(input.comment || '').trim().slice(0, 200),
  };
  const journal = [entry, ...current.journal].slice(0, MAX_JOURNAL);
  const next = await writeAll({ config, history: current.history, journal }, { config: true, prices: false, journal: true });
  return { state: next, entry };
}

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

// Сессия сканера одним сохранением: lines = [{ item, count }], count — число сканов.
// type 'inventory' — в ячейке ровно столько, сколько отсканировали (пересчёт);
// type 'receipt' — отсканированное прибавляется к остатку (приход).
async function stockBatch(input = {}) {
  const current = await getState(true);
  const config = { ...current.config, stock: { ...current.config.stock } };
  const type = input.type === 'receipt' ? 'receipt' : 'inventory';
  const keys = new Set(calc.itemKeys(config));
  const lines = Array.isArray(input.lines) ? input.lines : [];
  if (lines.length > 100) throw badRequest('Слишком много ячеек за один раз (максимум 100)');
  const note = String(input.comment || '').trim().slice(0, 150);
  const at = Date.now();
  const seen = new Set();
  const entries = [];
  for (const line of lines) {
    const item = String((line && line.item) || '');
    if (!keys.has(item)) throw badRequest('Неизвестная ячейка — обновите страницу');
    if (seen.has(item)) throw badRequest(`Ячейка «${calc.itemTitle(config, item)}» указана дважды`);
    seen.add(item);
    const count = Number(line.count);
    if (!Number.isInteger(count) || count < 0 || count > 100_000) throw badRequest('Число сканов должно быть целым числом ≥ 0');
    if (type === 'receipt' && count === 0) continue;
    const per = calc.cellOf(config, item).per;
    const qty = calc.scanQty(config, item, count, per);
    if (type === 'inventory' || !config.stock[item]) config.stock[item] = { qty, at };
    entries.push({
      id: crypto.randomUUID(),
      at,
      item,
      type,
      qty,
      stockQty: type === 'inventory' ? qty : null,
      comment: [`Сканер: ${count} × ${calc.scanUnitText(config, item, per)}`, note].filter(Boolean).join(' · '),
    });
  }
  if (!entries.length) throw badRequest('Нет отсканированных ячеек');
  const journal = [...entries, ...current.journal].slice(0, MAX_JOURNAL);
  const next = await writeAll({ config, history: current.history, journal }, { config: true, prices: false, journal: true });
  return { state: next, entries };
}

// Правка одной ячейки со вкладки «Ячейки»: { item, fields: { name, packQty, packPrice, … } }.
// Меняются только переданные поля; проверка и история цен — как при сохранении справочника.
const ITEM_FIELDS = {
  label: ['name', 'packQty', 'packPrice'],
  stretch: ['name', 'lengthM', 'packPrice'],
  bag: ['name', 'width', 'height', 'packQty', 'packPrice'],
  tape: ['name', 'rollsPerPack', 'packPrice', 'lengthM'],
};

function patch(target, fields, allowed) {
  for (const field of allowed) {
    if (!Object.prototype.hasOwnProperty.call(fields, field)) continue;
    const value = fields[field];
    if (field === 'name') {
      const name = String(value ?? '').trim();
      if (!name) throw badRequest('Название не может быть пустым');
      target.name = name;
    } else {
      target[field] = value;
    }
  }
}

async function saveItem(input = {}) {
  const current = await getState(true);
  const config = JSON.parse(JSON.stringify(current.config));
  const item = String(input.item || '');
  const fields = input.fields && typeof input.fields === 'object' ? input.fields : {};
  if (item === 'label') patch(config.label, fields, ITEM_FIELDS.label);
  else if (item === 'stretch') patch(config.stretch, fields, ITEM_FIELDS.stretch);
  else if (item.startsWith('bag:') && config.bags.some((b) => `bag:${b.id}` === item)) patch(config.bags.find((b) => `bag:${b.id}` === item), fields, ITEM_FIELDS.bag);
  else if (item.startsWith('tape:') && config.tapes.some((t) => `tape:${t.id}` === item)) patch(config.tapes.find((t) => `tape:${t.id}` === item), fields, ITEM_FIELDS.tape);
  else throw badRequest('Неизвестная ячейка — обновите страницу');
  return saveConfig({ config });
}

// Новая ячейка: курьерский пакет или скотч. Код штрихкода выдаётся автоматически.
async function addItem(input = {}) {
  const current = await getState(true);
  const config = JSON.parse(JSON.stringify(current.config));
  const fields = input.fields && typeof input.fields === 'object' ? input.fields : {};
  const id = `${input.kind === 'tape' ? 'tape' : 'bag'}-${Date.now().toString(36)}`;
  if (input.kind === 'tape') {
    const tape = { id, name: `Скотч ${config.tapes.length + 1}`, packPrice: 0, mode: 'month', rollsPerMonth: 1, cmPerOrder: 50, lengthM: 100, rollsPerPack: 1 };
    patch(tape, fields, ITEM_FIELDS.tape);
    config.tapes.push(tape);
  } else if (input.kind === 'bag') {
    const bag = { id, name: `Пакет ${config.bags.length + 1}`, width: 0, height: 0, flap: 0, packPrice: 0, packQty: 100 };
    patch(bag, fields, ITEM_FIELDS.bag);
    config.bags.push(bag);
  } else {
    throw badRequest('Можно добавить курьерский пакет или скотч');
  }
  const result = await saveConfig({ config });
  const key = `${input.kind === 'tape' ? 'tape' : 'bag'}:${id}`;
  if (!calc.itemKeys(result.state.config).includes(key)) throw badRequest('Достигнут предел числа позиций');
  return { ...result, item: key };
}

// Что означает 1 скан в ячейке: { cells: { 'bag:bag-a5': { per: 'pack' | 'base' } } }.
async function saveCells(input = {}) {
  const current = await getState(true);
  const updates = input.cells && typeof input.cells === 'object' ? input.cells : {};
  const cells = { ...current.config.cells };
  for (const [key, value] of Object.entries(updates)) {
    if (!cells[key]) throw badRequest('Неизвестная ячейка — обновите страницу');
    const per = String((value && value.per) || '');
    if (!calc.scanPerOptions(current.config, key).includes(per)) throw badRequest(`Для «${calc.itemTitle(current.config, key)}» нельзя выбрать такой скан`);
    cells[key] = { ...cells[key], per };
  }
  const config = { ...current.config, cells };
  const next = await writeAll({ config, history: current.history, journal: current.journal }, { config: true, prices: false, journal: false });
  return { state: next };
}

function onChange(listener) {
  STATE.listeners.add(listener);
  return () => STATE.listeners.delete(listener);
}

function __reset(value = null) {
  STATE.value = value ? finalize(value) : null;
  STATE.at = value ? Date.now() : 0;
}

module.exports = {
  getState,
  onChange,
  addItem,
  saveCells,
  saveConfig,
  saveItem,
  stockBatch,
  stockOperation,
  storageStatus,
  __test: { finalize, toBaseUnits, reset: __reset },
};
