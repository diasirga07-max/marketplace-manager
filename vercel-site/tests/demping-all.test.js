'use strict';

// «Демпинг» → вкладка «Все товары»: новые поля каталога, ★ ТОП (op=star), «В демпинг» без изменений
// уже добавленных строк, и фильтры/сортировка фронта (выполняются в vm, как в браузере).
// Жёсткие правила проверяются явно: ничего не включается само, строки «ДЕМПИНГ» не меняются,
// в «Прайс KASPI» ничего не пишется.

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
const store = require('../lib/demping/store');
const handler = require('../lib/demping/handler');

const PRICE = 'Прайс KASPI';
const HEADER = ['Артикул', 'Название', 'Категория', 'Цена оптовая', 'Налог', 'Комиссия Kaspi', 'Расходы на упаковку', 'Доставка', 'Цена за рекламу', 'Цена Kaspi округл. до 10 (₸)', 'Количество', 'Дни доставки', 'Ссылка товара КASPI', 'Код товара Kaspi', '_PHOTO_URL_FOR_PRINT', 'Низкая цена Kaspi (₸)', 'Место GRANTS BOOK по цене', 'Прочее', 'Место GRANTS BOOK по цене'];
const ROWS = [
  ['WBFIC0015', 'Лермонтов: Герой нашего времени', 'Классика', 1500, 0.03, 0.125, 40, 10, 0, 2650, 30, 2, 'https://kaspi.kz/shop/p/x-166628759/', '', 'https://img.example/1.jpg', 2600, 2, '', 9],
  ['WBKIDS905', 'Энглер: Детский детектив', 'Детская литература', 1650, 0.03, 0.125, 40, 10, 0, 2910, 7, 2, '', 222222222, '', '2 890', '1 из 4', '', 7],
  ['', 'Строка без артикула', 'Классика', 100, 0.03, 0.125, 40, 10, 0, 500, 1, 2, '', 333, '', '', '', '', ''],
  ['WBFIC0016', 'Пушкин: Евгений Онегин', '', 900, 0.03, 0.125, 40, 10, 0, 1700, 0, 3, '', '', '', '', '—', '', ''],
  ['WBOOK2', 'Ёжик в тумане', 'Детская литература', 500, 0.03, 0.125, 40, 10, 0, '', 5, 2, 'https://kaspi.kz/shop/p/ezhik-444444444/', '', '', '', '', '', ''],
  ['WBNEW1', 'Новинка', 'Классика', 800, 0.03, 0.125, 40, 10, 0, 1500, 3, 2, 'https://kaspi.kz/shop/p/new-555555555/', '', '', 1490, 1, '', ''],
];

function setup({ demping } = {}) {
  const fake = createFake();
  fake.seed(PRICE, [HEADER, ...ROWS]);
  if (demping) fake.seed(store.TAB, demping);
  const restore = install(fake);
  catalog.__test.reset();
  globalThis.__GB_DEMPING_CATALOG.functionsPromise = Promise.resolve(null);
  const kv = globalThis.__GB_DEMPING_KV;
  kv.memory.clear(); kv.index = null; kv.indexAt = 0; kv.functionsPromise = Promise.resolve(null);
  const writes = (tab) => fake.calls.filter(([op, t]) => !['getValues', 'batchGetValues', 'getSheets', 'ensureSheet'].includes(op) && t === tab);
  return { fake, writes, restore() { restore(); catalog.__test.reset(); } };
}

function fakeRes() {
  return { statusCode: 0, headers: {}, body: null, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body = b; } };
}

async function call(op, { method = 'GET', body, query = {} } = {}) {
  const res = fakeRes();
  await handler.handler({ method, query: { module: 'demping', op, ...query }, headers: { 'accept-encoding': 'gzip' }, body }, res);
  const raw = Buffer.isBuffer(res.body) ? res.body : Buffer.from(String(res.body));
  const text = res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(raw).toString('utf8') : raw.toString('utf8');
  return { status: res.statusCode, json: JSON.parse(text) };
}

