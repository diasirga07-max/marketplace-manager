'use strict';

// Storage for «Копирование карточек с МП»: memory → Vercel Runtime Cache → hidden Google Sheet tab «GB_Cards».
// cacheFirst: reads do not wait for Google Sheets when Runtime Cache has the value.
// Keys: 'cards' → array of cards, 'learn' → remembered manual category choices.

const { createSheetStore } = require('../sheet-kv');

module.exports = createSheetStore({
  tab: 'GB_Cards',
  namespace: 'grants-book-cards-v1',
  globalKey: '__GB_CARDS_STORE',
  tag: 'grants-book-cards',
  label: 'Cards',
  cacheFirst: true,
});
