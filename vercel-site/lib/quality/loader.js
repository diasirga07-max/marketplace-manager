'use strict';

// Loads Kaspi orders for «Показатели качества» (server only — the token never
// leaves the server and is never logged).
//   1. GET /orders per state in ≤14-day creationDate windows, all pages
//      (retries/backoff + concurrency limit live in kaspiGet).
//   2. GET /orders/{id}/entries for every order (+ product → SKU lookup),
//      resumable: work stops at the deadline and continues on the next run.
// Orders are stored compactly. The only customer data kept is the short label
// «Имя Ф» (first name + initial) for «Заказы конкурентов»: no phone, address or
// full surname.

const { internal, __test: dataTest } = require('../grants-data-service');
const store = require('./store');
const { buyerLabel } = require('./competitors');

const { kaspiGet, listOrders, mapLimit, SHEET_ID } = internal;
const DAY_MS = 86_400_000;
const SCHEMA = 2; // 2: order.days (Kaspi window membership)
const BUYERS = 1; // dataset.buyers: every order was listed since order.buyer exists
const RANGE_DAYS = 100; // 90-day metrics + 7-day week-ago comparison + margin
const WINDOW_MS = 14 * DAY_MS - 1; // Kaspi: creationDate filter spans at most 14 days
const STATES = ['NEW', 'SIGN_REQUIRED', 'PICKUP', 'DELIVERY', 'KASPI_DELIVERY', 'ARCHIVE'];
// Kaspi's creationDate filter returns an order for every period in which it
// had an event (creation, completion, cancellation…), and the cabinet counts
// windows the same way. So orders are listed one Almaty day at a time and the
// days on which Kaspi returned an order are stored in order.days (yyyymmdd).
//   ''      (no state filter) → archived + Kaspi Delivery orders
//   PICKUP  → active pickup orders (not returned without the state filter)
// NEW / SIGN_REQUIRED / DELIVERY / KASPI_DELIVERY are also listed in 14-day
// windows for the last 28 days as a safety net for active orders.
const DAILY_STATES = ['', 'PICKUP'];
const ACTIVE_STATES = ['NEW', 'SIGN_REQUIRED', 'DELIVERY', 'KASPI_DELIVERY'];
const LIST_STATES = [...DAILY_STATES, ...ACTIVE_STATES];
const RECENT_DAYS = 35; // re-listed on every refresh; the whole range once a day
const FULL_LIST_TTL_MS = 24 * 60 * 60_000;
const LIST_TTL_MS = 10 * 60_000;
const DATASET_KEY = 'dataset';
const STATUS_KEY = 'refreshStatus';
const SAVE_EVERY_MS = 60_000;

const MEM = globalThis.__GB_QUALITY_LOADER || (globalThis.__GB_QUALITY_LOADER = { brands: null, brandsAt: 0, running: null, last: null });

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function windows(from, to) {
  const out = [];
  for (let start = from; start <= to; start += WINDOW_MS + 1) out.push([start, Math.min(to, start + WINDOW_MS)]);
  return out;
}

function almatyDay(ms) {
  return new Date(ms + 5 * 3_600_000).toISOString().slice(0, 10);
}
function dayInt(ms) {
  return Number(almatyDay(ms).replace(/-/g, ''));
}
// Almaty calendar days [{ day, ge, le }] covering [from, to].
function dayWindows(from, to) {
  const out = [];
  let ge = Date.parse(`${almatyDay(from)}T00:00:00+05:00`);
  while (ge <= to) {
    out.push({ day: dayInt(ge), ge, le: Math.min(to, ge + DAY_MS - 1) });
    ge += DAY_MS;
  }
  return out;
}

function n(v) {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? x : 0;
}

