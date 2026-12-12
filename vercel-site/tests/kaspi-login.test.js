'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler } = require('../lib/kaspi-login/handler');

function invoke(handler, { method = 'GET', query = {}, body } = {}) {
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(v) { this.body = v; },
  };
  return Promise.resolve(handler({ method, query, body, headers: {} }, res)).then(() => ({ status: res.statusCode, json: JSON.parse(res.body) }));
}

function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) { saved[k] = process.env[k]; if (v == null) delete process.env[k]; else process.env[k] = v; }
  return Promise.resolve(fn()).finally(() => {
    for (const [k, v] of Object.entries(saved)) { if (v == null) delete process.env[k]; else process.env[k] = v; }
  });
}

const ENV = { KASPI_WORKER_URL: 'https://worker.example/', KASPI_WORKER_SECRET: 'sec-123' };

test('без KASPI_WORKER_URL баннер выключен, воркер не вызывается', () => withEnv({ KASPI_WORKER_URL: null, KASPI_WORKER_SECRET: null }, async () => {
  let calls = 0;
  const h = createHandler({ fetchImpl: async () => { calls += 1; } });
  const r = await invoke(h, { query: { op: 'status' } });
  assert.equal(r.json.configured, false);
  assert.equal(calls, 0);
}));

test('status: только нужные баннеру поля, секрет уходит в заголовке', () => withEnv(ENV, async () => {
  const seen = [];
  const h = createHandler({
    fetchImpl: async (url, opts) => {
      seen.push({ url, opts });
      return { status: 200, json: async () => ({ ok: true, status: 'code_needed', message: 'Введите код', expiresAt: 5, extra: 'не отдавать' }) };
    },
  });
  const r = await invoke(h, { query: { op: 'status' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.status, 'code_needed');
  assert.equal(r.json.extra, undefined);
  assert.equal(seen[0].url, 'https://worker.example/status');
  assert.equal(seen[0].opts.headers.Authorization, 'Bearer sec-123');
  assert.ok(!JSON.stringify(r.json).includes('sec-123'));
}));

test('code: проверка формата и передача воркеру', () => withEnv(ENV, async () => {
  const bodies = [];
  const h = createHandler({ fetchImpl: async (url, opts) => { bodies.push(JSON.parse(opts.body)); return { status: 200, json: async () => ({ ok: true, status: 'checking_code' }) }; } });
  assert.equal((await invoke(h, { method: 'GET', query: { op: 'code' } })).status, 405);
  assert.equal((await invoke(h, { method: 'POST', query: { op: 'code' }, body: { code: '1' } })).status, 400);
  const r = await invoke(h, { method: 'POST', query: { op: 'code' }, body: JSON.stringify({ code: ' 12 34 56 ' }) });
  assert.equal(r.json.ok, true);
  assert.deepEqual(bodies, [{ code: '123456' }]);
  assert.ok(!JSON.stringify(r.json).includes('123456'));
}));

test('воркер недоступен: понятная ошибка без подробностей запроса', () => withEnv(ENV, async () => {
  const h = createHandler({ fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  const r = await invoke(h, { query: { op: 'status' } });
  assert.equal(r.status, 502);
  assert.equal(r.json.status, 'offline');
}));

test('api/data.js отдаёт module=kaspi-login и закрывает его кодом доступа', () => withEnv({ GB_ACCESS_CODE: 'gb-code', ...ENV }, async () => {
  const data = require('../api/data');
  const denied = await invoke(data, { query: { module: 'kaspi-login', op: 'status' } });
  assert.equal(denied.status, 401);
  const health = await invoke(data, { query: { module: 'kaspi-login', op: 'health' } });
  assert.equal(health.json.configured, true);
}));
