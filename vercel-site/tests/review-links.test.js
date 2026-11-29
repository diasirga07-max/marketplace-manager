'use strict';

// Review link = productreview?orderCode=<order>&productCode=<number at the end of the /shop/p/ link
// in the order card>&rating=5. Checked on a real order: 1160522435 → product 160428768
// (seller article 167445435 is wrong).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const tpl = require('../lib/reviews/template');

const EXT = path.join(__dirname, '../../chrome-extension/kaspi-date');
function loadLinks() {
  const context = vm.createContext({ URL, encodeURIComponent });
  vm.runInContext(fs.readFileSync(path.join(EXT, 'review-links.js'), 'utf8'), context);
  return context.GBReviewLinks;
}
const L = loadLinks();

const ORDER = '1160522435';
const HREF = 'https://kaspi.kz/shop/p/istorija-kazahstana-sbornik-testov-160428768/';
const EXPECTED = 'https://kaspi.kz/shop/review/productreview?orderCode=1160522435&productCode=160428768&rating=5';
const PAGE = [{ code: '160428768', name: 'История Казахстана. Сборник тестов' }];

test('product code is the number at the end of the /shop/p/ link', () => {
  assert.equal(L.productCodeFromHref('kaspi.kz/shop/p/istorija-kazahstana-sbornik-testov-160428768'), '160428768');
  assert.equal(L.productCodeFromHref(HREF), '160428768');
  assert.equal(L.productCodeFromHref('/shop/p/istorija-kazahstana-sbornik-testov-160428768/?c=750000000#reviews'), '160428768');
  assert.equal(L.productCodeFromHref('https://kaspi.kz/shop/p/160428768/'), '160428768');
  assert.equal(L.productCodeFromHref('https://kaspi.kz/shop/c/books/'), '');
  assert.equal(L.reviewUrl(ORDER, '160428768'), EXPECTED);
});

test('order 1160522435: the API gave the seller article 167445435 → the robot sends 160428768', () => {
  const site = tpl.renderMessage({ firstName: 'Диас', orderCode: ORDER, items: [{ name: 'История Казахстана. Сборник тестов', productCode: '167445435' }] });
  const fixed = L.fixMessage({ message: site.text, orderCode: ORDER, links: site.links, pageProducts: PAGE });
  assert.equal(fixed.ok, true, fixed.error);
  assert.equal(fixed.text.split(EXPECTED).length - 1, 2, 'both the Kazakh and the Russian part carry the correct link');
  assert.doesNotMatch(fixed.text, /167445435/);
  assert.deepEqual(JSON.parse(JSON.stringify(fixed.links)), [{ name: 'История Казахстана. Сборник тестов', from: '167445435', to: '160428768' }]);
});

test('order 1160522435: no code from the API (placeholder 0) → filled from the page', () => {
  const site = tpl.renderMessage({ firstName: '', orderCode: ORDER, items: [{ name: 'История Казахстана. Сборник тестов', productCode: '' }] });
  assert.match(site.text, /productCode=0&/);
  const fixed = L.fixMessage({ message: site.text, orderCode: ORDER, links: site.links, pageProducts: PAGE });
  assert.equal(fixed.ok, true, fixed.error);
  assert.ok(fixed.text.includes(EXPECTED));
  assert.doesNotMatch(fixed.text, /productCode=0&/);
});

test('a correct API code is kept as is', () => {
  const site = tpl.renderMessage({ firstName: 'Диас', orderCode: ORDER, items: [{ name: 'Тесты', productCode: '160428768' }] });
  const fixed = L.fixMessage({ message: site.text, orderCode: ORDER, links: site.links, pageProducts: PAGE });
  assert.equal(fixed.ok, true);
  assert.equal(fixed.text, site.text);
});

test('several products are matched by name; an unknown product blocks sending', () => {
  const page = [{ code: '111111111', name: 'Математика 5 класс' }, { code: '222222222', name: 'Физика 7 класс. Учебник' }];
  const site = tpl.renderMessage({ firstName: 'А', orderCode: '42', items: [{ name: 'Физика 7 класс', productCode: '900' }, { name: 'Математика 5 класс', productCode: '' }] });
  const fixed = L.fixMessage({ message: site.text, orderCode: '42', links: site.links, pageProducts: page });
  assert.equal(fixed.ok, true, fixed.error);
  assert.match(fixed.text, /«Физика 7 класс»: https:\/\/kaspi\.kz\/shop\/review\/productreview\?orderCode=42&productCode=222222222&rating=5/);
  assert.match(fixed.text, /«Математика 5 класс»: https:\/\/kaspi\.kz\/shop\/review\/productreview\?orderCode=42&productCode=111111111&rating=5/);
  const bad = L.fixMessage({ message: site.text, orderCode: '42', links: [{ name: 'Химия', productCode: '777' }, ...site.links], pageProducts: page });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /Химия/);
});

test('no product link on the page or a link to another order → not sent', () => {
  const site = tpl.renderMessage({ firstName: 'А', orderCode: ORDER, items: [{ name: 'Тесты', productCode: '160428768' }] });
  assert.equal(L.fixMessage({ message: site.text, orderCode: ORDER, links: site.links, pageProducts: [] }).ok, false);
  const other = L.fixMessage({ message: site.text, orderCode: '999', links: site.links, pageProducts: PAGE });
  assert.equal(other.ok, false);
  assert.match(other.error, /другой заказ/);
});
