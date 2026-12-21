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
