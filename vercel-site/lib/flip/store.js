'use strict';

// Key-value storage for the «Flip» section (same design as lib/quality/store.js):
//   memory → Vercel Runtime Cache → hidden Google Sheet tab «GB_Flip».
// Implementation is shared: lib/sheet-kv.js.

const { createSheetStore } = require('../sheet-kv');

module.exports = createSheetStore({
  tab: 'GB_Flip',
  namespace: 'grants-book-flip-v1',
  globalKey: '__GB_FLIP_STORE',
  tag: 'grants-book-flip',
  label: 'Flip',
});
