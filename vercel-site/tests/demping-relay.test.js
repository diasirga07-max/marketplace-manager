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

// Fake clock: Kaspi takes `kaspiMs` per request (or r.ms), Utilities.sleep advances the clock.
function loadRelay({ secret = SECRET, kaspi = (req) => ({ status: 200, body: kaspiJson(req.url.split('/').pop()) }), kaspiMs = 100 } = {}) {
  const calls = { fetchAll: [], fetch: [], sleep: [], log: [], console: [] };
  const clock = { now: 1_700_000_000_000 };
  const response = (r) => ({ getResponseCode: () => r.status, getContentText: () => r.body });
  const context = vm.createContext({
    Date: { now: () => clock.now },
    UrlFetchApp: {
      fetchAll: (requests) => { calls.fetchAll.push(requests); return requests.map((req) => response(kaspi(req))); },
      fetch: (url, req) => {
        calls.fetch.push({ url, req, at: clock.now });
        const r = kaspi(req, calls.fetch.length);
        clock.now += r.ms != null ? r.ms : kaspiMs;
        if (r.throws) throw new Error(r.throws);
        return response(r);
      },
    },
    Utilities: {
      sleep: (ms) => { calls.sleep.push(ms); clock.now += ms; },
      // Apps Script returns signed bytes
      computeDigest: (algorithm, value) => [...crypto.createHash('sha256').update(String(value), 'utf8').digest()].map((b) => (b > 127 ? b - 256 : b)),
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF_8' },
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => (key === 'RELAY_SECRET' ? secret : null) }) },
    ContentService: { MimeType: { JSON: 'application/json' }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
    Logger: { log: (line) => calls.log.push(String(line)) },
    console: { log: (...a) => calls.console.push(a.map(String).join(' ')) },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../kaspi-offers-relay/Code.gs'), 'utf8'), context, { filename: 'Code.gs' });
  const post = (body) => JSON.parse(context.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).text);
  return { context, calls, clock, post };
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

// What fetch throws when its AbortSignal.timeout fires — without waiting for the real timeout.
async function abortedAfter(ms) {
  await new Promise((r) => setTimeout(r, ms));
  throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
}

test('Code.gs: без верного секрета ничего не запрашивает', () => {
  const relay = loadRelay();
  for (const secret of [undefined, '', 'wrong', `${SECRET}x`]) {
    assert.deepEqual(relay.post({ secret, codes: ['166628759'], cityId: '710000000' }), { ok: false, error: 'forbidden' });
  }
  assert.deepEqual(loadRelay({ secret: null }).post({ secret: SECRET, codes: ['1234'] }), { ok: false, error: 'forbidden' }); // RELAY_SECRET не задан
  assert.deepEqual(relay.post('{oops'), { ok: false, error: 'bad json' });
  assert.equal(relay.calls.fetchAll.length + relay.calls.fetch.length, 0);
  assert.deepEqual(relay.calls.console, []);
  assert.deepEqual(JSON.parse(relay.context.doGet().text), { ok: true, service: 'grants-book-kaspi-offers-relay' });
});

test('Code.gs: тот же запрос к Kaspi, по одному с паузой 200 мс, ответ {code, status, ms, body}', () => {
  const relay = loadRelay({ kaspi: (req) => (req.url.endsWith('/333') ? { status: 405, body: '<html>405 Not Allowed</html>', ms: 900 } : { status: 200, body: kaspiJson(req.url.split('/').pop()) }) });
  const codes = ['111', '222', '333', '444', '555', '666', '777', '111', 'abc'];
  const out = relay.post({ secret: ` ${SECRET} `, codes, cityId: '750000000' });
  assert.equal(out.ok, true);
  assert.equal(out.cityId, '750000000');
  assert.deepEqual(out.results.map((r) => [r.code, r.status, r.ms]), [['111', 200, 100], ['222', 200, 100], ['333', 405, 900], ['444', 200, 100], ['555', 200, 100], ['666', 200, 100], ['777', 200, 100]]);
  assert.equal(relay.calls.fetchAll.length, 0); // не разом: Kaspi обслуживает fetchAll по 40–60 с
  assert.deepEqual(relay.calls.fetch.map((c) => c.url.split('/').pop()), ['111', '222', '333', '444', '555', '666', '777']);
  assert.deepEqual(relay.calls.sleep, [200, 200, 200, 200, 200, 200]); // пауза между запросами, после последнего — нет
  assert.equal(out.ms, 6 * 100 + 900 + 6 * 200);
  assert.deepEqual(relay.calls.console, ['111 200 100', '222 200 100', '333 405 900', '444 200 100', '555 200 100', '666 200 100', '777 200 100']);
  assert.ok(relay.calls.console.every((line) => !line.includes(SECRET)));
  const req = relay.calls.fetch[0].req;
  assert.equal(relay.calls.fetch[0].url, 'https://kaspi.kz/yml/offer-view/offers/111');
  assert.equal(req.method, 'post');
  assert.equal(req.contentType, 'application/json; charset=UTF-8');
  assert.equal(req.muteHttpExceptions, true);
  assert.equal(req.headers['X-KS-City'], '750000000');
  assert.equal(req.headers.Referer, 'https://kaspi.kz/shop/p/-111/?c=750000000');
  assert.equal(req.headers.Cookie, 'ks.tg=15'); // порядок продавцов как у покупателя
  assert.equal(offers.buildRequest('111', '750000000', 0).headers.Cookie, req.headers.Cookie);
  assert.deepEqual(JSON.parse(req.payload), JSON.parse(offers.buildRequest('111', '750000000', 0).body));
  assert.equal(relay.post({ secret: SECRET, codes: Array.from({ length: 51 }, (_, i) => String(1000 + i)) }).error, 'too many codes (max 50)');
  assert.equal(relay.post({ secret: SECRET, codes: [] }).error, 'no codes');
  assert.equal(relay.post({ secret: SECRET, codes: ['111'], cityId: 'x' }).cityId, '710000000');
});

test('Code.gs: 429 — пауза 2 с и один повтор; сбой сети — status 0 с причиной', () => {
  let tries222 = 0;
  const relay = loadRelay({ kaspi: (req) => {
    const code = req.url.split('/').pop();
    if (code === '222') { tries222 += 1; return tries222 === 1 ? { status: 429, body: 'Too Many Requests', ms: 150 } : { status: 200, body: kaspiJson(code), ms: 300 }; }
    if (code === '333') return { status: 429, body: 'Too Many Requests', ms: 50 }; // и повтор тоже 429
    if (code === '444') return { throws: 'Timeout', ms: 1000 };
    return { status: 200, body: kaspiJson(code) };
  } });
  const out = relay.post({ secret: SECRET, codes: ['111', '222', '333', '444'] });
  assert.deepEqual(out.results.map((r) => [r.code, r.status, r.ms, r.retried || false, r.firstStatus || null, r.error || '']), [
    ['111', 200, 100, false, null, ''],
    ['222', 200, 150 + 2000 + 300, true, 429, ''],
    ['333', 429, 50 + 2000 + 50, true, 429, ''], // повтор только один
    ['444', 0, 1000, false, null, 'Timeout'],
  ]);
  assert.deepEqual(relay.calls.fetch.map((c) => c.url.split('/').pop()), ['111', '222', '222', '333', '333', '444']);
  assert.deepEqual(relay.calls.sleep, [200, 2000, 200, 2000, 200]);
  assert.deepEqual(relay.calls.console, ['111 200 100', '222 429 150', '222 200 300 повтор после 429', '333 429 50', '333 429 50 повтор после 429', '444 0 1000']);
  assert.equal(JSON.parse(out.results[1].body).offers[0].price, 2650);
});

test('Code.gs: время budgetMs вышло — остальные коды не запрашиваются и приходят со skipped', () => {
  const relay = loadRelay({ kaspiMs: 400 });
  const out = relay.post({ secret: SECRET, codes: ['101', '102', '103', '104', '105'], budgetMs: 1000 });
  // 101: 0→400; пауза → 600; 102: →1000; 103: 1000 + 200 ≥ 1000 — не успеваем
  assert.deepEqual(out.results.map((r) => [r.code, r.status, r.ms, r.skipped || false]), [['101', 200, 400, false], ['102', 200, 400, false], ['103', 0, 0, true], ['104', 0, 0, true], ['105', 0, 0, true]]);
  assert.equal(out.results[2].error, 'не успел за 1 с');
  assert.equal(relay.calls.fetch.length, 2);
  assert.match(relay.calls.console[2], /не успели: 3 кодов \(103, 104, 105\)/);

  // первый код запрашивается всегда, даже если бюджет крошечный; повтор после 429 — только если успеваем
  const tight = loadRelay({ kaspi: () => ({ status: 429, body: '', ms: 1200 }) });
  const one = tight.post({ secret: SECRET, codes: ['101', '102'], budgetMs: 1 }); // меньше 1 с не бывает
  assert.deepEqual(one.results.map((r) => [r.code, r.status, r.retried || false, r.skipped || false]), [['101', 429, false, false], ['102', 0, false, true]]);
  assert.deepEqual(tight.calls.sleep, []);

  // без budgetMs — 75 с по умолчанию; больше 300 с не бывает (Apps Script обрывает через 6 минут)
  const slow = loadRelay({ kaspiMs: 30_000 });
  assert.deepEqual(slow.post({ secret: SECRET, codes: ['1001', '1002', '1003', '1004'] }).results.map((r) => r.skipped || false), [false, false, false, true]);
  const huge = loadRelay({ kaspiMs: 100_000 });
  assert.deepEqual(huge.post({ secret: SECRET, codes: ['1001', '1002', '1003', '1004', '1005'], budgetMs: 10_000_000 }).results.map((r) => r.skipped || false), [false, false, false, true, true]);
});

test('Code.gs: testOneCode пишет время и ответ Kaspi', () => {
  const one = loadRelay({ secret: null, kaspiMs: 255 }); // секрет для теста не нужен
  const r = one.context.testOneCode();
  assert.deepEqual({ ...r }, { code: '166628759', status: 200, ms: 255 });
  assert.equal(one.calls.fetch[0].url, 'https://kaspi.kz/yml/offer-view/offers/166628759');
  assert.equal(one.calls.log[0], 'Kaspi 166628759: HTTP 200 за 255 мс; предложений в ответе: 2, продавцов всего: 2; 1 место: GRANTS BOOK - офиц. магазин — 2650 ₸');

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

const NO_TRANSPORT_ENV = { KASPI_OFFERS_RELAY_URL: null, KASPI_RELAY_SECRET: null, KASPI_RELAY_BATCH: null, KASPI_RELAY_PARALLEL: null, KASPI_RELAY_TIMEOUT_MS: null, KASPI_OFFERS_PROXY_URL: null, KASPI_OFFERS_USE_WB_PROXY: null, WB_PROXY_URL: null, WB_PROXY_URLS: null };

test('настройка ретранслятора и выбор транспорта по переменным', withEnv(NO_TRANSPORT_ENV, async () => {
  assert.equal(offers.relayConfig(), null);
  assert.equal(offers.relayStatus(), 'не настроен');
  assert.equal(offers.autoTransport(), 'fetch');
  process.env.KASPI_OFFERS_RELAY_URL = RELAY_URL;
  assert.equal(offers.relayStatus(), 'нет KASPI_RELAY_SECRET');
  process.env.KASPI_RELAY_SECRET = `  ${SECRET}\n`;
  assert.deepEqual(offers.relayConfig(), { url: RELAY_URL, secret: SECRET, batch: 5, parallel: 2, timeoutMs: 90_000 });
  assert.equal(offers.relayStatus(), 'настроен');
  assert.equal(offers.autoTransport(), 'relay');
  process.env.KASPI_RELAY_BATCH = '20';
  process.env.KASPI_RELAY_PARALLEL = '10';
  assert.equal(offers.relayConfig().batch, 20);
  assert.equal(offers.relayConfig().parallel, 2); // не больше 2 одновременных вызовов
  process.env.KASPI_RELAY_PARALLEL = '1';
  assert.equal(offers.relayConfig().parallel, 1);
  for (const [value, ms] of [['120000', 120_000], [' 45000 ', 45_000], ['1000', 5_000], ['999999', 240_000], ['abc', 90_000], ['', 90_000]]) {
    process.env.KASPI_RELAY_TIMEOUT_MS = value;
    assert.equal(offers.relayConfig().timeoutMs, ms, value);
  }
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
  assert.ok(seen.every((b) => b.budgetMs === 80_000)); // на 10 с меньше таймаута пачки — скрипт отдаёт, что успел
  assert.equal(direct, 0);
  assert.equal(got.length, 45);
  assert.ok(got.every(([, ok, transport]) => ok && transport === 'relay'));
  const first = out.results.get(codes[0]).value;
  assert.deepEqual(first.offers.map((o) => [o.merchantId, o.price]), [['30418106', 2650], ['1', 2600]]);
  assert.equal(first.total, 2);
  assert.deepEqual(out.stats, { relay: 45, direct: 0, relayFailed: 0, relayTimedOut: 0, relayBatches: 3, relayError: '', deferred: 0, blockedRetried: 0, blockedRecovered: 0 });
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

test('капча через ретранслятор — код повторяется в конце запуска: со второго раза цены, иначе прежняя ошибка', withEnv(NO_TRANSPORT_ENV, async () => {
  const calls = new Map();
  const relayFetchImpl = async (url, init) => {
    const { codes } = JSON.parse(init.body);
    return new Response(JSON.stringify({ ok: true, results: codes.map((code) => {
      const n = (calls.get(code) || 0) + 1;
      calls.set(code, n);
      if (code === '111' && n === 1) return { code, status: 403, body: '<html>captcha</html>' };
      if (code === '222') return { code, status: 403, body: '<html>captcha</html>' };
      return { code, status: 200, body: kaspiJson(code) };
    }) }));
  };
  const got = [];
  const { results, stats } = await offers.fetchMany(['111', '222', '333'], {
    relay: { url: RELAY_URL, secret: SECRET, batch: 5 }, relayFetchImpl, pause: [0, 0],
    fetchImpl: async () => { throw new Error('direct must not be used'); },
    onResult: async (code, r) => got.push([code, r.ok]),
  });
  assert.equal(results.get('111').ok, true);
  assert.equal(results.get('111').value.transport, 'relay');
  assert.equal(results.get('222').ok, false);
  assert.equal(results.get('222').error.kind, 'blocked');
  assert.equal(results.get('333').ok, true);
  assert.deepEqual([...calls.entries()], [['111', 2], ['222', 2], ['333', 1]]); // повтор — один раз
  assert.deepEqual(got.map(([c]) => c).sort(), ['111', '222', '333']); // каждый код отдан ровно один раз
  assert.equal(stats.relay, 3);
  assert.equal(stats.blockedRetried, 2);
  assert.equal(stats.blockedRecovered, 1);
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

test('fetchMany: пачки по 5, не больше 2 вызовов ретранслятора одновременно, в логе ms по каждому коду', withEnv(NO_TRANSPORT_ENV, async () => {
  const relay = loadRelay({ kaspi: (req) => (req.url.endsWith('/200000007') ? { status: 429, body: 'slow down', ms: 120 } : { status: 200, body: kaspiJson(req.url.split('/').pop()), ms: 250 }) });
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
  const originalLog = console.log;
  const lines = [];
  console.log = (...a) => lines.push(a.join(' '));
  let out;
  try {
    out = await offers.fetchMany(codes, { relayFetchImpl, fetchImpl: async () => { throw new Error('direct must not be used'); } });
  } finally { console.log = originalLog; }
  const { results, stats } = out;
  assert.deepEqual(sizes.sort((a, b) => b - a), [5, 5, 5, 5, 3, 1]); // 1 — повтор кода с 429/капчей
  assert.equal(peak, 2);
  assert.equal(results.size, 23);
  assert.ok([...results.values()].filter((r) => r.ok).every((r) => r.value.transport === 'relay'));
  assert.equal(results.get('200000007').error.kind, 'blocked'); // 429 и после повтора
  assert.equal(stats.relayBatches, 6);
  assert.equal(stats.blockedRetried, 1);
  assert.equal(stats.blockedRecovered, 0);
  const batchLines = lines.filter((l) => l.startsWith('[DEMPING] relay batch'));
  assert.equal(batchLines.length, 6);
  assert.ok(batchLines.some((l) => /^\[DEMPING\] relay batch codes=5 ms=\d+ script=2050 \| 200000000=200\/250ms 200000001=200\/250ms 200000002=200\/250ms 200000003=200\/250ms 200000004=200\/250ms$/.test(l)), batchLines.join('\n'));
  assert.ok(batchLines.some((l) => / script=4040 \| 200000005=200\/250ms 200000006=200\/250ms 200000007=429→429\/2240ms 200000008=200\/250ms 200000009=200\/250ms$/.test(l)), batchLines.join('\n'));
  assert.ok(lines.every((l) => !l.includes(SECRET)));
}));

test('пачка не уложилась в таймаут — её коды «Kaspi не ответил вовремя» без прямых запросов, остальные сохраняются', withEnv(NO_TRANSPORT_ENV, async () => {
  const relay = loadRelay({ kaspiMs: 10 }); // 5 кодов с паузами укладываются в бюджет скрипта (1 с)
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
      relay: { url: RELAY_URL, secret: SECRET, batch: 5, parallel: 2, timeoutMs: 60 },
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

test('дедлайн запуска: пачку, обрезанную дедлайном, не помечаем ошибкой — она остаётся на следующий запуск', withEnv(NO_TRANSPORT_ENV, async () => {
  const relay = loadRelay();
  const forward = relayFetch(relay);
  const timeouts = [];
  const relayFetchImpl = async (url, init) => {
    const { codes } = JSON.parse(init.body);
    if (codes.includes('400000005')) await abortedAfter(20); // вторая пачка зависает до таймаута
    return forward(url, init);
  };
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...a) => warnings.push(a.join(' '));
  const realTimeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => { timeouts.push(ms); return realTimeout.call(AbortSignal, ms); };
  const got = [];
  try {
    const codes = Array.from({ length: 15 }, (_, i) => String(400000000 + i));
    const { results, stats } = await offers.fetchMany(codes, {
      relay: { url: RELAY_URL, secret: SECRET, batch: 5, parallel: 2, timeoutMs: 90_000 },
      relayFetchImpl,
      deadline: Date.now() + 40_000, // до конца запуска 40 с — меньше таймаута пачки
      onResult: async (code) => got.push(code),
    });
    assert.ok(timeouts.every((ms) => ms > 30_000 && ms <= 40_000), timeouts.join()); // таймаут обрезан до дедлайна
    assert.deepEqual(got.sort(), [...codes.slice(0, 5), ...codes.slice(10)].sort());
    for (const code of codes.slice(5, 10)) assert.equal(results.has(code), false, code); // без результата и без ошибки
    assert.equal(stats.deferred, 5);
    assert.equal(stats.relayTimedOut, 0);
    assert.equal(stats.relayError, '');
    assert.ok(warnings.some((w) => /время запуска вышло, 5 товаров перенесены на следующий запуск \(коды 400000005, /.test(w)), warnings.join('\n'));
  } finally { console.warn = originalWarn; AbortSignal.timeout = realTimeout; }

  // до дедлайна меньше 15 с — пачки не начинаются, всё ждёт следующего запуска
  let called = 0;
  const late = await offers.fetchMany(['500000001', '500000002'], {
    relay: { url: RELAY_URL, secret: SECRET, batch: 5, parallel: 2, timeoutMs: 90_000 },
    relayFetchImpl: async () => { called += 1; throw new Error('must not be called'); },
    fetchImpl: async () => { called += 1; throw new Error('must not be called'); },
    deadline: Date.now() + 10_000,
  });
  assert.equal(called, 0);
  assert.equal(late.results.size, 0);
  assert.equal(late.stats.deferred, 2);
}));

test('ретранслятор пропустил коды (skipped): по дедлайну — перенос, иначе «Kaspi не ответил вовремя»', withEnv(NO_TRANSPORT_ENV, async () => {
  const sent = [];
  const relayFetchImpl = async (url, init) => {
    sent.push(JSON.parse(init.body).budgetMs);
    return new Response(JSON.stringify({ ok: true, ms: 8000, results: [
      { code: '111', status: 200, ms: 7800, body: kaspiJson('111') },
      { code: '222', status: 0, ms: 0, body: '', skipped: true, error: 'не успел за 8 с' },
    ] }));
  };
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...a) => warnings.push(a.join(' '));
  try {
    const relayCfg = { url: RELAY_URL, secret: SECRET, batch: 5, parallel: 2, timeoutMs: 20_000 };
    const plain = await offers.fetchMany(['111', '222'], { relay: relayCfg, relayFetchImpl });
    assert.equal(plain.results.get('111').ok, true);
    const err = plain.results.get('222').error;
    assert.equal(err.kind, 'timeout');
    assert.equal(err.message, 'Kaspi не ответил вовремя: ретранслятор не успел за 8 с');
    assert.equal(plain.stats.relayTimedOut, 1);
    assert.equal(plain.stats.deferred, 0);

    const cut = await offers.fetchMany(['111', '222'], { relay: relayCfg, relayFetchImpl, deadline: Date.now() + 16_000 });
    assert.equal(cut.results.get('111').ok, true);
    assert.equal(cut.results.has('222'), false);
    assert.equal(cut.stats.deferred, 1);
    assert.equal(cut.stats.relayTimedOut, 0);
    assert.equal(sent[0], 15_000); // 20 с − 5 с
    assert.ok(sent[1] > 11_000 && sent[1] <= 12_000, String(sent[1])); // ~16 с до дедлайна − 4 с
    assert.ok(warnings.some((w) => /не успел до конца запуска — 1 товаров перенесены на следующий запуск \(коды 222\)/.test(w)), warnings.join('\n'));
  } finally { console.warn = originalWarn; }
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
    assert.equal(relay.calls.fetch[0].url, 'https://kaspi.kz/yml/offer-view/offers/166628759');
    assert.equal(relay.calls.fetchAll.length, 0);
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

test('cron у дедлайна: зависшая пачка переносится по курсору без ошибки, следующий запуск её проверяет', withEnv({ ...NO_TRANSPORT_ENV, KASPI_OFFERS_RELAY_URL: RELAY_URL, KASPI_RELAY_SECRET: SECRET, KASPI_RELAY_BATCH: '1', KASPI_RELAY_PARALLEL: '1', GB_DEMPING_DEADLINE_MS: '40000' }, async () => {
  const { createFake, install } = require('./helpers/fake-sheets');
  const service = require('../lib/demping/service');
  const store = require('../lib/demping/store');
  const fake = createFake();
  const head = ['Артикул', 'Название', 'Цена оптовая', 'Налог', 'Комиссия Kaspi', 'Расходы на упаковку', 'Доставка', 'Цена за рекламу', 'Цена Kaspi округл. до 10 (₸)', 'Количество', 'Дни доставки', 'Ссылка товара КASPI', 'Код товара Kaspi'];
  const product = (sku, code) => [sku, `Книга ${sku}`, 1500, 0.03, 0.125, 40, 10, 0, 2650, 30, 2, `https://kaspi.kz/shop/p/x-${code}/`, ''];
  fake.seed('Прайс KASPI', [head, product('WBFIC0015', '166628759'), product('WBFIC0016', '166628760'), product('WBFIC0017', '166628761')]);
  const restore = install(fake);
  const kv = globalThis.__GB_DEMPING_KV;
  kv.memory.clear(); kv.index = null; kv.indexAt = 0; kv.functionsPromise = Promise.resolve(null);
  if (globalThis.__GB_DEMPING_CATALOG) { globalThis.__GB_DEMPING_CATALOG.functionsPromise = Promise.resolve(null); }
  if (service.__test.reset) service.__test.reset();
  const relay = loadRelay();
  const seen = [];
  const healthy = relayFetch(relay, seen);
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const warnings = [];
  const skus = ['WBFIC0015', 'WBFIC0016', 'WBFIC0017'];
  try {
    globalThis.fetch = healthy;
    await service.addProducts(skus);
    await service.updateProducts(skus.map((sku) => ({ sku, enabled: true })));
    await service.saveSettings({ botEnabled: true });
    await service.checkProducts(skus);
    const before = await store.getResults({ fresh: true });
    assert.ok(skus.every((sku) => before[sku].price === 2590));

    // до конца запуска 40 с (меньше таймаута пачки 90 с): пачка WBFIC0016 зависает и обрывается дедлайном
    globalThis.fetch = async (url, init) => {
      if (JSON.parse(init.body).codes.includes('166628760')) await abortedAfter(20);
      return healthy(url, init);
    };
    console.warn = (...a) => warnings.push(a.join(' '));
    const first = await service.cron();
    assert.equal(first.checked, 2);
    assert.equal(first.errors, 0); // не ошибка
    assert.equal(first.deferred, 1);
    assert.equal(first.finishedCycle, false);
    assert.equal(first.next, 1);
    const cursor = await store.getCursor();
    assert.equal(cursor.next, 1);
    assert.equal(cursor.lastSku, 'WBFIC0015');
    const mid = await store.getResults({ fresh: true });
    assert.deepEqual(mid.WBFIC0016, before.WBFIC0016); // ни статуса «Kaspi не ответил», ни новой цены
    assert.ok(mid.WBFIC0017.checkedAt >= before.WBFIC0017.checkedAt);
    assert.ok(warnings.some((w) => /время запуска вышло, 1 товаров перенесены на следующий запуск \(коды 166628760\)/.test(w)), warnings.join('\n'));
    assert.ok(warnings.some((w) => /не успели до конца запуска: 1 товаров — следующий запуск продолжит с них по курсору/.test(w)), warnings.join('\n'));
    assert.ok(warnings.every((w) => !w.includes(SECRET)));

    // следующий запуск начинает с перенесённого товара
    globalThis.fetch = healthy;
    seen.length = 0;
    const second = await service.cron();
    assert.deepEqual(seen.map((b) => b.codes.join()), ['166628760', '166628761']);
    assert.equal(second.from, 1);
    assert.equal(second.checked, 2);
    assert.equal(second.deferred, 0);
    assert.equal(second.finishedCycle, true);
    const after = await store.getResults({ fresh: true });
    assert.equal(after.WBFIC0016.status.code, before.WBFIC0016.status.code);
    assert.equal(after.WBFIC0016.transport, 'relay');
    assert.equal((await store.getCursor()).cycle, cursor.cycle + 1);
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    restore();
  }
}));
