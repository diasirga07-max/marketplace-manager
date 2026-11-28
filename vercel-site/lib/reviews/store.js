'use strict';

// Storage for «Отзывы»: memory → Vercel Runtime Cache → hidden Google Sheet tab «GB_Reviews».

const { createSheetStore } = require('../sheet-kv');

module.exports = createSheetStore({
  tab: 'GB_Reviews',
  namespace: 'grants-book-reviews-v1',
  globalKey: '__GB_REVIEWS_STORE',
  tag: 'grants-book-reviews',
  label: 'Reviews',
});
