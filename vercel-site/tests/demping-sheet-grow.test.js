'use strict';

// 23 Dec: adding products failed with "Range ('ДЕМПИНГ'!A1053:O1252) exceeds grid limits. Max rows: 1052".
// appendItems now grows the sheet before writing past its last row.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFake, install } = require('./helpers/fake-sheets');

test('demping: adding products to a full ДЕМПИНГ sheet grows the sheet first', async () => {
  const fake = createFake();
  const restore = install(fake);
  try {
    const store = require('../lib/demping/store');
    await store.readTable({ patient: true }); // creates the tab with its header
    fake.limitRows('ДЕМПИНГ', 2);
    await store.appendItems([{ sku: 'A1' }]);
    const added = await store.appendItems([{ sku: 'B1' }, { sku: 'B2' }, { sku: 'B3' }]);
    assert.deepEqual(added, ['B1', 'B2', 'B3']);
    assert.ok(fake.calls.some((c) => c[0] === 'ensureRows' && c[1] === 'ДЕМПИНГ' && c[2] === 5));
    const skus = fake.rows('ДЕМПИНГ').slice(1).map((row) => row.find((v) => /^[AB]\d$/.test(String(v))));
    assert.deepEqual(skus, ['A1', 'B1', 'B2', 'B3']);
  } finally {
    restore();
  }
});
