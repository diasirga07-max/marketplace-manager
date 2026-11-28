'use strict';

// «Отзывы» with non-Latin text: HTTP header values may be ISO-8859-1 only
// ("Failed to execute 'set' on 'Headers': String contains non ISO-8859-1 code point").
// The access code travels encodeURIComponent()-encoded; templates and texts only in the JSON body.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CODE = 'Грантс-Бук 2026';
const TEMPLATE = '{Имя}, сіздің «{Товар}» тапсырысыңыз жеткізілді 📚\n{ссылка}\n\n{Имя}, ваш заказ доставлен 📚\n{ссылка}';
const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, '../chrome-extension/kaspi-date');

// A Request (WHATWG) → the real api/data.js handler (access guard + module=reviews).
async function serve(request) {
  const url = new URL(request.url);
  const headers = Object.fromEntries(request.headers.entries());
  const text = request.method === 'GET' ? '' : await request.text();
  const req = { method: request.method, url: url.pathname + url.search, query: Object.fromEntries(url.searchParams), headers, body: text ? JSON.parse(text) : {} };
  const out = { statusCode: 200, headers: {}, body: '' };
  const res = { get statusCode() { return out.statusCode; }, set statusCode(v) { out.statusCode = v; }, setHeader(k, v) { out.headers[String(k).toLowerCase()] = v; }, end(v = '') { out.body = String(v); } };
  const previous = process.env.GB_ACCESS_CODE;
  process.env.GB_ACCESS_CODE = CODE;
  try {
    await require('../api/data')(req, res);
  } finally {
    if (previous === undefined) delete process.env.GB_ACCESS_CODE; else process.env.GB_ACCESS_CODE = previous;
  }
  return { request: { headers, text }, response: new Response(out.body, { status: out.statusCode, headers: { 'content-type': 'application/json' } }) };
}

test('site: gb-api-guard + Reviews settings POST with a Cyrillic code and a Kazakh/Russian template', async () => {
  const source = fs.readFileSync(path.join(ROOT, 'public/gb-api-guard.js'), 'utf8');
  const storage = new Map([['gb_access_code', CODE]]);
  const seen = [];
  const window = {
    location: { href: 'https://grants-book-kaspi-assistant.vercel.app/?reviews=1', reload() {} },
    localStorage: { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
    prompt: () => null,
    fetch: async (request) => { const r = await serve(request); seen.push(r.request); return r.response; },
  };
  const context = vm.createContext({ window, location: window.location, URL, Request, Headers, Response });
  vm.runInContext(source, context);

  // Exactly what gb-reviews.js api() sends.
  const response = await window.fetch('/api/data?module=reviews&op=settings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ template: TEMPLATE, greetingKz: 'Сәлеметсіз бе', greetingRu: 'Здравствуйте' }), cache: 'no-store',
  });
  const json = await response.json();
  assert.equal(response.status, 200, JSON.stringify(json));
  assert.equal(json.settings.template, TEMPLATE, 'template arrives intact through the JSON body');
  assert.equal(json.settings.greetingKz, 'Сәлеметсіз бе');
  assert.equal(seen[0].headers['x-gb-access'], encodeURIComponent(CODE));
  for (const value of Object.values(seen[0].headers)) assert.match(value, /^[\x20-\x7e]*$/, 'header values are ASCII');

  // A GET with Cyrillic in the query string (preview by code) also works.
  const preview = await window.fetch(`/api/data?${new URLSearchParams({ module: 'reviews', op: 'preview', code: 'тест' })}`, { cache: 'no-store' });
  assert.equal(preview.status, 200);
});

function loadRobot() {
  const source = fs.readFileSync(path.join(EXT, 'reviews-robot.js'), 'utf8');
  const listener = { addListener() {} };
  const chrome = {
    runtime: { getManifest: () => ({ version: '1.5.1' }), onInstalled: listener, onStartup: listener, onMessage: listener, getPlatformInfo: async () => ({}) },
    alarms: { get: (name, cb) => cb({ name }), create() {}, onAlarm: listener },
    storage: { local: { get: async () => ({}), set: async () => {} } },
  };
  const sent = [];
  const context = vm.createContext({
    chrome, console, URL, URLSearchParams, Headers, Request, Response, setTimeout, clearTimeout, Intl, Date, Math, JSON, encodeURIComponent,
    fetch: async (url, init) => {
      const request = new Request(url, init); // throws on a non-ISO-8859-1 header, like Chrome
      const r = await serve(request);
      sent.push(r.request);
      return r.response;
    },
  });
  vm.runInContext(source, context);
  return { context, sent };
}

test('extension 1.5.x: robot API calls with a Cyrillic access code and Cyrillic texts in the body', async () => {
  const { context, sent } = loadRobot();
  const cfg = { origin: 'https://grants-book-kaspi-assistant.vercel.app', accessCode: CODE };
  const hb = await context.gbrApi(cfg, 'heartbeat', { method: 'POST', body: { version: '1.5.1', dryRun: true, kaspi: 'ok', log: ['29.11 Очередь: 1 (DRY_RUN — без отправки)'] } });
  assert.equal(hb.ok, true);
  assert.equal(hb.robot.log.at(-1), '29.11 Очередь: 1 (DRY_RUN — без отправки)');
  const report = await context.gbrApi(cfg, 'report', { method: 'POST', body: { code: '1088036093', status: 'dry_run', detail: 'Айгерим, сіздің «Кітап» тапсырысыңыз жеткізілді 📚' } });
  assert.equal(report.ok, true);
  const queue = await context.gbrApi(cfg, 'queue', { params: { dryRun: '1' } });
  assert.equal(queue.ok, true);
  for (const r of sent) {
    assert.equal(r.headers['x-gb-access'], encodeURIComponent(CODE));
    for (const value of Object.values(r.headers)) assert.match(value, /^[\x20-\x7e]*$/);
  }
});

test('the unencoded Cyrillic code would fail exactly like the reported error', () => {
  assert.throws(() => new Headers({ 'X-GB-Access': CODE }), /ISO-8859-1|ByteString|Invalid/i);
});

test('every literal header value in the site and extension scripts is ASCII', () => {
  const files = [
    ...fs.readdirSync(path.join(ROOT, 'public')).filter((f) => f.endsWith('.js')).map((f) => path.join(ROOT, 'public', f)),
    ...fs.readdirSync(EXT).filter((f) => f.endsWith('.js')).map((f) => path.join(EXT, f)),
  ];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/headers\s*:\s*\{([^{}]*)\}/g)) {
      assert.match(m[1], /^[\x09\x0a\x0d\x20-\x7e]*$/, `${path.basename(file)}: non-ASCII in headers {${m[1]}}`);
    }
  }
});
