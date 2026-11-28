'use strict';

// «Отзывы»: reading delivered orders from Kaspi Shop API.
// Uses the existing Kaspi client (lib/grants-data-service.js → internal) and KASPI_API_TOKEN.

const DAY_MS = 86_400_000;
const LIST_WINDOW_DAYS = 14;   // Kaspi filters by creationDate only → look back 14 days…
const DELIVERED_WINDOW_DAYS = 3; // …and keep orders delivered (completionDate) in the last 3 days.

let core = null;
function kaspiCore() {
  if (!core) core = require('../grants-data-service').internal;
  return core;
}

function token() {
  return String(process.env.KASPI_API_TOKEN || '').trim();
}

function configured() {
  return Boolean(token());
}

function notConfigured() {
  const error = new Error('KASPI_API_TOKEN не настроен');
  error.code = 'not_configured';
  return error;
}

const firstData = (payload) => (Array.isArray(payload && payload.data) ? payload.data[0] : payload && payload.data) || null;

// Why an order must not get a review request (empty string → it may).
function skipReason(attributes) {
  const a = attributes || {};
  const status = String(a.status || '').toUpperCase();
  const state = String(a.state || '').toUpperCase();
  if (status !== 'COMPLETED') return `статус ${status || 'неизвестен'}`;
  if (/RETURN/.test(state) || /RETURN/.test(status)) return 'возврат';
  if (a.cancellationReason) return 'отмена';
  if (a.returnedToWarehouse || a.isReturned) return 'возврат';
  return '';
}

function customerFirstName(attributes) {
  const c = (attributes && attributes.customer) || {};
  const first = String(c.firstName || '').trim();
  if (first) return first;
  return String(c.name || '').trim().split(/\s+/)[0] || '';
}

// Kaspi product code (the number at the end of kaspi.kz/shop/p/…-117155763/).
// Primary: masterproduct attributes.code. Fallback: numeric prefix of the merchant SKU
// ("146453310_166683933" → "146453310"), flagged so the probe shows which one was used.
function pickProductCode({ product, merchant }) {
  const p = String(product && product.attributes && product.attributes.code || '').trim();
  if (/^\d+$/.test(p)) return { productCode: p, codeSource: 'masterproduct.code' };
  const m = String(merchant && merchant.attributes && merchant.attributes.code || '').trim();
  const prefix = m.match(/^(\d{5,})(?:_|$)/);
  if (prefix) return { productCode: prefix[1], codeSource: 'merchantProduct.code (префикс)' };
  return { productCode: '', codeSource: '' };
}

async function entryItems(orderId, kaspiToken) {
  const k = kaspiCore();
  const payload = await k.orderEntries(orderId, kaspiToken);
  const entries = Array.isArray(payload && payload.data) ? payload.data : [];
  return k.mapLimit(entries, 3, async (entry) => {
    let product = null;
    let merchant = null;
    try { product = firstData(await k.entryProduct(entry.id, kaspiToken)); } catch { /* fallback below */ }
    const masterId = (product && product.id) || (entry.relationships && entry.relationships.product && entry.relationships.product.data && entry.relationships.product.data.id) || '';
    if (masterId) {
      try { merchant = firstData(await k.merchantProduct(masterId, kaspiToken)); } catch { /* optional */ }
    }
    const attrs = entry.attributes || {};
    const name = String((product && product.attributes && product.attributes.name) || (merchant && merchant.attributes && merchant.attributes.name) || (attrs.offer && attrs.offer.name) || '').trim();
    return { name, quantity: Number(attrs.quantity) || 1, ...pickProductCode({ product, merchant }), _raw: { entry, product, merchant } };
  });
}

function stripRaw(items) {
  return items.map(({ _raw, ...rest }) => rest);
}

