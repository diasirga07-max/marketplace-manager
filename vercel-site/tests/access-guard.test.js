'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { protect } = require('../lib/access-guard');

async function invoke({ configured, method = 'GET', query = {}, headers = {}, isPublic } = {}) {
  const previousCode = process.env.GB_ACCESS_CODE;
  if (configured == null) delete process.env.GB_ACCESS_CODE;
  else process.env.GB_ACCESS_CODE = configured;
  try {
    const responseHeaders = new Map();
    let text = '';
    const req = { method, query, headers };
    const res = {
      statusCode: 200,
      setHeader(name, value) { responseHeaders.set(String(name).toLowerCase(), value); },
      end(value = '') { text = String(value); return this; },
    };
    const handler = (_req, reply) => reply.end(JSON.stringify({ ok: true }));
    await protect(handler, { isPublic })(req, res);
    return {
      status: res.statusCode,
      headers: Object.fromEntries(responseHeaders),
      body: JSON.parse(text),
    };
  } finally {
    if (previousCode === undefined) delete process.env.GB_ACCESS_CODE;
    else process.env.GB_ACCESS_CODE = previousCode;
  }
}

test('guard is disabled without GB_ACCESS_CODE', async () => {
  const response = await invoke();
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { ok: true });
});

test('missing code returns JSON 401 without caching', async () => {
  const response = await invoke({ configured: 'test-access-secret' });
  assert.equal(response.status, 401);
  assert.deepEqual(response.body, {
    ok: false,
    code: 'access_required',
    error: 'Требуется код доступа',
  });
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['access-control-allow-origin'], '*');
  assert.equal(response.headers['cache-control'], 'no-store');
});

test('incorrect code returns 401', async () => {
  const response = await invoke({
    configured: 'test-access-secret',
    headers: { 'x-gb-access': 'incorrect' },
  });
  assert.equal(response.status, 401);
});

test('correct X-GB-Access header allows the request', async () => {
  const response = await invoke({
    configured: 'test-access-secret',
    headers: { 'x-gb-access': 'test-access-secret' },
  });
  assert.equal(response.status, 200);
});

test('query ?access= works for Google Sheets', async () => {
  const response = await invoke({
    configured: 'test-access-secret',
    query: { access: 'test-access-secret' },
  });
  assert.equal(response.status, 200);
});

test('header takes priority over query parameter', async () => {
  const response = await invoke({
    configured: 'test-access-secret',
    query: { access: 'test-access-secret' },
    headers: { 'x-gb-access': 'incorrect' },
  });
  assert.equal(response.status, 401);
});

test('OPTIONS requests bypass access code validation', async () => {
  const response = await invoke({ configured: 'test-access-secret', method: 'OPTIONS' });
  assert.equal(response.status, 200);
});

test('isPublic requests bypass access code validation', async () => {
  const response = await invoke({
    configured: 'test-access-secret',
    query: { op: 'health' },
    isPublic: req => req.query.op === 'health',
  });
  assert.equal(response.status, 200);
});

test('trailing whitespace and newline in GB_ACCESS_CODE are ignored', async () => {
  const response = await invoke({
    configured: 'test-access-secret  \n',
    headers: { 'x-gb-access': 'test-access-secret' },
  });
  assert.equal(response.status, 200);
});

test('order-lookup and quality-metrics require the access code when it is configured', async () => {
  const previous = process.env.GB_ACCESS_CODE;
  process.env.GB_ACCESS_CODE = 'test-access-secret';
  try {
    for (const file of ['../api/order-lookup', '../api/quality-metrics']) {
      const handler = require(file);
      let text = '';
      const res = { statusCode: 200, setHeader() {}, end(v = '') { text = String(v); return this; } };
      await handler({ method: 'GET', query: {}, headers: {} }, res);
      assert.equal(res.statusCode, 401, file);
      assert.equal(JSON.parse(text).code, 'access_required');
    }
  } finally {
    if (previous === undefined) delete process.env.GB_ACCESS_CODE;
    else process.env.GB_ACCESS_CODE = previous;
  }
});

