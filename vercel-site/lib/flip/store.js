'use strict';

// Key-value storage for the «Flip» section: Vercel Blob when BLOB_READ_WRITE_TOKEN is set
// (lib/hybrid-kv.js), otherwise memory → Vercel Runtime Cache → hidden Google Sheet tab «GB_Flip»
// (lib/sheet-kv.js). The shared spreadsheet hit its read quota and the 5-minute poll cron failed on
// «Flip storage read orders-seen: … timeout»; with Blob the sheet is read once per key (migration).
// Locks stay in Runtime Cache.

const { createSheetStore } = require('../sheet-kv');
const { createHybridKv } = require('../hybrid-kv');

const sheetKv = createSheetStore({
  tab: 'GB_Flip',
  namespace: 'grants-book-flip-v1',
  globalKey: '__GB_FLIP_STORE',
  tag: 'grants-book-flip',
  label: 'Flip',
});

module.exports = createHybridKv({
  sheetKv,
  ns: 'flip',
  salt: 'gb-flip',
  label: 'Flip',
  globalKey: '__GB_FLIP_BLOB_KV',
});
