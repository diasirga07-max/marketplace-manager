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

test('товары кабинета: все страницы, повтор с заголовками исходного XHR', async () => {
  const { createProductsBarcodes, biggerPageUrl, replayHeaders } = require('../src/products-barcodes');
  assert.equal(biggerPageUrl('https://mc.shop.kaspi.kz/bff/offer-view/list?m=1&p=0&l=10'), 'https://mc.shop.kaspi.kz/bff/offer-view/list?m=1&p=0&l=100');
  assert.equal(biggerPageUrl('https://x.kz/a?p=0'), '');
  assert.deepEqual(replayHeaders({ cookie: 'c', 'x-auth-version': '3', host: 'h', accept: 'a' }), { 'x-auth-version': '3', accept: 'a' });

  const all = Array.from({ length: 250 }, (_, i) => ({ sku: `SKU${i}`, name: `Товар ${i}`, barcode: i % 2 ? null : `02003561${String(10000 + i)}` }));
  const listUrl = 'https://mc.shop.kaspi.kz/bff/offer-view/list?m=30000000&p=0&l=10';
  const answer = (url, headers) => {
    if (headers['x-auth-version'] !== '3') return { status: 401, text: '{}' };
    const u = new URL(url);
    const p = Number(u.searchParams.get('p'));
    const l = Number(u.searchParams.get('l'));
    return { status: 200, text: JSON.stringify({ data: all.slice(p * l, p * l + l), total: all.length }) };
  };
  const calls = [];
  let listener = null;
  const page = {
    on: (_, fn) => { listener = fn; },
    off: () => { listener = null; },
    goto: async () => {
      const r = answer(listUrl, { 'x-auth-version': '3' });
      await listener({
        url: () => listUrl,
        status: () => 200,
        headers: () => ({ 'content-type': 'application/json' }),
        json: async () => JSON.parse(r.text),
        request: () => ({ resourceType: () => 'xhr', method: () => 'GET', postData: () => null, headers: () => ({ 'x-auth-version': '3', accept: 'application/json' }) }),
      });
    },
    waitForLoadState: async () => {},
    waitForTimeout: async () => {},
    context: () => ({ request: { fetch: async (url, init) => { calls.push(url); const r = answer(url, init.headers); return { status: () => r.status, text: async () => r.text }; } } }),
    evaluate: async () => ({ status: 500, text: '' }),
  };
  const run = createProductsBarcodes({ withCabinetPage: (fn) => fn(page), cabinetUrl: 'https://kaspi.kz/mc/' });
  const r = await run();
  assert.equal(r.field, 'barcode');
  assert.equal(r.items.length, 250);
  assert.equal(new Set(r.items.map((x) => x.sku)).size, 250);
  assert.equal(r.stop, 'конец списка');
  assert.ok(calls[0].includes('l=100'));
  assert.ok(!r.source.includes('30000000'));
});

test('файл «артикулы моих товаров» (#/barcodes/upload): читается xlsx, пустой штрихкод — null', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { readXlsx, barcodeRows } = require('../src/xlsx-read');
  const { createProductsBarcodes } = require('../src/products-barcodes');
  const buffer = fs.readFileSync(path.join(__dirname, 'fixtures', 'barcodes-template.xlsx'));
  const rows = readXlsx(buffer);
  assert.deepEqual(rows[0], ['Артикул', 'Штрихкод (от 8 до 14 цифр)']);
  assert.deepEqual(barcodeRows(rows), [
    { sku: '807475610', barcode: '0200356133364' },
    { sku: '100121308_130685055', barcode: null },
    { sku: 'AR194234611', barcode: '0200356136280' },
    { sku: 'KITAPENT00016', barcode: null },
  ]);
  assert.throws(() => barcodeRows([['Название', 'Цена']]), /Артикул/);

  // Воркер: открывает «Штрихкоды», жмёт «Скачать файл…», читает download.
  const visited = [];
  let clicked = false;
  const page = {
    on: () => {}, off: () => {},
    goto: async (url) => { visited.push(url); },
    getByText: (re) => ({ first: () => ({ waitFor: async () => { assert.ok(re.test('Скачать файл с артикулами моих товаров')); }, click: async () => { clicked = true; } }) }),
    waitForEvent: async (name) => { assert.equal(name, 'download'); return { createReadStream: async () => require('node:stream').Readable.from([buffer]) }; },
  };
  const r = await createProductsBarcodes({ withCabinetPage: (fn) => fn(page), cabinetUrl: 'https://kaspi.kz/mc/#/orders' })();
  assert.deepEqual(visited, ['https://kaspi.kz/mc/#/barcodes/upload']);
  assert.ok(clicked);
  assert.equal(r.field, 'barcode');
  assert.equal(r.items.length, 4);
  assert.equal(r.items.filter((x) => !x.barcode).length, 2);
  assert.equal(r.source, '#/barcodes/upload');
});