// Delivered (COMPLETED) orders of the last 3 days, with items. `known` = Set of order codes already
// stored: their entries are not fetched again.
async function deliveredOrders({ now = Date.now(), known = new Set() } = {}) {
  const kaspiToken = token();
  if (!kaspiToken) throw notConfigured();
  const k = kaspiCore();
  const listed = await k.listOrders(kaspiToken, {
    state: 'ARCHIVE',
    status: 'COMPLETED',
    ge: now - LIST_WINDOW_DAYS * DAY_MS,
    le: now,
  });
  const since = now - DELIVERED_WINDOW_DAYS * DAY_MS;
  const fresh = [];
  for (const order of listed) {
    const a = order.attributes || {};
    let completedAt = Number(a.completionDate) || 0;
    const code = String(a.code || '').trim();
    if (!code) continue;
    if (!completedAt) {
      try {
        const detail = firstData(await k.orderDetail(order.id, kaspiToken));
        completedAt = Number(detail && detail.attributes && detail.attributes.completionDate) || 0;
      } catch { /* treated as unknown below */ }
    }
    if (!completedAt || completedAt < since) continue;
    fresh.push({ order, code, completedAt });
  }

  const out = await k.mapLimit(fresh, 3, async ({ order, code, completedAt }) => {
    const a = order.attributes || {};
    const base = {
      code,
      orderId: order.id,
      createdAt: Number(a.creationDate) || 0,
      completedAt,
      firstName: customerFirstName(a),
      skip: skipReason(a),
    };
    if (known.has(code)) return { ...base, known: true };
    try {
      return { ...base, items: stripRaw(await entryItems(order.id, kaspiToken)) };
    } catch (error) {
      return { ...base, items: [], itemsError: error.message };
    }
  });
  return { listed: listed.length, orders: out };
}

// Fresh status of one order right before sending (it could have been returned since the scan).
async function currentState(code) {
  const kaspiToken = token();
  if (!kaspiToken) throw notConfigured();
  const k = kaspiCore();
  const q = new URLSearchParams({ 'filter[orders][code]': String(code), 'page[number]': '0', 'page[size]': '5' });
  const payload = await k.kaspiGet(`/orders?${q.toString()}`, kaspiToken);
  const order = (Array.isArray(payload && payload.data) ? payload.data : []).find((o) => String(o.attributes && o.attributes.code) === String(code));
  if (!order) return { found: false, skip: 'заказ не найден в Kaspi' };
  return { found: true, skip: skipReason(order.attributes), attributes: order.attributes };
}

// Diagnostics for 1–2 real orders: every candidate product code, with a kaspi.kz link to check by eye.
async function probe({ now = Date.now(), limit = 2 } = {}) {
  const kaspiToken = token();
  if (!kaspiToken) throw notConfigured();
  const k = kaspiCore();
  const listed = await k.listOrders(kaspiToken, { state: 'ARCHIVE', status: 'COMPLETED', ge: now - 7 * DAY_MS, le: now });
  const picked = listed
    .sort((x, y) => (Number(y.attributes && y.attributes.completionDate) || 0) - (Number(x.attributes && x.attributes.completionDate) || 0))
    .slice(0, Math.max(1, Math.min(5, limit)));
  const orders = [];
  for (const order of picked) {
    const a = order.attributes || {};
    const items = await entryItems(order.id, kaspiToken);
    orders.push({
      code: a.code,
      completionDate: a.completionDate || null,
      customerFields: Object.keys(a.customer || {}),
      firstName: customerFirstName(a),
      items: items.map((item) => {
        const { entry, product, merchant } = item._raw;
        const candidates = {
          'masterproduct.attributes.code': product && product.attributes && product.attributes.code,
          'masterproduct.id': product && product.id,
          'entry.relationships.product.id': entry.relationships && entry.relationships.product && entry.relationships.product.data && entry.relationships.product.data.id,
          'entry.attributes.offer.code': entry.attributes && entry.attributes.offer && entry.attributes.offer.code,
          'merchantProduct.attributes.code': merchant && merchant.attributes && merchant.attributes.code,
        };
        const check = {};
        for (const [field, value] of Object.entries(candidates)) {
          const m = String(value || '').match(/^(\d{5,})(?:_|$)/);
          if (m) check[field] = `https://kaspi.kz/shop/p/-${m[1]}/`;
        }
        return {
          name: item.name,
          chosen: { productCode: item.productCode, codeSource: item.codeSource },
          candidates,
          openToCheck: check,
          masterproductAttributeKeys: Object.keys((product && product.attributes) || {}),
          entryAttributeKeys: Object.keys(entry.attributes || {}),
        };
      }),
    });
  }
  return {
    ok: true,
    note: 'Откройте ссылки openToCheck: правильное поле то, чья ссылка открывает этот же товар. Выбранное поле — chosen.',
    orders,
  };
}

module.exports = { DELIVERED_WINDOW_DAYS, configured, currentState, deliveredOrders, pickProductCode, probe, skipReason };
