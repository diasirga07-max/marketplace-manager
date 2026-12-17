'use strict';

// Страница товара витрины Kaspi для «Копирования карточек»: сбор данных в странице и очередь запросов.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createProductPage, collectScript } = require('../src/product-page');

function runCollect({ item, ld = [], title = 'Купить книгу – Kaspi.kz' }) {
  const scripts = ld.map((text) => ({ textContent: text }));
  const context = vm.createContext({
    window: {},
    BACKEND: item === undefined ? undefined : { components: { item, reCAPTCHA: {} } },
    document: { title, querySelectorAll: (sel) => (sel.includes('ld+json') ? scripts : []) },
    JSON, String, Boolean,
  });
  vm.runInContext(`var collect = ${collectScript.toString()};`, context);
  return context.collect();
}

test('collectScript: тот же фрагмент, что у закладки — заголовок, JSON-LD и BACKEND.components.item', () => {
  const item = { card: { id: '154037693', title: 'Сборник </script> заданий' }, specifications: [] };
  const r = runCollect({ item, ld: ['{"@type":"Product","name":"Сборник"}'] });
  assert.equal(r.hasItem, true);
  assert.equal(r.captcha, false);
  assert.match(r.html, /^<title>Купить книгу – Kaspi\.kz<\/title>/);
  assert.match(r.html, /<script type="application\/ld\+json">\{"@type":"Product","name":"Сборник"\}<\/script>/);
  assert.match(r.html, /<script>BACKEND\.components\.item = \{"card":\{"id":"154037693"/);
  assert.ok(!/заданий<\/script>/.test(r.html.split('BACKEND.components.item = ')[1].split(';</scr')[0]), '</script> внутри данных экранирован');
  const none = runCollect({ item: null, title: 'Проверка' });
  assert.equal(none.hasItem, false);
  assert.equal(none.captcha, true);
});

function fakeBrowser({ status = 200, found = true } = {}) {
  const calls = { goto: [], pages: 0, contexts: 0 };
  const ctx = {
    newPage: async () => {
      calls.pages += 1;
      let url = '';
      const page = {
        isClosed: () => false,
        context: () => ctx,
        url: () => url,
        goto: async (u) => { calls.goto.push(u); url = u; await new Promise((r) => setTimeout(r, 5)); return { status: () => status }; },
        waitForFunction: async () => {},
        evaluate: async () => ({ html: found ? '<title>x</title><script>BACKEND.components.item = {};</script>' : '<title>x</title>', hasItem: found, captcha: !found, title: 'x' }),
      };
      return page;
    },
  };
  return { calls, newContext: async () => { calls.contexts += 1; return ctx; } };
}

test('createProductPage: одна вкладка, запросы по очереди, неверный код и 404', async () => {
  const b = fakeBrowser();
  const productPage = createProductPage({ getContext: () => null, newContext: b.newContext, log: { warn() {} } });
  const [a, c] = await Promise.all([productPage({ code: '154037693' }), productPage({ code: '166628759' })]);
  assert.equal(a.found, true);
  assert.equal(a.status, 200);
  assert.match(a.html, /BACKEND\.components\.item/);
  assert.equal(c.code, '166628759');
  assert.deepEqual(b.calls.goto, ['https://kaspi.kz/shop/p/-154037693/', 'https://kaspi.kz/shop/p/-166628759/']);
  assert.equal(b.calls.pages, 1);
  assert.equal(b.calls.contexts, 1);
  await assert.rejects(productPage({ code: '15403x' }), (e) => e.status === 400);
  const missing = createProductPage({ getContext: () => null, newContext: fakeBrowser({ status: 404 }).newContext });
  assert.deepEqual(await missing({ code: '111111' }), { code: '111111', status: 404, found: false, error: 'Товар не найден на Kaspi (404)' });
  const empty = createProductPage({ getContext: () => null, newContext: fakeBrowser({ found: false }).newContext, log: { warn() {} } });
  const e = await empty({ code: '222222' });
  assert.equal(e.found, false);
  assert.equal(e.captcha, true);
});
