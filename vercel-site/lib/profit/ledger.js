'use strict';

// Журнал условий заказов: опт, налог, комиссия и упаковка на момент появления заказа (docs/profit.md).
// Vercel Blob, ключ «m-ГГГГ-ММ» — месяц СОЗДАНИЯ заказа. Пишет только cron (под блокировкой), страницы только читают,
// поэтому одновременные записи не теряют друг друга. Персональных данных покупателей здесь нет.

const { createBlobKv } = require('../blob-kv');
const { almatyDateIso } = require('../sales-core');
const core = require('./core');

const DAY_MS = 86_400_000;
const LOOKBACK_DAYS = 45; // столько же, сколько «Продажи» ищут завершённые заказы до начала периода
const FINALIZE_EVERY_MS = 55 * 60_000;
const BACKFILL_MONTHS = 24;
const CLOSE_GRACE_MS = 2 * DAY_MS;
const LOCK = 'profit-ledger';

const kv = globalThis.__GB_PROFIT_LEDGER || (globalThis.__GB_PROFIT_LEDGER = createBlobKv({
  ns: 'profit',
  salt: 'gb-profit',
  label: 'Прибыль',
  memMs: 60_000,
}));

const monthOfMs = (ms) => almatyDateIso(ms).slice(0, 7);
const docKey = (month) => `m-${month}`;

function addMonths(month, delta) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

function monthsOf(fromMs, toMs) {
  const out = [];
  for (let key = monthOfMs(fromMs), end = monthOfMs(toMs); key <= end && out.length < 60; key = addMonths(key, 1)) out.push(key);
  return out;
}

// ranges: [{ ge, le }] по дате выдачи → { get(code), warning }. Ошибка чтения не роняет отчёт:
// прибыль считается по сегодняшнему прайсу, а warning говорит об этом.
async function load(ranges) {
  const empty = (warning) => ({ get: () => null, warning });
  if (!kv.configured()) return empty('Прибыль не зафиксирована: на Vercel не подключено хранилище Blob (BLOB_READ_WRITE_TOKEN)');
  const months = [...new Set(ranges.flatMap(({ ge, le }) => monthsOf(ge - LOOKBACK_DAYS * DAY_MS, le)))];
  const map = new Map();
  let failed = 0;
  await Promise.all(months.map(async (month) => {
    try {
      const doc = await kv.getValue(docKey(month), null);
      if (doc) for (const [code, entry] of Object.entries(doc.o || {})) map.set(code, entry);
    } catch { failed += 1; }
  }));
  return {
    get: (code) => map.get(core.codeKey(code)) || null,
    warning: failed ? 'Журнал прибыли прочитан не полностью — часть заказов посчитана по сегодняшнему прайсу. Обновите страницу.' : '',
  };
}

// «Расходники» для расчёта упаковки: { config, index, monthOrders } | null.
async function packagingContext(month = monthOfMs(Date.now())) {
  try {
    const calc = require('../consumables/calc');
    const state = await require('../consumables/store').getState();
    if (!state || !state.config) return null;
    const counts = new Map();
    if (state.config.tapes.some((t) => t.mode === 'month' && t.rollsPerMonth > 0)) {
      const cached = (await require('../analytics/store').readMonths([month])).get(month);
      if (cached && !cached.data.partial) counts.set(month, calc.rawMonthCount(cached.data.orders));
    }
    return { config: state.config, index: calc.priceIndex(state.history), monthOrders: calc.monthOrdersProvider(counts) };
  } catch (error) {
    console.warn('Прибыль: расходники недоступны, упаковка из прайса', { error: error.message });
    return null;
  }
}

// orders: [{ code, createdAt, items: [{sku, qty}], final?: { at, delivery, source, extra } }]
async function save(orders, { catalog, consumables, now = Date.now(), approx = false }) {
  const byMonth = new Map();
  for (const order of orders) {
    const code = core.codeKey(order.code);
    if (!code || !(order.createdAt > 0) || !order.items.some((item) => item.sku)) continue;
    const month = monthOfMs(order.createdAt);
    byMonth.set(month, [...(byMonth.get(month) || []), { ...order, code }]);
  }
  const stats = { added: 0, finalized: 0 };
  for (const [month, list] of byMonth) {
    // fresh: ошибка чтения — исключение, а не «пусто» поверх данных.
    const current = await kv.getValue(docKey(month), null, { fresh: true });
    const doc = current ? structuredClone(current) : { v: 1, o: {} };
    let changed = false;
    for (const order of list) {
      let entry = doc.o[order.code];
      if (!entry) {
        entry = doc.o[order.code] = { cr: order.createdAt, at: now, i: {}, f: null };
        stats.added += 1;
        changed = true;
      }
      const late = approx || now - order.createdAt > core.APPROX_AFTER_MS;
      const dateIso = almatyDateIso(order.final ? order.final.at : now);
      if (core.freezeItems(entry, order.items, { catalog, consumables, dateIso, approx: late })) changed = true;
      if (order.final && !entry.f) {
        entry.f = [order.final.at, order.final.delivery, order.final.source, order.final.extra];
        stats.finalized += 1;
        changed = true;
      }
    }
    if (!changed) continue;
    const res = await kv.set(docKey(month), doc);
    if (!res.persisted) throw new Error(`Журнал прибыли не сохранён: ${res.reason}`);
  }
  return stats;
}

