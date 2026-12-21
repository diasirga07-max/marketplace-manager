'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../lib/sostav/core');
const sostav = require('../lib/sostav/handler');
const { internal } = require('../lib/grants-data-service');

function order(id, attrs = {}, kd = {}) {
  return {
    id,
    attributes: {
      code: '1180000001',
      state: 'KASPI_DELIVERY',
      status: 'ACCEPTED_BY_MERCHANT',
      totalPrice: 5000,
      deliveryMode: 'DELIVERY_PICKUP',
      deliveryAddress: { town: 'Алматы', streetName: 'Абая', apartment: '7' },
      customer: { name: 'Секрет', cellPhone: '7000000000' },
      ...attrs,
      kaspiDelivery: { ...kd },
    },
  };
}

test('order code candidates: suffix, № sign, junk', () => {
  assert.deepEqual(core.codeCandidates('1167905152-1'), ['1167905152-1', '1167905152']);
  assert.deepEqual(core.codeCandidates('№ 1167905152'), ['1167905152']);
  assert.deepEqual(core.codeCandidates(' 1167905152, '), ['1167905152']);
  assert.deepEqual(core.codeCandidates('abc!'), []);
  assert.deepEqual(core.codeCandidates(''), []);
});

test('composition is editable only before the waybill and while the order is open', () => {
  assert.equal(core.editability(order('o').attributes).editable, true);
  assert.equal(core.editability(order('o', { status: 'APPROVED_BY_BANK', state: 'NEW' }).attributes).editable, true);
  assert.equal(core.editability(order('o', {}, { waybill: 'https://kaspi.kz/w.pdf' }).attributes).editable, false);
  assert.equal(core.editability(order('o', {}, { courierTransmissionDate: Date.now() }).attributes).editable, false);
  assert.equal(core.editability(order('o', { assembled: true }).attributes).editable, false);
  assert.equal(core.editability(order('o', { status: 'COMPLETED' }).attributes).editable, false);
  assert.equal(core.editability(order('o', { status: 'CANCELLED' }).attributes).editable, false);
  assert.equal(core.editability(order('o', { state: 'ARCHIVE' }).attributes).editable, false);
  assert.match(core.editability(order('o', {}, { waybill: 'x' }).attributes).why, /Накладная/);
});

test('snapshot has no customer data', () => {
  const s = core.snapshot(order('o', { code: '1180000001-1' }));
  assert.equal(s.code, '1180000001');
  assert.equal(s.city, 'Алматы');
  assert.equal(s.editable, true);
  assert.doesNotMatch(JSON.stringify(s), /Секрет|7000000000|Абая/);
});

test('validateChange: consent, reason, only decrease, never empty the whole order', () => {
  const items = [{ entryId: 'e1', quantity: 2 }, { entryId: 'e2', quantity: 1 }];
  const base = { entryId: 'e1', remainedQuantity: 1, reason: 'BUYER_CANCELLATION_BY_MERCHANT', consent: true };
  assert.equal(core.validateChange(items, { ...base, consent: false }).ok, false);
  assert.equal(core.validateChange(items, { ...base, reason: 'WHATEVER' }).ok, false);
  assert.equal(core.validateChange(items, { ...base, entryId: 'nope' }).ok, false);
  assert.equal(core.validateChange(items, { ...base, remainedQuantity: 2 }).ok, false);
  assert.equal(core.validateChange(items, { ...base, remainedQuantity: 3 }).ok, false);
  assert.equal(core.validateChange(items, { ...base, remainedQuantity: -1 }).ok, false);
  assert.equal(core.validateChange(items, { ...base, remainedQuantity: 0.5 }).ok, false);
  const ok = core.validateChange(items, base);
  assert.equal(ok.ok, true);
  assert.equal(ok.removed, 1);
  assert.equal(ok.notes, 'Отказ покупателя');
  assert.equal(core.validateChange(items, { ...base, remainedQuantity: 0 }).ok, true);
  // e2 is the only item left → removing it would empty the order
  const single = [{ entryId: 'e1', quantity: 0 }, { entryId: 'e2', quantity: 1 }];
  const empty = core.validateChange(single, { ...base, entryId: 'e2', remainedQuantity: 0 });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /отмените/);
});

