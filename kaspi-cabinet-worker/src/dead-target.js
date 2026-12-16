'use strict';

// Ошибки Playwright, после которых вкладка или контекст браузера уже не оживут:
// «page.goto: Page crashed», «Target page, context or browser has been closed» и т. п.
// Такую вкладку бесполезно открывать снова — нужен новый контекст (kaspi-auth.js пересоздаёт его
// из сохранённой сессии, без повторного входа).

const DEAD_TARGET = /page crashed|target crashed|has been closed|target closed|browser closed|context closed|page closed/i;

function isDeadTarget(error) {
  return DEAD_TARGET.test(String((error && error.message) || error || ''));
}

module.exports = { isDeadTarget };
