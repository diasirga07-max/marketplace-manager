'use strict';

// Diagnostics: calls every Flip method once and returns only the SHAPE of each
// response — keys, value types, array lengths — never the values themselves
// (no names, phones, prices or the key). Used to fit the parser to real data.
// GET /api/flip?op=probe (requires GB_ACCESS_CODE like every non-cron op).

const client = require('./client');
const { almatyDateIso } = require('../sales-core');
const periods = require('../analytics/periods');

const SAFE_STRING_KEYS = new Set(['supplierType', 'type', 'status', 'currency', 'kind', 'operationType']);
// Candidate catalog paths (GET only, no body, no parameters). Publicly documented methods do not exist, so these are
// guesses to be checked against the real API: categories, characteristics, products/produces (Flip calls a product
// a «produce», see produceId in /orders), brands. Nothing here changes data on Flip.
const CATALOG_GETS = [
  '/categories',
  '/attributes',
  '/products',
  '/produces',
  '/brands',
  '/categories/tree',
  '/catalog',
  '/catalog/categories',
  '/characteristics',
  '/properties',
  '/produce',
  '/goods',
  '/offers',
  '/publishers',
  '/manufacturers',
  '/dictionaries',
];
const PART_SIZE = 8; // one part fits the 60 s limit of api/cards.js even when every path times out

function shape(value, key = '', depth = 0) {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    if (!value.length) return '[] (пусто)';
    // Union of the first few elements' shapes, so optional fields show up.
    const merged = {};
    for (const item of value.slice(0, 20)) {
      const s = shape(item, key, depth + 1);
      if (s && typeof s === 'object') for (const [k, v] of Object.entries(s)) if (!(k in merged)) merged[k] = v;
      else if (!merged['*']) merged['*'] = s;
    }
    return { [`[${value.length}]`]: merged };
  }
  if (typeof value === 'object') {
    if (depth > 6) return 'object (глубже не показано)';
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = shape(v, k, depth + 1);
    return out;
  }
  if (typeof value === 'string') {
    if (SAFE_STRING_KEYS.has(key)) return `string = ${JSON.stringify(value.slice(0, 40))}`;
    if (/^\d{4}-\d{2}-\d{2}/.test(value)) return 'string (дата)';
    if (/^-?\d+(\.\d+)?$/.test(value)) return 'string (число)';
    return `string (${value.length} симв.)`;
  }
  return typeof value; // number / boolean: the value itself is not shown
}

async function call(label, fn) {
  const started = Date.now();
  try {
    const body = await fn();
    return { label, ok: true, ms: Date.now() - started, shape: shape(body) };
  } catch (error) {
    return { label, ok: false, ms: Date.now() - started, status: error.status || null, error: error.message };
  }
}

async function probe({ fetchImpl } = {}) {
  const today = almatyDateIso();
  const from = periods.addDays(today, -6);
  const results = [];
  results.push(await call('GET /orders?page=1&limit=100', () => client.request('/orders', { page: 1, limit: 100 }, { fetchImpl })));
  results.push(await call(`GET /statistics/sales ${from}..${today} (без include)`, () => client.fetchSales({ dateFrom: from, dateTo: today, fetchImpl })));
  results.push(await call('… include=summary', () => client.fetchSales({ dateFrom: from, dateTo: today, include: 'summary', fetchImpl })));
  results.push(await call('… include=items&page=1&limit=20', () => client.fetchSales({ dateFrom: from, dateTo: today, include: 'items', page: 1, limit: 20, fetchImpl })));
  const yesterday = periods.addDays(today, -1);
  results.push(await call(`… один день ${yesterday}, include=summary`, () => client.fetchSales({ dateFrom: yesterday, dateTo: yesterday, include: 'summary', fetchImpl })));
  return { ok: true, configured: client.configured(), range: { from, to: today }, results };
}

// Catalog discovery is intentionally read-only. Do not add mutations here until
// the real catalog contract has been observed and reviewed.
function shapeOnly(value, depth = 0) {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    if (!value.length) return '[] (пусто)';
    const merged = {};
    for (const item of value.slice(0, 20)) {
      const itemShape = shapeOnly(item, depth + 1);
      if (itemShape && typeof itemShape === 'object') {
        for (const [key, child] of Object.entries(itemShape)) if (!(key in merged)) merged[key] = child;
      } else if (!merged['*']) merged['*'] = itemShape;
    }
    return { [`[${value.length}]`]: merged };
  }
  if (typeof value === 'object') {
    if (depth > 6) return 'object (глубже не показано)';
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, shapeOnly(child, depth + 1)]));
  }
  if (typeof value === 'string') return `string (${value.length} симв.)`;
  return typeof value;
}

function verdict(status, paramError) {
  if (status === 200) return paramError ? 'метод есть, ошибка параметров' : 'метод есть (JSON)';
  if (status === 405) return 'путь есть, но не для GET (405)';
  if (status === 401) return 'ключ не принят (401)';
  if (status === 403) return 'доступ запрещён (403)';
  if (status === 404) return 'метода нет (404)';
  return status ? `HTTP ${status}` : 'не ответил или ответ не JSON';
}

// part: 1…parts — по PART_SIZE путей за вызов (UI вызывает части по очереди); без part — все пути.
// Только статус, тип ответа и форма (ключи и типы) — значения не возвращаются.
async function probeCatalog({ fetchImpl, pauseMs = 750, part } = {}) {
  const parts = Math.ceil(CATALOG_GETS.length / PART_SIZE);
  const n = Number(part);
  const paths = Number.isInteger(n) && n >= 1 && n <= parts ? CATALOG_GETS.slice((n - 1) * PART_SIZE, n * PART_SIZE) : CATALOG_GETS;
  const meta = { part: Number.isInteger(n) && n >= 1 && n <= parts ? n : null, parts, total: CATALOG_GETS.length };
  if (!client.configured()) return { ok: false, configured: false, error: 'FLIP_API_KEY не настроен в Vercel', results: [], ...meta };
  const results = [];
  for (let i = 0; i < paths.length; i += 1) {
    const path = paths[i];
    if (i && pauseMs > 0) await client.sleep(pauseMs);
    const started = Date.now();
    try {
      const response = await client.request(path, {}, { fetchImpl, returnResponse: true, retries: 1, timeoutMs: 4000 });
      const bodyError = client.bodyError(response.body);
      results.push({
        method: `GET ${path}`,
        status: response.status,
        contentType: response.contentType,
        ms: Date.now() - started,
        found: response.ok && !bodyError,
        exists: response.status === 200 || response.status === 405,
        verdict: verdict(response.status, Boolean(bodyError)),
        shape: shapeOnly(response.body),
      });
    } catch (error) {
      const status = Number(error && error.status) || null;
      results.push({
        method: `GET ${path}`,
        status,
        ms: Date.now() - started,
        found: false,
        exists: status === 405,
        verdict: verdict(status, false),
        shape: 'недоступен или ответ не JSON',
      });
    }
  }
  return { ok: true, configured: true, results, ...meta };
}

module.exports = { CATALOG_GETS, probe, probeCatalog, shape, shapeOnly };