test('cancel body follows Kaspi orderEntryCancelOperation format', () => {
  assert.deepEqual(core.cancelBody({ entryId: 'E1', remainedQuantity: 1, reason: 'MERCHANT_OUT_OF_STOCK', notes: 'Нет в наличии' }), {
    data: {
      type: 'orderEntryCancelOperation',
      attributes: { notes: 'Нет в наличии', remainedQuantity: 1, reason: 'MERCHANT_OUT_OF_STOCK' },
      relationships: { entry: { data: { type: 'orderentries', id: 'E1' } } },
    },
  });
});

// ---------- handler against a fake Kaspi ----------

function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k] = v; },
    end(b) { this.body = b; },
    json() { return JSON.parse(this.body); },
  };
}

function fakeKaspi({ ord, entries, afterEntries, postStatus = 200 }) {
  const calls = { posts: [] };
  let posted = false;
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    const reply = (status, data) => ({ ok: status < 400, status, text: async () => JSON.stringify(data) });
    if ((opts.method || 'GET') === 'POST') {
      calls.posts.push({ url: u, body: JSON.parse(opts.body) });
      posted = true;
      if (postStatus !== 200) return reply(postStatus, { errors: [{ title: 'Изменение недоступно' }] });
      return reply(200, { data: { type: 'orderEntryCancelOperation', id: 'op1', attributes: { status: 'INPROGRESS' } } });
    }
    if (u.includes('/orders?')) return reply(200, { data: [ord] });
    if (u.includes(`/orders/${ord.id}/entries`)) return reply(200, { data: posted && afterEntries ? afterEntries : entries });
    const m = u.match(/\/orderentries\/([^/]+)\/product/);
    if (m) return reply(200, { data: { id: `m-${m[1]}`, attributes: { code: `SKU-${m[1]}`, name: `Книга ${m[1]}` } } });
    const mm = u.match(/\/masterproducts\/([^/]+)\/merchantProduct/);
    if (mm) { const id = mm[1].replace(/^m-/, ''); return reply(200, { data: { attributes: { code: `SKU-${id}`, name: `Книга ${id}` } } }); }
    return reply(404, { errors: [{ title: 'not found' }] });
  };
  return { calls, fetchImpl };
}

function entry(id, quantity, basePrice = 2000) {
  return { id, type: 'orderentries', attributes: { quantity, basePrice, totalPrice: basePrice * quantity } };
}

async function withKaspi(kaspi, fn) {
  const prevFetch = globalThis.fetch;
  const prevToken = process.env.KASPI_API_TOKEN;
  const prevCatalog = internal.loadCatalog;
  globalThis.fetch = kaspi.fetchImpl;
  process.env.KASPI_API_TOKEN = 'test-token';
  internal.loadCatalog = async () => ({ bySku: new Map() });
  try {
    return await fn();
  } finally {
    globalThis.fetch = prevFetch;
    internal.loadCatalog = prevCatalog;
    if (prevToken === undefined) delete process.env.KASPI_API_TOKEN;
    else process.env.KASPI_API_TOKEN = prevToken;
  }
}

test('find returns order and items without customer data', async () => {
  const kaspi = fakeKaspi({ ord: order('ORD-F'), entries: [entry('f1', 2), entry('f2', 1)] });
  await withKaspi(kaspi, async () => {
    const res = fakeRes();
    await sostav.handler({ method: 'GET', query: { op: 'find', code: '1180000001' }, headers: {} }, res);
    assert.equal(res.statusCode, 200);
    const j = res.json();
    assert.equal(j.ok, true);
    assert.equal(j.order.code, '1180000001');
    assert.deepEqual(j.items.map((i) => [i.entryId, i.quantity, i.sku]), [['f1', 2, 'SKU-f1'], ['f2', 1, 'SKU-f2']]);
    assert.doesNotMatch(res.body, /Секрет|7000000000/);
  });
});

