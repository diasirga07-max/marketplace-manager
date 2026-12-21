'use strict';

// «Состав заказа» API. Served by api/data.js with module=sostav, behind GB_ACCESS_CODE.
//   GET  op=health
//   GET  op=find&code=1167905152          заказ и его товары (свежо из Kaspi, без кэша)
//   POST op=change {code, entryId, remainedQuantity, reason, notes, consent:true}
//        уменьшить количество товара в заказе (0 — убрать товар). Kaspi Shop API:
//        POST /orderEntryCancelOperation. Перед записью заказ перечитывается из Kaspi
//        и изменение проверяется заново (накладная, остаток, не все товары сразу).
//   GET  op=watch[&force=1]               заказы, где есть отслеживаемые артикулы (ручки за 10 ₸ и т.п.)
//   POST op=watch-skus {skus}             сохранить список отслеживаемых артикулов (GB_Sostav)

const { internal } = require('../grants-data-service');
const core = require('./core');
const watch = require('./watch');

const KASPI_BASE = String(process.env.KASPI_API_BASE_URL || 'https://kaspi.kz/shop/api/v2').replace(/\/$/, '');
const POST_TIMEOUT_MS = 25_000;

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.end(JSON.stringify(data));
}

function readBody(req) {
  let value = req.body || {};
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = {}; }
  }
  return value && typeof value === 'object' ? value : {};
}

function errorText(error) {
  return String((error && error.message) || error || 'Ошибка')
    .replace(/X-Auth-Token\s*[:=]\s*\S+/gi, 'X-Auth-Token: ***')
    .slice(0, 400);
}

