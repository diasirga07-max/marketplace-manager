'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { rowCosts, publicSettings } = require('../lib/orders-profit');

const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${a} ≠ ${b}`);

test('delivery is split by item value; VAT is added to the tariff only', () => {
  const items = [{ sku: 'A', quantity: 1, totalPrice: 3000 }, { sku: 'B', quantity: 1, totalPrice: 1000 }];
  const t = rowCosts({ total: 4000, items, delivery: { value: 199, source: 'tariff' }, settings: {} });
  near(t[0].delivery, 199 * 1.16 * 0.75);
  near(t[1].delivery, 199 * 1.16 * 0.25);
  const a = rowCosts({ total: 4000, items, delivery: { value: 200, source: 'api' }, settings: {} });
  near(a[0].delivery + a[1].delivery, 200);
});

test('a 10 ₸ order still gets costs, one per item', () => {
  const t = rowCosts({ total: 10, items: [{ sku: 'A', quantity: 1, totalPrice: 10 }], delivery: { value: 49, source: 'tariff' }, settings: { excludeTenTenge: true } });
  assert.equal(t.length, 1);
});

function model(rows, finance, group = 'Алматы') {
  const code = fs.readFileSync(path.join(__dirname, '../public/gb-orders-finance.js'), 'utf8')
    .replace("if(document.readyState==='loading')", 'window.build=buildModel;window.cells=cellsHtml;if(true)');
  const window = {};
  const ctx = { window, S: { g: group, orders: { rows, finance } }, console, setTimeout, clearTimeout, Intl,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { addEventListener() {}, querySelector: () => null } };
  vm.runInNewContext(code, ctx);
  return { items: window.build(), cells: window.cells };
}
const row = (over) => ({ orderCode: '1', sku: 'A', quantity: 1, group: 'Алматы', wholesale: 800, totalPrice: 1470, ...over });
const zero = { delivery: 0, deliverySource: 'api', extra: 0, consumables: 0 };

test('net profit: commission only', () => {
  const { items } = model([row({ costs: zero })], { ...publicSettings({}), taxPct: 0 });
  near(items.get('A').profit, 1470 - 800 - 183.75);
});

test('net profit: all costs, two orders of one item', () => {
  const costs = { delivery: 799, deliverySource: 'tariff', extra: 0, consumables: 30 };
  const { items, cells } = model([
    row({ totalPrice: 6550, wholesale: 4400, costs }),
    row({ orderCode: '2', totalPrice: 6550, wholesale: 4400, costs }),
  ], publicSettings({}));
  near(items.get('A').profit, 13100 - 8800 - 1637.5 - 393 - 1598 - 60);
  assert.match(cells(items.get('A'))[2], /≈/);
});

test('tax on profit is never negative', () => {
  const { items } = model([row({ wholesale: 2000, costs: zero })], publicSettings({ taxBase: 'profit' }));
  near(items.get('A').tax, 0);
});

test('fallback without server costs splits the tariff over the whole order, other tabs included', () => {
  const { items } = model([row({ totalPrice: 2000 }), row({ sku: 'OPT1', group: 'Курдай', totalPrice: 2000 })], publicSettings({}));
  near(items.get('A').delivery, 199 * 1.16 / 2);
});

test('no wholesale price means no profit', () => {
  const { items } = model([row({ wholesale: null, costs: zero })], publicSettings({}));
  assert.equal(items.get('A').profit, null);
});
