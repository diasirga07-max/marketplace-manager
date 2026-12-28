'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../lib/priemka/core');
const { internal } = require('../lib/grants-data-service');

const H = 3_600_000;
// 14 дек 2026 20:00 по Алматы = 15:00 UTC
const TX_14_DEC_20 = Date.UTC(2026, 11, 14, 15, 0);

function kaspiOrder(id, attrs = {}, kd = {}) {
  return {
    id,
    attributes: {
      code: String(id),
      state: 'KASPI_DELIVERY',
      status: 'ACCEPTED_BY_MERCHANT',
      preOrder: true,
      totalPrice: 3000,
      deliveryMode: 'DELIVERY_PICKUP',
      deliveryAddress: { town: 'Астана', streetName: 'Туркестан', apartment: '212' },
      customer: { name: 'Секрет', cellPhone: '7000000000' },
      ...attrs,
      kaspiDelivery: { courierTransmissionPlanningDate: TX_14_DEC_20, ...kd },
    },
  };
}

test('arrival date is the day before planned courier transmission (Almaty time)', () => {
  // Пример из кабинета: передача курьеру 14 дек 20:00 → планируемое прибытие 13 дек.
  assert.equal(core.arrivalDate(kaspiOrder('1').attributes), '2026-12-13');
  // 00:30 по Алматы 15 дек (19:30 UTC 14 дек) → прибытие 14 дек
  assert.equal(core.arrivalDate({ kaspiDelivery: { courierTransmissionPlanningDate: Date.UTC(2026, 11, 14, 19, 30) } }), '2026-12-14');
  assert.equal(core.arrivalDate({ reservationDate: Date.UTC(2026, 11, 20, 6) }), '2026-12-20');
  assert.equal(core.arrivalDate({}), '');
});

test('only awaiting preorders count (not arrived, no waybill, not handed over)', () => {
  assert.equal(core.isAwaiting(kaspiOrder('1')), true);
  assert.equal(core.isAwaiting(kaspiOrder('2', { preOrder: false })), false);
  assert.equal(core.isAwaiting(kaspiOrder('3', { status: 'ARRIVED' })), false);
  assert.equal(core.isAwaiting(kaspiOrder('4', { state: 'ARCHIVE' })), false);
  assert.equal(core.isAwaiting(kaspiOrder('5', {}, { waybill: 'https://kaspi.kz/w.pdf' })), false);
  assert.equal(core.isAwaiting(kaspiOrder('6', {}, { courierTransmissionDate: Date.now() })), false);
  assert.equal(core.isAwaiting(kaspiOrder('7', { assembled: true })), false);
});

test('snapshot keeps the city but no customer data', () => {
  const s = core.snapshot(kaspiOrder('1167905152', { code: '1167905152-1' }));
  assert.equal(s.code, '1167905152');
  assert.equal(s.arrivalDate, '2026-12-13');
  assert.equal(s.city, 'Астана');
  const text = JSON.stringify(s);
  assert.doesNotMatch(text, /Секрет|7000000000|Туркестан|212/);
});

test('summary: overdue bucket, today always present, future days sorted', () => {
  const orders = [
    { code: 'a', arrivalDate: '2026-12-10', totalPrice: 100 },
    { code: 'b', arrivalDate: '2026-12-11', totalPrice: 50 },
    { code: 'c', arrivalDate: '2026-12-15', totalPrice: 10 },
    { code: 'd', arrivalDate: '2026-12-14', totalPrice: 20 },
    { code: 'e', arrivalDate: '2026-12-14', totalPrice: 30 },
    { code: 'f', arrivalDate: '', totalPrice: 5 },
  ];
  const s = core.summarize(orders, '2026-12-13');
  assert.deepEqual(s.overdue, { count: 2, total: 150 });
  assert.deepEqual(s.undated, { count: 1, total: 5 });
  assert.deepEqual(s.days.map((d) => [d.date, d.count, d.total]), [
    ['2026-12-13', 0, 0], ['2026-12-14', 2, 50], ['2026-12-15', 1, 10],
  ]);
  assert.deepEqual(core.ordersForDay(orders, 'overdue', '2026-12-13').map((o) => o.code), ['a', 'b']);
  assert.deepEqual(core.ordersForDay(orders, '2026-12-14', '2026-12-13').map((o) => o.code), ['d', 'e']);
  assert.deepEqual(core.ordersForDay(orders, 'undated', '2026-12-13').map((o) => o.code), ['f']);
});

