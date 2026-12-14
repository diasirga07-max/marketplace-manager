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

// ---------- «Kaspi → Flip»: сквозные проверки с подменённым fetch ----------
// Подробные тесты — tests/kaspi-card.test.js (разбор, ретранслятор) и tests/flip-service.test.js (черновики).

const fs = require('node:fs');
const path = require('node:path');
const kaspiCard = require('../lib/cards/kaspi-card');
const duplicates = require('../lib/flip/duplicates');
const { createFlipService, priceWithMarkup } = require('../lib/cards/flip-service');

const KASPI_FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures/kaspi-product-166628759.html'), 'utf8');
const RELAY = { url: 'https://relay.example/exec', secret: 'test-secret' };

test('Kaspi: карточка по ссылке через ретранслятор разбирается по фикстуре; секрет уходит только в тело POST', async () => {
  let sent;
  const relayFetch = async (url, init) => {
    sent = { url, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ ok: true, action: 'product', results: [{ code: '166628759', status: 200, ms: 900, body: KASPI_FIXTURE }] }), { status: 200 });
  };
  const p = await kaspiCard.fetchProduct('https://kaspi.kz/shop/p/kniga-166628759/?c=750000000', { relay: RELAY, relayFetchImpl: relayFetch, fetchImpl: async () => { throw new Error('напрямую не ходить'); } });
  assert.equal(sent.url, RELAY.url);
  assert.deepEqual([sent.body.action, sent.body.codes, sent.body.secret], ['product', ['166628759'], RELAY.secret]);
  assert.equal(p.title, 'Книга Лермонтов М. Ю: Герой нашего времени');
  assert.equal(p.fields.isbn, '978-5-392-44861-6');
  assert.equal(p.specs.length, 10);
  assert.equal(p.images.length, 4);
  assert.doesNotMatch(JSON.stringify(p), /test-secret/);
});

test('Цена Flip: колонка N «Прайс KASPI» + наценка, вверх до 10 ₸; по умолчанию наценка 0 %', () => {
  assert.equal(priceWithMarkup(2650, 0), 2650);
  assert.equal(priceWithMarkup(2650, 7), 2840); // 2835,5 → 2840
  assert.equal(priceWithMarkup(0, 10), null);
});

test('Дубли: свои товары по продажам Flip (последовательно) и каталог по витрине flip.kz', async () => {
  const before = process.env.FLIP_API_KEY;
  process.env.FLIP_API_KEY = 'test-key';
  duplicates.__test.reset();
  const flipCalls = [];
  const flipFetch = async (url, init) => {
    flipCalls.push({ path: new URL(url).pathname, auth: init.headers.Authorization });
    return fakeResponse(200, { items: { rows: [{ type: 'sale', name: 'Герой нашего времени', barcode: '9785392448616', supplierCodes: ['KITAPENT00010'], cnt: 1, sellingPrice: 2650 }], pagination: { currentPage: 1, pages: 1 } } });
  };
  const storefront = async (url) => {
    assert.match(String(url), /^https:\/\/www\.flip\.kz\/search\?search=9785392448616$/);
    return new Response('<a href="/catalog?prod=5539157" class="product"><img src="//s.f.kz/1.jpg" alt="Герой нашего времени"></a>', { status: 200 });
  };
  try {
    const r = await duplicates.check({ article: 'KITAPENT00010', isbn: '978-5-392-44861-6' }, { fetchImpl: flipFetch, storefrontFetch: storefront, pauseMs: 0 });
    assert.ok(flipCalls.length >= 1 && flipCalls.every((c) => c.path === '/api/v1/statistics/sales' && c.auth === 'test-key'));
    assert.deepEqual([...new Set(r.mine.map((m) => m.from))], ['продажи']);
    assert.ok(r.mine.some((m) => m.how === 'артикул KITAPENT00010') || r.mine.some((m) => /штрихкод/.test(m.how)));
    assert.equal(r.catalog[0].url, 'https://www.flip.kz/catalog?prod=5539157');
  } finally {
    duplicates.__test.reset();
    if (before === undefined) delete process.env.FLIP_API_KEY;
    else process.env.FLIP_API_KEY = before;
  }
});

test('Запрос для Flip собирается из черновика; без подтверждения после предпросмотра отправка отклоняется', async () => {
  const db = { 'flip-drafts': [], 'flip-settings': { markupPercent: 0, copyright: true }, settings: {} };
  const store = { getValue: async (k, f) => structuredClone(k in db ? db[k] : f), set: async (k, v) => { db[k] = structuredClone(v); return { persisted: true }; } };
  const service = createFlipService({
    store, kaspiCard, ai: null, wb: {}, design: {}, images: {},
    priceBook: { find: async () => ({ sku: 'KITAPENT00010', basePrice: 2650 }) },
    duplicates: { check: async () => ({ checkedAt: 1, mine: [], catalog: [], errors: [] }) },
    flipClient: { configured: () => true },
  });
  const { draft } = await service.manual({}, { title: 'Герой нашего времени', description: 'Роман', brand: 'Проспект', isbn: '978-5-392-44861-6', characteristics: 'Автор: Лермонтов', images: ['https://s.public.blob.vercel-storage.com/cards/flip/1.jpg'] });
  await service.save({ id: draft.id, patch: { category: 'Художественная литература' } });
  const pv = await service.preview({ id: draft.id, origin: 'https://site.example' });
  assert.equal(pv.ready, true);
  assert.deepEqual(pv.payload.images, ['https://s.public.blob.vercel-storage.com/cards/flip/1.jpg', 'https://site.example/cards-copyright.jpg?v=2']);
  assert.equal(pv.payload.price, 2650);
  assert.equal(pv.payload.article, 'KITAPENT00010');
  assert.deepEqual(pv.payload.characteristics, [{ name: 'Автор', value: 'Лермонтов' }]);
  assert.match(pv.previewHash, /^[0-9a-f]{32}$/);
  await assert.rejects(service.submit({ id: draft.id }), (e) => e.code === 'confirm_required');
  await assert.rejects(service.submit({ id: draft.id, confirm: true, origin: 'https://site.example' }), (e) => e.code === 'confirm_required');
  await service.save({ id: draft.id, patch: { price: 3000 } });
  await assert.rejects(service.submit({ id: draft.id, confirm: true, previewHash: pv.previewHash, origin: 'https://site.example' }), /изменилась после предпросмотра/);
  const fresh = await service.preview({ id: draft.id, origin: 'https://site.example' });
  await assert.rejects(service.submit({ id: draft.id, confirm: true, previewHash: fresh.previewHash, origin: 'https://site.example' }), (e) => e.code === 'flip_api_unconfirmed');
  assert.equal(db['flip-drafts'][0].status, 'draft');
});