// Запись в Kaspi — одна попытка, без автоповтора: повтор решает человек, увидев ответ.
async function kaspiPost(path, body, token) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), POST_TIMEOUT_MS);
  try {
    const response = await globalThis.fetch(`${KASPI_BASE}${path}`, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.api+json',
        'Content-Type': 'application/vnd.api+json',
        'X-Auth-Token': token,
      },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: ctrl.signal,
    });
    const text = await response.text();
    let payload = {};
    try { payload = text ? JSON.parse(text) : {}; } catch { payload = {}; }
    if (!response.ok) {
      const detail = payload?.errors?.[0]?.detail || payload?.errors?.[0]?.title || payload?.message || payload?.error || '';
      const error = new Error(`Kaspi не принял изменение (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
      error.status = response.status;
      throw error;
    }
    return payload;
  } catch (error) {
    if (error && error.name === 'AbortError') {
      throw new Error('Kaspi не ответил за 25 секунд. Обновите заказ и проверьте, применилось ли изменение, прежде чем повторять');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function forgetCachedEntries(orderId) {
  const state = globalThis.__GRANTS_BOOK_DATA_V14;
  if (state && state.entry && typeof state.entry.delete === 'function') state.entry.delete(orderId);
}

async function findOrder(token, candidates) {
  for (const code of candidates) {
    const q = new URLSearchParams();
    q.set('filter[orders][code]', code);
    q.set('page[number]', '0');
    q.set('page[size]', '20');
    const payload = await internal.kaspiGet(`/orders?${q.toString()}`, token);
    const order = core.pickOrder(payload && payload.data, candidates);
    if (order) return order;
  }
  return null;
}

async function loadOrder(token, rawCode) {
  const candidates = core.codeCandidates(rawCode);
  if (!candidates.length) {
    const error = new Error('Введите номер заказа Kaspi — только цифры');
    error.httpStatus = 400;
    throw error;
  }
  const order = await findOrder(token, candidates);
  if (!order) return null;
  // Состав читаем мимо общего кэша: после изменения он должен быть свежим.
  const payload = await internal.kaspiGet(`/orders/${encodeURIComponent(order.id)}/entries`, token);
  const entries = Array.isArray(payload && payload.data) ? payload.data : [];
  const warnings = [];
  let catalog;
  try {
    catalog = await internal.loadCatalog();
  } catch (error) {
    catalog = { bySku: new Map() };
    warnings.push('Прайс KASPI недоступен: названия и фото взяты из Kaspi');
  }
  const enriched = await internal.mapLimit(entries, 4, (entry) => internal.enrichEntry(entry, token, catalog));
  const items = enriched.map((it) => ({
    entryId: String(it.entryId || ''),
    sku: it.sku,
    name: it.name,
    quantity: it.quantity,
    basePrice: it.basePrice,
    totalPrice: it.totalPrice,
    photo: it.photo,
  }));
  return { order: core.snapshot(order), items, warnings };
}

async function change(token, body) {
  const loaded = await loadOrder(token, body.code);
  if (!loaded) return { status: 404, data: { ok: false, error: 'Заказ не найден в Kaspi' } };
  if (!loaded.order.editable) {
    return { status: 409, data: { ok: false, error: loaded.order.why, order: loaded.order, items: loaded.items } };
  }
  const checked = core.validateChange(loaded.items, {
    entryId: body.entryId,
    remainedQuantity: body.remainedQuantity,
    reason: body.reason,
    notes: body.notes,
    consent: body.consent === true,
  });
  if (!checked.ok) {
    return { status: 400, data: { ok: false, error: checked.error, order: loaded.order, items: loaded.items } };
  }
  const item = loaded.items.find((it) => it.entryId === checked.entryId);
  const result = await kaspiPost('/orderEntryCancelOperation', core.cancelBody(checked), token);
  forgetCachedEntries(loaded.order.id);
  watch.forget();
  console.info('sostav change', {
    code: loaded.order.code,
    sku: item && item.sku,
    from: item && item.quantity,
    to: checked.remainedQuantity,
    reason: checked.reason,
  });
  let after = null;
  try {
    after = await loadOrder(token, loaded.order.code);
  } catch {
    // Изменение уже отправлено: если перечитать не вышло, раздел попросит обновить заказ.
  }
  const now = after && after.items.find((it) => it.entryId === checked.entryId);
  return {
    status: 200,
    data: {
      ok: true,
      kaspiStatus: String(result?.data?.attributes?.status || ''),
      // Kaspi отвечает «INPROGRESS»: состав мог ещё не обновиться — тогда раздел перепроверит.
      applied: !now || Number(now.quantity) === checked.remainedQuantity,
      change: { entryId: checked.entryId, sku: item && item.sku, name: item && item.name, from: item && item.quantity, to: checked.remainedQuantity },
      order: after ? after.order : loaded.order,
      items: after ? after.items : loaded.items,
    },
  };
}

async function handler(req, res) {
  const query = req.query || {};
  const op = String(query.op || 'health');
  try {
    if (op === 'health') return send(res, 200, { ok: true, module: 'sostav', reasons: core.REASONS });
    const token = internal.tokenFromRequest(req);
    if (!token) return send(res, 503, { ok: false, error: 'KASPI_API_TOKEN не настроен на Vercel' });
    if (op === 'find') {
      if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'Только GET' });
      const loaded = await loadOrder(token, query.code);
      if (!loaded) return send(res, 404, { ok: false, error: 'Заказ не найден в Kaspi' });
      return send(res, 200, { ok: true, reasons: core.REASONS, ...loaded });
    }
    if (op === 'watch') {
      if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'Только GET' });
      return send(res, 200, { ok: true, ...(await watch.getWatch(token, String(query.force || '') === '1')) });
    }
    if (op === 'watch-skus') {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Только POST' });
      const result = await watch.saveSkus(readBody(req).skus);
      return send(res, result.ok ? 200 : 400, result);
    }
    if (op === 'change') {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Только POST' });
      const result = await change(token, readBody(req));
      return send(res, result.status, result.data);
    }
    return send(res, 404, { ok: false, error: 'Неизвестная операция' });
  } catch (error) {
    console.error('sostav failed', { op, error: error && error.message });
    return send(res, error && error.httpStatus ? error.httpStatus : 502, { ok: false, error: errorText(error) });
  }
}

function isPublic(req) {
  return String((req.query && req.query.op) || 'health') === 'health';
}

module.exports = { handler, isPublic, __test: { change, loadOrder, kaspiPost } };
