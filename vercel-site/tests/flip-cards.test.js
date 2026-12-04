'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const client = require('../lib/flip/client');
const { probeCatalog } = require('../lib/flip/probe');
const { createService } = require('../lib/cards/service');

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
    const path = new URL(url).pathname.split('/').at(-1);
    calls.push({ path, method: init.method, auth: init.headers.Authorization });
    return fakeResponse(...responseByPath[path]);
  };
  try {
    const result = await probeCatalog({ fetchImpl, pauseMs: 0 });
    assert.deepEqual(calls.map((x) => x.path), ['categories', 'attributes', 'products', 'produces', 'brands']);
    assert.ok(calls.every((x) => x.method === 'GET' && x.auth === 'test-key'));
    assert.deepEqual(result.results.map((x) => x.status), [200, 200, 404, 200, 403]);
    assert.deepEqual(result.results.map((x) => x.found), [true, false, false, true, false]);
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

test('published WB cards become editable Flip drafts; draft saves never publish', async () => {
  const records = {
    cards: [{ id: 'wb-1', source: 'WB', status: 'published', sku: 'KITAPENT00123', title: 'Книга', description: 'Описание', brand: 'Издательство', images: ['https://cdn.example/book.jpg'], attributes: { isbn: '9780000000001' }, wb: { options: [] } }],
    'flip-drafts': [],
    'flip-settings': { markupPercent: 5, copyright: false },
  };
  const store = {
    getValue: async (key) => structuredClone(records[key] || []),
    set: async (key, value) => { records[key] = structuredClone(value); return { persisted: true }; },
    durable: () => false,
  };
  const service = createService({
    store, wb: {}, kaspi: {}, ai: {}, images: {}, design: {},
    price: { nextSku: async () => 'KITAPENT00124', priceForSku: async () => 2000 },
  });
  const data = await service.flipData();
  assert.equal(data.sources[0].id, 'wb-1');
  const { created } = await service.flipCreateDrafts({ sourceIds: ['wb-1'] });
  assert.equal(created[0].article, 'KITAPENT00123');
  assert.equal(created[0].price, 2100);
  assert.equal(created[0].copyright, false);
  assert.equal(created[0].isbn, '9780000000001');
  const saved = await service.flipSaveDraft({ id: created[0].id, patch: { title: 'Изменённый заголовок', price: 2300 } });
  assert.equal(saved.draft.title, 'Изменённый заголовок');
  assert.equal(saved.draft.price, 2300);
  assert.equal(records.cards[0].title, 'Книга');
  assert.equal(records.cards[0].status, 'published');
  assert.equal(records['flip-drafts'][0].status, 'draft');
});
