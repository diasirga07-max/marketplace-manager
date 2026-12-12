'use strict';

// «Заказы» → колонка «Прибыль»: чистая прибыль как в «Динамике продаж».

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { handler, __test: service } = require('../lib/grants-data-service');

const SETTINGS = { commissionPct: 12.5, taxPct: 3, taxBase: 'revenue', deliveryFallback: 'tariff', deliveryPct: 0 };

// ---------- сервер: доставка заказа ----------

test('orderFinance: стоимость доставки из Kaspi важнее тарифа', () => {
  const result = service.orderFinance(
    { totalPrice: 9340, deliveryCostForSeller: 1100, isKaspiDelivery: true },
    [{ totalPrice: 9340, quantity: 1 }],
  );
  assert.deepEqual(result, { orderTotal: 9340, orderDelivery: 1100, deliverySource: 'api' });
});

test('orderFinance: без данных Kaspi — тариф по сумме ВСЕГО заказа, а не строки', () => {
  const items = [{ totalPrice: 5000, quantity: 1 }, { totalPrice: 4340, quantity: 2 }];
  const result = service.orderFinance({ totalPrice: 9340, isKaspiDelivery: true }, items);
  assert.equal(result.orderTotal, 9340);
  assert.equal(result.orderDelivery, 799); // тариф на 9 340 ₸, а не 199 ₸ на 5 000 ₸
  assert.equal(result.deliverySource, 'tariff');
  // Сумма заказа из строк, если Kaspi не отдал totalPrice
  assert.equal(service.orderFinance({}, items).orderTotal, 9340);
  // Доставка по городу дешевле
  assert.equal(service.orderFinance({ totalPrice: 9340, deliveryMode: 'DELIVERY_LOCAL' }, items).orderDelivery, 699);
  // Не Kaspi Доставка (самовывоз) — продавец не платит
  assert.deepEqual(service.orderFinance({ totalPrice: 9340, isKaspiDelivery: false }, items),
    { orderTotal: 9340, orderDelivery: 0, deliverySource: 'api' });
});

function invoke(query) {
  let body = '';
  const res = { statusCode: 200, setHeader() {}, end(value = '') { body = String(value); } };
  return Promise.resolve(handler({ method: 'GET', query, headers: {} }, res))
    .then(() => ({ status: res.statusCode, json: JSON.parse(body) }));
}