test('products are summed across orders, by SKU', () => {
  const orders = [
    { code: '1', totalPrice: 10, items: [{ sku: 'KITAPENT00016', name: 'Книга', quantity: 1, photo: '' }, { sku: 'WB123', name: 'Тетрадь', quantity: 2 }] },
    { code: '2', totalPrice: 20, items: [{ sku: 'kitapent00016', name: 'Книга', quantity: 2, photo: 'p.jpg' }] },
    { code: '3', totalPrice: 30, items: [{ sku: 'OPT9', name: 'Ручка', quantity: 1 }] },
  ];
  const p = core.aggregateProducts(orders);
  assert.deepEqual(p.map((x) => [x.sku, x.quantity, x.orders.join(','), x.group]), [
    ['KITAPENT00016', 3, '1,2', 'Алматы'],
    ['WB123', 2, '1', 'WB'],
    ['OPT9', 1, '3', 'Курдай'],
  ]);
  assert.equal(p[0].photo, 'p.jpg');
  assert.deepEqual(core.totals(orders), { orders: 3, units: 6, sum: 60 });
});

test('service: 14-day creation windows without gaps, filters and caches the list', async (t) => {
  const service = require('../lib/priemka/service');
  service.__state.list = null; service.__state.at = 0;
  const calls = [];
  t.mock.method(internal, 'listOrders', async (_token, query) => {
    calls.push(query);
    if (calls.length > 1) return [];
    return [kaspiOrder('A'), kaspiOrder('B', { preOrder: false }), kaspiOrder('A')];
  });
  const now = Date.UTC(2026, 11, 13, 6);
  const list = await service.fetchAwaiting('t', now);
  assert.equal(calls.length, 3);
  const sorted = [...calls].sort((a, b) => b.le - a.le);
  assert.equal(sorted[0].le, now);
  for (let i = 0; i < sorted.length; i += 1) {
    assert.equal(sorted[i].state, 'KASPI_DELIVERY');
    assert.equal(sorted[i].status, 'ACCEPTED_BY_MERCHANT');
    assert.ok(sorted[i].le - sorted[i].ge < 14 * 24 * H, 'window must be shorter than 14 days');
    if (i) assert.equal(sorted[i].le + 1, sorted[i - 1].ge, 'windows must be contiguous');
  }
  assert.deepEqual(list.orders.map((o) => o.code), ['A']);
  assert.equal(list.partial, false);
});

test('service: a failed window is reported and not cached', async (t) => {
  const service = require('../lib/priemka/service');
  service.__state.list = null; service.__state.at = 0;
  let n = 0;
  t.mock.method(internal, 'listOrders', async () => {
    n += 1;
    if (n === 2) throw new Error('Kaspi HTTP 500');
    return [];
  });
  const list = await service.getList('t');
  assert.equal(list.partial, true);
  assert.match(list.warnings[0], /Kaspi HTTP 500/);
  assert.equal(service.__state.list, null);
});

