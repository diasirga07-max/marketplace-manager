'use strict';

// module=profit — прибыль заказов (docs/profit.md).
//   GET  op=cron      Vercel Cron каждые 10 минут (CRON_SECRET): зафиксировать новые и завершённые заказы
//   POST op=estimate  { lines: [{ code, sku, qty, sales }] } → прибыль строк активных заказов (раздел «Заказы»)

const crypto = require('node:crypto');
const { internal } = require('../grants-data-service');
const { almatyDateIso } = require('../sales-core');
const core = require('./core');
const ledger = require('./ledger');

const MAX_LINES = 5000;
const ACTIVE_WINDOW_MS = 30 * 86_400_000;

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.end(JSON.stringify(data));
}

function cronAuthorized(req) {
  const secret = String(process.env.CRON_SECRET || '').trim();
  if (!secret) return false;
  const headers = req.headers || {};
  const hash = (value) => crypto.createHash('sha256').update(String(value)).digest();
  return crypto.timingSafeEqual(hash(headers.authorization || headers.Authorization || ''), hash(`Bearer ${secret}`));
}

async function estimate(input) {
  const lines = (Array.isArray(input) ? input : []).slice(0, MAX_LINES).map((line) => ({
    code: core.codeKey(line && line.code),
    sku: String((line && line.sku) || ''),
    qty: Math.max(0, Number(line && line.qty) || 0),
    sales: Math.max(0, Number(line && line.sales) || 0),
  }));
  const now = Date.now();
  const [catalog, consumables, book] = await Promise.all([
    internal.loadCatalog(),
    ledger.packagingContext(),
    ledger.load([{ ge: now - ACTIVE_WINDOW_MS, le: now }]),
  ]);
  const orders = new Map();
  lines.forEach((line, index) => orders.set(line.code, [...(orders.get(line.code) || []), index]));
  const out = new Array(lines.length);
  for (const [code, indexes] of orders) {
    const result = core.estimateOrder({
      entry: book.get(code), items: indexes.map((i) => lines[i]), catalog, consumables,
      dateIso: almatyDateIso(now), deliveryTariff: internal.deliveryTariff,
    });
    indexes.forEach((index, i) => { out[index] = result[i]; });
  }
  return { ok: true, lines: out, warning: book.warning };
}

async function handler(req, res) {
  const op = String((req.query && req.query.op) || '');
  try {
    if (op === 'cron') {
      if (!cronAuthorized(req)) return send(res, 401, { ok: false, error: 'Нужен CRON_SECRET' });
      const token = internal.tokenFromRequest(req);
      if (!token) return send(res, 401, { ok: false, error: 'Kaspi API токен не настроен' });
      const result = await ledger.cron(token);
      console.log('[PROFIT] cron', JSON.stringify(result));
      return send(res, result.ok ? 200 : 503, result);
    }
    if (op === 'estimate' && req.method === 'POST') {
      let body = req.body || {};
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
      return send(res, 200, await estimate(body && body.lines));
    }
    return send(res, 404, { ok: false, error: 'Неизвестная операция' });
  } catch (error) {
    console.error('Profit API failed', { op, error: error && error.message });
    return send(res, 500, { ok: false, error: (error && error.message) || 'Ошибка сервера' });
  }
}

const isPublic = (req) => Boolean(req.query && req.query.op === 'cron'); // cron сам проверяет CRON_SECRET

module.exports = { handler, isPublic, __test: { estimate } };