test('op=delivery-tariff считает тариф той же deliveryTariff без обращения к Kaspi', async () => {
  const ok = await invoke({ op: 'delivery-tariff', totals: '9340,800,abc,9340' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { ok: true, tariffs: { 9340: 799, 800: 49 } });
  const empty = await invoke({ op: 'delivery-tariff', totals: '' });
  assert.equal(empty.status, 400);
});

// ---------- браузер: gb-orders-finance.js ----------

function loadFrontend({ settings = SETTINGS, S, excel = null } = {}) {
  const noop = () => {};
  const timers = [];
  const listeners = {};
  const requests = [];
  const storage = new Map();
  if (excel) {
    storage.set('gbOrdersFinanceExcelV1', JSON.stringify(excel.extra));
    storage.set('gbLocalOrderExcelMetaV1', JSON.stringify({ name: excel.extra.fileName }));
  }
  const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const window = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    GB_EXCEL_ORDER_MODE: Boolean(excel),
    GB_ORDER_EXCEL: excel ? { getRecords: () => excel.records } : undefined,
  };
  const context = vm.createContext({
    window,
    S,
    document: {
      readyState: 'complete',
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: noop,
      createElement: () => ({ style: {}, remove: noop }),
      head: { appendChild: noop },
    },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    fetch: async (url) => {
      requests.push(String(url));
      if (/module=analytics&op=settings/.test(url)) return reply({ ok: true, settings });
      if (/op=delivery-tariff/.test(url)) {
        const totals = decodeURIComponent(/totals=([^&]*)/.exec(url)[1]).split(',');
        return reply({ ok: true, tariffs: Object.fromEntries(totals.map((t) => [t, Number(t) < 10000 ? 799 : 1299])) });
      }
      return reply({ ok: false, error: 'not in test' }, 500);
    },
    AbortController,
    URLSearchParams,
    Intl,
    console: { log: noop, warn: noop, error: noop },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: noop,
    setInterval: () => 0,
    requestAnimationFrame: noop,
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/gb-orders-finance.js'), 'utf8'), context, { filename: 'gb-orders-finance.js' });
  const api = window.GB_ORDERS_FINANCE;
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  // Таймеры «прямо сейчас» (запрос тарифа); boot/отрисовку в тесте не запускаем.
  const runImmediateTimers = async () => {
    for (const t of timers.splice(0)) if (t.ms === 0) t.fn();
    await flush();
  };
  // Как boot(): настройки берутся с сервера через api('settings').
  const loadSettings = async () => { await api.reloadSettings(); await flush(); };
  return { api, listeners, requests, flush, loadSettings, runImmediateTimers };
}

const kaspiRow = (row) => ({ group: 'Алматы', quantity: 1, ...row });

test('пример из задачи: 9 340 − 4 600 − 12,5% − доставка 799 − 3% = ≈2 493 ₸', async () => {
  const S = { g: 'Алматы', orders: { rows: [kaspiRow({
    orderCode: '700100', sku: 'ABC1', totalPrice: 9340, wholesale: 4600,
    orderTotal: 9340, orderDelivery: 799, deliverySource: 'tariff',
  })] } };
  const ui = loadFrontend({ S });
  const before = ui.api.__test.buildModel().get('ABC1');
  assert.equal(before.profit, null, 'без настроек с сервера прибыль не считается');
  assert.equal(before.pending, 'загрузка настроек…');
  assert.equal(before.markup, 4740);

  await ui.loadSettings();
  assert.ok(ui.requests.some((url) => url === '/api/data?module=analytics&op=settings'));
  const x = ui.api.__test.buildModel().get('ABC1');
  assert.equal(x.markup, 4740);
  assert.equal(x.commission, 1167.5);
  assert.equal(x.delivery, 799);
  assert.ok(Math.abs(x.tax - 280.2) < 1e-9);
  assert.ok(Math.abs(x.profit - 2493.3) < 1e-9);
  assert.equal(Math.round(x.profit), 2493);
});

test('доставка многотоварного заказа делится по сумме строк, в т.ч. между вкладками', async () => {
  const order = { orderCode: '700200', orderTotal: 10000, orderDelivery: 1299, deliverySource: 'tariff' };
  const S = { g: 'Алматы', orders: { rows: [
    kaspiRow({ ...order, sku: 'ABC2', totalPrice: 6000, wholesale: 3000 }),
    kaspiRow({ ...order, sku: 'OPT1', group: 'Курдай', totalPrice: 4000, wholesale: 2000 }),
  ] } };
  const ui = loadFrontend({ S });
  await ui.loadSettings();
  const model = ui.api.__test.buildModel();
  assert.equal(model.has('OPT1'), false, 'чужая вкладка не попадает в таблицу');
  const x = model.get('ABC2');
  assert.ok(Math.abs(x.delivery - 1299 * 0.6) < 1e-9);
  assert.ok(Math.abs(x.profit - (6000 - 3000 - 750 - 779.4 - 180)) < 1e-9);
});

test('deliveryFallback = percent: тариф заменяется на % от суммы, значение Kaspi остаётся', async () => {
  const S = { g: 'Алматы', orders: { rows: [
    kaspiRow({ orderCode: '1', sku: 'T1', totalPrice: 10000, wholesale: 5000, orderTotal: 10000, orderDelivery: 1299, deliverySource: 'tariff' }),
    kaspiRow({ orderCode: '2', sku: 'A1', totalPrice: 10000, wholesale: 5000, orderTotal: 10000, orderDelivery: 900, deliverySource: 'api' }),
  ] } };
  const ui = loadFrontend({ S, settings: { ...SETTINGS, deliveryFallback: 'percent', deliveryPct: 5 } });
  await ui.loadSettings();
  const model = ui.api.__test.buildModel();
  assert.equal(model.get('T1').delivery, 500);
  assert.equal(model.get('A1').delivery, 900);
});

test('taxBase = profit: налог от прибыли до налога и не уходит в минус', async () => {
  const S = { g: 'Алматы', orders: { rows: [
    kaspiRow({ orderCode: '1', sku: 'P1', totalPrice: 9340, wholesale: 4600, orderTotal: 9340, orderDelivery: 799, deliverySource: 'tariff' }),
    kaspiRow({ orderCode: '2', sku: 'L1', totalPrice: 1000, wholesale: 1500, orderTotal: 1000, orderDelivery: 49, deliverySource: 'tariff' }),
  ] } };
  const ui = loadFrontend({ S, settings: { ...SETTINGS, taxBase: 'profit' } });
  await ui.loadSettings();
  const model = ui.api.__test.buildModel();
  const beforeTax = 9340 - 4600 - 1167.5 - 799;
  assert.ok(Math.abs(model.get('P1').tax - beforeTax * 0.03) < 1e-9);
  assert.equal(model.get('L1').tax, 0);
  assert.ok(model.get('L1').profit < 0);
});

test('новые настройки из «Динамики продаж» применяются без перезагрузки', async () => {
  const S = { g: 'Алматы', orders: { rows: [
    kaspiRow({ orderCode: '1', sku: 'ABC1', totalPrice: 9340, wholesale: 4600, orderTotal: 9340, orderDelivery: 799, deliverySource: 'tariff' }),
  ] } };
  const ui = loadFrontend({ S });
  await ui.loadSettings();
  ui.listeners['gb:analytics-settings-changed']({ detail: { ...SETTINGS, commissionPct: 10, taxPct: 4 } });
  const x = ui.api.__test.buildModel().get('ABC1');
  assert.equal(x.commission, 934);
  assert.ok(Math.abs(x.profit - (9340 - 4600 - 934 - 799 - 373.6)) < 1e-9);
});

test('Excel: доставка из Kaspi по номеру заказа, иначе тариф сервера по сумме всего заказа', async () => {
  const excel = {
    records: [
      { c: '900001', s: 'ABC1', q: 1 },
      { c: '900001', s: 'ABC2', q: 1 },
      { c: '900002', s: 'ABC3', q: 1 },
    ],
    extra: {
      fileName: 'ActiveOrders.xlsx', headers: [], found: {},
      lines: {
        '900001|ABC1': { q: 1, sum: 5000, unit: null, w: 2500 },
        '900001|ABC2': { q: 1, sum: 4340, unit: null, w: 2100 },
        '900002|ABC3': { q: 1, sum: 3000, unit: null, w: 1000 },
      },
      orderLines: { 900001: ['900001|ABC1', '900001|ABC2'], 900002: ['900002|ABC3'] },
    },
  };
  // Заказ 900002 есть в данных Kaspi — берём его доставку.
  const S = { g: 'Алматы', orders: { rows: [
    kaspiRow({ orderCode: '900002', sku: 'ABC3', totalPrice: 3000, orderTotal: 3000, orderDelivery: 450, deliverySource: 'api' }),
  ] } };
  const ui = loadFrontend({ S, excel });
  await ui.loadSettings();
  const first = ui.api.__test.buildModel();
  assert.equal(first.get('ABC1').profit, null);
  assert.equal(first.get('ABC1').pending, 'считаю доставку…');
  assert.equal(first.get('ABC3').delivery, 450);

  await ui.runImmediateTimers();
  const tariffCall = ui.requests.find((url) => url.includes('op=delivery-tariff'));
  assert.match(tariffCall, /totals=9340&/, 'тариф по сумме всего заказа 5 000 + 4 340');
  const model = ui.api.__test.buildModel();
  assert.ok(Math.abs(model.get('ABC1').delivery - 799 * 5000 / 9340) < 1e-9);
  assert.ok(Math.abs(model.get('ABC1').delivery + model.get('ABC2').delivery - 799) < 1e-9);
  assert.ok(Number.isFinite(model.get('ABC1').profit));
});
