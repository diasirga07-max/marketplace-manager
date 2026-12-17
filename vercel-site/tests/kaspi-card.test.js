'use strict';

// «Kaspi → Flip»: разбор страницы товара Kaspi (lib/cards/kaspi-card.js) по живому обезличенному образцу
// tests/fixtures/kaspi-product-166628759.html и режимы product / image ретранслятора (kaspi-offers-relay/Code.gs в vm).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const kc = require('../lib/cards/kaspi-card');

const FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures/kaspi-product-166628759.html'), 'utf8');
const RELAY = { url: 'https://script.google.com/macros/s/TEST/exec', secret: 'relay-secret-0123456789abcdef' };

function loadRelay({ secret = RELAY.secret, kaspi }) {
  const calls = { fetch: [], sleep: [], console: [] };
  const clock = { now: 1_700_000_000_000 };
  const context = vm.createContext({
    Date: { now: () => clock.now },
    UrlFetchApp: {
      fetchAll: () => { throw new Error('fetchAll не используется'); },
      fetch: (url, req) => {
        calls.fetch.push({ url, req });
        const r = kaspi(url, req);
        clock.now += r.ms || 100;
        return {
          getResponseCode: () => r.status,
          getContentText: () => r.body || '',
          getContent: () => [...Buffer.from(r.bytes || '')],
          getHeaders: () => ({ 'Content-Type': r.type || 'text/html' }),
        };
      },
    },
    Utilities: {
      sleep: (ms) => { calls.sleep.push(ms); clock.now += ms; },
      computeDigest: (a, value) => [...crypto.createHash('sha256').update(String(value), 'utf8').digest()].map((b) => (b > 127 ? b - 256 : b)),
      base64Encode: (bytes) => Buffer.from(bytes.map((b) => (b < 0 ? b + 256 : b))).toString('base64'),
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF_8' },
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k === 'RELAY_SECRET' ? secret : null) }) },
    ContentService: { MimeType: { JSON: 'application/json' }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
    Logger: { log: () => {} },
    console: { log: (...a) => calls.console.push(a.map(String).join(' ')) },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../kaspi-offers-relay/Code.gs'), 'utf8'), context, { filename: 'Code.gs' });
  const post = (body) => JSON.parse(context.doPost({ postData: { contents: JSON.stringify(body) } }).text);
  return { calls, post };
}

const viaRelay = (relay, seen = []) => async (url, init) => {
  assert.equal(url, RELAY.url);
  const body = JSON.parse(init.body);
  seen.push(body);
  return new Response(JSON.stringify(relay.post(body)), { status: 200 });
};

test('parseCode: ссылка, код, мусор', () => {
  assert.equal(kc.parseCode('https://kaspi.kz/shop/p/kniga-lermontov-m-yu-geroi-nashego-vremeni-166628759/?c=750000000'), '166628759');
  assert.equal(kc.parseCode(' 166628759 '), '166628759');
  assert.equal(kc.parseCode('https://example.com/shop/p/-166628759/'), '');
  assert.equal(kc.parseCode('abc'), '');
  assert.equal(kc.productUrl('166628759'), 'https://kaspi.kz/shop/p/-166628759/');
});

test('parseHtml: название, бренд, категория, все характеристики, фото в максимальном размере', () => {
  const p = kc.parseHtml(FIXTURE, { code: '166628759' });
  assert.equal(p.code, '166628759');
  assert.equal(p.title, 'Книга Лермонтов М. Ю: Герой нашего времени');
  assert.equal(p.brand, 'Проспект');
  assert.equal(p.category.title, 'Художественная литература');
  assert.deepEqual(p.category.path, ['Досуг, книги', 'Книги', 'Художественная литература']);
  assert.equal(p.specs.length, 10);
  assert.ok(p.specs.every((s) => s.name && s.value));
  assert.equal(p.fields.isbn, '978-5-392-44861-6');
  assert.equal(p.images.length, 4);
  assert.ok(p.images.every((u) => /^https:\/\/resources\.cdn-kaspi\.kz\/img\/m\/p\/.+\.jpg$/.test(u) && !u.includes('?')));
  assert.equal(p.price, 2650);
  assert.equal(p.description, '');
});

test('описание: строка с HTML и массив абзацев', () => {
  // в живом ответе описание лежит в item.descriptions (у образца — пустой массив)
  assert.equal((FIXTURE.match(/"descriptions":\[\]/g) || []).length, 1);
  const page = (desc) => FIXTURE.replace('"descriptions":[]', `"descriptions":${JSON.stringify(desc)}`);
  assert.equal(kc.parseHtml(page(['<p>Первый&nbsp;абзац</p><p>Второй<br>строка</p>'])).description, 'Первый абзац\n\nВторой\nстрока');
  assert.equal(kc.parseHtml(page([{ title: 'О книге', text: 'Роман' }, 'Ещё'])).description, 'О книге\nРоман\n\nЕщё');
  assert.equal(kc.maxImageUrl('https://resources.cdn-kaspi.kz/img/m/p/a.jpg?format=gallery-medium'), 'https://resources.cdn-kaspi.kz/img/m/p/a.jpg');
});