test('change: re-reads the order, posts orderEntryCancelOperation, returns fresh items', async () => {
  const kaspi = fakeKaspi({
    ord: order('ORD-C'),
    entries: [entry('c1', 2), entry('c2', 1)],
    afterEntries: [entry('c1', 1), entry('c2', 1)],
  });
  await withKaspi(kaspi, async () => {
    const res = fakeRes();
    await sostav.handler({
      method: 'POST',
      query: { op: 'change' },
      headers: {},
      body: { code: '1180000001', entryId: 'c1', remainedQuantity: 1, reason: 'BUYER_CANCELLATION_BY_MERCHANT', notes: '', consent: true },
    }, res);
    assert.equal(res.statusCode, 200, res.body);
    const j = res.json();
    assert.equal(j.ok, true);
    assert.equal(j.applied, true);
    assert.equal(j.kaspiStatus, 'INPROGRESS');
    assert.deepEqual(j.change, { entryId: 'c1', sku: 'SKU-c1', name: 'Книга c1', from: 2, to: 1 });
    assert.equal(kaspi.calls.posts.length, 1);
    assert.match(kaspi.calls.posts[0].url, /\/orderEntryCancelOperation$/);
    assert.deepEqual(kaspi.calls.posts[0].body.data.attributes, { notes: 'Отказ покупателя', remainedQuantity: 1, reason: 'BUYER_CANCELLATION_BY_MERCHANT' });
    assert.equal(kaspi.calls.posts[0].body.data.relationships.entry.data.id, 'c1');
  });
});

test('change is refused without a POST when the waybill exists, consent is missing or the order would be empty', async () => {
  const cases = [
    { ord: order('ORD-W', {}, { waybill: 'https://kaspi.kz/w.pdf' }), body: { entryId: 'w1', remainedQuantity: 1, consent: true }, status: 409 },
    { ord: order('ORD-N'), body: { entryId: 'w1', remainedQuantity: 1, consent: false }, status: 400 },
    { ord: order('ORD-E'), body: { entryId: 'w1', remainedQuantity: 0, consent: true }, status: 400, single: true },
  ];
  for (const c of cases) {
    const kaspi = fakeKaspi({ ord: c.ord, entries: c.single ? [entry('w1', 2)] : [entry('w1', 2), entry('w2', 1)] });
    await withKaspi(kaspi, async () => {
      const res = fakeRes();
      await sostav.handler({
        method: 'POST',
        query: { op: 'change' },
        headers: {},
        body: { code: '1180000001', reason: 'BUYER_CANCELLATION_BY_MERCHANT', ...c.body },
      }, res);
      assert.equal(res.statusCode, c.status, res.body);
      assert.equal(res.json().ok, false);
      assert.equal(kaspi.calls.posts.length, 0);
    });
  }
});

test('Kaspi refusal is shown as an error, not as success', async () => {
  const kaspi = fakeKaspi({ ord: order('ORD-R'), entries: [entry('r1', 2), entry('r2', 1)], postStatus: 400 });
  await withKaspi(kaspi, async () => {
    const res = fakeRes();
    await sostav.handler({
      method: 'POST',
      query: { op: 'change' },
      headers: {},
      body: { code: '1180000001', entryId: 'r1', remainedQuantity: 0, reason: 'MERCHANT_OUT_OF_STOCK', consent: true },
    }, res);
    assert.equal(res.statusCode, 502);
    const j = res.json();
    assert.equal(j.ok, false);
    assert.match(j.error, /Kaspi не принял изменение \(HTTP 400\): Изменение недоступно/);
  });
});

test('health is public, everything else needs the access code', () => {
  assert.equal(sostav.isPublic({ query: { op: 'health' } }), true);
  assert.equal(sostav.isPublic({ query: {} }), true);
  assert.equal(sostav.isPublic({ query: { op: 'find' } }), false);
  assert.equal(sostav.isPublic({ query: { op: 'change' } }), false);
});