test('файл штрихкодов: ссылка на файл в JSON скачивается; не скачался — в ошибке ответы после нажатия', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { createProductsBarcodes } = require('../src/products-barcodes');
  const buffer = fs.readFileSync(path.join(__dirname, 'fixtures', 'barcodes-template.xlsx'));
  const makePage = ({ json, fileStatus = 200 }) => {
    const listeners = {};
    const fetched = [];
    const page = {
      on: (ev, fn) => { listeners[ev] = fn; },
      off: () => {},
      goto: async () => {},
      getByText: () => ({ first: () => ({ waitFor: async () => {}, click: async () => {
        await listeners.response({ url: () => 'https://mc.shop.kaspi.kz/bff/barcodes/export?m=30000000', status: () => 200, headers: () => ({ 'content-type': 'application/json' }), json: async () => json, body: async () => Buffer.from(JSON.stringify(json)) });
      } }) }),
      waitForEvent: () => new Promise(() => {}),
      context: () => ({ on: () => {}, off: () => {}, request: { get: async (url) => { fetched.push(url); return { status: () => fileStatus, body: async () => buffer }; } } }),
      evaluate: async () => ({ status: 500, text: '' }),
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
    };
    return { page, fetched };
  };
  const ok = makePage({ json: { data: { url: 'https://files.kaspi.kz/export/nct-template.xlsx' } } });
  const r = await createProductsBarcodes({ withCabinetPage: (fn) => fn(ok.page), cabinetUrl: 'https://kaspi.kz/mc/' })();
  assert.deepEqual(ok.fetched, ['https://files.kaspi.kz/export/nct-template.xlsx']);
  assert.equal(r.items.length, 4);

  const bad = makePage({ json: { data: { url: 'https://files.kaspi.kz/export/nct-template.xlsx' } }, fileStatus: 403 });
  const r2 = await createProductsBarcodes({ withCabinetPage: (fn) => fn(bad.page), cabinetUrl: 'https://kaspi.kz/mc/' })();
  assert.equal(r2.items.length, 0);
  assert.match(r2.fileError, /не скачался/);
  assert.match(r2.fileError, /bff\/barcodes\/export application\/json/);
  assert.match(r2.fileError, /HTTP 403/);
  assert.ok(!r2.fileError.includes('30000000'), 'параметры запроса (merchantUid) в ошибку не попадают');
});

