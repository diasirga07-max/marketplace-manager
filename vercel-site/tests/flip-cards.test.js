'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const client = require('../lib/flip/client');
const { CATALOG_GETS, probeCatalog } = require('../lib/flip/probe');

function fakeResponse(status, body, type = 'application/json') {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => type },
    text: async () => typeof body === 'string' ? body : JSON.stringify(body),
  };
}

test('catalog probe reads candidate GETs sequentially and returns only response shapes', async () => {
  const before = process.env.FLIP_API_KEY;
  process.env.FLIP_API_KEY = 'test-key';
  const calls = [];
  const responseByPath = {
    categories: [200, { data: [{ id: 1, name: 'PRIVATE CATEGORY VALUE' }] }],
    attributes: [200, { errors: { field: 'PRIVATE ERROR VALUE' } }],
    products: [404, '<html>nginx private response</html>', 'text/html'],
    produces: [200, { result: { items: [] } }],
    brands: [403, '<html>forbidden</html>', 'text/html'],
  };
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname.replace('/api/v1/', '');
    calls.push({ path, method: init.method, auth: init.headers.Authorization });
    return fakeResponse(...(responseByPath[path] || [404, '<html>nginx</html>', 'text/html']));
  };
  try {
    const result = await probeCatalog({ fetchImpl, pauseMs: 0, part: 1 });
    assert.equal(result.part, 1);
    assert.equal(result.parts, Math.ceil(CATALOG_GETS.length / 8));
    assert.equal(result.total, CATALOG_GETS.length);
    assert.deepEqual(calls.map((x) => x.path), CATALOG_GETS.slice(0, 8).map((p) => p.slice(1)));
    assert.deepEqual(calls.slice(0, 5).map((x) => x.path), ['categories', 'attributes', 'products', 'produces', 'brands']);
    assert.ok(calls.every((x) => x.method === 'GET' && x.auth === 'test-key'));
    assert.deepEqual(result.results.slice(0, 5).map((x) => x.status), [200, 200, 404, 200, 403]);
    assert.deepEqual(result.results.slice(0, 5).map((x) => x.found), [true, false, false, true, false]);
    assert.ok(result.results.every((x) => typeof x.verdict === 'string' && x.verdict));
    calls.length = 0;
    const second = await probeCatalog({ fetchImpl, pauseMs: 0, part: 2 });
    assert.deepEqual(calls.map((x) => x.path), CATALOG_GETS.slice(8, 16).map((p) => p.slice(1)));
    assert.equal(second.results.length, CATALOG_GETS.length - 8);
    const serialized = JSON.stringify(result);
    assert.doesNotMatch(serialized, /PRIVATE CATEGORY VALUE|PRIVATE ERROR VALUE|nginx private response/);
    assert.match(serialized, /name/);
    assert.match(serialized, /string \(22 симв\.\)/);
  } finally {
    if (before === undefined) delete process.env.FLIP_API_KEY;
    else process.env.FLIP_API_KEY = before;
  }
});

test('POST client sends JSON with the raw Flip key and applies normal body-error handling', async () => {
  const before = process.env.FLIP_API_KEY;
  process.env.FLIP_API_KEY = 'test-key';
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url: String(url), init };
    return fakeResponse(200, { accepted: true });
  };
  try {
    assert.deepEqual(await client.post('/catalog/draft', { title: 'Book' }, { fetchImpl, retries: 0 }), { accepted: true });
    assert.equal(seen.init.method, 'POST');
    assert.equal(seen.init.headers.Authorization, 'test-key');
    assert.deepEqual(JSON.parse(seen.init.body), { title: 'Book' });
    await assert.rejects(client.post('/catalog/draft', { title: 'Book' }, {
      retries: 0,
      fetchImpl: async () => fakeResponse(200, { errors: { title: 'invalid' } }),
    }), /title: invalid/);
  } finally {
    if (before === undefined) delete process.env.FLIP_API_KEY;
    else process.env.FLIP_API_KEY = before;
  }
});

test('client.serial: Flip requests go one at a time with a pause', async () => {
  const before = process.env.FLIP_API_KEY;
  process.env.FLIP_API_KEY = 'test-key';
  const log = [];
  let active = 0;
  const fetchImpl = async (url) => {
    active += 1;
    log.push({ at: Date.now(), active, path: new URL(url).pathname });
    await new Promise((r) => setTimeout(r, 15));
    active -= 1;
    return fakeResponse(200, { data: [] });
  };
  try {
    await Promise.all(['/a', '/b', '/c'].map((p) => client.serial(p, {}, { fetchImpl, pauseMs: 40, retries: 0 })));
    assert.deepEqual(log.map((x) => x.path), ['/api/v1/a', '/api/v1/b', '/api/v1/c']);
    assert.ok(log.every((x) => x.active === 1));
    assert.ok(log[1].at - log[0].at >= 50 && log[2].at - log[1].at >= 50);
  } finally {
    if (before === undefined) delete process.env.FLIP_API_KEY;
    else process.env.FLIP_API_KEY = before;
  }
});
