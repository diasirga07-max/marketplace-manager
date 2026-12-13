'use strict';

// «Приёмка заказов» API. Served by api/data.js with module=priemka, behind GB_ACCESS_CODE.
// Только чтение: ничего в Kaspi не меняет.
//   GET op=health
//   GET op=list[&force=1]                 дни с количеством заказов (без товаров)
//   GET op=day&day=YYYY-MM-DD|overdue|undated[&force=1]
//                                         заказы дня с товарами + сводка по товарам

const { internal } = require('../grants-data-service');
const core = require('./core');
const service = require('./service');

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.end(JSON.stringify(data));
}

function validDay(value) {
  return value === 'overdue' || value === 'undated' || core.isIsoDay(value);
}

async function handler(req, res) {
  const query = req.query || {};
  const op = String(query.op || 'health');
  const force = String(query.force || '') === '1';
  try {
    if (op === 'health') return send(res, 200, { ok: true, module: 'priemka' });
    if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'Только GET' });
    const token = internal.tokenFromRequest(req);
    if (!token) return send(res, 503, { ok: false, error: 'KASPI_API_TOKEN не настроен на Vercel' });
    if (op === 'list') {
      const list = await service.getList(token, force);
      const today = core.todayIso();
      return send(res, 200, {
        ok: true,
        summary: core.summarize(list.orders, today),
        count: list.orders.length,
        warnings: list.warnings,
        partial: list.partial,
        generatedAt: list.generatedAt,
      });
    }
    if (op === 'day') {
      const day = String(query.day || core.todayIso());
      if (!validDay(day)) return send(res, 400, { ok: false, error: 'Неверный день: нужен YYYY-MM-DD' });
      return send(res, 200, { ok: true, ...(await service.getDay(token, day, force)) });
    }
    return send(res, 404, { ok: false, error: 'Неизвестная операция' });
  } catch (error) {
    console.error('priemka failed', { op, error: error && error.message });
    return send(res, 502, { ok: false, error: (error && error.message) || 'Ошибка Kaspi API' });
  }
}

function isPublic(req) {
  return String((req.query && req.query.op) || 'health') === 'health';
}

module.exports = { handler, isPublic };
