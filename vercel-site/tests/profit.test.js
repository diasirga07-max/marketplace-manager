'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { aggregateSales, buildCatalog } = require('../lib/sales-core');
const calc = require('../lib/consumables/calc');
const finance = require('../lib/analytics/finance');
const costs = require('../lib/demping/costs');
const core = require('../lib/profit/core');
const ledger = require('../lib/profit/ledger');
const { internal } = require('../lib/grants-data-service');
const service = require('../lib/demping/service');

const HEADER = ['Артикул', 'Название', 'Цена оптовая', 'Налог', 'Комиссия Kaspi', 'Расходы на упаковку', 'Доставка', 'Цена за рекламу'];
const price = (wholesale) => buildCatalog([HEADER, ['KITAPENT00088', 'Математика', wholesale, '3,0%', '12,5%', '70 ₸', '10 ₸', '0 ₸']]);
const SKU = 'KITAPENT00088';
const created = Date.parse('2026-12-20T10:00:00+05:00');
const done = Date.parse('2026-12-22T10:00:00+05:00');
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${a} ≠ ${b}`);

function fakeBlob() {
  const files = new Map();
  return {
    files,
    list: async ({ prefix }) => ({ blobs: [...files.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ pathname: k, url: k })), hasMore: false }),
    put: async (name, text) => { files.set(name, text); return { url: name }; },
    del: async (urls) => { for (const u of urls) files.delete(u); },
    read: async (url) => JSON.parse(files.get(url)),
  };
}

function reports(catalog, book, consumables = null, qty = 1, sales = 2998, delivery = 199) {
  const aggregate = aggregateSales([{ code: '1', status: 'COMPLETED', completionDate: done, totalPrice: sales, delivery, items: [{ sku: SKU, quantity: qty, totalPrice: sales }] }], catalog, { ledger: book });
  const report = calc.applyToSales({ summary: aggregate.summary, top: aggregate.top, daily: aggregate.daily, consumableBasis: calc.salesBasis(aggregate.orders) }, consumables);
  const { lines } = finance.explodeLines([{ id: 'x', code: '1', kind: 'sale', at: done, total: sales, delivery, items: [{ sku: SKU, qty, price: sales }] }], catalog, {}, consumables, book);
  const { summary } = finance.summarize({ saleLines: lines, cancelLines: [], expenses: [], settings: {}, bounds: { ge: 0, le: 9e15 }, from: '2026-12-22', to: '2026-12-22', filters: {} });
  return { sales: report.summary.profit, daily: report.daily[0].profit, top: report.top[0].profit, dynamics: summary.netProfit, consumables: summary.consumables };
}

test('одна формула: Заказы, Продажи, Динамика и Демпинг дают одну прибыль', () => {
  const catalog = price(1600);
  const r = reports(catalog, null, null, 1, 2998, 149);
  const demping = costs.profitAt(2998, costs.costsOf({ cost: 1600, tax: '3,0%', commission: '12,5%', pack: '70 ₸', delivery: '10 ₸', ads: '0 ₸' }));
  const [order] = core.estimateOrder({ entry: null, items: [{ sku: SKU, qty: 1, sales: 2998 }], catalog, consumables: null, dateIso: '2026-12-22', deliveryTariff: internal.deliveryTariff });
  for (const value of [r.sales, r.daily, r.top, r.dynamics, order.profit]) near(value, demping);
  near(demping, 2998 * 0.845 - 1600 - 149 - 70 - 10);
});

test('упаковка не вычитается дважды: «Расходники» заменяют упаковку прайса', () => {
  const { config } = calc.normalizeConfig({ ...calc.DEFAULT_CONFIG, tapes: [] });
  const history = calc.itemKeys(config).map((item, i) => ({ id: String(i), item, from: '2026-01-01', packPrice: 1000, packUnits: 100, unitPrice: 10, createdAt: '' }));
  const catalog = price(1600);
  const withC = reports(catalog, null, { config, history });
  const without = reports(catalog, null);
  assert.ok(withC.consumables > 0);
  near(without.consumables, 70);
  near(withC.sales, without.sales + 70 - withC.consumables);
  near(withC.sales, withC.dynamics);
});

test('журнал: опт фиксируется при появлении заказа и больше не меняется', async () => {
  ledger.kv.__setSdk(fakeBlob());
  const deps = (w, now, extra = {}) => ({ catalog: price(w), consumables: null, now, ...extra });
  const order = { code: '1', createdAt: created, items: [{ sku: SKU, qty: 1 }] };
  const range = [{ ge: done - 86_400_000, le: done }];
  await ledger.save([order], deps(1600, created + 600_000));
  const before = reports(price(1600), await ledger.load(range));
  await ledger.save([{ ...order, final: { at: done, delivery: 199, source: 'api', extra: 0 } }], deps(1900, done));
  const book = await ledger.load(range);
  const after = reports(price(1900), book, null, 1, 2998, 555); // опт вырос, доставка потом «изменилась»
  near(after.sales, before.sales);
  near(after.dynamics, before.dynamics);
  assert.equal(book.get('1').i[SKU][5], 0);
  assert.notEqual(Math.round(reports(price(1900), null).sales), Math.round(before.sales));
  const stats = await ledger.save([{ ...order, final: { at: done, delivery: 1, source: 'api', extra: 0 } }], deps(5000, done + 1));
  assert.deepEqual(stats, { added: 0, finalized: 0 });
  // Количество в заказе уменьшили/увеличили — условия на 1 шт те же.
  near(reports(price(1900), book, null, 2, 5996).sales, 5996 * 0.845 - 3200 - 199 - 160);
});

test('журнал: старый заказ — «примерно»; пустой опт заполняется один раз; сбой чтения не затирает данные', async () => {
  const blob = fakeBlob();
  ledger.kv.__setSdk(blob);
  const none = buildCatalog([HEADER, ['ДРУГОЙ1', 'x', 1, '3,0%', '12,5%', '1', '0', '0']]);
  const order = { code: '7', createdAt: created, items: [{ sku: SKU, qty: 1 }] };
  await ledger.save([order], { catalog: none, consumables: null, now: created + 1000 });
  await ledger.save([order], { catalog: price(1600), consumables: null, now: created + 2000 });
  await ledger.save([order], { catalog: price(1900), consumables: null, now: created + 3000 });
  await ledger.save([{ ...order, code: '8' }], { catalog: price(1600), consumables: null, now: created + 3 * 86_400_000 });
  const book = await ledger.load([{ ge: created, le: done }]);
  assert.deepEqual([book.get('7').i[SKU][0], book.get('7').i[SKU][5]], [1600, 1]);
  assert.equal(book.get('8').i[SKU][5], 1);
  const count = blob.files.size;
  ledger.kv.__setSdk({ ...blob, list: async () => { throw new Error('нет связи'); } });
  await assert.rejects(ledger.save([{ ...order, code: '9' }], { catalog: price(1), consumables: null }));
  assert.equal(blob.files.size, count);
  assert.match((await ledger.load([{ ge: created, le: done }])).warning, /не полностью/);
});

test('демпинг: цена не опускается ниже безубыточной', () => {
  const c = { cost: 2520, tax: 0.03, commission: 0.125, pack: 40, delivery: 10, ads: 0 }; // WBKANSGU193
  assert.ok(costs.profitAt(3180, c) < 0);
  const up = costs.guardPrice(3180, c, { lo: 3180, hi: 4750 });
  assert.ok(up.price > 3180 && costs.profitAt(up.price, c) >= 0 && costs.profitAt(up.price - 1, c) < 0);
  assert.deepEqual(costs.guardPrice(4000, c, { lo: 3180, hi: 4750 }), { price: 4000, guarded: false, loss: false });
  assert.deepEqual(costs.guardPrice(3180, c, { lo: 3000, hi: 3200 }), { price: 3200, guarded: true, loss: true });
  assert.equal(costs.guardPrice(100, { ...c, cost: 0 }, { lo: 50, hi: 200 }).price, 100); // опт неизвестен
  // Граница тарифа доставки: 3 001 ₸ — убыток, 3 000 ₸ — нет.
  const edge = { ...c, cost: 2330 };
  assert.ok(costs.profitAt(3001, edge) < 0 && costs.profitAt(3000, edge) >= 0);
  assert.equal(costs.guardPrice(3001, edge, { lo: 2500, hi: 4000 }).price, 3000);
});

test('демпинг: фид для Kaspi тоже не отдаёт убыточную цену', () => {
  const c = { cost: 2520, tax: 0.03, commission: 0.125, pack: 40, delivery: 10, ads: 0 };
  const args = { settings: { mode: 'live', botEnabled: true }, rows: [{ sku: 'A', enabled: true, min: 3180, max: 4750 }], results: { A: { price: 3180 } } };
  assert.equal(service.__test.buildFeed(args).prices.A, 3180);
  const fixed = service.__test.buildFeed({ ...args, catalog: { bySku: new Map([['A', { costs: c }]]) } }).prices.A;
  assert.ok(costs.profitAt(fixed, c) >= 0);
});

test('cron: фиксирует новые, завершённые и один старый месяц; повторный запуск ничего не меняет', async () => {
  ledger.kv.__setSdk(fakeBlob());
  const analyticsStore = require('../lib/analytics/store');
  const analytics = require('../lib/analytics/service');
  const saved = { getOrders: internal.getOrders, loadCatalog: internal.loadCatalog, readMonths: analyticsStore.readMonths, refreshMonth: analytics.refreshMonth };
  const now = Date.parse('2026-12-23T12:00:00+05:00');
  let wholesale = 1600;
  const raw = (code, at) => ({ id: code, code, kind: 'sale', at, createdAt: at - 86_400_000, total: 2998, delivery: 199, deliverySource: 'api', extra: 0, items: [{ sku: SKU, qty: 1, price: 2998 }] });
  internal.getOrders = async () => ({ rows: [{ orderCode: '100', createdAt: now - 3_600_000, sku: SKU, quantity: 1 }] });
  internal.loadCatalog = async () => price(wholesale);
  analytics.refreshMonth = async () => ({ data: { orders: [raw('90', now - 3_600_000)] } });
  analyticsStore.readMonths = async (keys) => new Map(keys.filter((k) => k === '2026-11').map((k) => [k, { savedAt: now, data: { orders: [raw('50', Date.parse('2026-11-10T12:00:00+05:00'))] } }]));
  try {
    const first = await ledger.cron('t', { now });
    assert.deepEqual(first.active, { added: 1, finalized: 0 });
    assert.deepEqual(first.completed, { '2026-12': { added: 1, finalized: 1 } });
    assert.deepEqual(first.backfill, { month: '2026-11', added: 1, finalized: 1 });
    wholesale = 9999;
    const second = await ledger.cron('t', { now: now + 3_600_000 });
    assert.deepEqual([second.active.added, second.completed['2026-12'].added, second.backfill], [0, 0, null]);
    const book = await ledger.load([{ ge: Date.parse('2026-11-01'), le: now }]);
    assert.deepEqual(['100', '90', '50'].map((c) => [book.get(c).i[SKU][0], book.get(c).i[SKU][5]]), [[1600, 0], [1600, 1], [1600, 1]]);
  } finally {
    Object.assign(internal, { getOrders: saved.getOrders, loadCatalog: saved.loadCatalog });
    analyticsStore.readMonths = saved.readMonths;
    analytics.refreshMonth = saved.refreshMonth;
  }
});
