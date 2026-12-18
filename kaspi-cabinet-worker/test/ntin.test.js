'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, barcodeValue, nextPageUrl } = require('../src/products-barcodes');
const { createNktProxy } = require('../src/nkt-proxy');

test('список товаров кабинета: артикул и штрихкод находятся по ключам', () => {
  const json = { data: { content: [
    { offer: { sku: 'KITAPENT00016' }, name: 'Мастер и Маргарита', barcode: '0200256359062', shopLink: '/p/-123456789/' },
    { offer: { sku: 'KITAPENT00017' }, name: 'Собачье сердце', barcode: null },
  ] }, total: 2 };
  const a = analyze(json);
  assert.equal(a.skuKey, 'sku');
  assert.equal(a.barcodeKey, 'barcode');
  assert.deepEqual(a.items.map((x) => [x.sku, x.barcode]), [['KITAPENT00016', '0200256359062'], ['KITAPENT00017', null]]);
  assert.equal(a.items[0].kaspiUrl, 'https://kaspi.kz/shop/p/-123456789/');
  assert.equal(analyze({ items: [{ foo: 1 }] }), null);
  const noBarcode = analyze({ items: [{ sku: 'A', name: 'x' }] });
  assert.equal(noBarcode.barcodeKey, '');
  assert.equal(barcodeValue(['', '4600000000000']), '4600000000000');
  assert.equal(barcodeValue('abc'), null);
});

test('следующая страница: номер +1 или offset', () => {
  assert.equal(nextPageUrl('https://mc.shop.kaspi.kz/api/products?p=0&l=50', 1, 50), 'https://mc.shop.kaspi.kz/api/products?p=1&l=50');
  assert.equal(nextPageUrl('https://x.kz/a?offset=0&limit=50', 2, 50), 'https://x.kz/a?offset=100&limit=50');
  assert.equal(nextPageUrl('https://x.kz/a?q=1', 1, 50), '');
});

test('прокси НКТ: только API nationalcatalog.kz, ключ уходит заголовком', async () => {
  let seen = null;
  const proxy = createNktProxy({ fetchImpl: async (url, init) => { seen = { url, init }; return new Response('{"id":4125}', { status: 200 }); } });
  const r = await proxy({ method: 'POST', path: '/gwp/portal/api/v1/products/requests', headers: { 'X-API-KEY': 'k' }, json: { oktru: '1' } });
  assert.deepEqual(r, { status: 200, text: '{"id":4125}' });
  assert.equal(seen.url, 'https://nationalcatalog.kz/gwp/portal/api/v1/products/requests');
  assert.equal(seen.init.headers['X-API-KEY'], 'k');
  await assert.rejects(proxy({ method: 'GET', path: '/admin' }), /путь/);
  await assert.rejects(proxy({ method: 'GET', path: '/gwp/portal/api/v1/../../x' }), /путь/);
  await assert.rejects(proxy({ method: 'DELETE', path: '/gwp/portal/api/v1/x' }), /метод/);
  assert.ok(proxy.maxBody > 5 * 1024 * 1024);
});
