'use strict';

// «Демпинг»: общий кэш каталога «Прайс KASPI» (lib/demping/catalog.js), op=catalog и
// поиск в окне «Добавить товары», который работает в браузере без запросов к серверу.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { createFake, install } = require('./helpers/fake-sheets');
const catalog = require('../lib/demping/catalog');
const costs = require('../lib/demping/costs');
const service = require('../lib/demping/service');
const handler = require('../lib/demping/handler');

const PRICE = 'Прайс KASPI';
const HEADER = ['Артикул', 'Название', 'Цена оптовая', 'Налог', 'Комиссия Kaspi', 'Расходы на упаковку', 'Доставка', 'Цена за рекламу', 'Маржа', 'Цена Kaspi округл. до 10 (₸)', 'Количество', 'Дни доставки', 'Ссылка товара КASPI', 'Код товара Kaspi', '_PHOTO_URL_FOR_PRINT'];
const ROWS = [
  ['\nWBFIC0015', 'Лермонтов М. Ю: Герой нашего времени', 1500, 0.03, 0.125, 40, 10, 0, 0.2, 2650, 30, 2, 'https://kaspi.kz/shop/p/lermontov-166628759/', '', 'https://img.example/1.jpg'],
  ['WBKIDS905', 'Энглер Михаэль: Детский детектив. Кот Мурр', 1650, 0.03, 0.125, 40, 10, 0, 0.2, 2910, 7, 2, 'https://kaspi.kz/shop/p/detektiv-111111111/', 222222222, ''],
  ['WBFIC0016', 'Пушкин А. С.: Евгений Онегин', 900, 0.03, 0.125, 40, 10, 0, 0.2, 1700, 0, 3, '', '', ''],
  ['WBOOK2', 'Ёжик в тумане', 500, 0.03, 0.125, 40, 10, 0, 0.2, 1000, 5, 2, 'https://kaspi.kz/shop/p/ezhik-333333333/', '', ''],
];

// Runtime Cache shared by "instances": a Map, plus waitUntil that keeps the background promises.
function fakeVercel() {
  const store = new Map();
  const background = [];
  const cache = {
    get: async (key) => (store.has(key) ? structuredClone(store.get(key)) : null),
    set: async (key, value) => { store.set(key, structuredClone(value)); },
  };
  return { store, background, functions: { getCache: () => cache, waitUntil: (p) => background.push(p) } };
}

function setup() {
  const fake = createFake();
  fake.seed(PRICE, [HEADER, ...ROWS]);
  const restore = install(fake);
  const vercel = fakeVercel();
  catalog.__test.reset();
  globalThis.__GB_DEMPING_CATALOG.functionsPromise = Promise.resolve(vercel.functions);
  const kv = globalThis.__GB_DEMPING_KV;
  kv.memory.clear(); kv.index = null; kv.indexAt = 0; kv.functionsPromise = Promise.resolve(null);
  const priceReads = () => fake.calls.filter(([op, tab]) => ['getValues', 'batchGetValues'].includes(op) && tab === PRICE).length;
  return { fake, vercel, priceReads, restore() { restore(); catalog.__test.reset(); } };
}

function fakeRes() {
  return {
    statusCode: 0, headers: {}, body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(b) { this.body = b; },
  };
}

async function callCatalog(headers = { 'accept-encoding': 'gzip, deflate, br' }, query = {}) {
  const res = fakeRes();
  await handler.handler({ method: 'GET', query: { module: 'demping', op: 'catalog', ...query }, headers }, res);
  const raw = Buffer.isBuffer(res.body) ? res.body : Buffer.from(String(res.body));
  const text = res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(raw).toString('utf8') : raw.toString('utf8');
  return { status: res.statusCode, headers: res.headers, json: JSON.parse(text), bytes: raw.length };
}

test('каталог из кэша не ходит в Sheets: память → Runtime Cache другого инстанса → Sheets только один раз', async () => {
  const env = setup();
  try {
    const cold = await catalog.get();
    assert.equal(cold.source, 'sheets');
    assert.equal(env.priceReads(), 2); // строка заголовков + batchGet нужных колонок
    assert.equal(cold.entry.rows.length, 4);
    assert.ok(env.vercel.store.has(catalog.__test.KEY), 'каталог опубликован в Runtime Cache');

    // тот же инстанс — из памяти
    const warm = await catalog.get();
    assert.equal(warm.source, 'memory');

    // «другой инстанс»: пустая память, общий Runtime Cache
    catalog.__test.reset();
    env.fake.calls.length = 0;
    const other = await catalog.get();
    assert.equal(other.source, 'runtime');
    assert.deepEqual(other.entry.rows, cold.entry.rows);
    assert.equal(env.fake.calls.length, 0, 'ни одного обращения к Google Sheets');
  } finally { env.restore(); }
});

