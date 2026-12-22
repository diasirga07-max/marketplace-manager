'use strict';

// Перегруженная Google Таблица: опрос заказов Flip хранит состояние в Vercel Blob, а продажи
// берут Прайс KASPI из последнего снимка, если таблица не ответила.

const test = require('node:test');
const assert = require('node:assert/strict');

function fakeSdk() {
  const files = new Map();
  return {
    files,
    list: async ({ prefix }) => ({ blobs: [...files.keys()].filter((k) => k.startsWith(prefix)).map((pathname) => ({ pathname, url: `blob://${pathname}` })), hasMore: false }),
    put: async (name, body) => { files.set(name, body); return { url: `blob://${name}` }; },
    del: async (urls) => { for (const u of [].concat(urls)) files.delete(String(u).replace('blob://', '')); },
    read: async (url) => JSON.parse(files.get(String(url).replace('blob://', ''))),
  };
}

test('Flip в Vercel Blob: опрос заказов не читает лист GB_Flip после переноса', async () => {
  const store = require('../lib/flip/store');
  const client = require('../lib/flip/client');
  const service = require('../lib/flip/service');
  const fake = fakeSdk();
  const sheetReads = [];
  const orig = { get: store.sheet.get, set: store.sheet.set, has: store.sheet.hasLock, lock: store.sheet.setLock, rel: store.sheet.releaseLock, fetch: client.fetchPendingOrders };
  store.sheet.get = async (key, opts) => {
    if (opts && opts.local) return null;
    sheetReads.push(key);
    return key === 'orders-seen' ? { savedAt: 1, value: { initializedAt: 1, ids: { 'p-1': 1 } } } : null;
  };
  store.sheet.set = async () => { throw new Error('лист не должен писаться'); };
  store.sheet.hasLock = async () => false;
  store.sheet.setLock = async () => {};
  store.sheet.releaseLock = async () => {};
  client.fetchPendingOrders = async () => ({ units: 1, groups: [{ groupStoreName: 'S', items: [{ preorderId: 'p-1', article: 'A', price: 100 }] }] });
  store.blob.__setSdk(fake);
  try {
    assert.equal(store.durable(), true);
    const first = await service.poll();
    assert.equal(first.ok, true);
    assert.equal(first.newOrders, 0); // p-1 перенесён из листа как уже виденный
    const readsAfterFirst = sheetReads.length;
    assert.ok(sheetReads.includes('orders-seen'));
    const second = await service.poll();
    assert.equal(second.ok, true);
    assert.equal(sheetReads.length, readsAfterFirst); // второй опрос — только Blob
    assert.equal(store.status().storage, 'vercel-blob');
  } finally {
    Object.assign(store.sheet, { get: orig.get, set: orig.set, hasLock: orig.has, setLock: orig.lock, releaseLock: orig.rel });
    client.fetchPendingOrders = orig.fetch;
    store.blob.__setSdk(null);
  }
});

test('Продажи: Прайс KASPI не ответил — каталог из снимка в Blob, без снимка — прежняя ошибка', async () => {
  const { internal } = require('../lib/grants-data-service');
  const blob = globalThis.__GB_SALES_CATALOG_BLOB;
  const STATE = globalThis.__GRANTS_BOOK_DATA_V14;
  const fake = fakeSdk();
  const origFetch = globalThis.fetch;
  const origWarn = console.warn;
  console.warn = () => {};
  blob.__setSdk(fake);
  const csv = 'Артикул WB,Название,Цена оптовая\nSKU-1,Первый,1000\n';
  try {
    globalThis.fetch = async () => new Response(csv, { status: 200 });
    STATE.catalog = null;
    const fresh = await internal.loadCatalog(true);
    assert.equal(fresh.bySku.has('SKU-1'), true);
    assert.equal([...fake.files.keys()].filter((k) => k.includes('/price-csv/')).length, 1);
    await internal.loadCatalog(true); // тот же прайс — снимок не переписывается
    assert.equal([...fake.files.keys()].filter((k) => k.includes('/price-csv/')).length, 1);

    globalThis.fetch = async () => { throw new Error('This operation was aborted'); };
    STATE.catalog = null; // новый экземпляр функции: в памяти ничего
    blob.__setSdk(fake); // сброс памяти blob-kv, файлы остаются
    const fromSnapshot = await internal.loadCatalog(true);
    assert.equal(fromSnapshot.bySku.has('SKU-1'), true);

    STATE.catalog = null;
    blob.__setSdk(fakeSdk()); // снимка нет
    await assert.rejects(internal.loadCatalog(true), /aborted/);
  } finally {
    globalThis.fetch = origFetch;
    console.warn = origWarn;
    STATE.catalog = null;
    blob.__setSdk(null);
  }
});
