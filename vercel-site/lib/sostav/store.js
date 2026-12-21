'use strict';

// Storage for «Состав заказа» (список отслеживаемых артикулов):
// memory → Vercel Runtime Cache → hidden Google Sheet tab «GB_Sostav».

const { createSheetStore } = require('../sheet-kv');

module.exports = createSheetStore({
  tab: 'GB_Sostav',
  namespace: 'grants-book-sostav-v1',
  globalKey: '__GB_SOSTAV_STORE',
  tag: 'grants-book-sostav',
  label: 'Sostav',
  cacheFirst: true,
});
