'use strict';

// «Заказы с отслеживаемыми товарами» для раздела «Состав заказа».
// Активные заказы за 13 дней берутся из общего списка сайта (internal.getOrders, тот же кэш, что у «Заказов»);
// предзаказы Kaspi Доставки старше — отдельно, окнами по 14 дней до 42 дней назад (как в «Приёмке заказов»).
// Список артикулов хранится в GB_Sostav (ключ watch), по умолчанию — core.DEFAULT_WATCH_SKUS.

const { internal } = require('../grants-data-service');
const core = require('./core');
const store = require('./store');

const DAY_MS = 86_400_000;
const WINDOW_MS = 14 * DAY_MS;
const OLDER_WINDOWS = 2; // 14–28 и 28–42 дня назад
const TTL_MS = 60_000;
const KEY = 'watch';

const STATE = globalThis.__GB_SOSTAV_WATCH_V1 ||
  (globalThis.__GB_SOSTAV_WATCH_V1 = { key: '', at: 0, value: null, promise: null });

function errorText(error) {
  return String((error && error.message) || error || 'Ошибка').slice(0, 300);
}

async function getSkus() {
  try {
    const saved = await store.getValue(KEY, null, { deadline: 4_000 });
    const list = core.parseSkuList(saved && saved.skus);
    if (list.length) return { skus: list, saved: true };
  } catch (error) {
    console.warn('sostav watch list unavailable', { error: errorText(error) });
  }
  return { skus: [...core.DEFAULT_WATCH_SKUS], saved: false };
}

async function saveSkus(value) {
  const skus = core.parseSkuList(value);
  if (!skus.length) return { ok: false, error: 'Список пустой: впишите хотя бы один артикул' };
  const result = await store.set(KEY, { skus, savedAt: Date.now() });
  STATE.at = 0;
  STATE.value = null;
  return { ok: true, skus, persisted: Boolean(result && result.persisted), note: result && !result.persisted ? result.reason : '' };
}

const stageEditable = (stage) => stage !== 'Передача';

// Строки общего списка заказов (по одной на товар) → заказы.
function ordersFromRows(rows) {
  const byCode = new Map();
  for (const row of rows || []) {
    const code = String(row.orderCode || '').replace(/-\d+$/, '');
    if (!code) continue;
    let order = byCode.get(code);
    if (!order) {
      const editable = stageEditable(row.stage);
      order = { code, stage: row.stage || '—', editable, why: editable ? '' : 'Накладная уже сформирована', items: [] };
      byCode.set(code, order);
    }
    order.items.push({
      entryId: String(row.entryId || ''),
      sku: row.sku,
      name: row.name,
      quantity: row.quantity,
      basePrice: row.basePrice,
      totalPrice: row.totalPrice,
      photo: row.photo,
    });
  }
  return byCode;
}

async function olderPreorders(token, known, warnings, now) {
  const windows = [];
  for (let i = 1; i <= OLDER_WINDOWS; i += 1) {
    windows.push({ ge: now - (i + 1) * WINDOW_MS + 1, le: now - i * WINDOW_MS });
  }
  const lists = await internal.mapLimit(windows, OLDER_WINDOWS, async (w) => {
    try {
      return await internal.listOrders(token, { state: 'KASPI_DELIVERY', status: 'ACCEPTED_BY_MERCHANT', ge: w.ge, le: w.le });
    } catch (error) {
      warnings.push(`Kaspi не отдал старые предзаказы: ${errorText(error)}`);
      return [];
    }
  });
  const fresh = [];
  for (const order of lists.flat()) {
    const a = (order && order.attributes) || {};
    const kd = a.kaspiDelivery && typeof a.kaspiDelivery === 'object' ? a.kaspiDelivery : {};
    if (Number(kd.courierTransmissionDate || a.courierTransmissionDate || 0) > 0) continue; // уже у Kaspi
    const snap = core.snapshot(order);
    if (!snap.code || known.has(snap.code)) continue;
    known.add(snap.code);
    fresh.push({ order, snap });
  }
  if (!fresh.length) return [];
  let catalog;
  try {
    catalog = await internal.loadCatalog();
  } catch {
    catalog = { bySku: new Map() };
  }
  let failed = 0;
  const out = await internal.mapLimit(fresh, 6, async ({ order, snap }) => {
    try {
      const payload = await internal.orderEntries(order.id, token);
      const entries = Array.isArray(payload && payload.data) ? payload.data : [];
      const items = await internal.mapLimit(entries, 4, (entry) => internal.enrichEntry(entry, token, catalog));
      return {
        code: snap.code,
        stage: snap.statusLabel,
        editable: snap.editable,
        why: snap.why,
        items: items.map((it) => ({ entryId: String(it.entryId || ''), sku: it.sku, name: it.name, quantity: it.quantity, basePrice: it.basePrice, totalPrice: it.totalPrice, photo: it.photo })),
      };
    } catch {
      failed += 1;
      return null;
    }
  });
  if (failed) warnings.push(`Не удалось прочитать товары ${failed} старых предзаказов — обновите позже.`);
  return out.filter(Boolean);
}

async function scan(token, skus, now = Date.now()) {
  const warnings = [];
  let recent = new Map();
  try {
    const payload = await internal.getOrders(token);
    recent = ordersFromRows(payload && payload.rows);
  } catch (error) {
    warnings.push(`Kaspi не отдал активные заказы: ${errorText(error)}`);
  }
  const known = new Set(recent.keys());
  const older = await olderPreorders(token, known, warnings, now);
  const orders = core.watchedOrders([...recent.values(), ...older], skus);
  return {
    orders,
    totals: {
      orders: orders.length,
      editable: orders.filter((o) => o.editable).length,
      units: orders.reduce((sum, o) => sum + o.watchedQty, 0),
    },
    warnings,
    partial: warnings.length > 0,
    generatedAt: new Date(now).toISOString(),
  };
}

async function getWatch(token, force = false) {
  const { skus, saved } = await getSkus();
  const key = skus.map(core.normSku).sort().join(',');
  if (!force && STATE.value && STATE.key === key && Date.now() - STATE.at < TTL_MS) {
    return { ...STATE.value, skus, saved, cached: true };
  }
  if (!force && STATE.promise && STATE.key === key) return { ...(await STATE.promise), skus, saved };
  STATE.key = key;
  const promise = scan(token, skus)
    .then((value) => {
      if (!value.partial) {
        STATE.value = value;
        STATE.at = Date.now();
      }
      return value;
    })
    .finally(() => { if (STATE.promise === promise) STATE.promise = null; });
  STATE.promise = promise;
  return { ...(await promise), skus, saved };
}

function forget() {
  STATE.at = 0;
  STATE.value = null;
}

module.exports = { forget, getSkus, getWatch, ordersFromRows, saveSkus, scan, __state: STATE };