test('загрузка штрихкодов в кабинет: Excel «Артикул | Штрихкод» в поле файла, «Загрузить», ответ кабинета', async () => {
  const { createBarcodesUpload, validItems } = require('../src/barcodes-upload');
  const { readXlsx } = require('../src/xlsx-read');
  assert.throws(() => validItems([]), /Нет товаров/);
  assert.throws(() => validItems([{ sku: 'A', barcode: '12' }]), /Неверная строка/);
  assert.deepEqual(validItems([{ sku: 'A', barcode: '0200356133364' }, { sku: 'A', barcode: '0200356133364' }]), [{ sku: 'A', barcode: '0200356133364' }]);

  let uploaded = null;
  let listener = null;
  let enabled = false;
  const page = {
    on: (_, fn) => { listener = fn; },
    off: () => {},
    goto: async () => {},
    locator: (sel) => sel === 'body'
      ? { innerText: async () => 'Загрузка штрихкодов через файл\nФайл успешно загружен\nИнструкция' }
      : { first: () => ({ waitFor: async () => {}, setInputFiles: async (f) => { uploaded = f; enabled = true; } }) },
    getByRole: (role, { name }) => {
      assert.equal(role, 'button');
      assert.ok(name.test('Загрузить'));
      return { first: () => ({ waitFor: async () => {}, isEnabled: async () => enabled, click: async () => {
        await listener({ url: () => 'https://mc.shop.kaspi.kz/bff/barcodes/upload?m=30000000', status: () => 200, headers: () => ({ 'content-type': 'application/json' }), json: async () => ({ success: true }), request: () => ({ resourceType: () => 'xhr', method: () => 'POST' }) });
      } }) };
    },
    waitForTimeout: async () => {},
  };
  const up = createBarcodesUpload({ withCabinetPage: (fn) => fn(page), cabinetUrl: 'https://kaspi.kz/mc/', waitMs: 50 });
  assert.ok(up.maxBody >= 100_000);
  const r = await up({ items: [{ sku: '100121308_130685055', barcode: '0200356133364' }] });
  assert.equal(uploaded.name, 'barcodes.xlsx');
  assert.deepEqual(readXlsx(uploaded.buffer), [['Артикул', 'Штрихкод (от 8 до 14 цифр)'], ['100121308_130685055', '0200356133364']]);
  assert.equal(r.accepted, true);
  assert.equal(r.status, 200);
  assert.match(r.message, /успешно загружен/);
  assert.ok(!JSON.stringify(r).includes('30000000'));
});

test('загрузка штрихкодов: чужой POST не считается ответом; 429 «Limit exceeded» → один повтор', async () => {
  const { createBarcodesUpload, pickResult } = require('../src/barcodes-upload');
  assert.equal(pickResult([{ url: 'https://x/analytics/event', status: 429 }, { url: 'https://x/bff/barcodes/upload', status: 200 }]).status, 200);
  assert.equal(pickResult([]), null);

  let listener = null;
  let clicks = 0;
  const resp = (url, status, body) => ({ url: () => url, status: () => status, headers: () => ({ 'content-type': 'application/json' }), json: async () => body, request: () => ({ resourceType: () => 'xhr', method: () => 'POST' }) });
  const page = {
    on: (_, fn) => { listener = fn; },
    off: () => {},
    goto: async () => {},
    locator: (sel) => sel === 'body' ? { innerText: async () => '' } : { first: () => ({ waitFor: async () => {}, setInputFiles: async () => {} }) },
    getByRole: () => ({ first: () => ({ waitFor: async () => {}, isEnabled: async () => true, click: async () => {
      clicks += 1;
      await listener(resp('https://mc.shop.kaspi.kz/notifications/read', 200, { ok: true }));
      await listener(clicks === 1 ? resp('https://mc.shop.kaspi.kz/bff/barcodes/upload', 429, { msg: 'Limit exceeded' }) : resp('https://mc.shop.kaspi.kz/bff/barcodes/upload', 200, { success: true }));
    } }) }),
    waitForTimeout: async () => {},
  };
  const up = createBarcodesUpload({ withCabinetPage: (fn) => fn(page), cabinetUrl: 'https://kaspi.kz/mc/', waitMs: 50 });
  const r = await up({ items: [{ sku: 'A', barcode: '0200356133364' }] });
  assert.equal(clicks, 2);
  assert.equal(r.status, 200);
  assert.equal(r.accepted, true);
  assert.match(r.url, /barcodes\/upload/);
});
