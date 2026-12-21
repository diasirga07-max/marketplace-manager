'use strict';

// Хранилище раздела «🏷 NTIN / Штрихкоды»: то же, что у других разделов —
//   Vercel Blob (lib/ntin/blob-kv.js); без BLOB_READ_WRITE_TOKEN — память → Runtime Cache → скрытый лист «GB_Ntin».
// Ключи:
//   records  — { [sku]: запись товара } (только товары, с которыми раздел уже работал)
//   settings — { autoName, autoAll }
//   log      — последние 200 действий
//   cabinet  — снимок списка товаров из кабинета Kaspi (воркер /products-barcodes): { at, field, items:[{sku,name,barcode,kaspiUrl,imageUrl}] }
// Запись меняется точечно: перед сохранением список перечитывается и заменяются только изменённые артикулы,
// поэтому cron и действия пользователя не затирают друг друга.

const { createSheetStore } = require('../sheet-kv');
const blob = require('./blob-kv');

const MAX_LOG = 200;

const kv = createSheetStore({
  tab: 'GB_Ntin',
  namespace: 'grants-book-ntin-v1',
  globalKey: '__GB_NTIN_KV',
  tag: 'grants-book-ntin',
  label: 'NTIN',
});

const DEFAULT_SETTINGS = Object.freeze({ autoName: true, autoAll: false, ai: true, autoThreshold: 80 });

// Основное хранилище — Vercel Blob (lib/ntin/blob-kv.js), если задан BLOB_READ_WRITE_TOKEN (он уже есть
// у раздела карточек). Без него — скрытый лист GB_Ntin, как раньше. Блокировки — всегда Runtime Cache.
function onBlob() {
  return blob.configured();
}

function asRecords(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

// fresh (cron, действия): лист Google, но если в кэше (память / Runtime Cache) значение новее —
// значит, прошлая запись в лист не прошла (таблица тормозила): берётся кэш, и лист догоняется.
// Таблица не ответила — последнее известное значение из кэша; ничего не известно — ошибка.
async function records({ fresh = false } = {}) {
  if (onBlob()) return { ...asRecords(await blob.getValue('records', {}, { fresh })) };
  if (!fresh) return asRecords(await kv.getValue('records', {}, { deadline: 8000 }));
  const local = await kv.get('records', { local: true }).catch(() => null); // до чтения листа: оно перезапишет кэш
  let sheet;
  try { sheet = await kv.get('records', { fresh: true }); } catch (error) {
    if (local) return { ...asRecords(local.value) };
    throw error;
  }
  if (local && (!sheet || Number(local.savedAt) > Number(sheet.savedAt))) {
    await kv.set('records', local.value); // вернуть в кэш и дописать в лист
    return { ...asRecords(local.value) };
  }
  return { ...asRecords(sheet && sheet.value) };
}

// Последнее известное значение без ожидания Google Таблицы: память / Vercel Runtime Cache (туда пишется
// каждое сохранение). null — ничего не известно (а не «пусто»).
async function cached(key) {
  const entry = await kv.get(key, { local: true }).catch(() => null);
  return entry && entry.value != null ? entry.value : null;
}

async function recordsCached() {
  if (onBlob()) { const e = await blob.get('records').catch(() => null); return e ? asRecords(e.value) : null; }
  const value = await cached('records');
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

// changed: { [sku]: record | null } — null удаляет запись.
// Перед записью список перечитывается (records fresh: лист или более новый кэш). Если таблица не ответила
// и в кэше ничего нет, запись не делается: иначе в лист ушёл бы список из одних изменённых товаров.
async function saveRecords(changed) {
  const skus = Object.keys(changed || {});
  if (!skus.length) return { persisted: true, skipped: true };
  let current;
  try { current = await records({ fresh: true }); } catch (error) {
    throw new Error(`${onBlob() ? 'Хранилище' : 'Google Таблица'} не ответило, сохранение отложено (${error.message})`);
  }
  for (const sku of skus) {
    if (changed[sku] === null) delete current[sku];
    else current[sku] = changed[sku];
  }
  const res = await (onBlob() ? blob : kv).set('records', current);
  return { persisted: res.persisted, reason: res.reason, all: current };
}

async function settings() {
  const value = onBlob() ? await blob.getValue('settings', {}).catch(() => ({})) : await kv.getValue('settings', {}, { deadline: 6000 });
  return { ...DEFAULT_SETTINGS, ...(value && typeof value === 'object' ? value : {}) };
}

async function saveSettings(patch) {
  const next = { ...(await settings()), ...patch };
  const res = await (onBlob() ? blob : kv).set('settings', next);
  return { settings: next, persisted: res.persisted, reason: res.reason };
}

async function log() {
  const value = onBlob() ? await blob.getValue('log', []).catch(() => []) : await kv.getValue('log', [], { deadline: 6000 });
  return Array.isArray(value) ? value : [];
}

async function appendLog(entries) {
  const list = (Array.isArray(entries) ? entries : [entries]).filter(Boolean);
  if (!list.length) return;
  if (onBlob()) {
    let current;
    try { current = await blob.getValue('log', [], { fresh: true }); } catch { return; } // журнал не затираем
    await blob.set('log', [...list.reverse(), ...(Array.isArray(current) ? current : [])].slice(0, MAX_LOG));
    return;
  }
  let current = [];
  let cacheOnly = false;
  try { current = await kv.getValue('log', [], { fresh: true }); } catch {
    const known = await cached('log');
    // Не знаем, что уже в листе, — новые строки только в кэш, чтобы не затереть журнал.
    if (Array.isArray(known)) current = known; else cacheOnly = true;
  }
  const next = [...list.reverse(), ...(Array.isArray(current) ? current : [])].slice(0, MAX_LOG);
  await kv.set('log', next, { cacheOnly });
}

async function cabinet() {
  if (onBlob()) return blob.getValue('cabinet', null);
  return kv.getValue('cabinet', null, { deadline: 6000 });
}

async function saveCabinet(value) {
  return (onBlob() ? blob : kv).set('cabinet', value);
}

module.exports = {
  DEFAULT_SETTINGS,
  recordsCached,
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
  status: () => (onBlob() ? blob.status() : kv.status()),
};