const asObjects = (json) => json.rows.map((r) => Object.fromEntries(json.fields.map((f, i) => [f, r[i]])));

// ---------- сервер ----------

test('каталог: «Категория», «Низкая цена Kaspi (₸)», первое «Место GRANTS BOOK по цене», прибыль; строки без артикула пропускаются', async () => {
  const env = setup();
  try {
    const { status, json } = await call('catalog');
    assert.equal(status, 200);
    const rows = asObjects(json);
    assert.deepEqual(rows.map((r) => r.sku), ['WBFIC0015', 'WBKIDS905', 'WBFIC0016', 'WBOOK2', 'WBNEW1']);
    const [hero, kids, onegin, ezhik] = rows;
    assert.equal(hero.category, 'Классика');
    assert.equal(hero.lowPrice, 2600);
    assert.equal(hero.place, 2); // первая из двух колонок «Место GRANTS BOOK по цене» (во второй — 9)
    assert.equal(kids.lowPrice, 2890);
    assert.equal(kids.place, 1); // «1 из 4» → 1
    assert.equal(onegin.category, '');
    assert.equal(onegin.place, null); // «—»
    assert.equal(onegin.lowPrice, null);
    const c = costs.costsOf({ cost: 1500, tax: 0.03, commission: 0.125, pack: 40, delivery: 10, ads: 0 });
    assert.equal(hero.profit, Math.round(costs.profitAt(2650, c)));
    assert.equal(ezhik.profit, null); // нет базовой цены
    assert.equal(ezhik.reason, 'Нет базовой цены в прайсе');
    assert.equal(onegin.reason, 'Нет кода товара Kaspi');
    assert.deepEqual(json.missing, []);
    assert.equal(env.writes(PRICE).length, 0, '«Прайс KASPI» — только чтение');
  } finally { env.restore(); }
});

test('★ ТОП: op=star {sku, on} хранится в GB_Demping, виден в op=state; лист «ДЕМПИНГ» не трогается', async () => {
  const env = setup();
  try {
    assert.equal((await call('star', { body: { sku: 'WBFIC0015', on: true } })).status, 405); // только POST
    let r = await call('star', { method: 'POST', body: { sku: 'WBFIC0015', on: true } });
    assert.deepEqual(r.json, { ok: true, top: ['WBFIC0015'], count: 1 });
    r = await call('star', { method: 'POST', body: { sku: ' WBNEW1\n', on: true } });
    assert.deepEqual(r.json.top, ['WBFIC0015', 'WBNEW1']);
    r = await call('star', { method: 'POST', body: { sku: 'WBFIC0015', on: true } }); // повтор — без дублей
    assert.equal(r.json.count, 2);
    r = await call('star', { method: 'POST', body: { sku: 'WBFIC0015', on: false } });
    assert.deepEqual(r.json.top, ['WBNEW1']);
    assert.equal((await call('star', { method: 'POST', body: { sku: '', on: true } })).status, 400);
    const state = await call('state');
    assert.deepEqual(state.json.top, ['WBNEW1']);
    assert.deepEqual(state.json.items, [], 'звёздочка ничего не добавляет в демпинг');
    assert.equal(env.writes(store.TAB).length, 0, 'в лист «ДЕМПИНГ» ничего не записано');
    assert.equal(env.writes(PRICE).length, 0);
  } finally { env.restore(); }
});

