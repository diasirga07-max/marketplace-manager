'use strict';

// Данные для «Приёмки заказов» из Kaspi Shop API (токен на сервере).
// Скорость:
//   * список предзаказов свежий 60 с; до 15 мин отдаётся сразу, а Kaspi перечитывается в фоне;
//   * Kaspi спрашивается окнами по 7 дней параллельно (меньше страниц подряд);
//   * товары заказа (у предзаказа они не меняются) кэшируются на 2 дня — в памяти и в общем
//     Runtime Cache Vercel, поэтому повторно день открывается за секунду на любом устройстве;
//   * op=day&lite=1 — заказы дня без товаров (мгновенно, из списка), чтобы сразу показать строки
//     и параллельно спросить даты переноса.

const { internal } = require('../grants-data-service');
const { normalizeSku } = require('../sales-core');
const core = require('./core');

const WINDOW_MS = 7 * core.DAY_MS; // Kaspi отдаёт заказы окнами по дате создания не длиннее 14 дней
const WINDOWS = 6; // 42 дня назад — с запасом для самых длинных предзаказов
const LIST_FRESH_MS = 60_000;
const LIST_STALE_MS = 15 * 60_000;
const ITEMS_TTL_MS = 2 * 86_400_000;
const ORDERS_LIMIT = 12; // заказов одновременно при загрузке товаров
const EMPTY_CATALOG = { bySku: new Map() };
const CACHE_NAMESPACE = 'grants-book-priemka-v1';

const STATE = globalThis.__GB_PRIEMKA_V1 ||
  (globalThis.__GB_PRIEMKA_V1 = { list: null, at: 0, promise: null });
if (!STATE.items) STATE.items = new Map();

// ---------- Vercel Runtime Cache (общий для всех копий функции; вне Vercel — только память) ----------
let functionsPromise = null;
function vercelFunctions() {
  if (!process.env.VERCEL) return Promise.resolve(null);
  if (!functionsPromise) functionsPromise = import('@vercel/functions').catch(() => null);
  return functionsPromise;
}
async function runtimeCache() {
  const fns = await vercelFunctions();
  if (!fns || typeof fns.getCache !== 'function') return null;
  try { return fns.getCache({ namespace: CACHE_NAMESPACE }); } catch { return null; }
}
async function rcGet(key) {
  const cache = await runtimeCache();
  if (!cache) return null;
  try { return (await cache.get(key)) || null; } catch { return null; }
}
async function rcSet(key, value, ttlMs) {
  const cache = await runtimeCache();
  if (!cache) return;
  try { await cache.set(key, value, { ttl: Math.round(ttlMs / 1000), tags: ['grants-book-priemka'] }); } catch { /* кэш — не главное */ }
}
async function background(promise) {
  const guarded = promise.catch(() => {});
  const fns = await vercelFunctions();
  if (fns && typeof fns.waitUntil === 'function') fns.waitUntil(guarded);
}

function errorText(error) {
  return String((error && error.message) || error || 'Ошибка').slice(0, 300);
}

async function fetchAwaiting(token, now = Date.now()) {
  const windows = [];
  for (let i = 0; i < WINDOWS; i += 1) {
    // [now-14д+1 … now], [now-28д+1 … now-14д], … — без пропусков и пересечений
    windows.push({ ge: now - (i + 1) * WINDOW_MS + 1, le: now - i * WINDOW_MS });
  }
  const warnings = [];
  const lists = await internal.mapLimit(windows, WINDOWS, async (w) => {
    try {
      return await internal.listOrders(token, {
        state: 'KASPI_DELIVERY',
        status: 'ACCEPTED_BY_MERCHANT',
        ge: w.ge,
        le: w.le,
      });
    } catch (error) {
      warnings.push(`Kaspi не отдал заказы за ${core.almatyDay(w.ge)} — ${core.almatyDay(w.le)}: ${errorText(error)}`);
      return [];
    }
  });
  const unique = new Map();
  for (const order of lists.flat()) {
    if (order && order.id && core.isAwaiting(order)) unique.set(order.id, core.snapshot(order));
  }
  return {
    orders: [...unique.values()].sort(core.byArrival),
    warnings,
    partial: warnings.length > 0,
    generatedAt: new Date(now).toISOString(),
  };
}

function refreshList(token, force = false) {
  if (!force && STATE.promise) return STATE.promise;
  const promise = fetchAwaiting(token)
    .then(async (list) => {
      // Неполный список не кэшируем: следующий запрос снова спросит Kaspi.
      if (!list.partial) {
        STATE.list = list;
        STATE.at = Date.now();
        await rcSet('list', { list, at: STATE.at }, LIST_STALE_MS);
      }
      return list;
    })
    .finally(() => { if (STATE.promise === promise) STATE.promise = null; });
  STATE.promise = promise;
  return promise;
}