test('op=catalog: компактные строки, gzip, без чтения листов «ДЕМПИНГ» и «Прайс KASPI» при тёплом кэше', async () => {
  const env = setup();
  try {
    const first = await callCatalog();
    assert.equal(first.status, 200);
    assert.equal(first.headers['content-encoding'], 'gzip');
    assert.equal(first.headers.vary, 'Accept-Encoding');
    assert.match(first.headers['x-demping-catalog'], /^sheets/);
    assert.deepEqual(first.json.fields, ['sku', 'name', 'basePrice', 'kaspiCode', 'recommendedMin', 'quantity', 'deliveryDays', 'photo', 'reason', 'category', 'lowPrice', 'place', 'profit']);
    const c = costs.costsOf({ cost: 1500, tax: 0.03, commission: 0.125, pack: 40, delivery: 10, ads: 0 });
    const rec = costs.recommendedMin(c, 0);
    const profit = Math.round(costs.profitAt(2650, c));
    // в этом прайсе нет «Категория», «Низкая цена Kaspi (₸)», «Место GRANTS BOOK по цене» — пустые значения
    assert.deepEqual(first.json.rows[0], ['WBFIC0015', 'Лермонтов М. Ю: Герой нашего времени', 2650, '166628759', rec, 30, 2, 'https://img.example/1.jpg', '', '', null, null, profit]);
    assert.equal(first.json.rows[2][8], 'Нет кода товара Kaspi');
    assert.equal(first.json.total, 4);
    assert.ok(!('internal' in first.json) && !JSON.stringify(first.json).includes('"cost"'), 'себестоимость в браузер не уходит');

    env.fake.calls.length = 0;
    const second = await callCatalog();
    assert.match(second.headers['x-demping-catalog'], /^memory/);
    assert.equal(env.fake.calls.length, 0, 'тёплый кэш: ни одного запроса к Google Sheets');
    assert.ok(!env.fake.tabs.has('ДЕМПИНГ'), 'лист «ДЕМПИНГ» не читался и не создавался');

    // без Accept-Encoding: gzip — обычный JSON
    const plain = await callCatalog({});
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(plain.json.rows.length, 4);
    assert.ok(second.bytes < plain.bytes);

    // «Обновить список» — принудительное чтение из Sheets
    const forced = await callCatalog(undefined, { force: '1' });
    assert.match(forced.headers['x-demping-catalog'], /^sheets/);
    assert.equal(env.priceReads(), 2);
  } finally { env.restore(); }
});

test('кэш старше 30 минут отдаётся сразу и обновляется в фоне (stale-while-revalidate)', async () => {
  const env = setup();
  try {
    await catalog.get();
    const st = catalog.__test.STATE;
    st.entry = { ...st.entry, builtAt: Date.now() - 31 * 60_000, updatedAt: Date.now() - 31 * 60_000 };
    env.fake.seed(PRICE, [HEADER, ...ROWS, ['NEW1', 'Новинка', 800, 0.03, 0.125, 40, 10, 0, 0.2, 1500, 1, 2, 'https://kaspi.kz/shop/p/new-444444444/', '', '']]);
    env.fake.calls.length = 0;
    const stale = await catalog.get();
    assert.equal(stale.stale, true);
    assert.equal(stale.entry.rows.length, 4, 'ответ не ждал Google Sheets');
    await new Promise((r) => setImmediate(r)); // waitUntil is registered right after the response
    assert.equal(env.vercel.background.length, 1);
    await Promise.all(env.vercel.background);
    const fresh = await catalog.get();
    assert.equal(fresh.stale, false);
    assert.equal(fresh.entry.rows.length, 5);
    assert.equal(env.priceReads(), 2, 'фоновое обновление прочитало прайс один раз');
  } finally { env.restore(); }
});

test('op=search и state берут каталог из кэша; смена мин. прибыли пересчитывает рек. мин. цену без Sheets', async () => {
  const env = setup();
  try {
    await catalog.get();
    env.fake.calls.length = 0;
    const found = await service.search('детектив');
    assert.deepEqual(found.items.map((i) => i.sku), ['WBKIDS905']);
    assert.equal(env.priceReads(), 0);

    await service.saveSettings({ minProfit: 500 });
    const { entry } = await catalog.get();
    assert.equal(entry.minProfit, 500);
    const expected = costs.recommendedMin(costs.costsOf({ cost: 1500, tax: 0.03, commission: 0.125, pack: 40, delivery: 10, ads: 0 }), 500);
    assert.equal(entry.rows[0][4], expected);
    assert.equal(env.priceReads(), 0, 'пересчёт по сохранённой себестоимости, без чтения прайса');
  } finally { env.restore(); }
});