test('описание: одинаковый текст в description и descriptions не повторяется', () => {
  const text = 'Назар аударыңыз! Кітаптың сапасы орташа.\nОбратите внимание! Качество книги — среднее.';
  const page = FIXTURE.replace('"description":null', `"description":${JSON.stringify(text.replace('\n', '<br>'))}`)
    .replace('"descriptions":[]', `"descriptions":${JSON.stringify([{ title: 'Описание', text: text.replace('\n', '<br>') }, { title: 'Состав', text: 'Сборник заданий' }])}`);
  assert.ok(FIXTURE.includes('"description":null'));
  assert.equal(kc.parseHtml(page).description, `${text}\n\nСостав\nСборник заданий`);
  // короткий блок, целиком входящий в длинный, заменяется длинным
  const page2 = FIXTURE.replace('"description":null', '"description":"Кратко"').replace('"descriptions":[]', '"descriptions":["Кратко. А подробнее — здесь."]');
  assert.equal(kc.parseHtml(page2).description, 'Кратко. А подробнее — здесь.');
});

test('fetchProduct: через ретранслятор (режим product), секрет не в журнале', async () => {
  const relay = loadRelay({ kaspi: (url) => (url === 'https://kaspi.kz/shop/p/-166628759/' ? { status: 200, body: FIXTURE } : { status: 404 }) });
  const seen = [];
  const p = await kc.fetchProduct('https://kaspi.kz/shop/p/x-166628759/', { relay: RELAY, relayFetchImpl: viaRelay(relay, seen), fetchImpl: async () => { throw new Error('напрямую не ходить'); } });
  assert.equal(p.via, 'relay');
  assert.equal(p.title, 'Книга Лермонтов М. Ю: Герой нашего времени');
  assert.equal(seen[0].action, 'product');
  assert.deepEqual(seen[0].codes, ['166628759']);
  assert.equal(relay.calls.fetch[0].req.method, 'get');
  assert.ok(relay.calls.console.every((l) => !l.includes(RELAY.secret)));
});

test('fetchProduct: сначала воркер (настоящий браузер) — с секретом, без ретранслятора; 404 и ошибки воркера', async () => {
  const WORKER = { url: 'https://worker.example', secret: 'w-secret' };
  const seen = [];
  const workerFetchImpl = async (url, init) => {
    seen.push({ url: String(url), auth: init.headers.Authorization, body: JSON.parse(init.body) });
    const code = JSON.parse(init.body).code;
    if (code === '166628759') return new Response(JSON.stringify({ ok: true, code, status: 200, found: true, html: FIXTURE, title: 'x' }), { status: 200 });
    if (code === '404404') return new Response(JSON.stringify({ ok: true, code, status: 404, found: false, error: 'Товар не найден на Kaspi (404)' }), { status: 200 });
    return new Response(JSON.stringify({ ok: false, error: 'Not found' }), { status: 404 });
  };
  const noRelay = async () => { throw new Error('ретранслятор не нужен'); };
  const p = await kc.fetchProduct('https://kaspi.kz/shop/p/x-166628759/', { worker: WORKER, workerFetchImpl, relay: RELAY, relayFetchImpl: noRelay, fetchImpl: noRelay });
  assert.equal(p.via, 'worker');
  assert.equal(p.title, 'Книга Лермонтов М. Ю: Герой нашего времени');
  assert.deepEqual(seen[0], { url: 'https://worker.example/kaspi-product', auth: 'Bearer w-secret', body: { code: '166628759' } });
  await assert.rejects(kc.fetchProduct('404404', { worker: WORKER, workerFetchImpl, relay: null, fetchImpl: noRelay }), (e) => e.code === 'kaspi_not_found');
  // старый воркер без /kaspi-product → ретранслятор, а в ошибке — подсказка обновить воркер
  const relay = loadRelay({ kaspi: () => ({ status: 200, body: FIXTURE }) });
  const viaR = await kc.fetchProduct('777777', { worker: WORKER, workerFetchImpl, relay: RELAY, relayFetchImpl: viaRelay(relay, []), fetchImpl: noRelay });
  assert.equal(viaR.via, 'relay');
  await assert.rejects(kc.fetchProduct('777777', { worker: WORKER, workerFetchImpl, relay: null, fetchImpl: async () => new Response('', { status: 429 }) }), (e) => {
    assert.equal(e.code, 'kaspi_unavailable');
    assert.match(e.message, /обновите воркер на Railway/);
    assert.doesNotMatch(e.message, /w-secret/);
    return true;
  });
});