// Only fields needed for metrics. Customer: «Имя Ф» only.
function normalizeOrder(order) {
  const a = (order && order.attributes) || {};
  const kd = a.kaspiDelivery && typeof a.kaspiDelivery === 'object' ? a.kaspiDelivery : {};
  return {
    id: String(order && order.id || ''),
    code: String(a.code || ''),
    createdAt: n(a.creationDate),
    state: String(a.state || ''),
    status: String(a.status || ''),
    reason: String(a.cancellationReason || '').trim(),
    kd: a.isKaspiDelivery === true,
    planTransfer: n(kd.courierTransmissionPlanningDate || a.courierTransmissionPlanningDate),
    transfer: n(kd.courierTransmissionDate || a.courierTransmissionDate),
    plannedDelivery: n(a.plannedDeliveryDate),
    completedAt: n(a.completionDate),
    preOrder: a.preOrder === true,
    deliveryMode: String(a.deliveryMode || ''),
    total: n(a.totalPrice),
    buyer: buyerLabel(a.customer),
  };
}

// ---------- items (entries) ----------

async function productForEntry(entry, token, products) {
  const masterId = entry && entry.relationships && entry.relationships.product && entry.relationships.product.data
    ? String(entry.relationships.product.data.id || '') : '';
  if (masterId && products[masterId]) return products[masterId];
  let merchant = null;
  let master = null;
  if (masterId) {
    try { merchant = await kaspiGet(`/masterproducts/${encodeURIComponent(masterId)}/merchantProduct`, token); } catch { /* fallback below */ }
  }
  if (!merchant) {
    try { master = await kaspiGet(`/orderentries/${encodeURIComponent(entry.id)}/product`, token); } catch { /* keep entry data */ }
    const id = master && master.data && master.data.id;
    if (id) {
      try { merchant = await kaspiGet(`/masterproducts/${encodeURIComponent(id)}/merchantProduct`, token); } catch { /* no SKU */ }
    }
  }
  const ma = (merchant && merchant.data && merchant.data.attributes) || {};
  const pa = (master && master.data && master.data.attributes) || {};
  const result = { sku: String(ma.code || pa.code || '').trim(), name: String(ma.name || pa.name || '').trim() };
  if (masterId && result.sku) products[masterId] = result;
  return result;
}

async function loadItems(order, token, products) {
  const payload = await kaspiGet(`/orders/${encodeURIComponent(order.id)}/entries`, token);
  const entries = Array.isArray(payload && payload.data) ? payload.data : [];
  return mapLimit(entries, 3, async (entry) => {
    const a = entry.attributes || {};
    const offer = a.offer && typeof a.offer === 'object' ? a.offer : {};
    const product = await productForEntry(entry, token, products);
    return {
      sku: product.sku || String(offer.code || a.code || '').trim(),
      name: String(offer.name || product.name || a.name || 'Товар').trim().slice(0, 200),
      qty: Math.max(1, Number(a.quantity) || 1),
      price: n(a.totalPrice),
      catCode: String(a.category && a.category.code || ''),
      catTitle: String(a.category && a.category.title || ''),
    };
  });
}

// Bad-event candidates first (they drive the breakdown), then newest first.
function itemPriority(o, now) {
  if (['CANCELLED', 'CANCELLING', 'RETURNED', 'KASPI_DELIVERY_RETURN_REQUESTED'].includes(o.status)) return 0;
  if (o.kd && o.planTransfer && o.planTransfer < now && (!o.transfer || o.transfer > o.planTransfer)) return 0;
  return 1;
}

// ---------- brands from the warehouse Google Sheet ----------

