'use strict';

// «Приёмка заказов» API. Served by api/data.js with module=priemka, behind GB_ACCESS_CODE.
//   GET op=health
//   GET op=list[&force=1]                 дни с количеством заказов (без товаров)
//   GET op=day&day=YYYY-MM-DD|overdue|undated[&force=1][&lite=1]
//                                         заказы дня с товарами + сводка по товарам
//                                         (lite=1 — без товаров, мгновенно)
// Перенос «Планируемой даты прибытия» — через воркер входа в кабинет Kaspi (kaspi-cabinet-worker,
// KASPI_WORKER_URL): в Kaspi Shop API переноса нет, он есть только в кабинете продавца.
//   POST op=dates {codes}                 на какие даты Kaspi даёт перенести (у каждого заказа свои)
//   POST op=postpone {code, days, date}   перенести; воркер перед записью перечитывает даты

const { internal } = require('../grants-data-service');
const core = require('./core');
const service = require('./service');
const { kaspiWorkerSecret } = require('../kaspi-worker-secret');

const WORKER_TIMEOUT = { dates: 170_000, postpone: 90_000 };

function workerConfig() {
  const url = String(process.env.KASPI_WORKER_URL || '').trim().replace(/\/+$/, '');
  const secret = kaspiWorkerSecret();
  return { url, secret, configured: Boolean(url && secret) };
}

function readBody(req) {
  let value = req.body || {};
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = {}; }
  }
  return value && typeof value === 'object' ? value : {};
}

// Сайт ничего не хранит: запрос сразу уходит воркеру, ответ — обратно в раздел.
async function callWorker(op, payload, fetchImpl = globalThis.fetch) {
  const cfg = workerConfig();
  if (!cfg.configured) {
    return { status: 503, data: { ok: false, code: 'WORKER_OFF', error: 'Сервер входа в кабинет Kaspi не подключён к сайту (нет KASPI_WORKER_URL на Vercel)' } };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), WORKER_TIMEOUT[op]);
  try {
    const response = await fetchImpl(`${cfg.url}${op === 'dates' ? '/postpone/dates' : '/postpone'}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
      cache: 'no-store',
    });
    let data = {};
    try { data = await response.json(); } catch { data = {}; }
    if (response.status === 401) return { status: 502, data: { ok: false, code: 'WORKER_AUTH', error: 'Воркер не принял секрет сайта: проверьте GB_ACCESS_CODE на воркере и на Vercel' } };
    if (!response.ok) return { status: 502, data: { ok: false, code: data.code || 'WORKER_ERROR', error: data.error || `Воркер ответил HTTP ${response.status}` } };
    return { status: 200, data };
  } catch (error) {
    const aborted = error && error.name === 'AbortError';
    return { status: 504, data: { ok: false, code: 'WORKER_TIMEOUT', error: aborted ? 'Воркер не ответил вовремя — попробуйте ещё раз' : `Воркер недоступен: ${(error && error.message) || error}` } };
  } finally {
    clearTimeout(timer);
  }
}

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
    if (op === 'dates' || op === 'postpone') {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Только POST' });
      const body = readBody(req);
      const payload = op === 'dates'
        ? { codes: Array.isArray(body.codes) ? body.codes.slice(0, 400).map(String) : [] }
        : { code: String(body.code || ''), days: Number(body.days), date: String(body.date || '') };
      const result = await callWorker(op, payload, handler.fetchImpl);
      return send(res, result.status, result.data);
    }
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
        postpone: { server: workerConfig().configured },
      });
    }
    if (op === 'day') {
      const day = String(query.day || core.todayIso());
      if (!validDay(day)) return send(res, 400, { ok: false, error: 'Неверный день: нужен YYYY-MM-DD' });
      const lite = String(query.lite || '') === '1';
      return send(res, 200, { ok: true, ...(await service.getDay(token, day, force, { lite })) });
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