test('fetchProduct: ретранслятор получил HTTP 200 без данных товара — прямая попытка, затем понятная ошибка с закладкой', async () => {
  const stub = '<html><head><title>Kaspi.kz — проверка</title></head><body>подождите…</body></html>';
  const relay = loadRelay({ kaspi: () => ({ status: 200, body: stub }) });
  const warn = console.warn;
  const logged = [];
  console.warn = (line) => logged.push(String(line));
  try {
    let direct = 0;
    await assert.rejects(kc.fetchProduct('154037693', { relay: RELAY, relayFetchImpl: viaRelay(relay, []), fetchImpl: async () => { direct += 1; return new Response('', { status: 429 }); } }), (e) => {
      assert.equal(e.code, 'kaspi_unavailable');
      assert.match(e.message, /без данных товара \(«Kaspi\.kz — проверка», \d+ симв\.\)/);
      assert.match(e.message, /HTTP 429/);
      assert.match(e.message, /закладку/);
      return true;
    });
    assert.equal(direct, 1, 'после пустой страницы — одна прямая попытка');
    assert.ok(logged.some((l) => /154037693.*без данных товара.*«Kaspi\.kz — проверка»/.test(l)));
    // прямая попытка удалась — карточка есть
    const ok = await kc.fetchProduct('166628759', { relay: RELAY, relayFetchImpl: viaRelay(relay, []), fetchImpl: async () => new Response(FIXTURE, { status: 200 }) });
    assert.equal(ok.via, 'direct');
    assert.equal(ok.title, 'Книга Лермонтов М. Ю: Герой нашего времени');
  } finally {
    console.warn = warn;
  }
});

test('fetchProduct: ретранслятор не настроен и Kaspi не отвечает — понятная ошибка для ручного ввода', async () => {
  await assert.rejects(kc.fetchProduct('166628759', { relay: null, fetchImpl: async () => new Response('', { status: 403 }) }), (e) => {
    assert.equal(e.code, 'kaspi_unavailable');
    assert.match(e.message, /ретранслятор/);
    assert.match(e.message, /HTTP 403/);
    assert.match(e.message, /вручную/);
    return true;
  });
  const old = async () => new Response(JSON.stringify({ ok: false, error: 'no codes' }), { status: 200 });
  await assert.rejects(kc.fetchProduct('166628759', { relay: RELAY, relayFetchImpl: old, fetchImpl: async () => new Response('', { status: 403 }) }), /старой версии Code\.gs/);
  await assert.rejects(kc.fetchProduct('166628759', { relay: null, fetchImpl: async () => new Response('', { status: 404 }) }), (e) => e.code === 'kaspi_not_found');
});

test('Code.gs: режим product — по одному с паузой, лимит 5 кодов; неизвестный action отклоняется', () => {
  const relay = loadRelay({ kaspi: () => ({ status: 200, body: '<html>ok</html>' }) });
  const out = relay.post({ secret: RELAY.secret, action: 'product', codes: ['111', '222', '111', 'x'] });
  assert.equal(out.ok, true);
  assert.deepEqual(out.results.map((r) => [r.code, r.status, r.body]), [['111', 200, '<html>ok</html>'], ['222', 200, '<html>ok</html>']]);
  assert.deepEqual(relay.calls.fetch.map((c) => c.url), ['https://kaspi.kz/shop/p/-111/', 'https://kaspi.kz/shop/p/-222/']);
  assert.deepEqual(relay.calls.sleep, [200]);
  assert.match(relay.post({ secret: RELAY.secret, action: 'product', codes: ['1001', '1002', '1003', '1004', '1005', '1006'] }).error, /too many codes/);
  assert.deepEqual(relay.post({ secret: RELAY.secret, action: 'delete' }), { ok: false, error: 'unknown action' });
  assert.deepEqual(relay.post({ secret: 'wrong', action: 'product', codes: ['111'] }), { ok: false, error: 'forbidden' });
});

test('Code.gs: режим image — только CDN Kaspi, base64; fetchImages берёт через ретранслятор, если CDN не пустил', async () => {
  const relay = loadRelay({ kaspi: (url) => ({ status: 200, bytes: `JPEG:${url.split('/').pop()}`, type: 'image/jpeg' }) });
  const out = relay.post({ secret: RELAY.secret, action: 'image', urls: ['https://resources.cdn-kaspi.kz/img/m/p/a.jpg', 'https://evil.example/x.jpg'] });
  assert.equal(out.results.length, 1);
  assert.equal(Buffer.from(out.results[0].base64, 'base64').toString(), 'JPEG:a.jpg');
  assert.equal(relay.calls.fetch.length, 1);

  const got = await kc.fetchImages(['https://resources.cdn-kaspi.kz/img/m/p/b.jpg?format=gallery-large'], {
    relay: RELAY,
    fetchImpl: async () => new Response('', { status: 403 }),
    relayFetchImpl: viaRelay(relay),
  });
  assert.equal(got.get('https://resources.cdn-kaspi.kz/img/m/p/b.jpg').toString(), 'JPEG:b.jpg');
});

test('Code.gs: режим цен для «Демпинга» без action работает как раньше', () => {
  const relay = loadRelay({ kaspi: () => ({ status: 200, body: '{"offers":[]}' }) });
  const out = relay.post({ secret: RELAY.secret, codes: ['111'], cityId: '710000000' });
  assert.equal(out.ok, true);
  assert.equal(out.cityId, '710000000');
  assert.equal(relay.calls.fetch[0].url, 'https://kaspi.kz/yml/offer-view/offers/111');
  assert.equal(relay.calls.fetch[0].req.method, 'post');
});