// «Каспи для добавления»: A = SKU, B = name, C = brand (same sheet that the
// old quality-control screen used).
async function sheetBrands(force = false) {
  if (!force && MEM.brands && Date.now() - MEM.brandsAt < 10 * 60_000) return MEM.brands;
  const map = new Map();
  try {
    const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(SHEET_ID)}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent('Каспи для добавления')}&tq=${encodeURIComponent('select A,C where A is not null')}`;
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    for (const [sku, brand] of dataTest.parseCsv(await res.text())) {
      const key = String(sku || '').replace(/\s+x\d+$/i, '').trim().toUpperCase();
      if (key && brand && !/АРТИКУЛ|MODEL|SKU/i.test(key)) map.set(key, String(brand).trim());
    }
    MEM.brands = map;
    MEM.brandsAt = Date.now();
  } catch (error) {
    console.warn('Quality: brand sheet unavailable', error.message);
    if (MEM.brands) return MEM.brands;
  }
  return map;
}

// ---------- dataset ----------

async function readDataset({ anySchema = false } = {}) {
  const entry = await store.get(DATASET_KEY, { maxMemoryAgeMs: 30_000 });
  const value = entry && entry.value;
  // Older schema: items are reused by the loader, but metrics wait for v2.
  if (!value || !Array.isArray(value.orders) || (!anySchema && value.schema !== SCHEMA)) return null;
  return value;
}

async function listAll(token, from, to, { activeFrom = to - 28 * DAY_MS } = {}) {
  const tasks = [];
  for (const state of DAILY_STATES) for (const w of dayWindows(from, to)) tasks.push({ state: state || undefined, ge: w.ge, le: w.le, day: w.day });
  for (const state of ACTIVE_STATES) for (const [ge, le] of windows(Math.max(from, activeFrom), to)) tasks.push({ state, ge, le, day: 0 });
  const errors = [];
  const lists = await mapLimit(tasks, 4, async (task, i) => {
    if (i) await sleep(60);
    try {
      return await listOrders(token, { state: task.state, ge: task.ge, le: task.le });
    } catch (error) {
      errors.push(`${task.state || 'без state'} ${task.day || ''}: ${error.status ? `HTTP ${error.status}` : error.message}`);
      return null;
    }
  });
  return { lists, tasks, errors };
}

// One refresh step. Returns progress; call again until complete.
async function refresh({ token, deadline = Date.now() + 230_000, forceList = false, now = Date.now() } = {}) {
  if (!token) throw new Error('Kaspi API токен не настроен (KASPI_API_TOKEN в Vercel)');
  const started = Date.now();
  const previous = (await readDataset({ anySchema: true })) || { schema: SCHEMA, orders: [], products: {}, listedAt: 0 };
  const products = { ...(previous.products || {}) };
  const byId = new Map(previous.orders.map((o) => [o.id, o]));
  const from = now - RANGE_DAYS * DAY_MS;
  let listErrors = [];
  let listedAt = previous.listedAt || 0;

  // Datasets saved before order.buyer existed need one full listing.
  let buyers = previous.orders.length ? previous.buyers || 0 : BUYERS;
  const needBuyers = buyers !== BUYERS;
  let fullListedAt = previous.fullListedAt || 0;
  if (forceList || !listedAt || now - listedAt > LIST_TTL_MS || previous.schema !== SCHEMA) {
    const full = forceList || !fullListedAt || now - fullListedAt > FULL_LIST_TTL_MS || needBuyers || previous.schema !== SCHEMA;
    const listFrom = full ? from : now - RECENT_DAYS * DAY_MS;
    const { lists, tasks, errors } = await listAll(token, listFrom, now);
    listErrors = errors;
    const fromDay = dayInt(from);
    const seenIds = new Set();
    lists.forEach((list, i) => {
      if (!list) return;
      const day = tasks[i].day;
      for (const raw of list) {
        const o = normalizeOrder(raw);
        if (!o.id) continue;
        seenIds.add(o.id);
        const old = byId.get(o.id);
        const days = new Set(old && Array.isArray(old.days) ? old.days : []);
        if (day) days.add(day);
        else if (!days.size && o.createdAt) days.add(dayInt(o.createdAt));
        // Kaspi moves courierTransmissionPlanningDate when a transfer is
        // rescheduled; keep the earliest plan ever seen as the original one.
        const seen = [old && old.planOrig, old && old.planTransfer, o.planTransfer].filter((x) => x > 0);
        byId.set(o.id, {
          ...o,
          days: [...days].filter((d) => d >= fromDay).sort((a, b) => a - b),
          planOrig: seen.length ? Math.min(...seen) : 0,
          items: old && Array.isArray(old.items) ? old.items : null,
        });
      }
    });
    // A clean full listing is authoritative: orders Kaspi no longer returns go.
    if (full && !errors.length) for (const id of [...byId.keys()]) if (!seenIds.has(id)) byId.delete(id);
    // Drop orders that have no Kaspi day inside the range any more.
    for (const [id, o] of byId) {
      const lastDay = Array.isArray(o.days) && o.days.length ? o.days[o.days.length - 1] : dayInt(o.createdAt || 0);
      if (lastDay < fromDay) byId.delete(id);
    }
    listedAt = now;
    if (full && !errors.length) { fullListedAt = now; buyers = BUYERS; }
  }

  const snapshot = () => {
    const orders = [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
    const remaining = orders.filter((o) => !Array.isArray(o.items)).length;
    return { orders, remaining, dataset: { schema: SCHEMA, orders, products, listedAt, fullListedAt, buyers, rangeFrom: from, rangeTo: now, complete: remaining === 0, listErrors, updatedAt: Date.now() } };
  };
  const status = async (phase, extra = {}) => {
    const { orders, remaining } = snapshot();
    const row = { phase, at: new Date().toISOString(), startedAt: new Date(started).toISOString(), orders: orders.length, itemsRemaining: remaining, listErrors, ...extra };
    console.log('Quality refresh', JSON.stringify(row));
    await store.set(STATUS_KEY, row);
  };

  // Save right after listing so the step is never lost to a timeout.
  if (listedAt === now) {
    await store.set(DATASET_KEY, snapshot().dataset);
    await status('listed');
  }

  const pending = [...byId.values()].filter((o) => !Array.isArray(o.items))
    .sort((a, b) => itemPriority(a, now) - itemPriority(b, now) || b.createdAt - a.createdAt);
  let loaded = 0;
  let itemErrors = 0;
  let lastSave = Date.now();
  let saving = null;
  await mapLimit(pending, 6, async (o) => {
    if (Date.now() > deadline) return;
    try {
      o.items = await loadItems(o, token, products);
      loaded += 1;
    } catch (error) {
      itemErrors += 1;
      if (error.status === 401 || error.status === 403) throw error;
    }
    if (!saving && Date.now() - lastSave > SAVE_EVERY_MS) {
      lastSave = Date.now();
      saving = store.set(DATASET_KEY, snapshot().dataset).then(() => status('items', { itemsLoaded: loaded, itemErrors })).finally(() => { saving = null; });
    }
  });
  if (saving) await saving;

  const { orders, remaining, dataset } = snapshot();
  const saved = await store.set(DATASET_KEY, dataset);
  const progress = {
    ok: true,
    complete: remaining === 0,
    orders: orders.length,
    itemsLoaded: loaded,
    itemsRemaining: remaining,
    itemErrors,
    listErrors,
    persisted: saved.persisted,
    persistError: saved.reason || '',
    ms: Date.now() - started,
  };
  await status(remaining === 0 ? 'complete' : 'step-done', { itemsLoaded: loaded, itemErrors, persisted: saved.persisted, persistError: saved.reason || '' });
  MEM.last = { ...progress, at: new Date().toISOString() };
  return progress;
}

module.exports = {
  DATASET_KEY,
  RANGE_DAYS,
  LIST_STATES,
  STATES,
  normalizeOrder,
  readDataset,
  refresh,
  sheetBrands,
  windows,
  STATUS_KEY,
  BUYERS,
  lastRun: () => MEM.last,
  __test: { listAll, dayWindows },
};
