'use strict';

// «Демпинг»: ретранслятор Google Apps Script (kaspi-offers-relay/Code.gs) и выбор транспорта
// в lib/demping/offers.js. Code.gs выполняется по-настоящему в vm с поддельными сервисами Google.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const offers = require('../lib/demping/offers');

const RELAY_URL = 'https://script.google.com/macros/s/TEST/exec';
const SECRET = 'relay-secret-0123456789abcdef';
const ME = { merchantId: '30418106', merchantName: 'GRANTS BOOK - офиц. магазин', price: 2650 };
const kaspiJson = (code, price = 2600) => JSON.stringify({ offers: [ME, { merchantId: '1', merchantName: `Продавец ${code}`, price }], total: 2, offersCount: 2 });

// ---------- Code.gs в vm ----------

function loadRelay({ secret = SECRET, kaspi = (req) => ({ status: 200, body: kaspiJson(req.url.split('/').pop()) }), fetchAllThrows = false } = {}) {
  const calls = { fetchAll: [], fetch: [], sleep: [], log: [] };
  const response = (r) => ({ getResponseCode: () => r.status, getContentText: () => r.body });
  const context = vm.createContext({
    UrlFetchApp: {
      fetchAll: (requests) => { calls.fetchAll.push(requests); if (fetchAllThrows) throw new Error('DNS error'); return requests.map((req) => response(kaspi(req))); },
      fetch: (url, req) => { calls.fetch.push({ url, req }); const r = kaspi(req); if (r.throws) throw new Error(r.throws); return response(r); },
    },
    Utilities: {
      sleep: (ms) => calls.sleep.push(ms),
      // Apps Script returns signed bytes
      computeDigest: (algorithm, value) => [...crypto.createHash('sha256').update(String(value), 'utf8').digest()].map((b) => (b > 127 ? b - 256 : b)),
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF_8' },
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => (key === 'RELAY_SECRET' ? secret : null) }) },
    ContentService: { MimeType: { JSON: 'application/json' }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
    Logger: { log: (line) => calls.log.push(String(line)) },
    console,
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../kaspi-offers-relay/Code.gs'), 'utf8'), context, { filename: 'Code.gs' });
  const post = (body) => JSON.parse(context.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).text);
  return { context, calls, post };
}