test('«В демпинг»: новые — выключенными; уже добавленные строки «ДЕМПИНГ» не меняются ни в одной ячейке', async () => {
  // Строка, которую пользователь уже настроил: включена, свои мин./макс., шаг, тумблеры, результаты бота.
  const existing = ['WBFIC0015', 'ДА', 2400, 2700, 20, 'НЕТ', 'ДА', 2590, 1, 3, 2600, 'BookLand', '2026-12-02 10:15', 'На 1 месте', '166628759'];
  const env = setup({ demping: [store.HEADER, existing] });
  try {
    const before = JSON.stringify(env.fake.tabs.get(store.TAB)[1]);
    const r = await call('add', { method: 'POST', body: { skus: ['WBFIC0015', 'WBKIDS905', 'WBFIC0016', 'WBOOK2', 'WBNEW1', 'NOPE'] } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.added, ['WBKIDS905', 'WBNEW1']);
    assert.equal(r.json.already, 1);
    assert.deepEqual(r.json.skipped.map((s) => [s.sku, s.reason]), [
      ['WBFIC0015', 'Уже в демпинге'],
      ['WBFIC0016', 'Нет кода товара Kaspi'],
      ['WBOOK2', 'Нет базовой цены в прайсе'],
      ['NOPE', 'Нет в «Прайс KASPI»'],
    ]);
    const grid = env.fake.tabs.get(store.TAB);
    assert.equal(JSON.stringify(grid[1]), before, 'существующая строка не изменилась');
    assert.equal(grid.length, 4);
    const table = await store.readTable();
    const bySku = new Map(table.items.map((i) => [i.sku, i]));
    assert.equal(bySku.get('WBFIC0015').enabled, true);
    assert.equal(bySku.get('WBFIC0015').min, 2400);
    assert.equal(bySku.get('WBKIDS905').enabled, false, 'ничего не включается само');
    assert.equal(bySku.get('WBNEW1').enabled, false);
    // повторное добавление тех же — ничего не пишет
    const writesBefore = env.writes(store.TAB).length;
    const again = await call('add', { method: 'POST', body: { skus: ['WBKIDS905', 'WBNEW1', 'WBFIC0015'] } });
    assert.deepEqual(again.json.added, []);
    assert.equal(again.json.already, 3);
    assert.equal(env.writes(store.TAB).length, writesBefore);
    // открытие раздела, каталог, ★ и обновление списка не добавляют и не меняют строк
    await call('state', { query: { force: '1' } });
    await call('catalog', { query: { force: '1' } });
    await call('star', { method: 'POST', body: { sku: 'WBFIC0016', on: true } });
    assert.equal(env.writes(store.TAB).length, writesBefore);
    assert.equal(env.writes(PRICE).length, 0, '«Прайс KASPI» — только чтение');
  } finally { env.restore(); }
});

// ---------- фронт (vm) ----------

function loadFrontend({ storage = {} } = {}) {
  const noop = () => {};
  const el = () => ({ style: {}, setAttribute: noop, appendChild: noop, addEventListener: noop });
  const window = { addEventListener: noop };
  const document = {
    querySelector: () => null, querySelectorAll: () => [], createElement: el,
    head: { appendChild: noop }, body: { appendChild: noop, style: {} }, addEventListener: noop,
    documentElement: { getAttribute: () => null },
  };
  const localStorage = { getItem: (k) => (k in storage ? storage[k] : null), setItem: (k, v) => { storage[k] = String(v); } };
  const context = vm.createContext({
    window, document, console, Intl, URLSearchParams, setTimeout, clearTimeout, localStorage, performance,
    setInterval: () => 0, clearInterval: noop, requestAnimationFrame: noop, cancelAnimationFrame: noop,
    location: { search: '', pathname: '/', hash: '' }, history: { replaceState: noop }, CSS: { escape: (s) => s },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/gb-demping.js'), 'utf8'), context, { filename: 'gb-demping.js' });
  return window.GBDemping.__test;
}

async function frontRows() {
  const env = setup();
  try {
    const { json } = await call('catalog');
    return json;
  } finally { env.restore(); }
}

test('фронт «Все товары»: статусы демпинга и комбинируемые фильтры', async () => {
  const ui = loadFrontend();
  const rows = ui.catalogRows(await frontRows());
  const table = new Map([['WBFIC0015', { sku: 'WBFIC0015', enabled: true }], ['WBKIDS905', { sku: 'WBKIDS905', enabled: false }]]);
  const status = (sku) => ui.productStatus(rows.find((r) => r.sku === sku), table).text;
  assert.equal(status('WBFIC0015'), 'В демпинге · вкл');
  assert.equal(status('WBKIDS905'), 'В демпинге · выкл');
  assert.equal(status('WBNEW1'), 'Не в демпинге');
  assert.equal(status('WBFIC0016'), 'Нельзя: нет кода Kaspi');
  assert.equal(status('WBOOK2'), 'Нельзя: нет цены');

  const ctx = { top: new Set(['WBNEW1', 'WBKIDS905']), table };
  const f = (over) => Array.from(ui.filterAll(rows, { ...ui.DEFAULT_F, cats: [], ...over }, ctx), (r) => r.sku); // массивы из vm — в массивы этого контекста
  assert.equal(f({}).length, 5);
  assert.deepEqual(f({ q: 'ежик' }), ['WBOOK2']);
  assert.deepEqual(f({ q: 'fic00' }), ['WBFIC0015', 'WBFIC0016']);
  assert.deepEqual(f({ cats: ['Детская литература'] }), ['WBKIDS905', 'WBOOK2']);
  assert.deepEqual(f({ cats: ['Детская литература', ''] }), ['WBKIDS905', 'WBFIC0016', 'WBOOK2']); // «без категории»
  assert.deepEqual(f({ top: true }), ['WBKIDS905', 'WBNEW1']);
  assert.deepEqual(f({ status: 'in' }), ['WBFIC0015', 'WBKIDS905']);
  assert.deepEqual(f({ status: 'not' }), ['WBNEW1']);
  assert.deepEqual(f({ status: 'cant' }), ['WBFIC0016', 'WBOOK2']);
  assert.deepEqual(f({ stock: true }), ['WBFIC0015', 'WBKIDS905', 'WBOOK2', 'WBNEW1']); // Онегин: 0 шт
  assert.deepEqual(f({ pf: '1600', pt: '2700' }), ['WBFIC0015', 'WBFIC0016']);
  assert.deepEqual(f({ pf: '2 000' }), ['WBFIC0015', 'WBKIDS905']);
  // всё вместе
  assert.deepEqual(f({ cats: ['Детская литература', 'Классика'], top: true, stock: true, status: 'in', pt: '3000' }), ['WBKIDS905']);
  assert.equal(ui.activeFilters({ ...ui.DEFAULT_F, cats: ['x'], top: true, pf: '10', pt: 'abc' }), 3);
  assert.deepEqual(JSON.parse(JSON.stringify(ui.categoryCounts(rows))), [['Детская литература', 2], ['Классика', 2], ['', 1]]);
});

test('фронт «Все товары»: сортировки — название А→Я/Я→А (ru), категория, цена, количество, прибыль, сначала ★ ТОП', async () => {
  const ui = loadFrontend();
  const rows = ui.catalogRows(await frontRows());
  const ctx = { top: new Set(['WBOOK2', 'WBFIC0016']) };
  const s = (sort) => Array.from(ui.sortAll(rows, sort, ctx), (r) => r.sku);
  // Ёжик < Лермонтов < Новинка < Пушкин < Энглер (ё сортируется как е)
  assert.deepEqual(s('name:1'), ['WBOOK2', 'WBFIC0015', 'WBNEW1', 'WBFIC0016', 'WBKIDS905']);
  assert.deepEqual(s('name:-1'), ['WBKIDS905', 'WBFIC0016', 'WBNEW1', 'WBFIC0015', 'WBOOK2']);
  // категория (пустая — в конце), внутри — по названию
  assert.deepEqual(s('category:1'), ['WBOOK2', 'WBKIDS905', 'WBFIC0015', 'WBNEW1', 'WBFIC0016']);
  // цена: товары без цены — в конце при любом направлении
  assert.deepEqual(s('price:1'), ['WBNEW1', 'WBFIC0016', 'WBFIC0015', 'WBKIDS905', 'WBOOK2']);
  assert.deepEqual(s('price:-1'), ['WBKIDS905', 'WBFIC0015', 'WBFIC0016', 'WBNEW1', 'WBOOK2']);
  assert.deepEqual(s('quantity:-1'), ['WBFIC0015', 'WBKIDS905', 'WBOOK2', 'WBNEW1', 'WBFIC0016']);
  const prof = ui.sortAll(rows, 'profit:-1', ctx);
  assert.ok(prof.slice(0, -1).every((r, i, a) => i === 0 || a[i - 1].profit >= r.profit));
  assert.equal(prof[prof.length - 1].sku, 'WBOOK2'); // прибыль неизвестна — в конце
  assert.deepEqual(s('top:1'), ['WBOOK2', 'WBFIC0016', 'WBFIC0015', 'WBNEW1', 'WBKIDS905']);
});

test('фронт «Все товары»: фильтры и сортировка запоминаются в localStorage, битое значение не ломает вкладку', () => {
  const good = { 'gbDemping.all.v1': JSON.stringify({ q: 'абай', cats: ['Классика'], top: true, status: 'not', stock: true, pf: '1000', pt: '', sort: 'price:-1' }) };
  assert.deepEqual(JSON.parse(JSON.stringify(loadFrontend({ storage: good }).loadPrefs())), { q: 'абай', cats: ['Классика'], top: true, status: 'not', stock: true, pf: '1000', pt: '', sort: 'price:-1' });
  const bad = loadFrontend({ storage: { 'gbDemping.all.v1': '{oops' } }).loadPrefs();
  assert.equal(bad.sort, 'name:1');
  assert.equal(bad.status, 'all');
  const odd = loadFrontend({ storage: { 'gbDemping.all.v1': JSON.stringify({ status: 'zzz', sort: 'evil', cats: 'x' }) } }).loadPrefs();
  assert.equal(odd.status, 'all');
  assert.equal(odd.sort, 'name:1');
  assert.deepEqual([...odd.cats], []);
});

test('фронт «Все товары»: фильтр и сортировка 7400 товаров — меньше 200 мс', () => {
  const ui = loadFrontend();
  const cats = ['Художественная литература', 'Детская литература', 'Бизнес', 'Психология', 'Канцелярия', ''];
  const words = ['Алиса', 'Война', 'Мир', 'Тайна', 'Сад', 'Остров', 'Пёс', 'Город', 'Ёлка', 'Ночь'];
  const resp = {
    fields: ['sku', 'name', 'basePrice', 'kaspiCode', 'recommendedMin', 'quantity', 'deliveryDays', 'photo', 'reason', 'category', 'lowPrice', 'place', 'profit'],
    rows: Array.from({ length: 7400 }, (_, i) => [`WB${10000 + i}`, `${words[i % 10]} ${words[(i * 7) % 10]} — том ${i}`, 900 + (i % 60) * 50, String(100000000 + i), 800, i % 40, 2, '', '', cats[i % cats.length], 1000, 1 + (i % 5), (i % 90) * 10 - 100]),
  };
  const rows = ui.catalogRows(resp);
  const ctx = { top: new Set(rows.slice(0, 300).map((r) => r.sku)), table: new Map(rows.slice(0, 700).map((r) => [r.sku, { sku: r.sku, enabled: true }])) };
  ui.sortAll(rows, 'name:1', ctx); // разовая подготовка рангов (как при загрузке каталога)
  const t0 = performance.now();
  for (const sort of ['name:1', 'name:-1', 'category:1', 'price:-1', 'quantity:-1', 'profit:-1', 'top:1']) {
    const sorted = ui.sortAll(rows, sort, ctx);
    ui.filterAll(sorted, { ...ui.DEFAULT_F, cats: ['Детская литература', 'Бизнес'], q: 'пес', stock: true, status: 'not', pf: '1000', pt: '3000' }, ctx);
    ui.filterAll(sorted, { ...ui.DEFAULT_F, cats: [], q: 'том 7' }, ctx);
  }
  const perAction = (performance.now() - t0) / 7;
  assert.ok(perAction < 200, `сортировка + 2 фильтра заняли ${perAction.toFixed(1)} мс`);
});