// ---------- заказы с отслеживаемыми артикулами ----------

const watch = require('../lib/sostav/watch');
const store = require('../lib/sostav/store');

test('sku list: text or array, case-insensitive dedupe, junk dropped; default list has the 13 pens', () => {
  assert.deepEqual(core.parseSkuList('KITAPENT1, kitapent1;\n 117155763_322446166  bad!sku'), ['KITAPENT1', '117155763_322446166']);
  assert.deepEqual(core.parseSkuList(['  a1 ', 'A1', '']), ['a1']);
  assert.equal(core.DEFAULT_WATCH_SKUS.length, 13);
  assert.ok(core.DEFAULT_WATCH_SKUS.includes('KITAPENT23132157'));
  assert.ok(core.DEFAULT_WATCH_SKUS.includes('143939533_807949210'));
});

test('watchedOrders: only orders with listed SKUs, editable first, newest first, onlyWatched flag', () => {
  const orders = [
    { code: '100', editable: true, items: [{ sku: 'PEN', quantity: 2 }, { sku: 'BOOK', quantity: 1 }] },
    { code: '300', editable: false, items: [{ sku: 'pen', quantity: 1 }] },
    { code: '200', editable: true, items: [{ sku: 'PEN', quantity: 1 }] },
    { code: '400', editable: true, items: [{ sku: 'BOOK', quantity: 1 }] },
  ];
  const out = core.watchedOrders(orders, ['Pen']);
  assert.deepEqual(out.map((o) => o.code), ['200', '100', '300']);
  assert.equal(out[1].watchedQty, 2);
  assert.equal(out[1].onlyWatched, false);
  assert.equal(out[0].onlyWatched, true);
  assert.deepEqual(out[1].items.map((i) => i.watched), [true, false]);
});

test('ordersFromRows groups the site order rows; «Передача» is not editable', () => {
  const byCode = watch.ordersFromRows([
    { orderCode: '111-1', sku: 'PEN', name: 'Ручка', quantity: 1, stage: 'Упаковка' },
    { orderCode: '111', sku: 'BOOK', name: 'Книга', quantity: 2, stage: 'Упаковка' },
    { orderCode: '222', sku: 'PEN', name: 'Ручка', quantity: 1, stage: 'Передача' },
  ]);
  assert.deepEqual([...byCode.keys()], ['111', '222']);
  assert.equal(byCode.get('111').items.length, 2);
  assert.equal(byCode.get('111').editable, true);
  assert.equal(byCode.get('222').editable, false);
});

async function withWatchStubs(stubs, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(stubs.internal || {})) { saved[k] = internal[k]; internal[k] = v; }
  const savedStore = { getValue: store.getValue, set: store.set };
  if (stubs.getValue) store.getValue = stubs.getValue;
  if (stubs.set) store.set = stubs.set;
  const prevToken = process.env.KASPI_API_TOKEN;
  process.env.KASPI_API_TOKEN = 'test-token';
  watch.forget();
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(saved)) internal[k] = saved[k];
    store.getValue = savedStore.getValue;
    store.set = savedStore.set;
    if (prevToken === undefined) delete process.env.KASPI_API_TOKEN;
    else process.env.KASPI_API_TOKEN = prevToken;
    watch.forget();
  }
}