test('handler: day view returns items and product summary; bad day is rejected', async (t) => {
  const { handler, isPublic } = require('../lib/priemka/handler');
  const service = require('../lib/priemka/service');
  service.__state.list = null; service.__state.at = 0;
  const today = core.todayIso();
  const tomorrowTx = Date.now() + 2 * 24 * H; // передача послезавтра → прибытие завтра (±)
  t.mock.method(internal, 'listOrders', async (_t, q) => (q.le >= Date.now() - 1000
    ? [kaspiOrder('X1', {}, { courierTransmissionPlanningDate: tomorrowTx }), kaspiOrder('X2', {}, { courierTransmissionPlanningDate: tomorrowTx })]
    : []));
  t.mock.method(internal, 'loadCatalog', async () => ({ bySku: new Map() }));
  t.mock.method(internal, 'orderEntries', async (id) => ({ data: [{ id: 'e-' + id }] }));
  t.mock.method(internal, 'enrichEntry', async (entry) => ({ sku: 'WB777', name: 'Книга', quantity: entry.id === 'e-X1' ? 1 : 2, photo: '', wbUrl: '' }));
  const prev = process.env.KASPI_API_TOKEN;
  process.env.KASPI_API_TOKEN = 'test-token';
  t.after(() => { if (prev === undefined) delete process.env.KASPI_API_TOKEN; else process.env.KASPI_API_TOKEN = prev; });

  const call = (query) => new Promise((resolve) => {
    const res = { statusCode: 200, setHeader() {}, end(body) { resolve({ status: this.statusCode, json: JSON.parse(body) }); } };
    handler({ method: 'GET', query, headers: {} }, res);
  });

  const list = await call({ module: 'priemka', op: 'list' });
  assert.equal(list.status, 200);
  assert.equal(list.json.count, 2);
  assert.equal(list.json.summary.today, today);
  const day = list.json.summary.days.find((d) => d.count === 2).date;

  const r = await call({ module: 'priemka', op: 'day', day });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.products.map((p) => [p.sku, p.quantity, p.orders.length]), [['WB777', 3, 2]]);
  assert.deepEqual(r.json.totals, { orders: 2, units: 3, sum: 6000 });

  const bad = await call({ module: 'priemka', op: 'day', day: '13.12.2026' });
  assert.equal(bad.status, 400);
  assert.equal(isPublic({ query: { op: 'list' } }), false);
  assert.equal(isPublic({ query: { op: 'health' } }), true);
});

test('data API keeps «Приёмка заказов» behind the access code', async () => {
  const data = require('../api/data');
  const prev = process.env.GB_ACCESS_CODE;
  process.env.GB_ACCESS_CODE = 'secret-code';
  try {
    const result = await new Promise((resolve) => {
      const res = { statusCode: 200, setHeader() {}, end(body) { resolve({ status: this.statusCode, json: JSON.parse(body) }); } };
      data({ method: 'GET', query: { module: 'priemka', op: 'list' }, headers: {} }, res);
    });
    assert.equal(result.status, 401);
    assert.equal(result.json.code, 'access_required');
  } finally {
    if (prev === undefined) delete process.env.GB_ACCESS_CODE; else process.env.GB_ACCESS_CODE = prev;
  }
});