// ---------- non-Latin access codes (header values must be ISO-8859-1) ----------

const CYRILLIC = 'Грантс-Бук 2026';

test('Cyrillic code sent encodeURIComponent()-encoded in X-GB-Access is accepted', async () => {
  const response = await invoke({ configured: CYRILLIC, headers: { 'x-gb-access': encodeURIComponent(CYRILLIC) } });
  assert.equal(response.status, 200);
});

test('Cyrillic code in the query string (already decoded by the platform) is accepted', async () => {
  const response = await invoke({ configured: CYRILLIC, query: { access: CYRILLIC } });
  assert.equal(response.status, 200);
});

test('wrong Cyrillic code is rejected', async () => {
  const response = await invoke({ configured: CYRILLIC, headers: { 'x-gb-access': encodeURIComponent('Грантс-Бук 2025') } });
  assert.equal(response.status, 401);
  assert.equal(response.body.code, 'access_required');
});

test('plain ASCII codes keep working, encoded or not, and a stray % does not break decoding', async () => {
  assert.equal((await invoke({ configured: 'test-access-secret', headers: { 'x-gb-access': 'test-access-secret' } })).status, 200);
  assert.equal((await invoke({ configured: 'test-access-secret', headers: { 'x-gb-access': encodeURIComponent('test-access-secret') } })).status, 200);
  assert.equal((await invoke({ configured: '100%код', headers: { 'x-gb-access': encodeURIComponent('100%код') } })).status, 200);
  assert.equal((await invoke({ configured: '100%', headers: { 'x-gb-access': '100%' } })).status, 200);
  assert.equal((await invoke({ configured: 'test-access-secret', headers: { 'x-gb-access': '' } })).status, 401);
});

// Runs the real public/gb-api-guard.js in a sandbox with a real Headers/Request
// implementation, then passes the outgoing request through the server guard.
test('browser guard sends a Cyrillic code without throwing and the server accepts it', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../public/gb-api-guard.js'), 'utf8');
  const storage = new Map([['gb_access_code', CYRILLIC]]);
  const sent = [];
  const window = {
    location: { href: 'https://grants-book-kaspi-assistant.vercel.app/', reload() {} },
    localStorage: { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
    prompt: () => null,
    fetch: async (request) => {
      sent.push(request);
      const headers = Object.fromEntries(request.headers.entries());
      const res = { statusCode: 200, setHeader() {}, end(body = '') { this.body = String(body); } };
      const previous = process.env.GB_ACCESS_CODE;
      process.env.GB_ACCESS_CODE = CYRILLIC;
      try {
        await protect((_req, reply) => reply.end(JSON.stringify({ ok: true })))({ method: 'GET', query: {}, headers }, res);
      } finally {
        if (previous === undefined) delete process.env.GB_ACCESS_CODE; else process.env.GB_ACCESS_CODE = previous;
      }
      return new Response(res.body, { status: res.statusCode, headers: { 'content-type': 'application/json' } });
    },
  };
  const context = vm.createContext({
    window, location: window.location, URL, Request, Headers, Response,
    document: { getElementById: () => null, querySelectorAll: () => [] },
    setInterval: () => 0, clearInterval() {},
  });
  vm.runInContext(source, context);
  const response = await window.fetch('/api/data?module=flip&op=sales');
  assert.equal(response.status, 200);
  assert.equal(sent.length, 1, 'no retry / prompt needed');
  assert.equal(sent[0].headers.get('x-gb-access'), encodeURIComponent(CYRILLIC));
  assert.equal(typeof window.GBAccess.changeCode, 'function');
});

test('the raw Cyrillic code really cannot be put into a header (the original bug)', () => {
  assert.throws(() => new Headers().set('X-GB-Access', CYRILLIC), /ISO-8859-1|ByteString|Invalid/i);
});