test('op=watch merges recent orders with older preorders and skips handed-over ones', async () => {
  const listCalls = [];
  await withWatchStubs({
    getValue: async () => ({ skus: ['PEN-1'] }),
    internal: {
      getOrders: async () => ({ rows: [
        { orderCode: '500', sku: 'PEN-1', name: 'Ручка шариковая Obama Run', quantity: 1, stage: 'Предзаказ' },
        { orderCode: '500', sku: 'BOOK', name: 'Книга', quantity: 1, stage: 'Предзаказ' },
        { orderCode: '501', sku: 'BOOK', name: 'Книга', quantity: 1, stage: 'Упаковка' },
      ] }),
      listOrders: async (token, q) => {
        listCalls.push(q);
        if (listCalls.length > 1) return [];
        return [
          order('OLD1', { code: '400', preOrder: true }),
          order('OLD2', { code: '401', preOrder: true }, { courierTransmissionDate: Date.now() }),
          order('OLD3', { code: '500' }),
        ];
      },
      loadCatalog: async () => ({ bySku: new Map() }),
      orderEntries: async (id) => ({ data: [{ id: `${id}-e`, attributes: { quantity: 3 } }] }),
      enrichEntry: async (entry) => ({ sku: 'pen-1', name: 'Ручка', quantity: 3, basePrice: 10, totalPrice: 30, photo: '' }),
    },
  }, async () => {
    const res = fakeRes();
    await sostav.handler({ method: 'GET', query: { op: 'watch', force: '1' }, headers: {} }, res);
    assert.equal(res.statusCode, 200, res.body);
    const j = res.json();
    assert.deepEqual(j.skus, ['PEN-1']);
    assert.deepEqual(j.orders.map((o) => o.code), ['500', '400']);
    assert.equal(j.totals.units, 4);
    assert.equal(j.orders[0].onlyWatched, false);
    assert.equal(j.orders[1].onlyWatched, true);
    assert.equal(listCalls.length, 2);
    assert.ok(listCalls.every((q) => q.state === 'KASPI_DELIVERY' && q.status === 'ACCEPTED_BY_MERCHANT'));
  });
});

test('watch list falls back to the default pens and can be saved', async () => {
  let saved = null;
  await withWatchStubs({
    getValue: async () => null,
    set: async (key, value) => { saved = { key, value }; return { persisted: true }; },
  }, async () => {
    assert.deepEqual((await watch.getSkus()).skus, core.DEFAULT_WATCH_SKUS);
    const bad = fakeRes();
    await sostav.handler({ method: 'POST', query: { op: 'watch-skus' }, headers: {}, body: { skus: '  ' } }, bad);
    assert.equal(bad.statusCode, 400);
    const res = fakeRes();
    await sostav.handler({ method: 'POST', query: { op: 'watch-skus' }, headers: {}, body: { skus: 'A1\nB2, a1' } }, res);
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json().skus, ['A1', 'B2']);
    assert.equal(saved.key, 'watch');
    assert.deepEqual(saved.value.skus, ['A1', 'B2']);
  });
});

test('list editing data: entry ids are kept and already-removed (0 шт.) items are hidden', () => {
  const byCode = watch.ordersFromRows([
    { orderCode: '700', entryId: 'E1', sku: 'PEN', quantity: 1, stage: 'Упаковка' },
    { orderCode: '700', entryId: 'E2', sku: 'PEN2', quantity: 0, stage: 'Упаковка' },
  ]);
  assert.equal(byCode.get('700').items[0].entryId, 'E1');
  const out = core.watchedOrders([...byCode.values()], ['PEN', 'PEN2']);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].items.map((i) => i.entryId), ['E1']);
  assert.equal(out[0].watchedQty, 1);
  // an order whose only listed item is already at 0 drops out of the list
  assert.equal(core.watchedOrders([{ code: '701', editable: true, items: [{ entryId: 'X', sku: 'PEN', quantity: 0 }] }], ['PEN']).length, 0);
});

test('BUYER_NOT_REACHABLE is refused before Kaspi (Kaspi answers 400 for item removal)', () => {
  const items = [{ entryId: 'e1', quantity: 2 }];
  const r = core.validateChange(items, { entryId: 'e1', remainedQuantity: 1, reason: 'BUYER_NOT_REACHABLE', consent: true });
  assert.equal(r.ok, false);
  assert.match(r.error, /не принимает/);
  assert.deepEqual(Object.keys(core.REASONS), ['BUYER_CANCELLATION_BY_MERCHANT', 'MERCHANT_OUT_OF_STOCK']);
});
