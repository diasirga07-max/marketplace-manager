'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sheets = require('../lib/google-sheets');
const store = require('../lib/quality/store');

test('quality on Vercel Blob: migrates old values, encrypts, keeps data when the sheet fails', async () => {
  const files = new Map();
  await store.set('settings', { delayGraceMinutes: 5 }); // old storage (memory here)
  store.__test.blob.__setSdk({
    list: async ({ prefix }) => ({ blobs: [...files.keys()].filter((k) => k.startsWith(prefix)).map((pathname) => ({ pathname, url: pathname })), hasMore: false }),
    put: async (name, body) => { files.set(name, body); return { url: name }; },
    del: async (urls) => { for (const u of [].concat(urls)) files.delete(u); },
    read: async (url) => JSON.parse(files.get(url)),
  });
  const orig = { configured: sheets.configured, ensureSheet: sheets.ensureSheet };
  try {
    assert.deepEqual(await store.getValue('settings', {}), { delayGraceMinutes: 5 });
    const saved = await store.set('dataset', { orders: [{ buyer: 'Образец С' }] });
    assert.equal(saved.persisted, true);
    assert.equal([...files.values()].some((x) => x.includes('Образец')), false);
    assert.equal((await store.get('dataset')).value.orders[0].buyer, 'Образец С');
    assert.equal(await store.getValue('competitors', 'none'), 'none');
    // The sheet is down: user data is not replaced with «empty», reloadable data is.
    sheets.configured = () => true;
    sheets.ensureSheet = async () => { throw new Error('timeout'); };
    await assert.rejects(store.getValue('snapshots', []), /timeout/);
    assert.equal([...files.keys()].some((k) => k.includes('/snapshots/')), false);
    assert.equal(await store.getValue('refreshStatus', null), null);
  } finally {
    Object.assign(sheets, orig);
    store.__test.blob.__setSdk(null);
  }
});