test('перенос даты: сайт передаёт запрос воркеру кабинета Kaspi с секретом', async (t) => {
  const { handler } = require('../lib/priemka/handler');
  const { kaspiWorkerSecret } = require('../lib/kaspi-worker-secret');
  const saved = { url: process.env.KASPI_WORKER_URL, code: process.env.GB_ACCESS_CODE };
  t.after(() => {
    for (const [k, v] of [['KASPI_WORKER_URL', saved.url], ['GB_ACCESS_CODE', saved.code]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    delete handler.fetchImpl;
  });
  const call = (req) => new Promise((resolve) => {
    const res = { statusCode: 200, setHeader() {}, end(body) { resolve({ status: this.statusCode, json: JSON.parse(body) }); } };
    handler({ headers: {}, ...req }, res);
  });

  delete process.env.KASPI_WORKER_URL;
  const off = await call({ method: 'POST', query: { op: 'dates' }, body: { codes: ['1179771194'] } });
  assert.equal(off.status, 503);
  assert.equal(off.json.code, 'WORKER_OFF');

  process.env.KASPI_WORKER_URL = 'https://worker.example/';
  process.env.GB_ACCESS_CODE = 'код-доступа';
  const sent = [];
  handler.fetchImpl = async (url, init) => {
    sent.push({ url, init });
    return new Response(JSON.stringify(url.endsWith('/postpone/dates')
      ? { ok: true, results: { 1179771194: { ok: true, options: [{ days: 1, date: '2026-12-14' }] } } }
      : { ok: true, code: '1179771194', days: 1, date: '2026-12-14' }), { status: 200 });
  };
  const dates = await call({ method: 'POST', query: { op: 'dates' }, body: JSON.stringify({ codes: ['1179771194'] }) });
  assert.equal(dates.status, 200);
  assert.deepEqual(dates.json.results['1179771194'].options, [{ days: 1, date: '2026-12-14' }]);
  assert.equal(sent[0].url, 'https://worker.example/postpone/dates');
  assert.equal(sent[0].init.headers.Authorization, `Bearer ${kaspiWorkerSecret()}`);

  const moved = await call({ method: 'POST', query: { op: 'postpone' }, body: { code: '1179771194', days: 1, date: '2026-12-14' } });
  assert.equal(moved.json.ok, true);
  assert.equal(sent[1].url, 'https://worker.example/postpone');
  assert.deepEqual(JSON.parse(sent[1].init.body), { code: '1179771194', days: 1, date: '2026-12-14' });

  const get = await call({ method: 'GET', query: { op: 'postpone' } });
  assert.equal(get.status, 405);

  handler.fetchImpl = async () => new Response(JSON.stringify({ ok: false, error: 'Воркер не вошёл в кабинет Kaspi' }), { status: 503 });
  const blocked = await call({ method: 'POST', query: { op: 'dates' }, body: { codes: ['1179771194'] } });
  assert.equal(blocked.status, 502);
  assert.match(blocked.json.error, /не вошёл/);
});

test('праздники: день берётся из кабинета Kaspi, а не «передача минус день»', async (t) => {
  const service = require('../lib/priemka/service');
  const worker = require('../lib/priemka/worker');
  service.__state.list = null; service.__state.at = 0; service.__state.arrivals.clear();
  // Заказ 1197911260: прибытие 28 дек, передача курьеру 12 янв 20:00.
  const tx = Date.UTC(2027, 0, 12, 15, 0);
  t.mock.method(internal, 'listOrders', async () => [
    kaspiOrder('1197911260', {}, { courierTransmissionPlanningDate: tx }),
    kaspiOrder('1200000000', {}, { courierTransmissionPlanningDate: tx }),
  ]);
  const calls = [];
  let answer = { status: 200, data: { ok: true, results: { 1197911260: { ok: true, date: '2026-12-28' }, 1200000000: { ok: false } } } };
  t.mock.method(worker, 'callWorker', async (op, payload) => { calls.push({ op, codes: payload.codes }); return answer; });

  const list = await service.fetchAwaiting('t');
  assert.deepEqual(list.orders.map((o) => [o.code, o.arrivalDate, o.arrivalExact]), [
    ['1197911260', '2026-12-28', true], ['1200000000', '2027-01-11', false],
  ]);
  assert.equal(list.partial, false);
  assert.match(list.warnings[0], /приблизительная у 1 из 2/);

  await service.fetchAwaiting('t');
  assert.deepEqual(calls[1], { op: 'arrival', codes: ['1200000000'] }, 'известная дата — из кэша');
  await service.fetchAwaiting('t', Date.now(), true);
  assert.equal(calls[2].codes.length, 2, '«Обновить» перечитывает всё');

  service.forgetArrival('1197911260');
  answer = { status: 503, data: { ok: false, error: 'нет входа' } };
  const off = await service.fetchAwaiting('t');
  assert.equal(off.orders.every((o) => o.arrivalDate === '2027-01-11' && !o.arrivalExact), true);
  assert.match(off.warnings[0], /нет входа/);
});