function activeOrders(rows) {
  const byCode = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const order = byCode.get(row.orderCode) || { code: row.orderCode, createdAt: Number(row.createdAt) || 0, items: [] };
    order.items.push({ sku: row.sku, qty: row.quantity });
    byCode.set(row.orderCode, order);
  }
  return [...byCode.values()];
}

// Заказы месяца из кэша «Динамики продаж» → завершённые заказы для журнала.
function completedOrders(rawOrders) {
  return (Array.isArray(rawOrders) ? rawOrders : [])
    .filter((order) => order.kind === 'sale' && order.at > 0 && Array.isArray(order.items) && order.items.length)
    .map((order) => ({
      code: order.code || order.id,
      createdAt: order.createdAt || order.at,
      items: order.items.map((item) => ({ sku: item.sku, qty: item.qty })),
      final: { at: order.at, delivery: Number(order.delivery) || 0, source: order.deliverySource || 'api', extra: Number(order.extra) || 0 },
    }));
}

// Старые закрытые месяцы: по одному за запуск, только из уже загруженного кэша (Kaspi не вызывается).
async function backfill(meta, deps) {
  const analyticsStore = require('../analytics/store');
  const current = monthOfMs(deps.now);
  const wanted = [];
  for (let i = 1; i <= BACKFILL_MONTHS; i += 1) {
    const month = addMonths(current, -i);
    if (!meta.done[month]) wanted.push(month);
  }
  if (!wanted.length) return null;
  const start = wanted.indexOf(meta.cursor) + 1; // месяц, которого нет в кэше, не должен останавливать остальные
  const queue = [...wanted.slice(start), ...wanted.slice(0, start)].slice(0, 3);
  const cached = await analyticsStore.readMonths(queue);
  for (const month of queue) {
    meta.cursor = month;
    const item = cached.get(month);
    const end = Date.parse(`${addMonths(month, 1)}-01T00:00:00+05:00`);
    if (!item || item.data.partial || item.savedAt < end + CLOSE_GRACE_MS) continue;
    const stats = await save(completedOrders(item.data.orders), { ...deps, consumables: await packagingContext(month), approx: true });
    meta.done[month] = deps.now;
    return { month, ...stats };
  }
  return null;
}

async function cron(token, { now = Date.now() } = {}) {
  if (!kv.configured()) return { ok: false, error: 'Не задан BLOB_READ_WRITE_TOKEN — прибыль не фиксируется' };
  const { internal } = require('../grants-data-service');
  const analyticsStore = require('../analytics/store');
  if (await analyticsStore.hasLock(LOCK)) return { ok: true, skipped: 'Предыдущий запуск ещё идёт' };
  await analyticsStore.setLock(LOCK, 290_000);
  try {
    const [orders, catalog, consumables, savedMeta] = await Promise.all([
      internal.getOrders(token, true),
      internal.loadCatalog(true),
      packagingContext(),
      kv.getValue('meta', null, { fresh: true }),
    ]);
    const deps = { catalog, consumables, now };
    const meta = { done: {}, finalizedAt: 0, cursor: '', ...(savedMeta ? structuredClone(savedMeta) : {}) };
    const result = { ok: true, active: await save(activeOrders(orders.rows), deps) };
    if (now - meta.finalizedAt >= FINALIZE_EVERY_MS) {
      const service = require('../analytics/service');
      const current = monthOfMs(now);
      const months = Number(almatyDateIso(now).slice(8, 10)) <= 4 ? [addMonths(current, -1), current] : [current];
      result.completed = {};
      for (const month of months) {
        const entry = await service.refreshMonth(token, month);
        result.completed[month] = await save(completedOrders(entry.data.orders), deps);
      }
      result.backfill = await backfill(meta, deps);
      meta.finalizedAt = now;
      const saved = await kv.set('meta', meta);
      if (!saved.persisted) throw new Error(`Журнал прибыли не сохранён: ${saved.reason}`);
    }
    return result;
  } finally {
    await analyticsStore.releaseLock(LOCK);
  }
}

module.exports = { activeOrders, completedOrders, cron, kv, load, monthsOf, packagingContext, save };