// fetch that delivers POSTs for RELAY_URL to Code.gs (Apps Script's 302 hop is skipped).
function relayFetch(relay, seen = []) {
  return async (url, init) => {
    assert.equal(url, RELAY_URL);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'follow');
    const body = JSON.parse(init.body);
    seen.push(body);
    return new Response(JSON.stringify(relay.post(body)), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

// A relay call that never answers: rejects when the request's AbortSignal fires. AbortSignal.timeout's
// timer is unref'd, so a ref'd timer keeps the test process alive until then.
function hang(init) {
  return new Promise((resolve, reject) => {
    const keep = setTimeout(() => reject(new Error('signal never fired')), 5000);
    init.signal.addEventListener('abort', () => { clearTimeout(keep); reject(init.signal.reason); });
  });
}

test('Code.gs: без верного секрета ничего не запрашивает', () => {
  const relay = loadRelay();
  for (const secret of [undefined, '', 'wrong', `${SECRET}x`]) {
    assert.deepEqual(relay.post({ secret, codes: ['166628759'], cityId: '710000000' }), { ok: false, error: 'forbidden' });
  }
  assert.deepEqual(loadRelay({ secret: null }).post({ secret: SECRET, codes: ['1234'] }), { ok: false, error: 'forbidden' }); // RELAY_SECRET не задан
  assert.deepEqual(relay.post('{oops'), { ok: false, error: 'bad json' });
  assert.equal(relay.calls.fetchAll.length + relay.calls.fetch.length, 0);
  assert.deepEqual(JSON.parse(relay.context.doGet().text), { ok: true, service: 'grants-book-kaspi-offers-relay' });
});

test('Code.gs: тот же запрос к Kaspi, пачками по 5, ответ {code, status, body}', () => {
  const relay = loadRelay({ kaspi: (req) => (req.url.endsWith('/333') ? { status: 405, body: '<html>405 Not Allowed</html>' } : { status: 200, body: kaspiJson(req.url.split('/').pop()) }) });
  const codes = ['111', '222', '333', '444', '555', '666', '777', '111', 'abc'];
  const out = relay.post({ secret: ` ${SECRET} `, codes, cityId: '750000000' });
  assert.equal(out.ok, true);
  assert.equal(out.cityId, '750000000');
  assert.deepEqual(out.results.map((r) => [r.code, r.status]), [['111', 200], ['222', 200], ['333', 405], ['444', 200], ['555', 200], ['666', 200], ['777', 200]]);
  assert.deepEqual(relay.calls.fetchAll.map((chunk) => chunk.length), [5, 2]);
  assert.deepEqual(relay.calls.sleep, []); // без пауз: пачка от сайта (5 кодов) — один fetchAll
  const req = relay.calls.fetchAll[0][0];
  assert.equal(req.url, 'https://kaspi.kz/yml/offer-view/offers/111');
  assert.equal(req.method, 'post');
  assert.equal(req.contentType, 'application/json; charset=UTF-8');
  assert.equal(req.muteHttpExceptions, true);
  assert.equal(req.headers['X-KS-City'], '750000000');
  assert.equal(req.headers.Referer, 'https://kaspi.kz/shop/p/-111/?c=750000000');
  assert.deepEqual(JSON.parse(req.payload), offers.buildRequest('111', '750000000', 0) && JSON.parse(offers.buildRequest('111', '750000000', 0).body));
  assert.equal(relay.post({ secret: SECRET, codes: Array.from({ length: 51 }, (_, i) => String(1000 + i)) }).error, 'too many codes (max 50)');
  assert.equal(relay.post({ secret: SECRET, codes: [] }).error, 'no codes');
  assert.equal(relay.post({ secret: SECRET, codes: ['111'], cityId: 'x' }).cityId, '710000000');
});

test('Code.gs: сбой сети в fetchAll — запросы по одному, сбойный код со status 0', () => {
  const relay = loadRelay({ fetchAllThrows: true, kaspi: (req) => (req.url.endsWith('/222') ? { throws: 'Timeout' } : { status: 200, body: kaspiJson('x') }) });
  const out = relay.post({ secret: SECRET, codes: ['111', '222'] });
  assert.deepEqual(out.results.map((r) => [r.code, r.status, r.error || '']), [['111', 200, ''], ['222', 0, 'Timeout']]);
});

test('Code.gs: пачка от сайта из 5 кодов — один fetchAll; testOneCode пишет время и ответ Kaspi', () => {
  const relay = loadRelay();
  const codes = ['101', '102', '103', '104', '105'];
  const out = relay.post({ secret: SECRET, codes });
  assert.equal(out.results.length, 5);
  assert.deepEqual(relay.calls.fetchAll.map((chunk) => chunk.length), [5]);
  assert.deepEqual(relay.calls.sleep, []);

  const one = loadRelay({ secret: null }); // секрет для теста не нужен
  const r = one.context.testOneCode();
  assert.equal(r.code, '166628759');
  assert.equal(r.status, 200);
  assert.equal(one.calls.fetch[0].url, 'https://kaspi.kz/yml/offer-view/offers/166628759');
  assert.match(one.calls.log[0], /^Kaspi 166628759: HTTP 200 за \d+ мс; предложений в ответе: 2, продавцов всего: 2; 1 место: GRANTS BOOK - офиц\. магазин — 2650 ₸$/);

  const blocked = loadRelay({ kaspi: () => ({ status: 405, body: '<html>405 Not Allowed</html>' }) });
  blocked.context.testOneCode();
  assert.match(blocked.calls.log[0], /HTTP 405 за \d+ мс; ответ не JSON: <html>405 Not Allowed/);
  const down = loadRelay({ kaspi: () => ({ throws: 'Address unavailable' }) });
  down.context.testOneCode();
  assert.match(down.calls.log[0], /ошибка сети за \d+ мс — Address unavailable/);
});

test('Code.gs: ключ константой в secretMatches; пока не вписан — берётся свойство RELAY_SECRET', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../kaspi-offers-relay/Code.gs'), 'utf8');
  assert.match(source, /function secretMatches\(given\) \{\n  let expected = 'ВСТАВЬТЕ_СЮДА_КЛЮЧ';/);
  const KEY = 'constant-key-abcdefghijklmnop0123';
  const patched = source.replace("let expected = 'ВСТАВЬТЕ_СЮДА_КЛЮЧ';", `let expected = '${KEY}';`);
  const context = vm.createContext({
    Utilities: { computeDigest: (a, v) => [...crypto.createHash('sha256').update(String(v), 'utf8').digest()], DigestAlgorithm: {}, Charset: {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'property-value-should-be-ignored' }) },
  });
  vm.runInContext(patched, context);
  assert.equal(context.secretMatches(KEY), true);
  assert.equal(context.secretMatches('property-value-should-be-ignored'), false);
  assert.equal(context.secretMatches(''), false);
});

// ---------- offers.js: выбор транспорта ----------

function withEnv(vars, fn) {
  return async () => {
    const before = {};
    for (const [k, v] of Object.entries(vars)) { before[k] = process.env[k]; if (v == null) delete process.env[k]; else process.env[k] = v; }
    try { await fn(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  };
}

const NO_TRANSPORT_ENV = { KASPI_OFFERS_RELAY_URL: null, KASPI_RELAY_SECRET: null, KASPI_RELAY_BATCH: null, KASPI_RELAY_PARALLEL: null, KASPI_OFFERS_PROXY_URL: null, KASPI_OFFERS_USE_WB_PROXY: null, WB_PROXY_URL: null, WB_PROXY_URLS: null };

test('настройка ретранслятора и выбор транспорта по переменным', withEnv(NO_TRANSPORT_ENV, async () => {
  assert.equal(offers.relayConfig(), null);
  assert.equal(offers.relayStatus(), 'не настроен');
  assert.equal(offers.autoTransport(), 'fetch');
  process.env.KASPI_OFFERS_RELAY_URL = RELAY_URL;
  assert.equal(offers.relayStatus(), 'нет KASPI_RELAY_SECRET');
  process.env.KASPI_RELAY_SECRET = `  ${SECRET}\n`;
  assert.deepEqual(offers.relayConfig(), { url: RELAY_URL, secret: SECRET, batch: 5, parallel: 3, timeoutMs: 25_000 });
  assert.equal(offers.relayStatus(), 'настроен');
  assert.equal(offers.autoTransport(), 'relay');
  process.env.KASPI_RELAY_BATCH = '20';
  process.env.KASPI_RELAY_PARALLEL = '10';
  assert.equal(offers.relayConfig().batch, 20);
  assert.equal(offers.relayConfig().parallel, 3); // не больше 3 одновременных вызовов
  process.env.KASPI_RELAY_PARALLEL = '1';
  assert.equal(offers.relayConfig().parallel, 1);
  process.env.KASPI_OFFERS_RELAY_URL = 'http://example.com/exec';
  assert.equal(offers.relayConfig(), null);
  assert.match(offers.relayStatus(), /https/);
  delete process.env.KASPI_OFFERS_RELAY_URL;
  // без ретранслятора: свой прокси, затем WB-прокси по флагу
  process.env.WB_PROXY_URLS = 'wb1.example:8000:user:pass\nhttp://u:p@wb2.example:9000';
  assert.equal(offers.proxyFromEnv(), '');
  process.env.KASPI_OFFERS_USE_WB_PROXY = '1';
  assert.equal(offers.proxyFromEnv(), 'http://user:pass@wb1.example:8000');
  assert.equal(offers.autoTransport(), 'proxy');
  process.env.KASPI_OFFERS_PROXY_URL = 'own.example:3128';
  assert.equal(offers.proxyFromEnv(), 'http://own.example:3128');
  assert.deepEqual(offers.availableTransports(), ['fetch', 'impit', 'proxy', 'wb-proxy#1', 'wb-proxy#2']);
}));

test('fetchMany: при настроенном ретрансляторе — пачки через Code.gs, прямых запросов нет', withEnv(NO_TRANSPORT_ENV, async () => {
  const relay = loadRelay();
  const seen = [];
  const codes = Array.from({ length: 45 }, (_, i) => String(100000000 + i));
  let direct = 0;
  const got = [];
  const out = await offers.fetchMany(codes, {
    cityId: '710000000',
    relay: { url: RELAY_URL, secret: SECRET, batch: 20 },
    relayFetchImpl: relayFetch(relay, seen),
    fetchImpl: async () => { direct += 1; throw new Error('direct must not be used'); },
    onResult: async (code, r) => got.push([code, r.ok, r.ok && r.value.transport]),
  });
  assert.deepEqual(seen.map((b) => b.codes.length), [20, 20, 5]);
  assert.ok(seen.every((b) => b.secret === SECRET && b.cityId === '710000000'));
  assert.equal(direct, 0);
  assert.equal(got.length, 45);
  assert.ok(got.every(([, ok, transport]) => ok && transport === 'relay'));
  const first = out.results.get(codes[0]).value;
  assert.deepEqual(first.offers.map((o) => [o.merchantId, o.price]), [['30418106', 2650], ['1', 2600]]);
  assert.equal(first.total, 2);
  assert.deepEqual(out.stats, { relay: 45, direct: 0, relayFailed: 0, relayTimedOut: 0, relayBatches: 3, relayError: '' });
}));

test('ответ ретранслятора по коду: 200 → цены, 405/капча → «Kaspi не отдал цены», status 0 → сеть, без кода → прямой запрос', withEnv(NO_TRANSPORT_ENV, async () => {
  const relayFetchImpl = async () => new Response(JSON.stringify({ ok: true, results: [
    { code: '111', status: 200, body: kaspiJson('111') },
    { code: '222', status: 405, body: '<html><head><title>405 Not Allowed</title></head></html>' },
    { code: '333', status: 0, body: '', error: 'Timeout' },
  ] }));
  const directCalls = [];
  const original = offers.fetchOffers;
  offers.fetchOffers = async (code) => { directCalls.push(code); return { code, offers: [], total: 0, transport: 'fetch', attempts: [] }; };
  try {
    const { results, stats } = await offers.fetchMany(['111', '222', '333', '444'], { relay: { url: RELAY_URL, secret: SECRET, batch: 20 }, relayFetchImpl, pause: [0, 0] });
    assert.equal(results.get('111').ok, true);
    const blocked = results.get('222');
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error.kind, 'blocked');
    assert.equal(blocked.error.transport, 'relay');
    assert.match(blocked.error.message, /405/);
    assert.equal(results.get('333').error.kind, 'network');
    assert.match(results.get('333').error.message, /ретранслятору: Timeout/);
    assert.deepEqual(directCalls, ['444']);
    assert.equal(results.get('444').value.transport, 'fetch');
    assert.equal(stats.relay, 3);
    assert.equal(stats.direct, 1);
  } finally { offers.fetchOffers = original; }
}));

test('ретранслятор упал — те же коды запрашиваются напрямую; секрет не попадает в сообщения', withEnv(NO_TRANSPORT_ENV, async () => {
  const failures = [
    ['сеть', async () => { throw new TypeError('fetch failed'); }, /сеть/],
    ['HTTP 500', async () => new Response('oops', { status: 500 }), /HTTP 500/],
    ['страница входа Google', async () => new Response('<!doctype html><title>Sign in</title>', { status: 200 }), /доступом «Все»/],
    ['неверный секрет', async () => new Response(JSON.stringify({ ok: false, error: 'forbidden' })), /не совпадает с RELAY_SECRET/],
    ['чужой ответ', async () => new Response(JSON.stringify({ hello: 1 })), /неверный ответ/],
  ];
  const original = offers.fetchOffers;
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...a) => warnings.push(a.join(' '));
  try {
    for (const [name, relayFetchImpl, message] of failures) {
      const direct = [];
      offers.fetchOffers = async (code) => { direct.push(code); return { code, offers: [ME], total: 1, transport: 'impit', attempts: [] }; };
      const { results, stats } = await offers.fetchMany(['111', '222'], { relay: { url: RELAY_URL, secret: SECRET, batch: 20 }, relayFetchImpl, pause: [0, 0] });
      assert.deepEqual(direct.sort(), ['111', '222'], name);
      assert.equal(results.get('111').value.transport, 'impit', name);
      assert.match(stats.relayError, message, name);
      assert.ok(!stats.relayError.includes(SECRET), name);
    }
    assert.ok(warnings.length >= failures.length && warnings.every((w) => !w.includes(SECRET)));
  } finally { offers.fetchOffers = original; console.warn = originalWarn; }
}));

test('fetchMany: пачки по 5, не больше 3 вызовов ретранслятора одновременно', withEnv(NO_TRANSPORT_ENV, async () => {
  const relay = loadRelay();
  const forward = relayFetch(relay);
  let active = 0;
  let peak = 0;
  const sizes = [];
  const relayFetchImpl = async (url, init) => {
    active += 1; peak = Math.max(peak, active);
    sizes.push(JSON.parse(init.body).codes.length);
    await new Promise((r) => setTimeout(r, 15));
    active -= 1;
    return forward(url, init);
  };
  process.env.KASPI_OFFERS_RELAY_URL = RELAY_URL;
  process.env.KASPI_RELAY_SECRET = SECRET;
  const codes = Array.from({ length: 23 }, (_, i) => String(200000000 + i));
  const { results, stats } = await offers.fetchMany(codes, { relayFetchImpl, fetchImpl: async () => { throw new Error('direct must not be used'); } });
  assert.deepEqual(sizes.sort((a, b) => b - a), [5, 5, 5, 5, 3]);
  assert.equal(peak, 3);
  assert.equal(results.size, 23);
  assert.ok([...results.values()].every((r) => r.ok && r.value.transport === 'relay'));
  assert.equal(stats.relayBatches, 5);
}));

test('пачка не уложилась в таймаут — её коды «Kaspi не ответил вовремя» без прямых запросов, остальные сохраняются', withEnv(NO_TRANSPORT_ENV, async () => {
  const relay = loadRelay();
  const forward = relayFetch(relay);
  const slow = new Set(['300000005']); // во второй пачке
  const relayFetchImpl = async (url, init) => {
    const { codes } = JSON.parse(init.body);
    if (codes.some((c) => slow.has(c))) {
      await hang(init); // как настоящий fetch: ждём, пока AbortSignal.timeout не оборвёт запрос
    }
    return forward(url, init);
  };
  const original = offers.fetchOffers;
  const direct = [];
  offers.fetchOffers = async (code) => { direct.push(code); throw new Error('direct must not be used'); };
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...a) => warnings.push(a.join(' '));
  const got = [];
  try {
    const codes = Array.from({ length: 12 }, (_, i) => String(300000000 + i));
    const { results, stats } = await offers.fetchMany(codes, {
      relay: { url: RELAY_URL, secret: SECRET, batch: 5, parallel: 3, timeoutMs: 60 },
      relayFetchImpl,
      onResult: async (code, r) => got.push(code),
    });
    assert.equal(got.length, 12); // каждый код получил результат
    assert.deepEqual(direct, []);
    const late = codes.slice(5, 10);
    for (const code of codes) {
      const r = results.get(code);
      if (late.includes(code)) {
        assert.equal(r.ok, false, code);
        assert.equal(r.error.kind, 'timeout');
        assert.equal(r.error.transport, 'relay');
        assert.match(r.error.message, /^Kaspi не ответил вовремя: Ретранслятор не ответил за 0 с/);
      } else {
        assert.equal(r.ok, true, code);
      }
    }
    assert.equal(stats.relayTimedOut, 5);
    assert.equal(stats.relay, 7);
    assert.equal(stats.direct, 0);
    assert.ok(warnings.some((w) => /«Kaspi не ответил вовремя», цена демпинга прежняя \(коды 300000005, 300000006/.test(w)), warnings.join('\n'));
    assert.ok(warnings.every((w) => !w.includes(SECRET)));
  } finally { offers.fetchOffers = original; console.warn = originalWarn; }
}));

test('без ретранслятора fetchMany работает как раньше: прямые запросы, не больше 3 параллельно', withEnv(NO_TRANSPORT_ENV, async () => {
  const original = offers.fetchOffers;
  let active = 0;
  let peak = 0;
  offers.fetchOffers = async (code) => { active += 1; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active -= 1; return { code, offers: [], total: 0, transport: 'fetch', attempts: [] }; };
  try {
    const { results, stats } = await offers.fetchMany(Array.from({ length: 9 }, (_, i) => String(1000 + i)), { pause: [0, 0] });
    assert.equal(results.size, 9);
    assert.equal(peak, 3);
    assert.equal(stats.direct, 9);
  } finally { offers.fetchOffers = original; }
}));

test('op=probe показывает транспорт: auto — ретранслятор; all — каждый транспорт отдельно', withEnv({ ...NO_TRANSPORT_ENV, KASPI_OFFERS_RELAY_URL: RELAY_URL, KASPI_RELAY_SECRET: SECRET }, async () => {
  const relay = loadRelay();
  const html405 = '<html><head><title>405 Not Allowed</title></head><body><center>nginx</center></body></html>';
  const fetchImpl = async () => new Response(html405, { status: 405, headers: { 'content-type': 'text/html' } });
  const originalLog = console.log;
  const lines = [];
  console.log = (...a) => lines.push(a.join(' '));
  try {
    const auto = await offers.probe('166628759', { relayFetchImpl: relayFetch(relay), fetchImpl, sleepImpl: async () => {} });
    assert.equal(auto.ok, true);
    assert.equal(auto.transport, 'relay');
    assert.equal(auto.httpStatus, 200);
    assert.equal(auto.relay, 'настроен');
    assert.deepEqual(auto.offers.map((o) => o.price), [2650, 2600]);

    const all = await offers.probe('166628759', { transport: 'all', transports: ['relay', 'fetch'], relayFetchImpl: relayFetch(relay), fetchImpl, sleepImpl: async () => {} });
    assert.deepEqual(all.transports.map((t) => [t.transport, t.ok, t.httpStatus]), [['relay', true, 200], ['fetch', false, 405]]);
    assert.match(all.transports[1].error, /страницу вместо данных/);
    assert.equal(all.transport, 'relay');
    assert.ok(lines.some((l) => /\[DEMPING\] probe code=166628759 mode=all relay=200 fetch=405/.test(l)), lines.join('\n'));

    const onlyFetch = await offers.probe('166628759', { transport: 'fetch', fetchImpl, sleepImpl: async () => {} });
    assert.equal(onlyFetch.ok, false);
    assert.equal(onlyFetch.transport, 'fetch');
    assert.match(onlyFetch.bodyStart, /405 Not Allowed/);
    assert.match((await offers.probe('166628759', { transport: 'nope' })).error, /недоступен/);
  } finally { console.log = originalLog; }
}));

// ---------- весь путь: проверка цен в разделе через ретранслятор ----------

test('проверка цен раздела идёт через ретранслятор и сохраняет транспорт в результате', withEnv({ ...NO_TRANSPORT_ENV, KASPI_OFFERS_RELAY_URL: RELAY_URL, KASPI_RELAY_SECRET: SECRET }, async () => {
  const { createFake, install } = require('./helpers/fake-sheets');
  const service = require('../lib/demping/service');
  const store = require('../lib/demping/store');
  const fake = createFake();
  fake.seed('Прайс KASPI', [
    ['Артикул', 'Название', 'Цена оптовая', 'Налог', 'Комиссия Kaspi', 'Расходы на упаковку', 'Доставка', 'Цена за рекламу', 'Цена Kaspi округл. до 10 (₸)', 'Количество', 'Дни доставки', 'Ссылка товара КASPI', 'Код товара Kaspi'],
    ['WBFIC0015', 'Герой нашего времени', 1500, 0.03, 0.125, 40, 10, 0, 2650, 30, 2, 'https://kaspi.kz/shop/p/x-166628759/', ''],
  ]);
  const restore = install(fake);
  const kv = globalThis.__GB_DEMPING_KV;
  kv.memory.clear(); kv.index = null; kv.indexAt = 0; kv.functionsPromise = Promise.resolve(null);
  if (globalThis.__GB_DEMPING_CATALOG) { globalThis.__GB_DEMPING_CATALOG.functionsPromise = Promise.resolve(null); }
  if (service.__test.reset) service.__test.reset();
  const relay = loadRelay();
  const seen = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = relayFetch(relay, seen);
  try {
    await service.addProducts(['WBFIC0015']);
    await service.updateProducts([{ sku: 'WBFIC0015', enabled: true }]);
    const r = await service.checkProducts(['WBFIC0015']);
    assert.equal(r.checked, 1);
    assert.deepEqual(r.transports, { relay: 1 });
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].codes, ['166628759']);
    const results = await store.getResults({ fresh: true });
    assert.equal(results.WBFIC0015.transport, 'relay');
    assert.equal(results.WBFIC0015.price, 2590); // лидер 2600 − шаг 10
    assert.equal(relay.calls.fetchAll[0][0].url, 'https://kaspi.kz/yml/offer-view/offers/166628759');
  } finally {
    globalThis.fetch = originalFetch;
    restore();
  }
}));

