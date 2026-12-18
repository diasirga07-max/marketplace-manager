'use strict';

// Хранилище раздела «🏷 NTIN / Штрихкоды»: то же, что у других разделов —
//   память → Vercel Runtime Cache → скрытый лист Google «GB_Ntin» (lib/sheet-kv.js).
// Ключи:
//   records  — { [sku]: запись товара } (только товары, с которыми раздел уже работал)
//   settings — { autoName, autoAll }
//   log      — последние 200 действий
//   cabinet  — снимок списка товаров из кабинета Kaspi (воркер /products-barcodes): { at, field, items:[{sku,name,barcode,kaspiUrl,imageUrl}] }
// Запись меняется точечно: перед сохранением список перечитывается и заменяются только изменённые артикулы,
// поэтому cron и действия пользователя не затирают друг друга.

const { createSheetStore } = require('../sheet-kv');

const MAX_LOG = 200;

const kv = createSheetStore({
  tab: 'GB_Ntin',
  namespace: 'grants-book-ntin-v1',
  globalKey: '__GB_NTIN_KV',
  tag: 'grants-book-ntin',
  label: 'NTIN',
});

const DEFAULT_SETTINGS = Object.freeze({ autoName: true, autoAll: false });

async function records({ fresh = false } = {}) {
  const value = await kv.getValue('records', {}, fresh ? { fresh: true } : { deadline: 8000 });
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

// changed: { [sku]: record | null } — null удаляет запись.
async function saveRecords(changed) {
  const skus = Object.keys(changed || {});
  if (!skus.length) return { persisted: true, skipped: true };
  let current = {};
  try { current = await records({ fresh: true }); } catch { current = await records(); }
  for (const sku of skus) {
    if (changed[sku] === null) delete current[sku];
    else current[sku] = changed[sku];
  }
  const res = await kv.set('records', current);
  return { persisted: res.persisted, reason: res.reason, all: current };
}

async function settings() {
  const value = await kv.getValue('settings', {}, { deadline: 6000 });
  return { ...DEFAULT_SETTINGS, ...(value && typeof value === 'object' ? value : {}) };
}

async function saveSettings(patch) {
  const next = { ...(await settings()), ...patch };
  const res = await kv.set('settings', next);
  return { settings: next, persisted: res.persisted, reason: res.reason };
}

async function log() {
  const value = await kv.getValue('log', [], { deadline: 6000 });
  return Array.isArray(value) ? value : [];
}

async function appendLog(entries) {
  const list = (Array.isArray(entries) ? entries : [entries]).filter(Boolean);
  if (!list.length) return;
  let current = [];
  try { current = await kv.getValue('log', [], { fresh: true }); } catch { current = await log(); }
  const next = [...list.reverse(), ...(Array.isArray(current) ? current : [])].slice(0, MAX_LOG);
  await kv.set('log', next);
}

async function cabinet() {
  return kv.getValue('cabinet', null, { deadline: 6000 });
}

async function saveCabinet(value) {
  return kv.set('cabinet', value);
}

module.exports = {
  DEFAULT_SETTINGS,
  MAX_LOG,
  appendLog,
  cabinet,
  hasLock: kv.hasLock,
  log,
  records,
  releaseLock: kv.releaseLock,
  saveCabinet,
  saveRecords,
  saveSettings,
  setLock: kv.setLock,
  settings,
  status: kv.status,
};