async function getList(token, force = false) {
  if (force) return refreshList(token, true);
  // Другая копия функции могла только что перечитать Kaspi (например, после переноса дат).
  if (!STATE.list || Date.now() - STATE.at >= 5_000) {
    const shared = await rcGet('list');
    if (shared && shared.list && Number(shared.at) > STATE.at) {
      STATE.list = shared.list;
      STATE.at = Number(shared.at);
    }
  }
  const age = Date.now() - STATE.at;
  if (STATE.list && age < LIST_FRESH_MS) return STATE.list;
  if (STATE.list && age < LIST_STALE_MS) {
    // Сразу отдаём то, что есть, а Kaspi перечитываем в фоне.
    await background(refreshList(token));
    return STATE.list;
  }
  return refreshList(token);
}

async function catalogOrEmpty(warnings) {
  try {
    return await internal.loadCatalog();
  } catch (error) {
    warnings.push('Прайс KASPI недоступен: названия и фото взяты из Kaspi. ' + errorText(error));
    return { bySku: new Map() };
  }
}

// Товары заказа из Kaspi — без прайса: название и фото из «Прайс KASPI» подставляются при выдаче,
// чтобы правки прайса были видны сразу, а не через 2 дня.
async function fetchRawItems(order, token) {
  const payload = await internal.orderEntries(order.id, token);
  const entries = Array.isArray(payload && payload.data) ? payload.data : [];
  const items = await internal.mapLimit(entries, 4, (entry) => internal.enrichEntry(entry, token, EMPTY_CATALOG));
  return items.map((it) => ({
    sku: String(it.sku || ''),
    name: String(it.name || ''),
    quantity: Math.max(0, Number(it.quantity) || 0),
    photo: String(it.photo || ''),
    wbUrl: String(it.wbUrl || ''),
  }));
}

async function cachedItems(orderId) {
  const mem = STATE.items.get(orderId);
  if (mem && Date.now() - mem.at < ITEMS_TTL_MS) return mem.items;
  const shared = await rcGet(`items:${orderId}`);
  if (shared && Array.isArray(shared.items) && Date.now() - Number(shared.at) < ITEMS_TTL_MS) {
    STATE.items.set(orderId, shared);
    return shared.items;
  }
  return null;
}

async function storeItems(orderId, items) {
  const entry = { items, at: Date.now() };
  STATE.items.set(orderId, entry);
  if (STATE.items.size > 3000) STATE.items.delete(STATE.items.keys().next().value);
  await rcSet(`items:${orderId}`, entry, ITEMS_TTL_MS);
}

function withCatalog(items, catalog) {
  return items.map((it) => {
    const c = catalog && catalog.bySku ? catalog.bySku.get(normalizeSku(it.sku)) : null;
    return {
      sku: it.sku || (c && c.sku) || '',
      name: (c && c.name) || it.name || 'Товар',
      quantity: it.quantity,
      photo: (c && c.photo) || it.photo || '',
      wbUrl: (c && c.wbUrl) || it.wbUrl || '',
    };
  });
}

async function getDay(token, day, force = false, { lite = false } = {}) {
  const list = await getList(token, force);
  const today = core.todayIso();
  const picked = core.ordersForDay(list.orders, day, today);
  const warnings = [...list.warnings];
  const base = {
    day,
    today,
    summary: core.summarize(list.orders, today),
    generatedAt: list.generatedAt,
  };
  if (lite) {
    // Без товаров: строки и даты переноса показываются сразу, товары догружаются следом.
    return { ...base, lite: true, orders: picked, products: [], totals: core.totals(picked), warnings, partial: list.partial };
  }
  const catalogPromise = catalogOrEmpty(warnings);
  const known = await internal.mapLimit(picked, 32, (order) => cachedItems(order.id));
  let failed = 0;
  const raw = await internal.mapLimit(picked, ORDERS_LIMIT, async (order, i) => {
    if (known[i]) return { items: known[i] };
    try {
      const items = await fetchRawItems(order, token);
      await storeItems(order.id, items);
      return { items };
    } catch (error) {
      failed += 1;
      return { items: [], error: errorText(error) };
    }
  });
  const catalog = await catalogPromise;
  const orders = picked.map((order, i) => (raw[i].error
    ? { ...order, items: [], itemsError: raw[i].error }
    : { ...order, items: withCatalog(raw[i].items, catalog) }));
  if (failed) warnings.push(`Не удалось получить товары по ${failed} заказам — обновите позже.`);
  return {
    ...base,
    orders,
    products: core.aggregateProducts(orders),
    totals: core.totals(orders),
    warnings,
    partial: list.partial || failed > 0,
  };
}

module.exports = { fetchAwaiting, getDay, getList, __state: STATE };