test('ретранслятор не успел — цена демпинга остаётся прежней, статус «Kaspi не ответил вовремя», причина в логе', withEnv({ ...NO_TRANSPORT_ENV, KASPI_OFFERS_RELAY_URL: RELAY_URL, KASPI_RELAY_SECRET: SECRET }, async () => {
  const { createFake, install } = require('./helpers/fake-sheets');
  const service = require('../lib/demping/service');
  const store = require('../lib/demping/store');
  const fake = createFake();
  fake.seed('Прайс KASPI', [
    ['Артикул', 'Название', 'Цена оптовая', 'Налог', 'Комиссия Kaspi', 'Расходы на упаковку', 'Доставка', 'Цена за рекламу', 'Цена Kaspi округл. до 10 (₸)', 'Количество', 'Дни доставки', 'Ссылка товара КASPI', 'Код товара Kaspi'],
    ['WBFIC0015', 'Герой нашего времени', 1500, 0.03, 0.125, 40, 10, 0, 2650, 30, 2, 'https://kaspi.kz/shop/p/x-166628759/', ''],
  ]);
  const restore = install(fake);
  const kv = globalThis.__GB_DEMPING_KV;
  kv.memory.clear(); kv.index = null; kv.indexAt = 0; kv.functionsPromise = Promise.resolve(null);
  if (globalThis.__GB_DEMPING_CATALOG) { globalThis.__GB_DEMPING_CATALOG.functionsPromise = Promise.resolve(null); }
  if (service.__test.reset) service.__test.reset();
  const relay = loadRelay();
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const warnings = [];
  try {
    globalThis.fetch = relayFetch(relay);
    await service.addProducts(['WBFIC0015']);
    await service.updateProducts([{ sku: 'WBFIC0015', enabled: true }]);
    await service.saveSettings({ mode: 'live', botEnabled: true });
    await service.checkProducts(['WBFIC0015']);
    assert.equal((await store.getResults({ fresh: true })).WBFIC0015.price, 2590);
    const feedBefore = await service.feed();
    assert.deepEqual(feedBefore.prices, { WBFIC0015: 2590 });

    // ретранслятор зависает: запрос обрывается по таймауту пачки
    globalThis.fetch = async (url, init) => hang(init);
    console.warn = (...a) => warnings.push(a.join(' '));
    const realTimeout = AbortSignal.timeout;
    AbortSignal.timeout = () => realTimeout.call(AbortSignal, 20);
    let r;
    try { r = await service.checkProducts(['WBFIC0015']); } finally { AbortSignal.timeout = realTimeout; }
    assert.equal(r.errors, 1);
    assert.equal(r.relayTimedOut, 1);
    const result = (await store.getResults({ fresh: true })).WBFIC0015;
    assert.equal(result.price, 2590); // прежняя
    assert.deepEqual(result.status, { code: 'kaspiTimeout', text: 'Kaspi не ответил вовремя' });
    assert.match(result.error, /Kaspi не ответил вовремя/);
    assert.deepEqual((await service.feed()).prices, { WBFIC0015: 2590 }); // в XML остаётся прежняя цена
    assert.ok(warnings.some((w) => /\[DEMPING\] цена не изменена у 1 товаров: WBFIC0015 \(Kaspi не ответил вовремя: .*; цена 2590\)/.test(w)), warnings.join('\n'));
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    restore();
  }
}));
