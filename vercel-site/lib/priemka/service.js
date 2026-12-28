'use strict';

// Данные для «Приёмки заказов» из Kaspi Shop API (токен на сервере).
// Список предзаказов кэшируется на 60 с; товары подгружаются только для выбранного дня.

const { internal } = require('../grants-data-service');
const core = require('./core');
const worker = require('./worker');

const WINDOW_MS = 14 * core.DAY_MS; // Kaspi отдаёт заказы окнами по дате создания не длиннее 14 дней
const WINDOWS = 3; // 42 дня назад — с запасом для самых длинных предзаказов
const LIST_TTL_MS = 60_000;
const ARRIVAL_TTL_MS = 5 * 60_000; // даты меняют и в самом кабинете — долго не держим
const ARRIVAL_CHUNK = 400; // предел воркера на один запрос

const STATE = globalThis.__GB_PRIEMKA_V1 ||
  (globalThis.__GB_PRIEMKA_V1 = { list: null, at: 0, promise: null, arrivals: new Map() });

function errorText(error) {
  return String((error && error.message) || error || 'Ошибка').slice(0, 300);
}

// «Планируемая дата прибытия» каждого заказа — из кабинета Kaspi через воркер.
// Чего воркер не отдал, остаётся с расчётной датой, и раздел об этом предупреждает.
async function withRealArrivals(orders, warnings, force) {
  if (!orders.length) return orders;
  const now = Date.now();
  const dates = new Map();
  const missing = [];
  for (const o of orders) {
    const hit = STATE.arrivals.get(o.code);
    if (!force && hit && hit.planned === o.transmissionPlanned && now - hit.at < ARRIVAL_TTL_MS) dates.set(o.code, hit.date);
    else missing.push(o);
  }
  let reason = '';
  for (let i = 0; i < missing.length && !reason; i += ARRIVAL_CHUNK) {
    const part = missing.slice(i, i + ARRIVAL_CHUNK);
    const { data } = await worker.callWorker('arrival', { codes: part.map((o) => o.code) });
    if (!data || !data.ok) {
      reason = (data && data.error) || 'воркер не ответил';
      break;
    }
    for (const o of part) {
      const r = data.results && data.results[o.code];
      if (!r || !r.ok || !core.isIsoDay(r.date)) continue;
      dates.set(o.code, r.date);
      STATE.arrivals.set(o.code, { date: r.date, planned: o.transmissionPlanned, at: now });
    }
  }
  const known = new Set(orders.map((o) => o.code));
  for (const code of STATE.arrivals.keys()) if (!known.has(code)) STATE.arrivals.delete(code);
  const estimated = orders.length - dates.size;
  if (estimated) {
    warnings.push(`Дата прибытия приблизительная у ${estimated} из ${orders.length} заказов: кабинет Kaspi её не отдал${reason ? ` (${reason})` : ''}. Перед праздниками она может быть неверной — сверяйте в кабинете.`);
  }
  return core.applyArrivals(orders, dates);
}

function forgetArrival(code) {
  STATE.arrivals.delete(String(code || '').trim().replace(/-1$/, ''));
  STATE.list = null;
}

async function fetchAwaiting(token, now = Date.now(), force = false) {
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
  const partial = warnings.length > 0; // только про сам список заказов: расчётные даты его не портят
  const orders = await withRealArrivals([...unique.values()], warnings, force);
  return {
    orders: orders.sort(core.byArrival),
    warnings,
    partial,
    generatedAt: new Date(now).toISOString(),
  };
}

async function getList(token, force = false) {
  if (!force && STATE.list && Date.now() - STATE.at < LIST_TTL_MS) return STATE.list;
  if (!force && STATE.promise) return STATE.promise;
  const promise = fetchAwaiting(token, Date.now(), force)
    .then((list) => {
      // Неполный список не кэшируем: следующий запрос снова спросит Kaspi.
      if (!list.partial) {
        STATE.list = list;
        STATE.at = Date.now();
      }
      return list;
    })
    .finally(() => { STATE.promise = null; });
  STATE.promise = promise;
  return promise;
}

async function catalogOrEmpty(warnings) {
  try {
    return await internal.loadCatalog();
  } catch (error) {
    warnings.push('Прайс KASPI недоступен: названия и фото взяты из Kaspi. ' + errorText(error));
    return { bySku: new Map() };
  }
}

async function orderItems(order, token, catalog) {
  const payload = await internal.orderEntries(order.id, token);
  const entries = Array.isArray(payload && payload.data) ? payload.data : [];
  const items = await internal.mapLimit(entries, 4, (entry) => internal.enrichEntry(entry, token, catalog));
  return items.map((it) => ({
    sku: it.sku,
    name: it.name,
    quantity: it.quantity,
    photo: it.photo,
    wbUrl: it.wbUrl,
  }));
}

async function getDay(token, day, force = false) {
  const list = await getList(token, force);
  const today = core.todayIso();
  const picked = core.ordersForDay(list.orders, day, today);
  const warnings = [...list.warnings];
  const catalog = await catalogOrEmpty(warnings);
  let failed = 0;
  const orders = await internal.mapLimit(picked, 8, async (order) => {
    try {
      return { ...order, items: await orderItems(order, token, catalog) };
    } catch (error) {
      failed += 1;
      return { ...order, items: [], itemsError: errorText(error) };
    }
  });
  if (failed) warnings.push(`Не удалось получить товары по ${failed} заказам — обновите позже.`);
  return {
    day,
    today,
    orders,
    products: core.aggregateProducts(orders),
    totals: core.totals(orders),
    summary: core.summarize(list.orders, today),
    warnings,
    partial: list.partial || failed > 0,
    generatedAt: list.generatedAt,
  };
}

module.exports = { fetchAwaiting, forgetArrival, getDay, getList, __state: STATE };
