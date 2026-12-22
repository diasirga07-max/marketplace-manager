'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const store = require('../lib/demping/store');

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

test('Демпинг в Vercel Blob: первое чтение переносит ключ из листа GB_Demping, дальше лист не читается', async () => {
  const fake = fakeSdk();
  const sheetReads = [];
  const sheetData = { results: { savedAt: 1, value: { A1: { price: 1000 } } } };
  const cached = { settings: { savedAt: 2, value: { botEnabled: true, mode: 'live' } } }; // Runtime Cache
  const origGet = store.kv.sheet.get;
  const origSet = store.kv.sheet.set;
  store.kv.sheet.get = async (key, opts) => {
    if (opts && opts.local) return cached[key] || null;
    sheetReads.push([key, opts && opts.fresh]);
    if (key === 'boom') throw new Error('Google Таблица не ответила');
    return sheetData[key] || null;
  };
  store.kv.sheet.set = async () => { throw new Error('лист не должен писаться'); };
  store.kv.blob.__setSdk(fake);
  try {
    assert.equal(store.kv.durable(), true);
    assert.deepEqual(await store.getResults({ fresh: true }), { A1: { price: 1000 } });
    assert.deepEqual(sheetReads, [['results', true]]); // перенос — только «свежим» чтением листа
    // запись и повторное чтение — только Blob
    await store.mergeResults({ B2: { price: 2000 } });
    assert.deepEqual(Object.keys(await store.getResults({ fresh: true })).sort(), ['A1', 'B2']);
    assert.equal(sheetReads.length, 1);
    // ключа нет и в листе — запоминается пустая версия, лист больше не спрашиваем
    assert.deepEqual(await store.getTop({ fresh: true }), []);
    assert.deepEqual(await store.getTop({ fresh: true }), []);
    assert.equal(sheetReads.filter(([k]) => k === 'topSkus').length, 1);
    // лист не ответил — ошибка, «пусто» поверх данных не пишется
    await assert.rejects(store.kv.get('boom', { fresh: true }), /не ответила/);
    assert.equal([...fake.files.keys()].some((k) => k.includes('/boom/')), false);
    assert.equal(store.storageStatus().storage, 'vercel-blob');
    // есть в Runtime Cache — перенос без похода в таблицу
    const s = await store.getSettings({ fresh: true });
    assert.equal(s.botEnabled, true);
    assert.equal(s.mode, 'live');
    assert.equal(sheetReads.filter(([k]) => k === 'settings').length, 0);
    // снимок листа: пишется при изменении, читается обратно
    await store.setTableSnapshot({ items: [{ sku: 'A1', enabled: true, row: 2 }] });
    assert.deepEqual((await store.getTableSnapshot()).items, [{ sku: 'A1', enabled: true, row: 2 }]);
  } finally {
    store.kv.sheet.get = origGet;
    store.kv.sheet.set = origSet;
    store.kv.blob.__setSdk(null);
  }
});