test('cron прогревает кэш каталога каждые 15 минут, даже когда бот выключен', async () => {
  const before = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'cron-secret';
  const env = setup();
  try {
    const res = fakeRes();
    await handler.handler({ method: 'GET', query: { module: 'demping', op: 'cron' }, headers: { authorization: 'Bearer cron-secret' } }, res);
    const out = JSON.parse(res.body);
    assert.equal(out.skipped, 'Бот выключен');
    assert.equal(out.catalog.rows, 4);
    assert.equal(env.priceReads(), 2);
    const head = env.vercel.store.get(catalog.__test.KEY);
    assert.ok(Date.now() - head.builtAt < 5000);
  } finally {
    env.restore();
    if (before === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = before;
  }
});

// ---------- фронт: фильтр окна «Добавить товары» ----------

function loadFrontend() {
  const noop = () => {};
  const el = () => ({ style: {}, setAttribute: noop, appendChild: noop, addEventListener: noop });
  const window = { addEventListener: noop };
  const document = {
    querySelector: () => null, querySelectorAll: () => [], createElement: el,
    head: { appendChild: noop }, body: { appendChild: noop, style: {} }, addEventListener: noop,
    documentElement: { getAttribute: () => null },
  };
  const context = vm.createContext({
    window, document, console, Intl, URLSearchParams, setTimeout, clearTimeout,
    setInterval: () => 0, clearInterval: noop, requestAnimationFrame: noop, cancelAnimationFrame: noop,
    location: { search: '', pathname: '/', hash: '' }, history: { replaceState: noop }, CSS: { escape: (s) => s },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/gb-demping.js'), 'utf8'), context, { filename: 'gb-demping.js' });
  return window.GBDemping.__test;
}

test('фронт: фильтр находит по части артикула и по словам названия, без запросов к серверу', async () => {
  const env = setup();
  try {
    const { json } = await callCatalog();
    const ui = loadFrontend();
    const rows = ui.catalogRows(json);
    const skus = (q) => ui.filterCatalog(rows, q).map((r) => r.sku);
    assert.deepEqual(skus('FIC00'), ['WBFIC0015', 'WBFIC0016']);   // часть артикула
    assert.deepEqual(skus('kids905'), ['WBKIDS905']);               // регистр не важен
    assert.deepEqual(skus('герой времени'), ['WBFIC0015']);         // слова названия в любом месте
    assert.deepEqual(skus('времени герой'), ['WBFIC0015']);         // порядок слов не важен
    assert.deepEqual(skus('онег'), ['WBFIC0016']);                  // часть слова
    assert.deepEqual(skus('ежик'), ['WBOOK2']);                     // «ё» = «е»
    assert.deepEqual(skus('WBFIC0015 герой'), ['WBFIC0015']);       // артикул + слово названия
    assert.deepEqual(skus('детектив пушкин'), []);
    assert.equal(skus('  ').length, 4);                             // пустой запрос — весь список
    assert.equal(rows[2].reason, 'Нет кода товара Kaspi');
    assert.equal(rows[0].recommendedMin, json.rows[0][4]);
  } finally { env.restore(); }
});

test('повреждённый заголовок «Артикул» (например, «ч» в A1): столбец находится по содержимому, а не падает', async () => {
  const env = setup();
  try {
    const rows = Array.from({ length: 12 }, (_, i) => [`WBFIC${String(i + 1).padStart(4, '0')}`, `Книга ${i + 1}`, 1000 + i, 0.03, 0.125, 40, 10, 0, 0.2, 2000 + i * 10, i, 2, `https://kaspi.kz/shop/p/book-${100000000 + i}/`, String(500000000 + i), '']);
    env.fake.seed(PRICE, [['ч', ...HEADER.slice(1)], ...rows]);
    const { entry } = await catalog.get({ force: true });
    assert.equal(entry.rows.length, 12);
    assert.equal(entry.rows[0][0], 'WBFIC0001');           // артикул из столбца A
    assert.equal(entry.rows[0][3], '500000000');           // «Код товара Kaspi» не принят за артикул
    assert.match(entry.notes[0], /определён по содержимому: A \(«ч»\)/);
    const s = await callCatalog();
    assert.deepEqual(s.json.notes, entry.notes);
  } finally { env.restore(); }
});
