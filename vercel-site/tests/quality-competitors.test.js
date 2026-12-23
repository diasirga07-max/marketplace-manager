'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../lib/quality/competitors');
const { normalizeOrder } = require('../lib/quality/loader');

const NOW = Date.parse('2026-12-23T10:00:00+05:00');
const H = 3_600_000;
const book = (qty, name = 'Абай жолы') => ({ sku: 'K1', name, qty, catTitle: 'Книги' });
const order = (code, buyer, items, extra = {}) => ({ code, buyer, items, createdAt: NOW - H, state: 'KASPI_DELIVERY', status: 'ACCEPTED_BY_MERCHANT', total: 1000, ...extra });
const run = (orders, settings = { names: ['Образец С', 'Пример С'] }) => K.computeCompetitors({ orders, settings, sellerFaultReasons: ['MERCHANT_OUT_OF_STOCK'], orderUrlTemplate: 'x/{code}', from: NOW - 30 * 24 * H, to: NOW });

test('names match by first name and initial, whatever the spelling', () => {
  for (const [a, b] of [['Айгуль Н', 'Айгүл Н.'], ['Тест П', 'тест петров'], ['Проба К', 'ПРОБА  К.']]) assert.equal(K.nameKey(a), K.nameKey(b));
  assert.notEqual(K.nameKey('Образец С'), K.nameKey('Образец К'));
  assert.equal(K.nameKey('Образец'), '');
});

test('only «Имя Ф» is kept from the customer', () => {
  const customer = { firstName: 'Образец', lastName: 'Соколова', cellPhone: '7701', name: 'Образец Соколова' };
  const o = normalizeOrder({ id: '1', attributes: { code: '5', customer } });
  assert.equal(o.buyer, 'Образец С');
  assert.doesNotMatch(JSON.stringify(o), /околова|7701/);
  assert.equal(K.buyerLabel({ name: 'Тест П.' }), 'Тест П');
  assert.equal(K.buyerLabel(null), '');
});

test('order is listed by competitor name or by more than two books', () => {
  const r = run([
    order('1', 'Образец С', [book(1)]),
    order('2', 'Айгуль М', [book(2)]),
    order('3', 'Айгуль М', [book(2), book(1, 'Көксерек')]),
    order('4', 'Пример С', [book(5)], { state: 'ARCHIVE', status: 'CANCELLED', reason: 'MERCHANT_OUT_OF_STOCK' }),
    order('5', 'Айгуль М', [{ sku: 'P', name: 'Ручка шариковая', qty: 50, catTitle: 'Ручки' }]),
    order('6', 'Образец С', [book(1)], { createdAt: NOW - 60 * 24 * H }),
    order('7', '', null),
  ]);
  assert.deepEqual(r.orders.map((o) => o.code).sort(), ['1', '3', '4']);
  assert.deepEqual([r.totals.byName, r.totals.byQty, r.totals.cancelled, r.totals.sellerFault, r.totals.active], [2, 2, 1, 1, 2]);
  assert.deepEqual([r.coverage.withoutBuyer, r.coverage.withoutItems], [1, 1]);
  assert.equal(r.names.find((n) => n.name === 'Образец С').orders, 1);
});

test('settings: threshold, all goods, invalid and duplicate names', () => {
  const s = K.normalizeSettings({ names: ['Образец С', 'образец с.', 'Олег'], minQty: '4', booksOnly: false });
  assert.deepEqual(s, { names: ['Образец С'], minQty: 4, booksOnly: false });
  assert.equal(K.normalizeSettings({}).names.length, 0);
  assert.equal(K.normalizeSettings({ names: [] }).names.length, 0);
  assert.equal(run([order('1', 'А Б', [book(4)]), order('2', 'А Б', [book(5)])], s).orders.length, 1);
});

test('transferRisk: overdue, today, tomorrow; transferred and later ones are skipped', () => {
  const endOfToday = Date.parse('2026-12-23T23:59:59.999+05:00');
  const kd = (code, planTransfer, extra) => order(code, 'А Б', [book(1)], { kd: true, planTransfer, transfer: 0, ...extra });
  const r = K.transferRisk([kd('1', NOW - H), kd('2', NOW + H), kd('3', NOW + 24 * H), kd('4', NOW + 72 * H), kd('5', NOW - H, { transfer: NOW }), kd('6', NOW - H, { status: 'CANCELLING' })], { now: NOW, endOfToday });
  assert.deepEqual([r.overdue, r.today, r.tomorrow], [1, 1, 1]);
  assert.deepEqual(r.orders.map((o) => o.code), ['1', '2', '3']);
});
