'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const wb = require('../lib/cards/wb');
const price = require('../lib/cards/price');
const ai = require('../lib/cards/ai');
const kaspi = require('../lib/cards/kaspi');
const { createService } = require('../lib/cards/service');
const handler = require('../lib/cards/handler');
const isbnLib = require('../lib/cards/isbn');

test('WB link / article parsing', () => {
  assert.equal(wb.parseNmId('https://global.wildberries.ru/catalog/1535261538/detail.aspx'), 1535261538);
  assert.equal(wb.parseNmId('https://www.wildberries.ru/catalog/598732175/detail.aspx?targetUrl=SN'), 598732175);
  assert.equal(wb.parseNmId('123456'), 123456);
  assert.equal(wb.parseNmId('https://wb.ru/x?nm=777777'), 777777);
  assert.equal(wb.parseNmId('hello'), null);
  assert.deepEqual(wb.__test.paths(1535261538), { vol: 15352, part: 1535261, base: '/vol15352/part1535261/1535261538' });
  assert.equal(wb.isWbImage('https://basket-48.wbbasket.ru/vol15352/part1535261/1535261538/images/big/1.webp'), true);
  assert.equal(wb.isWbImage('https://evil.example.com/images/big/1.webp'), false);
  assert.equal(wb.isWbImage('http://basket-48.wbbasket.ru/vol1/part1/1/images/big/1.webp'), false);
});

test('price maths matches the «Прайс KASPI» formulas', () => {
  // Row 2 of the sheet: C=1570 → N=2670, profit 479.
  const r = price.compute(1570);
  assert.equal(r.kaspiPrice, 2670);
  assert.equal(r.profit, 479);
  // Row KITAPENT231015: C=3800 → J≈5969 → L=799 → N=6770.
  assert.equal(price.compute(3800).kaspiPrice, 6770);
  for (const target of [990, 2670, 4990, 6770, 12990]) {
    const c = price.wholesaleFor(target);
    assert.ok(c > 0, `wholesale for ${target}`);
    assert.ok(price.compute(c).kaspiPrice <= target);
    assert.ok(price.compute(c + 1).kaspiPrice > target);
  }
  const p = price.preview({ sku: 'KITAPENT00107', title: 'T', price: 4990, categoryTitle: 'Книги', sourceUrl: 'u' });
  assert.equal(p.columns.A, 'KITAPENT00107');
  assert.equal(p.columns.W, 2);
  assert.ok(p.kaspiPrice <= 4990);
});

test('AI helpers: cleaning and coercion', () => {
  assert.equal(ai.cleanTitle('ХИТ! Книга WB для детей 🔥.'), '! Книга для детей');
  assert.equal(ai.cleanDescription('Цена 500 руб. Смотрите https://wb.ru/x на WB'), 'Цена Смотрите на');
  const dict = { code: 'a', type: 'enum', dictionary: true, multiValued: false, values: [{ code: 'hard', name: 'Твёрдая' }] };
  assert.equal(ai.coerce(dict, 'твёрдая'), 'hard');
  assert.equal(ai.coerce(dict, 'мягкая'), null);
  assert.equal(ai.coerce({ type: 'number', values: [] }, '160 страниц'), 160);
  assert.equal(ai.coerce({ type: 'boolean', values: [] }, 'да'), true);
  assert.deepEqual(ai.coerce({ type: 'string', multiValued: true, values: [] }, ['a', 'a', 'b']), ['a', 'b']);
  assert.deepEqual(ai.__test.extractJson('```json\n{"code":"X"}\n```'), { code: 'X' });
});

test('category ranking prefers book categories for books', () => {
  const cats = [{ code: 'Master - Toys', title: 'Игрушки' }, { code: 'Master - Encyclopedias', title: 'Энциклопедии и справочники' }, { code: 'Master - Phones', title: 'Смартфоны' }];
  const top = ai.__test.rankCategories(cats, { title: 'Энциклопедия для мальчиков', subject: 'Книги', subjectRoot: 'Книжная продукция', options: [] });
  assert.equal(top[0].code, 'Master - Encyclopedias');
});

test('Kaspi response normalisation', () => {
  assert.deepEqual(kaspi.__test.list({ data: [1] }), [1]);
  assert.deepEqual(kaspi.__test.normAttribute({ code: 'Books*Pages', type: 'NUMBER', multiValued: 'false', mandatory: true }),
    { code: 'Books*Pages', title: 'Books*Pages', type: 'number', multiValued: false, mandatory: true, restricted: null });
  assert.deepEqual(kaspi.__test.normValue({ code: 'ru', name: 'Русский' }), { code: 'ru', name: 'Русский' });
});

function memStore() {
  const data = new Map();
  return {
    durable: () => false,
    async getValue(key, fallback) { return data.has(key) ? JSON.parse(JSON.stringify(data.get(key))) : fallback; },
    async set(key, value) { data.set(key, JSON.parse(JSON.stringify(value))); return { persisted: true }; },
    status: () => ({}),
  };
}

const ATTRS = [
  { code: 'Books*Pages', title: 'Количество страниц', type: 'number', mandatory: true, multiValued: false, dictionary: false, values: [] },
  { code: 'Books*Cover', title: 'Обложка', type: 'enum', mandatory: true, multiValued: false, dictionary: true, values: [{ code: 'hard', name: 'Твердая' }, { code: 'soft', name: 'Мягкая' }] },
  { code: 'Books*Lang', title: 'Язык', type: 'enum', mandatory: false, multiValued: true, dictionary: true, values: [{ code: 'ru', name: 'Русский' }] },
];

function fakes(overrides = {}) {
  const calls = { imported: [], appended: [] };
  const deps = {
    store: memStore(),
    wb: {
      parseNmId: wb.parseNmId,
      async parse() {
        return {
          source: 'WB', sourceId: '1535261538', sourceUrl: 'https://www.wildberries.ru/catalog/1535261538/detail.aspx',
          title: 'Энциклопедия для мальчиков. Книга для мальчиков 8 лет.', brand: 'КЛЭВРИКА', description: 'Описание WB. 990 руб.',
          subject: 'Книги', subjectRoot: 'Книжная продукция', options: [{ name: 'Количество страниц', value: '160 страниц' }, { name: 'Обложка', value: 'твердая' }],
          images: Array.from({ length: 10 }, (_, i) => `https://basket-48.wbbasket.ru/vol15352/part1535261/1535261538/images/big/${i + 1}.webp`),
          photoTotal: 18, wbPriceRub: null,
        };
      },
    },
    kaspi: {
      configured: () => true,
      async categories() { return [{ code: 'Master - Encyclopedias', title: 'Энциклопедии' }, { code: 'Master - Toys', title: 'Игрушки' }]; },
      async attributes() { return ATTRS; },
      async attributesInfo() { return { attributes: ATTRS, partial: false, stats: {} }; },
      async schema() { return { type: 'array', items: { type: 'object', required: ['sku', 'title', 'category'] } }; },
      async importProducts(body) { calls.imported.push(body); return { code: 'IMP-1', status: 'UPLOADED' }; },
      async importStatus() { return { code: 'IMP-1', status: 'FINISHED' }; },
      async importResult() { return [{ sku: 'WBBOOK00001', status: 'SUCCESS' }]; },
    },
    ai: {
      ...ai,
      async pickCategory() { return { code: 'Master - Encyclopedias', by: 'ai' }; },
      async fillAttributes(req, { attrs }) { return { values: { 'Books*Pages': 160, 'Books*Cover': 'hard' }, by: 'ai', attrs }; },
    },
    images: { async publish(src) { return src.replace(/^.*\/(\d+)\.webp$/, 'https://x.public.blob.vercel-storage.com/cards/$1.jpg'); }, async upload() { return 'https://x.public.blob.vercel-storage.com/u.jpg'; } },
    price: {
      ...price,
      async nextSku(extra) { return extra.includes('KITAPENT00107') ? 'KITAPENT00108' : 'KITAPENT00107'; },
      async nextWbSku({ book, extra }) { return price.__testNextWbSku({ book, extra, sheet: [] }); },
      async skuExists() { return false; },
      async appendRow(card, w) { calls.appended.push({ sku: card.sku, w }); return { row: 6452, ...price.preview(card, w) }; },
      async xmlHasSku() { return { found: true }; },
    },
    isbn: { ...isbnLib, async lookup() { return ''; } },
    ...overrides,
  };
  return { service: createService(deps), calls, deps };
}

test('full flow: parse → draft → publish → cron → price row', async () => {
  const { service, calls } = fakes();
  const created = await service.createFromWb({}, { url: 'https://global.wildberries.ru/catalog/1535261538/detail.aspx' });
  assert.equal(created.card.categoryCode, '', 'parse only reads WB; category is a separate step');
  await service.autoCategory({}, { id: created.card.id });
  const { card } = await service.autoAttributes({}, { id: created.card.id });
  assert.equal(card.sku, 'WBBOOK00001', 'WB book → WBBOOK + number');
  assert.equal(card.brand, 'КЛЭВРИКА');
  assert.equal(card.images.length, 10, 'every WB photo is copied to the draft');
  assert.equal(card.price, 6000, 'default price 6000 ₸');
  assert.equal(card.isbnSource, 'generated');
  assert.ok(isbnLib.valid13(card.isbn) && card.isbn.startsWith('978601'), card.isbn);
  assert.match(card.description, /\n\nТауар карточкасындағы суреттер авторлық құқықпен қорғалған\./);
  assert.equal(card.categoryCode, 'Master - Encyclopedias');
  assert.equal(card.attributes['Books*Pages'], 160);
  assert.equal(card.status, 'draft');
  assert.doesNotMatch(card.description, /руб/);

  // Draft survives a reload; next SKU skips the one already taken by this draft.
  assert.equal((await service.find(card.id)).title, card.title);
  assert.equal(await service.nextSku({ book: true }), 'WBBOOK00002');
  assert.equal(await service.nextSku(), 'WB00002', 'shared counter for WB and WBBOOK');

  // Price is mandatory.
  await service.save({ id: card.id, patch: { price: '' } });
  let v = await service.validate({}, { id: card.id, origin: 'https://site' });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.field === 'price'));
  // More than 9 photos (+ sheet) → publish is blocked until the extra ones are deleted.
  assert.ok(v.errors.some((e) => e.field === 'images' && /удалите лишние: 1/.test(e.message)), JSON.stringify(v.errors));
  await service.save({ id: card.id, patch: { images: card.images.slice(0, 9) } });

  // Missing mandatory attribute is reported.
  await service.save({ id: card.id, patch: { price: 4990, attributes: { 'Books*Pages': 160 } } });
  v = await service.validate({}, { id: card.id, origin: 'https://site' });
  assert.ok(v.errors.some((e) => e.field === 'attr:Books*Cover'));
  // Value outside the dictionary is rejected.
  await service.save({ id: card.id, patch: { attributes: { 'Books*Pages': 160, 'Books*Cover': 'leather' } } });
  v = await service.validate({}, { id: card.id, origin: 'https://site' });
  assert.ok(v.errors.some((e) => /справочника/.test(e.message)));
  await service.save({ id: card.id, patch: { attributes: { 'Books*Pages': 160, 'Books*Cover': 'hard', 'Books*Lang': ['ru'] }, brand: '' } });
  v = await service.validate({}, { id: card.id, origin: 'https://site' });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(v.payload[0].brand, 'NoName');

  // Price row cannot be added before publication.
  await assert.rejects(service.priceAdd({ id: card.id }), /после статуса/);

  const pub = await service.publish({}, { id: card.id, origin: 'https://site' });
  assert.equal(pub.ok, true);
  assert.equal(pub.card.status, 'review');
  assert.equal(pub.card.kaspiImportCode, 'IMP-1');
  const sent = calls.imported[0][0];
  assert.equal(sent.sku, 'WBBOOK00001');
  assert.equal(sent.images.length, 10, '9 photos + the copyright sheet');
  assert.equal(sent.images[9].url, 'https://site/cards-copyright.jpg?v=2', 'the sheet is always last');
  assert.equal((sent.description.match(/авторским правом/g) || []).length, 1);
  assert.match(sent.images[0].url, /blob\.vercel-storage\.com/);
  assert.deepEqual(sent.attributes.find((a) => a.code === 'Books*Lang').value, ['ru']);
  assert.equal('price' in sent, false);
  await assert.rejects(service.publish({}, { id: card.id, origin: 'x' }), /уже на проверке/);

  const cron = await service.cron();
  assert.equal(cron.checked, 1);
  const after = await service.find(card.id);
  assert.equal(after.status, 'published');

  const preview = await service.pricePreview({ id: card.id });
  assert.equal(preview.preview.columns.A, 'WBBOOK00001');
  const added = await service.priceAdd({ id: card.id, wholesale: preview.preview.wholesale });
  assert.equal(added.card.priceRow.row, 6452);
  assert.equal(added.card.priceRow.xmlFound, true);
  assert.equal(calls.appended.length, 1);
});

test('list filters, pagination, duplicate and delete', async () => {
  const { service } = fakes();
  for (let i = 0; i < 22; i += 1) await service.createFromWb({}, { url: '1535261538' });
  let l = await service.list({ status: 'all', page: 1 });
  assert.equal(l.items.length, 20);
  assert.equal(l.pages, 2);
  assert.equal(l.counts.draft, 22);
  assert.equal((await service.list({ status: 'published' })).items.length, 0);
  const id = l.items[0].id;
  const dup = await service.duplicate({ id });
  assert.notEqual(dup.card.id, id);
  assert.equal(dup.card.status, 'draft');
  await service.remove({ id: dup.card.id });
  l = await service.list({ status: 'all', page: 2 });
  assert.equal(l.total, 22);
});

test('Kaspi status interpretation', () => {
  const { service } = fakes();
  const i = service.__test.interpret;
  assert.equal(i({ status: 'UPLOADED' }).status, 'review');
  assert.equal(i({ status: 'PROCESSING' }).status, 'review');
  assert.equal(i({ status: 'FINISHED' }, [{ sku: 'A', status: 'SUCCESS' }], 'A').status, 'published');
  const bad = i({ status: 'FINISHED' }, [{ sku: 'A', status: 'ERROR', errors: ['Неверная категория'] }], 'A');
  assert.equal(bad.status, 'error');
  assert.match(bad.error, /Неверная категория/);
  assert.equal(i({ status: 'ABORTED', message: 'Bad file' }, null, 'A').status, 'error');
});

test('Kaspi import error marks the card as error', async () => {
  const { service, deps } = fakes();
  deps.kaspi.importProducts = async () => { const e = new Error('Kaspi 400: bad category'); e.status = 400; throw e; };
  const { card } = await service.createFromWb({}, { url: '1' });
  await service.autoCategory({}, { id: card.id });
  await service.autoAttributes({}, { id: card.id });
  await service.save({ id: card.id, patch: { price: 1000, images: card.images.slice(0, 9) } });
  await assert.rejects(service.publish({}, { id: card.id, origin: 'x' }), /bad category/);
  const c = await service.find(card.id);
  assert.equal(c.status, 'error');
  assert.match(c.kaspiError, /bad category/);
  // Editing an errored card returns it to draft.
  assert.equal((await service.save({ id: card.id, patch: { title: 'Новое' } })).card.status, 'draft');
});

test('learned category is remembered after a manual change', async () => {
  const { service, deps } = fakes();
  const { card } = await service.createFromWb({}, { url: '1' });
  await service.autoCategory({}, { id: card.id });
  await service.save({ id: card.id, patch: { categoryCode: 'Master - Toys' } });
  const learned = await deps.store.getValue('learn', []);
  assert.equal(learned[0].category, 'Master - Toys');
  const match = ai.__test.learnedMatch(learned, { title: card.wb.title, subject: 'Книги' });
  assert.equal(match.category, 'Master - Toys');
});

test('access: only health, img and cron are public', () => {
  assert.equal(handler.isPublic({ query: { op: 'img' } }), true);
  assert.equal(handler.isPublic({ query: { op: 'cron' } }), true);
  assert.equal(handler.isPublic({ query: { op: 'publish' } }), false);
  assert.equal(handler.isPublic({ query: { op: 'categories' } }), false);
});

test('Kaspi token is never sent to the browser', async () => {
  process.env.KASPI_API_TOKEN = 'secret-token-123';
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
  await handler.handler({ query: { op: 'health' }, headers: {} }, res);
  assert.doesNotMatch(res.body, /secret-token-123/);
  delete process.env.KASPI_API_TOKEN;
});

test('steps: a step over its budget fails with a clear message instead of hanging', async () => {
  const { timed } = require('../lib/cards/steps');
  const t0 = Date.now();
  await assert.rejects(timed('Kaspi категории', () => new Promise(() => {}), { budget: 200 }), (e) => e.code === 'step_timeout' && /Kaspi категории/.test(e.message) && /не уложился/.test(e.message));
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(await timed('fast', async () => 42), 42);
});

test('auto-category: AI failure falls back to keywords with a note, Kaspi timeout is reported', async () => {
  const { service, deps } = fakes();
  deps.ai.pickCategory = async () => { throw new Error('AI Gateway отключён: нет карты'); };
  const { card } = await service.createFromWb({}, { url: '1' });
  const r = await service.autoCategory({}, { id: card.id });
  assert.equal(r.card.categoryCode, 'Master - Encyclopedias');
  assert.match(r.card.auto.notes.category, /ключевым словам/);
  assert.equal(r.card.auto.aiError, 'AI Gateway отключён: нет карты'.replace(/.*/, 'AI недоступен'));
  deps.ai.fillAttributes = async () => { throw new Error('AI Gateway отключён: нет карты'); };
  const a = await service.autoAttributes({}, { id: card.id });
  assert.equal(a.card.attributes['Books*Pages'], 160, 'direct WB transfer works without AI');
  assert.equal(a.card.attrSource['Books*Pages'], 'wb');
  assert.deepEqual(a.card.attributes['Books*Lang'], ['ru'], 'language defaults to «русский»');
  assert.equal((a.card.auto.notes || {}).attributes, undefined, 'everything came from WB — AI was not needed');
});

test('Kaspi attributes: dictionaries load with a deadline and report partial results', async () => {
  const kaspiMod = require('../lib/cards/kaspi');
  const realFetch = global.fetch;
  process.env.KASPI_API_TOKEN = 't';
  global.fetch = async (url, init) => {
    const u = String(url);
    const json = (v) => ({ ok: true, status: 200, text: async () => JSON.stringify(v) });
    if (u.includes('/classification/attributes?')) return json([{ code: 'A1', type: 'string', mandatory: true }, { code: 'A2', type: 'string' }, { code: 'N', type: 'number' }]);
    if (u.includes('a=A1')) return json([{ code: 'x', name: 'X' }]);
    if (u.includes('a=A2')) return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    throw new Error('unexpected ' + u);
  };
  try {
    const t0 = Date.now();
    const info = await kaspiMod.attributesInfo('CAT-' + Date.now(), { deadline: 1200 });
    assert.ok(Date.now() - t0 < 3000);
    assert.equal(info.partial, true);
    const byCode = Object.fromEntries(info.attributes.map((a) => [a.code, a]));
    assert.equal(byCode.A1.dictionary, true);
    assert.equal(byCode.A2.pending, true);
    assert.equal(byCode.N.dictionary, false);
  } finally {
    global.fetch = realFetch;
    delete process.env.KASPI_API_TOKEN;
  }
});

// ---------- direct WB → Kaspi transfer ----------
const mapping = require('../lib/cards/mapping');

// Real WB options of 891111406 («Сказки для детей», КЛЭВРИКА) and a Kids books attribute set
// shaped like Kaspi's answer (codes only, no Russian titles).
const WB_891111406 = {
  title: 'Сказки для детей', brand: 'КЛЭВРИКА', categoryCode: 'Master - Kids books',
  wb: {
    title: 'Сказки для детей', brand: 'КЛЭВРИКА', options: [
      { name: 'Языки', value: 'русский' }, { name: 'Жанры/тематика', value: 'Сказки для детей; Познавательная литература для детей; Детские книги для чтения' },
      { name: 'Количество страниц', value: '79 страниц' }, { name: 'Обложка', value: 'твердая' }, { name: 'Вид бумаги', value: 'офсетная; мелованная; картон' },
      { name: 'Серия', value: 'детские сказки; сказки перед сном' }, { name: 'Тип книги', value: 'новая' }, { name: 'Год выпуска', value: '2026' },
      { name: 'Возрастные ограничения', value: '3+' }, { name: 'Высота предмета', value: '27 см' }, { name: 'Глубина предмета', value: '1 см' },
      { name: 'Ширина предмета', value: '21 см' }, { name: 'Страна производства', value: 'Россия' }, { name: 'Комплектация', value: 'Книга 1 шт.' },
    ],
  },
};
const dict = (...names) => names.map((n, i) => ({ code: `v${i}`, name: n }));
const KIDS_ATTRS = [
  { code: 'Books*Author', type: 'string', mandatory: true },
  { code: 'Books*Publisher', type: 'string', mandatory: true },
  { code: 'Books*ISBN', type: 'string', mandatory: true },
  { code: 'Books*Number of pages', type: 'number', mandatory: true },
  { code: 'Kids books*Age', type: 'enum', mandatory: true, multiValued: true, values: dict('от 0 лет', 'от 3 лет', 'от 6 лет', 'от 12 лет') },
  { code: 'Books*Year', type: 'number', mandatory: true },
  { code: 'Books*Bind', type: 'enum', mandatory: true, values: dict('Твёрдый переплёт', 'Мягкий переплет', 'Пружина') },
  { code: 'Books*Language', type: 'enum', mandatory: true, values: dict('Казахский', 'Русский', 'Английский') },
  { code: 'Books*Name', type: 'string', mandatory: true },
  { code: 'Books*Size', type: 'string', mandatory: true },
  { code: 'Books*Type of paper', type: 'enum', mandatory: true, values: dict('Газетная', 'Офсетная', 'Мелованная') },
  { code: 'Kids books*Genre', type: 'enum', mandatory: true, multiValued: true, values: dict('Сказки', 'Стихи', 'Энциклопедии') },
  { code: 'Books*Large print', type: 'boolean', mandatory: false },
  { code: 'Books*Illustrations', type: 'boolean', mandatory: false },
].map((a) => ({ multiValued: false, ...a, title: a.code, values: a.values || [], dictionary: Boolean(a.values && a.values.length) }))
  .map((a) => ({ ...a, title: mapping.russianTitle(a) }));

test('Russian labels for Kaspi codes', () => {
  const t = Object.fromEntries(KIDS_ATTRS.map((a) => [a.code, a.title]));
  assert.equal(t['Books*Author'], 'Автор');
  assert.equal(t['Books*Publisher'], 'Издательство');
  assert.equal(t['Books*Number of pages'], 'Количество страниц');
  assert.equal(t['Kids books*Age'], 'Возраст');
  assert.equal(t['Books*Type of paper'], 'Тип бумаги');
  assert.equal(t['Books*Large print'], 'Крупный шрифт');
  assert.equal(mapping.russianTitle({ code: 'X*Y', title: 'Цвет корпуса' }), 'Цвет корпуса');
});

test('dictionary matching: case, ё/е, «твердая» = «Твёрдый переплёт», «3+» = «от 3 лет»', () => {
  const bind = KIDS_ATTRS.find((a) => a.code === 'Books*Bind');
  assert.equal(mapping.fit(bind, 'твердая'), 'v0');
  assert.equal(mapping.fit(bind, 'твёрдый переплёт'), 'v0');
  assert.equal(mapping.fit(bind, 'МЯГКАЯ обложка'), 'v1');
  assert.equal(mapping.fit(bind, 'кожаный'), null, 'never outside the dictionary');
  const age = KIDS_ATTRS.find((a) => a.code === 'Kids books*Age');
  assert.deepEqual(mapping.fit(age, '3+'), ['v1']);
  assert.deepEqual(mapping.fit(age, 'От 6 лет'), ['v2']);
  const pages = KIDS_ATTRS.find((a) => a.code === 'Books*Number of pages');
  assert.equal(mapping.fit(pages, '79 страниц'), 79);
});

test('WB 891111406 → Kids books: mandatory fields filled from WB without AI', () => {
  const r = mapping.fromWb(KIDS_ATTRS, WB_891111406);
  const v = r.values;
  assert.equal(v['Books*Publisher'], 'КЛЭВРИКА', 'no publisher on WB → brand');
  assert.equal(v['Books*Number of pages'], 79);
  assert.deepEqual(v['Kids books*Age'], ['v1']);
  assert.equal(v['Books*Year'], 2026);
  assert.equal(v['Books*Bind'], 'v0');
  assert.equal(v['Books*Language'], 'v1');
  assert.equal(v['Books*Name'], 'Сказки для детей');
  assert.equal(v['Books*Size'], '21x27 см');
  assert.equal(v['Books*Type of paper'], 'v1');
  assert.deepEqual(v['Kids books*Genre'], ['v0']);
  assert.equal(v['Books*Author'], undefined, 'not on WB');
  assert.equal(v['Books*ISBN'], undefined, 'not on WB');
  assert.equal(Object.values(r.sources).every((x) => x === 'wb'), true);
  const mandatory = KIDS_ATTRS.filter((a) => a.mandatory);
  const filled = mandatory.filter((a) => v[a.code] != null);
  assert.equal(filled.length, 10, `filled ${filled.length} of ${mandatory.length}`);
});

test('pipeline: WB first, AI only for empty fields, AI outage keeps WB values', async () => {
  const seen = [];
  const { service, deps } = fakes();
  deps.kaspi.attributesInfo = async () => ({ attributes: KIDS_ATTRS, partial: false, stats: {} });
  deps.wb.parse = async () => ({ source: 'WB', sourceId: '891111406', sourceUrl: 'u', title: WB_891111406.title, brand: 'КЛЭВРИКА', description: 'd', subject: 'Книги', subjectRoot: '', options: WB_891111406.wb.options, images: ['https://basket-39.wbbasket.ru/vol8911/part891111/891111406/images/big/1.webp'], photoTotal: 10 });
  deps.kaspi.categories = async () => [{ code: 'Master - Kids books', title: 'Детская литература' }];
  deps.ai.pickCategory = async () => ({ code: 'Master - Kids books', by: 'ai' });
  deps.ai.fillAttributes = async (req, { attrs }) => {
    seen.push(...attrs.map((a) => a.code));
    return { values: { 'Books*Author': 'Иванова А.', 'Books*Large print': false, 'Books*Bind': 'v2' }, by: 'ai' };
  };
  const { card } = await service.createFromWb({}, { url: '891111406' });
  await service.autoCategory({}, { id: card.id });
  const r = await service.autoAttributes({}, { id: card.id });
  const c = r.card;
  assert.ok(!seen.includes('Books*Bind'), 'AI is not asked about fields filled from WB');
  assert.ok(seen.includes('Books*Author') && !seen.includes('Books*ISBN'), 'ISBN comes from the card, not from AI');
  assert.equal(c.attributes['Books*ISBN'], c.isbn);
  assert.equal(c.attrSource['Books*ISBN'], 'isbn');
  assert.equal(c.attributes['Books*Bind'], 'v0', 'WB value is not overwritten by AI');
  assert.equal(c.attrSource['Books*Bind'], 'wb');
  assert.equal(c.attributes['Books*Author'], 'Иванова А.');
  assert.equal(c.attrSource['Books*Author'], 'ai');
  assert.equal(c.auto.fill.wb, 11);
  assert.deepEqual(c.auto.fill.missing, []);

  // AI down: WB transfer still works, error is one short line.
  const second = fakes();
  second.deps.kaspi.attributesInfo = deps.kaspi.attributesInfo;
  second.deps.wb.parse = deps.wb.parse;
  second.deps.ai.fillAttributes = async () => { throw new Error('AI недоступен'); };
  const c2 = (await second.service.createFromWb({}, { url: '891111406' })).card;
  await second.service.autoCategory({}, { id: c2.id });
  const r2 = (await second.service.autoAttributes({}, { id: c2.id })).card;
  assert.equal(r2.auto.fill.wb, 11);
  assert.equal(r2.auto.aiError, 'AI недоступен');
  assert.equal((r2.auto.notes || {}).attributes, undefined, 'the AI error is shown once, not per step');
  assert.equal(r2.attributes['Books*Author'], 'Автор не найден');
  assert.deepEqual(r2.auto.fill.missing, []);
});

// ---------- Blob storage ----------
test('blob store: versions are immutable, latest wins, sheet copy runs in background, migration from sheet', async () => {
  const blobs = new Map();
  let seq = 0;
  const fakeBlob = {
    async put(pathname, body) { const url = `https://blob.test/${pathname}?v=${seq++}`; blobs.set(pathname, { pathname, url, body }); return { url, pathname }; },
    async list({ prefix }) { return { blobs: [...blobs.values()].filter((b) => b.pathname.startsWith(prefix)).map(({ pathname, url }) => ({ pathname, url })), hasMore: false }; },
    async del(urls) { for (const [k, b] of blobs) if (urls.includes(b.url)) blobs.delete(k); },
  };
  const blobPath = require.resolve('@vercel/blob');
  const storePath = require.resolve('../lib/cards/store');
  const savedBlob = require.cache[blobPath];
  const savedStore = require.cache[storePath];
  const sheetWrites = [];
  const sheetReads = [];
  require.cache[blobPath] = { id: blobPath, filename: blobPath, loaded: true, exports: fakeBlob };
  require.cache[storePath] = { id: storePath, filename: storePath, loaded: true, exports: {
    durable: () => true,
    async get(key) { sheetReads.push(key); if (key === 'slow') return new Promise((r) => { setTimeout(() => r(null), 300); }); if (key === 'broken') throw new Error('timeout'); return key === 'learn' ? { savedAt: 1, value: [{ category: 'X' }] } : null; },
    async set(key, value) { sheetWrites.push(key); return { persisted: true }; },
    status: () => ({}),
  } };
  delete require.cache[require.resolve('../lib/cards/blob-store')];
  const realFetch = global.fetch;
  global.fetch = async (url) => { const b = [...blobs.values()].find((x) => x.url === url); return { ok: Boolean(b), status: b ? 200 : 404, arrayBuffer: async () => Buffer.from(b.body) }; };
  process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_test_secret';
  try {
    const store = require('../lib/cards/blob-store');
    assert.equal(await store.getValue('cards', []).then((v) => v.length), 0);
    await store.set('cards', [{ id: 'a' }]);
    await new Promise((r) => setTimeout(r, 5));
    await store.set('cards', [{ id: 'a' }, { id: 'b' }]);
    assert.deepEqual((await store.getValue('cards', [], { fresh: true })).map((c) => c.id), ['a', 'b']);
    assert.ok([...blobs.keys()].every((k) => k.startsWith(store.__test.prefix('cards').replace(/cards\/$/, '')) || k.includes('/learn/')));
    assert.doesNotMatch(store.__test.prefix('cards'), /secret/, 'path does not leak the token');
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(sheetWrites.filter((k) => k === 'cards').length >= 2, 'history copy in GB_Cards');
    assert.deepEqual(await store.getValue('learn', []), [{ category: 'X' }], 'migrated from the Google Sheet');
    assert.ok([...blobs.keys()].some((k) => k.includes('/learn/')));
    // «Kaspi → WB» keys never lived in the sheet: an empty key is not looked up there
    assert.deepEqual(await store.getValue('kwb-queue', [], { fresh: true }), []);
    assert.ok(!sheetReads.includes('kwb-queue'), 'no Google Sheet read for kwb-* keys');
    await store.set('kwb-queue', [{ id: 'j1' }]);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(await store.getValue('kwb-queue', [], { fresh: true }), [{ id: 'j1' }]);
    assert.ok(!sheetWrites.includes('kwb-queue'), 'no Google Sheet history copy for kwb-* keys (shared Sheets quota)');
    // a key that the sheet does not have either is looked up there once, not on every request
    const reads = (k) => sheetReads.filter((x) => x === k).length;
    assert.deepEqual(await store.getValue('settings', { d: 1 }), { d: 1 });
    assert.deepEqual(await store.getValue('settings', { d: 1 }, { fresh: true }), { d: 1 });
    assert.deepEqual(await store.getValue('settings', { d: 1 }, { fresh: true }), { d: 1 });
    assert.equal(reads('settings'), 1);
    await store.set('settings', { d: 2 });
    assert.deepEqual(await store.getValue('settings', {}, { fresh: true }), { d: 2 }, 'a real value wins over the marker');
    // slow sheet: a read with a deadline does not wait, the second one does not wait at all
    const t = Date.now();
    assert.equal(await store.getValue('slow', 'x', { deadline: 40 }), 'x');
    assert.equal(await store.getValue('slow', 'x', { deadline: 40 }), 'x');
    assert.ok(Date.now() - t < 200, 'deadline respected');
    assert.equal(reads('slow'), 1);
    // a failed sheet read is not remembered as «no such key»
    assert.equal(await store.getValue('broken', 'x'), 'x');
    assert.ok(![...blobs.keys()].some((k) => k.includes('/broken/')));
    await new Promise((r) => setTimeout(r, 350));
  } finally {
    global.fetch = realFetch;
    delete process.env.BLOB_READ_WRITE_TOKEN;
    if (savedBlob) require.cache[blobPath] = savedBlob; else delete require.cache[blobPath];
    if (savedStore) require.cache[storePath] = savedStore; else delete require.cache[storePath];
    delete require.cache[require.resolve('../lib/cards/blob-store')];
  }
});

// ---------- category pool ----------
test('WB «Книги» → only Kaspi book categories; colouring only with «раскраска» in the title', () => {
  const cats = [{ code: 'Master - Coloring books', title: 'Раскраски' }, { code: 'Master - Kids books', title: 'Детская литература' }, { code: 'Master - Books', title: 'Книги' }, { code: 'Master - Paints', title: 'Краски' }, { code: 'Master - Toys', title: 'Игрушки' }];
  const wbOf = (title) => ({ title, subject: 'Книги', subjectRoot: 'Книжная продукция и диски', options: [{ name: 'Возрастные ограничения', value: '3+' }] });
  const codes = (t) => ai.__test.rankCategories(cats, wbOf(t)).map((c) => c.code);
  for (const t of ['Учимся читать для малышей читаем слова сами по слогам', 'Пальчиковые новогодние краски для малышей', 'Сказки для детей']) {
    const r = codes(t);
    assert.equal(r[0], 'Master - Kids books', t);
    assert.ok(!r.includes('Master - Coloring books') && !r.includes('Master - Paints') && !r.includes('Master - Toys'), t);
  }
  assert.equal(codes('Раскраска для девочек')[0], 'Master - Coloring books');
  // not a book → all categories stay available
  assert.ok(ai.__test.candidatePool(cats, { title: 'Краски', subject: 'Краски', subjectRoot: 'Творчество' }).length === cats.length);
});

// ---------- copyright block & sheet ----------
const cr = require('../lib/cards/copyright');

test('copyright block: appended once after an empty line, idempotent, replaced when the text changes', () => {
  const d1 = cr.applyBlock('Описание книги.', {});
  assert.ok(d1.startsWith('Описание книги.\n\nТауар карточкасындағы'));
  assert.ok(d1.endsWith('без разрешения правообладателя запрещено.'));
  assert.equal(cr.applyBlock(d1, {}), d1, 'no duplicate on repeated apply');
  assert.equal(cr.applyBlock(d1.replace(/\n/g, ' \n  '), {}), d1, 'tolerates changed whitespace');
  const custom = { copyrightText: 'Новый текст об авторском праве для всех карточек магазина GRANTS BOOK.', previousTexts: [cr.DEFAULT_TEXT] };
  const d2 = cr.applyBlock(d1, custom);
  assert.equal(d2, 'Описание книги.\n\nНовый текст об авторском праве для всех карточек магазина GRANTS BOOK.');
  assert.equal(cr.applyBlock('', {}), cr.DEFAULT_TEXT);
});

test('copyright sheet: all product photos kept on the draft, the sheet never counts as a product photo', () => {
  const photos = Array.from({ length: 12 }, (_, i) => `https://basket-01.wbbasket.ru/vol1/part1/1/images/big/${i + 1}.webp`);
  assert.equal(cr.productPhotos(photos, {}).length, 12, 'every WB photo stays; extra ones are deleted by hand');
  assert.deepEqual(cr.productPhotos(['a', 'https://site/cards-copyright.jpg', 'b'], {}), ['a', 'b']);
  assert.deepEqual(cr.productPhotos(['a', 'https://blob/sheet.jpg'], { copyrightImage: 'https://blob/sheet.jpg' }), ['a']);
  assert.equal(cr.sheetUrl({}, 'https://site'), 'https://site/cards-copyright.jpg?v=2');
  assert.equal(cr.sheetUrl({ copyrightImage: 'https://blob/x.jpg' }, 'https://site'), 'https://blob/x.jpg');
});

test('settings: text change applies to descriptions, AI rewrite does not duplicate the block', async () => {
  const { service, deps } = fakes();
  deps.ai.rewriteDescription = async (req, { description }) => {
    assert.doesNotMatch(description, /авторским правом/, 'AI gets the description without the block');
    return 'Переписанное описание.';
  };
  const { card } = await service.createFromWb({}, { url: '1' });
  const r1 = await service.aiDescription({}, { id: card.id });
  assert.equal((r1.description.match(/авторским правом/g) || []).length, 1);
  const r2 = await service.aiDescription({}, { id: card.id, description: r1.description });
  assert.equal(r2.description, r1.description);
  await service.saveSettings({ copyrightText: 'Свой текст: фото защищены авторским правом GRANTS BOOK и не подлежат копированию.', origin: 'https://site' });
  const saved = await service.save({ id: card.id, patch: { description: r1.description } });
  assert.match(saved.card.description, /Свой текст/);
  assert.doesNotMatch(saved.card.description, /Тауар карточкасындағы/, 'old block replaced, not duplicated');
  const v = await service.view(card.id, 'https://site');
  assert.equal(v.settings.copyrightImage, 'https://site/cards-copyright.jpg?v=2');
  assert.equal(v.settings.copyrightText.startsWith('Свой текст'), true);
});

// ---------- Russian names ----------
test('Russian labels: Kaspi title → dictionary → AI (cached), codes unchanged', async () => {
  const { service, deps } = fakes();
  let calls = 0;
  deps.ai.translateLabels = async (req, texts) => { calls += 1; return Object.fromEntries(texts.map((t) => [t, t === 'Kids books*Sparkle effect' ? 'Эффект блёсток' : t === 'Matte' ? 'Матовая' : t])); };
  const attrs = [
    { code: 'Kids books*Large font', kaspiTitle: 'Kids books*Large font', title: 'x', type: 'boolean', values: [] },
    { code: 'Kids books*Cover color', kaspiTitle: 'Цвет обложки (Kaspi)', title: 'x', type: 'string', values: [] },
    { code: 'Kids books*Sparkle effect', kaspiTitle: 'Kids books*Sparkle effect', title: 'Sparkle effect', type: 'enum', dictionary: true, values: [{ code: 'm', name: 'Matte' }, { code: 'g', name: 'Глянцевая' }] },
  ];
  deps.kaspi.attributesInfo = async () => ({ attributes: attrs, partial: false, stats: {} });
  const r = await service.attributesRu({}, 'Master - Kids books');
  const t = Object.fromEntries(r.attributes.map((a) => [a.code, a]));
  assert.equal(t['Kids books*Large font'].title, 'Крупный шрифт');
  assert.equal(t['Kids books*Cover color'].title, 'Цвет обложки (Kaspi)');
  assert.equal(t['Kids books*Sparkle effect'].title, 'Эффект блёсток');
  assert.equal(t['Kids books*Sparkle effect'].values[0].name, 'Матовая');
  assert.equal(t['Kids books*Sparkle effect'].values[0].code, 'm', 'the code sent to Kaspi is unchanged');
  assert.equal(attrs[2].values[0].name, 'Matte', 'cached Kaspi data is not mutated');
  await service.attributesRu({}, 'Master - Kids books');
  assert.equal(calls, 1, 'translation is cached');
});

// ---------- category change ----------
test('category change: values carried by meaning, WB fills the rest, choice remembered', async () => {
  const { service, deps } = fakes();
  const dictA = [{ code: 'hard-a', name: 'Твердый переплет' }];
  const dictB = [{ code: 'hard-b', name: 'Твёрдая обложка' }, { code: 'soft-b', name: 'Мягкая обложка' }];
  const A = [
    { code: 'Books*Author', title: 'Автор', type: 'string', values: [] },
    { code: 'Books*Bind', title: 'Переплет', type: 'enum', dictionary: true, values: dictA },
  ];
  const B = [
    { code: 'Encyclopedias*Author', title: 'Автор', type: 'string', mandatory: true, values: [] },
    { code: 'Encyclopedias*Cover', title: 'Обложка', type: 'enum', dictionary: true, values: dictB },
    { code: 'Encyclopedias*Number of pages', title: 'Количество страниц', type: 'number', values: [] },
  ];
  deps.kaspi.attributesInfo = async (code) => ({ attributes: code === 'Master - Toys' ? B : A, partial: false, stats: {} });
  deps.kaspi.categories = async () => [{ code: 'Master - Encyclopedias', title: 'Энциклопедии' }, { code: 'Master - Toys', title: 'Энциклопедии и справочники' }];
  deps.ai.fillAttributes = async () => ({ values: {}, by: 'ai' });
  const { card } = await service.createFromWb({}, { url: '1' });
  await service.autoCategory({}, { id: card.id });
  const r = await service.changeCategory({}, { id: card.id, categoryCode: 'Master - Toys', oldCategoryCode: 'Master - Encyclopedias', attributes: { 'Books*Author': 'Иванова А.', 'Books*Bind': 'hard-a' }, attrSource: { 'Books*Author': 'manual', 'Books*Bind': 'wb' } });
  assert.equal(r.attributes['Encyclopedias*Author'], 'Иванова А.', 'same Russian name → carried');
  assert.equal(r.attrSource['Encyclopedias*Author'], 'manual');
  assert.equal(r.attributes['Encyclopedias*Number of pages'], 160, 'WB transfer for the new category');
  assert.equal(r.categoryTitle, 'Энциклопедии и справочники');
  const learned = await deps.store.getValue('learn', []);
  assert.equal(learned[0].category, 'Master - Toys');
});

// ---------- Gemini ----------
test('Gemini: no key → «AI недоступен», 404 model → next model, 429 → limit message', async () => {
  delete require.cache[require.resolve('../lib/cards/ai')];
  const realFetch = global.fetch;
  const seen = [];
  try {
    delete process.env.GEMINI_API_KEY;
    let aiMod = require('../lib/cards/ai');
    globalThis.__GB_CARDS_AI_DOWN = { until: 0, reason: '', model: '' };
    await assert.rejects(aiMod.rewriteTitle({}, { title: 'x' }), /^Error: AI недоступен: нет ключа GEMINI_API_KEY$/);
    process.env.GEMINI_API_KEY = 'k';
    delete require.cache[require.resolve('../lib/cards/ai')];
    globalThis.__GB_CARDS_AI_DOWN = { until: 0, reason: '', model: '' };
    aiMod = require('../lib/cards/ai');
    global.fetch = async (url, init) => {
      seen.push(String(url));
      assert.equal(init.headers['x-goog-api-key'], 'k');
      if (/gemini-3\.5-flash-lite/.test(url)) return { ok: false, status: 404, json: async () => ({ error: { message: 'not found' } }) };
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Книга для детей Сказки КЛЭВРИКА' }] } }] }) };
    };
    assert.equal(await aiMod.rewriteTitle({}, { title: 'x', brand: 'b' }), 'Книга для детей Сказки КЛЭВРИКА');
    assert.ok(seen.some((u) => /gemini-3\.1-flash-lite:generateContent/.test(u)));
    assert.ok(!seen.some((u) => /ai-gateway/.test(u)), 'AI Gateway is not called');
    global.fetch = async () => ({ ok: false, status: 429, json: async () => ({ error: { message: 'Resource has been exhausted (e.g. check quota).' } }) });
    globalThis.__GB_CARDS_AI_DOWN.model = '';
    await assert.rejects(aiMod.rewriteDescription({}, { title: 't', description: 'd' }), /AI недоступен: исчерпан лимит Gemini/);
  } finally {
    global.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
    globalThis.__GB_CARDS_AI_DOWN = { until: 0, reason: '', model: '' };
    delete require.cache[require.resolve('../lib/cards/ai')];
  }
});

// ---------- photos: limit, uploads, AI design ----------
const design = require('../lib/cards/design');
const sharpLib = require('sharp');

test('upload limit is counted from the photos on screen, not from the saved card', async () => {
  const { service } = fakes();
  const { card } = await service.createFromWb({}, { url: '1' });
  assert.equal(card.images.length, 10, 'all WB photos are on the draft');
  const data = (await sharpLib({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).jpeg().toBuffer()).toString('base64');
  // the user deleted 3 photos on screen (not saved yet) → 6 shown → upload allowed
  const r = await service.upload({ id: card.id, data, count: 6 });
  assert.match(r.url, /blob\.vercel-storage\.com/);
  await assert.rejects(service.upload({ id: card.id, data, count: 9 }), /10 из 10/);
});

test('picture links are downloaded only from public addresses', async () => {
  for (const bad of ['http://127.0.0.1/a.png', 'http://localhost/a.png', 'http://10.1.2.3/a.png', 'http://192.168.0.5/a.png', 'http://169.254.169.254/latest', 'ftp://x/a.png', 'not a url']) {
    await assert.rejects(design.__test.assertPublicUrl(bad), /Недопустимый адрес|Поддерживаются только|не ссылка/, bad);
  }
  assert.equal(design.__test.privateIp('8.8.8.8'), false);
  assert.equal(design.__test.privateIp('::1'), true);
});

test('Cloudflare request: multipart fields, input < 512 px, token only in the header, quota → clear message', async () => {
  const realLog = console.log; const realWarn = console.warn; const logs = [];
  console.log = (...a) => logs.push(a.join(' ')); console.warn = (...a) => logs.push(a.join(' '));
  process.env.CLOUDFLARE_ACCOUNT_ID = 'acc123';
  process.env.CLOUDFLARE_API_TOKEN = 'cf-secret-token';
  delete process.env.CLOUDFLARE_IMAGE_MODEL;
  try {
    const src = await sharpLib({ create: { width: 1600, height: 1200, channels: 3, background: '#3a7' } }).jpeg().toBuffer();
    const out = await sharpLib({ create: { width: 1024, height: 1024, channels: 3, background: '#fff' } }).png().toBuffer();
    let seen = null;
    const fetchImpl = async (url, init) => {
      seen = { url, init };
      return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, result: { image: out.toString('base64') } }) };
    };
    const img = await design.generateImage({ prompt: 'p', image: src, fetchImpl });
    assert.equal(seen.url, 'https://api.cloudflare.com/client/v4/accounts/acc123/ai/run/@cf/black-forest-labs/flux-2-klein-4b');
    assert.equal(seen.init.headers.Authorization, 'Bearer cf-secret-token');
    const form = seen.init.body;
    assert.equal(form.get('prompt'), 'p');
    assert.equal(form.get('width'), '1024');
    assert.equal(form.get('height'), '1024');
    const sent = Buffer.from(await form.get('input_image_0').arrayBuffer());
    const meta = await sharpLib(sent).metadata();
    assert.ok(meta.width < 512 && meta.height < 512, `${meta.width}x${meta.height}`);
    assert.equal((await sharpLib(img).metadata()).width, 1024);
    const quota = async () => ({ ok: false, status: 429, text: async () => JSON.stringify({ success: false, errors: [{ message: 'You have used up your daily free allocation of 10,000 neurons' }] }) });
    await assert.rejects(design.generateImage({ prompt: 'p', image: src, fetchImpl: quota }), (e) => e.code === 'ai_quota' && e.message === 'Дневной бесплатный лимит ИИ исчерпан, обновится в 05:00');
    const neurons = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ success: false, errors: [{ message: 'Exceeded daily neurons quota' }] }) });
    await assert.rejects(design.generateImage({ prompt: 'p', image: src, fetchImpl: neurons }), (e) => e.code === 'ai_quota');
    const other = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ success: false, errors: [{ message: 'Invalid input' }] }) });
    await assert.rejects(design.generateImage({ prompt: 'p', image: src, fetchImpl: other }), /Cloudflare Workers AI 400: Invalid input/);
    assert.ok(!logs.join('\n').includes('cf-secret-token'), 'token never logged');
  } finally {
    console.log = realLog; console.warn = realWarn;
    delete process.env.CLOUDFLARE_ACCOUNT_ID; delete process.env.CLOUDFLARE_API_TOKEN;
  }
});

test('Kazakh/Russian captions are drawn by code (all Kazakh letters render), layout keeps the product area free', async () => {
  const bg = await sharpLib({ create: { width: 1024, height: 1024, channels: 3, background: '#fff' } }).jpeg().toBuffer();
  const texts = { kz_title: 'ӘҒҚҢӨҰҮҺІ әғқңөұүһі', kz_points: ['Қатты беттер'], ru_title: 'Лесные жители', ru_points: ['Плотные страницы'] };
  const out = await design.compose(bg, texts, { theme: 'light', text_color: '#111111', accent_color: '#2e7d32', font: 'sans' });
  const meta = await sharpLib(out).metadata();
  assert.equal(meta.width, 1024);
  // centre of the image (the product area) stays untouched by captions
  const { data, info } = await sharpLib(out).extract({ left: 312, top: 312, width: 400, height: 400 }).raw().toBuffer({ resolveWithObject: true });
  let dark = 0;
  for (let i = 0; i < data.length; i += info.channels) if (data[i] < 200) dark += 1;
  assert.equal(dark, 0, 'no captions in the middle');
  // the top band does contain drawn text
  const top = await sharpLib(out).extract({ left: 100, top: 40, width: 824, height: 120 }).raw().toBuffer();
  let ink = 0;
  for (let i = 0; i < top.length; i += 3) if (top[i] < 120) ink += 1;
  assert.ok(ink > 500, 'title drawn');
});

test('design flow: «Дизайн по шаблону» = book photo without captions, the AI only picks the background', async () => {
  const { deps } = fakes();
  const calls = { plan: 0, gen: 0 };
  const sq = await sharpLib({ create: { width: 1024, height: 1024, channels: 3, background: '#cde' } }).png().toBuffer();
  deps.images.putJpeg = async (name) => `https://x.public.blob.vercel-storage.com/${name}`;
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, arrayBuffer: async () => sq });
  deps.wb.isWbImage = () => true;
  deps.wb.image = async () => sq;
  deps.design = {
    ...design,
    planBackground: async (ai, req, { template }) => {
      calls.plan += 1;
      assert.match(template, /^Создай премиальную продающую фотографию книги/);
      return { background: 'dark green velvet with antique brass details' };
    },
    planDesign: async () => { throw new Error('captions plan must not be called'); },
    generateImage: async ({ prompt }) => {
      calls.gen += 1;
      if (calls.gen === 1) {
        assert.match(prompt, /dark green velvet/);
        assert.match(prompt, /75-85% of the image height/);
        assert.match(prompt, /Do not redraw the cover/);
        assert.match(prompt, /must never blend/);
      }
      return sq;
    },
  };
  const svc = require('../lib/cards/service').createService(deps);
  try {
    const { card } = await svc.createFromWb({}, { url: '1' });
    const before = [...card.images];
    const r = await svc.designPhoto({}, { id: card.id, imageUrl: card.images[1], index: 2, total: 9, action: 'template' });
    assert.equal(calls.plan, 1); assert.equal(calls.gen, 1);
    assert.equal(r.design.texts, null, 'no captions');
    assert.equal(r.design.finalUrl, r.design.bgUrl, 'the AI photo is the result');
    assert.deepEqual((await svc.find(card.id)).images, before, 'the original photos do not change until «Принять»');
    await assert.rejects(svc.designText({ id: card.id, designId: r.design.id, texts: { kz_title: 'x' } }), /нет надписей/);
    const w = await svc.designPhoto({}, { id: card.id, imageUrl: card.images[0], action: 'white' });
    assert.equal(w.design.texts, null);
    await assert.rejects(svc.designPhoto({}, { id: card.id, imageUrl: card.images[0], action: 'custom', prompt: '' }), /Напишите свой запрос/);
    await assert.rejects(svc.designPhoto({}, { id: card.id, imageUrl: 'https://site/cards-copyright.jpg?v=2', action: 'white' }), /Авторское право/);
  } finally {
    global.fetch = realFetch;
  }
});

test('book prompt: user rules in English + background idea; old captions template is replaced', () => {
  const p = design.bookPrompt({ background: 'warm oak library shelves' });
  assert.match(p, /premium, selling product photo of this book for the Kaspi marketplace/);
  assert.match(p, /Background idea for this book: warm oak library shelves$/);
  assert.doesNotMatch(design.bookPrompt({}), /Background idea/);
});

test('settings: design template saved, reset to the standard text', async () => {
  const { service } = fakes();
  let s = (await service.settings({ origin: 'https://site' })).settings;
  assert.match(s.designTemplate, /^Создай премиальную продающую фотографию книги/);
  assert.equal(s.designTemplate, s.defaultTemplate);
  await service.saveSettings({ designTemplate: 'Ты — профессиональный дизайнер карточек товаров для маркетплейсов. Старый', origin: 'https://site' });
  s = (await service.settings({ origin: 'https://site' })).settings;
  assert.equal(s.designTemplate, s.defaultTemplate, 'the old captions template is replaced by the new one');
  s = (await service.saveSettings({ designTemplate: 'Мой шаблон', origin: 'https://site' })).settings;
  assert.equal(s.designTemplate, 'Мой шаблон');
  s = (await service.saveSettings({ resetTemplate: true, origin: 'https://site' })).settings;
  assert.equal(s.designTemplate, s.defaultTemplate);
});

test('design plan normalisation: Kazakh/Russian texts trimmed, max 3 points, style kept for the card', () => {
  const p = design.__test.normalizePlan({ image_prompt: 'x', kz_title: '  Орман  ', kz_points: ['a', 'b', 'c', 'd'], ru_title: 'Лес', ru_points: [], style: { theme: 'dark', text_color: 'red', accent_color: '#123456', font: 'serif' } });
  assert.equal(p.texts.kz_title, 'Орман');
  assert.equal(p.texts.kz_points.length, 3);
  assert.equal(p.style.text_color, '#ffffff', 'invalid colour → readable default');
  assert.equal(p.style.font, 'serif');
});

// ---------- WB articles, ISBN ----------
test('WB articles: WB00001 for goods, WBBOOK00001 for books, one shared counter, never repeats', () => {
  const next = price.__testNextWbSku;
  assert.equal(next({ book: true, extra: [] }), 'WBBOOK00001');
  assert.equal(next({ book: false, extra: [] }), 'WB00001');
  assert.equal(next({ book: false, extra: ['WBBOOK00001', 'KITAPENT00107'] }), 'WB00002');
  assert.equal(next({ book: true, extra: ['WB00007'], sheet: ['WBBOOK00003', 'KITAPENT00001'] }), 'WBBOOK00008', '«Прайс KASPI» and site cards are both checked');
  assert.equal(next({ book: true, extra: ['wbbook00009'] }), 'WBBOOK00010', 'case-insensitive');
  assert.equal(next({ book: true, extra: [], sheet: ['WB234534575', 'WBBOOK234534576'] }), 'WBBOOK00001', 'nmId-style WB articles are not counted');
});

test('ISBN: check digit by the 1/3 rule, normalisation, extraction from WB options', () => {
  // 978-601-1234-56-? : 9+21+8+18+0+3+1+6+3+12+5+18 = 104 → 10 − 4 = 6
  assert.equal(isbnLib.check13('978601123456'), 6);
  assert.equal(isbnLib.check13('978601123458'), 0, 'result 10 becomes 0');
  assert.equal(isbnLib.normalize('978-5-17-118366-0'), '9785171183660');
  assert.equal(isbnLib.normalize('978-5-17-118366-1'), '', 'wrong check digit');
  assert.equal(isbnLib.normalize('5-17-118366-X'), '9785171183660', 'ISBN-10 → ISBN-13');
  assert.equal(isbnLib.fromOptions([{ name: 'Автор', value: 'X' }, { name: 'ISBN', value: '978-5-17-000000-1, 978-5-17-118366-0' }]), '9785171183660');
  assert.equal(isbnLib.format('9786011234566'), '978-601-1234-56-6');
  const g = isbnLib.generate(new Set());
  assert.ok(g.startsWith('978601') && g.length === 13 && isbnLib.valid13(g), g);
  let calls = 0;
  const seq = [0.123456, 0.123456, 0.654321];
  const taken = new Set([isbnLib.generate(new Set(), () => 0.123456)]);
  const g2 = isbnLib.generate(taken, () => { calls += 1; return seq[calls - 1]; });
  assert.ok(!taken.has(g2), 'generated ISBN never repeats a taken one');
  assert.equal(isbnLib.isBookWb({ subject: 'Книги', options: [] }), true);
  assert.equal(isbnLib.isBookWb({ subject: 'Игрушки', options: [] }), false);
});

test('ISBN search: 2 s limit, title must match, never throws', async () => {
  const ok = async () => ({ ok: true, json: async () => ({ items: [
    { volumeInfo: { title: 'Совсем другая книга', industryIdentifiers: [{ type: 'ISBN_13', identifier: '9785171183660' }] } },
    { volumeInfo: { title: 'Энциклопедия для мальчиков', industryIdentifiers: [{ type: 'ISBN_10', identifier: '517118366X' }] } },
  ] }) });
  assert.equal(await isbnLib.lookup({ title: 'Энциклопедия для мальчиков. Книга для мальчиков 8 лет' }, { fetchImpl: ok }), '9785171183660');
  const slow = (url, { signal }) => new Promise((_, reject) => { const t = setTimeout(() => reject(new Error('late')), 5000); signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }); });
  const t0 = Date.now();
  assert.equal(await isbnLib.lookup({ title: 'Книга' }, { fetchImpl: slow, timeout: 150 }), '');
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(await isbnLib.lookup({ title: 'Книга' }, { fetchImpl: async () => { throw new Error('net'); } }), '');
});

test('ISBN on a new card: WB first, then search, then generated; non-books get none', async () => {
  const fromWb = fakes();
  const base = await fromWb.deps.wb.parse();
  fromWb.deps.wb.parse = async () => ({ ...base, options: [...base.options, { name: 'ISBN', value: '978-5-17-118366-0' }] });
  const a = (await fromWb.service.createFromWb({}, { url: '1' })).card;
  assert.equal(a.isbn, '9785171183660');
  assert.equal(a.isbnSource, 'wb');

  const searched = fakes();
  searched.deps.isbn.lookup = async () => '9786010000001';
  const b = (await searched.service.createFromWb({}, { url: '1' })).card;
  assert.equal(b.isbnSource, 'search');

  const toy = fakes();
  toy.deps.wb.parse = async () => ({ ...base, subject: 'Конструкторы', subjectRoot: 'Игрушки', options: [] });
  const c = (await toy.service.createFromWb({}, { url: '1' })).card;
  assert.equal(c.sku, 'WB00001');
  assert.equal(c.isbn, '');
  assert.equal(c.price, 6000);

  // a wrong ISBN typed by hand is reported before publishing
  await fromWb.service.save({ id: a.id, patch: { isbn: '9785171183661' } });
  const v = await fromWb.service.validate({}, { id: a.id, origin: 'https://site' });
  assert.ok(v.errors.some((e) => e.field === 'isbn'));
  assert.equal((await fromWb.service.find(a.id)).isbnSource, 'manual');
});

// ---------- bulk AI descriptions, navigation ----------
test('ids: every card of the filter in list order; aiDescriptionSave rewrites and saves', async () => {
  const { service, deps } = fakes();
  const a = (await service.createFromWb({}, { url: '1' })).card;
  const b = (await service.duplicate({ id: a.id })).card;
  const all = await service.ids({});
  assert.equal(all.total, 2);
  assert.deepEqual(all.items.map((x) => x.id).sort(), [a.id, b.id].sort());
  assert.ok(all.items.every((x) => 'sku' in x && 'title' in x && 'status' in x));
  assert.equal((await service.ids({ q: b.sku })).total, 1);
  assert.equal((await service.ids({ status: 'published' })).total, 0);

  let sent = null;
  deps.ai.rewriteDescription = async (req, input) => { sent = input; return 'Новое описание от ИИ.'; };
  const r = await service.aiDescriptionSave({}, { id: a.id });
  assert.equal(r.card.id, a.id);
  const saved = await service.find(a.id);
  assert.ok(saved.description.startsWith('Новое описание от ИИ.'), saved.description);
  assert.ok(String(sent.description).length > 0, 'the WB description is the source');

  deps.ai.rewriteDescription = async () => '';
  await assert.rejects(service.aiDescriptionSave({}, { id: b.id }), /пустое описание/);
});

test('articles: a draft left without an article (or with WBBOOK234534576) is repaired on open and in bulk', async () => {
  const { service } = fakes();
  const a = (await service.createFromWb({}, { url: '1' })).card;
  const b = (await service.duplicate({ id: a.id })).card;
  await service.save({ id: a.id, patch: { sku: '' } });
  await service.save({ id: b.id, patch: { sku: 'WBBOOK234534576' } });
  const opened = await service.view(a.id, 'https://site');
  assert.match(opened.card.sku, /^WBBOOK\d{5}$/);
  const r = await service.repairSkus();
  assert.equal(r.fixed.length, 1);
  const bb = await service.find(b.id);
  assert.match(bb.sku, /^WBBOOK\d{5}$/);
  assert.notEqual(bb.sku, opened.card.sku);
  assert.equal((await service.repairSkus()).fixed.length, 0, 'nothing to do the second time');
});

// ---------- Agnes AI images ----------
test('Agnes AI: image edit request shape, url result, Cloudflare fallback on a quick error', async () => {
  const design = require('../lib/cards/design');
  const sharp = require('sharp');
  const src = await sharp({ create: { width: 600, height: 800, channels: 3, background: '#c33' } }).jpeg().toBuffer();
  const out = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#3c3' } }).png().toBuffer();
  const env = { ...process.env };
  try {
    process.env.AGNES_API_KEY = 'sk-test';
    delete process.env.AGNES_IMAGE_MODEL;
    let sent = null;
    const fetchOk = async (url, opts) => {
      if (url.endsWith('/images/generations')) {
        sent = { url, headers: opts.headers, body: JSON.parse(opts.body) };
        return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ url: 'https://cdn.agnes.test/r.png' }] }) };
      }
      return { ok: true, arrayBuffer: async () => out };
    };
    const buf = await design.generateImage({ prompt: 'p', image: src, fetchImpl: fetchOk });
    assert.equal(buf.length, out.length);
    assert.equal(sent.url, 'https://apihub.agnes-ai.com/v1/images/generations');
    assert.equal(sent.headers.Authorization, 'Bearer sk-test');
    assert.equal(sent.body.model, 'agnes-image-2.5-flash');
    assert.equal(sent.body.size, '1K');
    assert.equal(sent.body.ratio, '1:1');
    assert.ok(sent.body.extra_body.image[0].startsWith('data:image/jpeg;base64,'));
    assert.equal(sent.body.extra_body.response_format, 'url');
    assert.equal(sent.body.image, undefined, 'image stays inside extra_body');

    // Agnes error → shown as is, Cloudflare is NOT used even when configured
    process.env.CLOUDFLARE_ACCOUNT_ID = 'acc'; process.env.CLOUDFLARE_API_TOKEN = 'tok';
    let cfCalled = false;
    const fetchFallback = async (url) => {
      if (url.includes('agnes')) return { ok: false, status: 402, text: async () => '{"error":{"message":"quota"}}' };
      cfCalled = true;
      return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, result: { image: out.toString('base64') } }) };
    };
    await assert.rejects(design.generateImage({ prompt: 'p', image: src, fetchImpl: fetchFallback }), /баланс или квота/);
    assert.equal(cfCalled, false, 'no Cloudflare fallback');
    assert.equal(design.imageAiName(), 'Agnes AI (текст: agnes-3.0-flash, картинка: agnes-image-2.5-flash)');

    // the design plan goes to Agnes chat, not Gemini
    let chatSent = null;
    const geminiAi = { chat: async () => { throw new Error('Gemini must not be called'); }, extractJson: require('../lib/cards/ai').extractJson };
    const plan = await design.planDesign(geminiAi, {}, {
      template: 'T', card: { title: 'Книга', brand: 'B', description: 'D', wb: { options: [] } }, index: 1, total: 1, style: null,
      fetchImpl: async (url, opts) => { chatSent = { url, body: JSON.parse(opts.body) }; return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '```json\n{"image_prompt":"a cozy library","kz_title":"Кітап","kz_points":["Қатты мұқаба"],"ru_title":"Книга","ru_points":["Твёрдая обложка"],"style":{"theme":"light","text_color":"#111111","accent_color":"#2e7d32","font":"sans"}}\n```' } }] }) }; },
    });
    assert.equal(chatSent.url, 'https://apihub.agnes-ai.com/v1/chat/completions');
    assert.equal(chatSent.body.model, 'agnes-3.0-flash');
    assert.equal(chatSent.body.messages[0].role, 'system');
    assert.equal(plan.image_prompt, 'a cozy library');
    assert.equal(plan.texts.kz_title, 'Кітап');
  } finally {
    for (const k of ['AGNES_API_KEY', 'AGNES_IMAGE_MODEL', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN']) { if (k in env) process.env[k] = env[k]; else delete process.env[k]; }
  }
});

// ---------- Kaspi limits: description words, attribute types and length ----------
test('description: at most 250 words with the copyright block, cut at a sentence', () => {
  const sentence = 'Это очень интересная книга для детей и взрослых читателей. ';
  const long = sentence.repeat(60); // 540 words
  const out = cr.applyBlock(long, {});
  assert.ok(cr.countWords(out) <= 250, String(cr.countWords(out)));
  const body = cr.stripBlock(out, [cr.DEFAULT_TEXT]);
  assert.match(body, /читателей\.$/, 'ends at a full sentence');
  assert.equal(cr.limitWords('Коротко.', 250), 'Коротко.');
});

test('payload: attribute values fitted to Kaspi type, single/multi value and 255 characters', async () => {
  const { service, deps } = fakes();
  const { card } = await service.createFromWb({}, { url: '1' });
  const long = 'Слово '.repeat(80).trim(); // 479 chars
  await service.save({ id: card.id, patch: { images: card.images.slice(0, 9), price: 6000, categoryCode: 'Master - Encyclopedias', attributes: {
    'Books*Author': ['Кармен Мола', 'Второй автор'],
    'Books*Number of pages': '320 стр.',
    'Books*Annotation': long,
    'Books*Genre': ['a', 'b'],
    'Books*Illustrated': 'да',
  } } });
  const meta = [
    { code: 'Books*Author', type: 'string', multiValued: false },
    { code: 'Books*Number of pages', type: 'integer', multiValued: false },
    { code: 'Books*Annotation', type: 'string', multiValued: false },
    { code: 'Books*Genre', type: 'enum', multiValued: true, dictionary: true, values: [{ code: 'a' }, { code: 'b' }] },
    { code: 'Books*Illustrated', type: 'boolean', multiValued: false },
  ];
  deps.kaspi.attributesInfo = async () => ({ attributes: meta, partial: false, stats: {} });
  deps.kaspi.configured = () => true;
  deps.kaspi.schema = async () => null;
  const v = await service.validate({}, { id: card.id, origin: 'https://site' });
  const attrs = Object.fromEntries(v.payload[0].attributes.map((a) => [a.code, a.value]));
  assert.equal(attrs['Books*Author'], 'Кармен Мола, Второй автор', 'single-valued string: one text');
  assert.equal(attrs['Books*Number of pages'], 320, 'number type: number');
  assert.ok(attrs['Books*Annotation'].length <= 255, String(attrs['Books*Annotation'].length));
  assert.deepEqual(attrs['Books*Genre'], ['a', 'b']);
  assert.equal(attrs['Books*Illustrated'], true);
});

// ---------- description: Kazakh translation first, then Russian ----------
test('description KZ/RU: Kazakh is detected by its letters, split keeps the order', () => {
  const kk = 'Контрастты кітапша сәбидің көру қабілетін дамытуға көмектеседі.';
  const ru = 'Контрастная книжка помогает развивать зрение малыша.';
  assert.equal(cr.isKazakh(kk), true);
  assert.equal(cr.isKazakh(ru), false);
  assert.equal(cr.isKazakh('Книга подарена бабушке Қамажай на юбилей, очень красивая и большая.'), false, 'one Kazakh name does not make a paragraph Kazakh');
  assert.deepEqual(cr.splitLangs(`${kk}\n\n${ru}`), { kk, ru });
  assert.equal(cr.joinLangs(kk, ru), `${kk}\n\n${ru}`);
});

test('description KZ/RU: the 250-word limit cuts each language, the Russian part is never lost', () => {
  const kk = 'Бұл кітап балаларға арналған өте қызықты және пайдалы басылым болып табылады. '.repeat(20).trim();
  const ru = 'Это очень интересная книга для детей и взрослых читателей. '.repeat(20).trim();
  const out = cr.applyBlock(cr.joinLangs(kk, ru), {});
  assert.ok(cr.countWords(out) <= 250, String(cr.countWords(out)));
  const body = cr.stripBlock(out, [cr.DEFAULT_TEXT]);
  const parts = cr.splitLangs(body);
  assert.ok(cr.countWords(parts.kk) > 60, 'Kazakh part kept');
  assert.ok(cr.countWords(parts.ru) > 60, 'Russian part kept');
  assert.ok(body.indexOf('Бұл кітап') < body.indexOf('Это очень'), 'Kazakh comes first');
  assert.match(parts.ru, /читателей\.$/, 'Russian ends at a full sentence');
});

test('Gemini 503 / 429 / bad JSON: next model, second round, one repeat of a broken answer', async () => {
  const realFetch = global.fetch;
  const load = () => {
    globalThis.__GB_CARDS_AI_DOWN = { until: 0, reason: '', model: '' };
    delete require.cache[require.resolve('../lib/cards/ai')];
    return require('../lib/cards/ai');
  };
  const fail = (status) => ({ ok: false, status, json: async () => ({ error: { message: status === 429 ? 'quota' : 'high demand' } }) });
  const ok = (text) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });
  const good = JSON.stringify({ ru: 'Книга для детей.', kk: 'Балаларға арналған кітап.' });
  let seen = [];
  try {
    process.env.GEMINI_API_KEY = 'k';
    for (const status of [503, 429]) {
      const m = load(); seen = [];
      global.fetch = async (url) => { seen.push(url); return /3\.5-flash-lite/.test(url) ? fail(status) : ok(good); };
      assert.match(await m.rewriteDescription({}, { title: 't', description: 'd' }), /^Балаларға/);
      assert.equal(seen.length, 2);
      await m.rewriteDescription({}, { title: 't', description: 'd' });
      assert.match(seen[2], /3\.1-flash-lite/, 'the overloaded model is not asked first again');
    }
    let m = load(); let n = 0;
    global.fetch = async () => { n += 1; return n <= 3 ? fail(503) : ok(good); };
    assert.match(await m.rewriteDescription({}, { title: 't', description: 'd' }), /^Балаларға/, 'second round');
    m = load(); n = 0;
    global.fetch = async () => { n += 1; return ok(n === 1 ? '{"kk":"Балаларға' : good); };
    assert.match(await m.rewriteDescription({}, { title: 't', description: 'd' }), /^Балаларға/, 'broken JSON is repeated');
    assert.equal(n, 2);
    m = load(); n = 0;
    global.fetch = async () => { n += 1; return fail(503); };
    await assert.rejects(m.rewriteDescription({}, { title: 't', description: 'd' }), /Gemini перегружен/);
    assert.equal(n, 6);
  } finally {
    global.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
    load();
  }
});

test('Gemini description: Kazakh translation first, then Russian; no Kazakh → clear error', async () => {
  delete require.cache[require.resolve('../lib/cards/ai')];
  const realFetch = global.fetch;
  try {
    process.env.GEMINI_API_KEY = 'k';
    globalThis.__GB_CARDS_AI_DOWN = { until: 0, reason: '', model: '' };
    const aiMod = require('../lib/cards/ai');
    let answer = { ru: 'Контрастная книжка для малышей.\n\nПодходит с рождения.', kk: 'Сәбилерге арналған контрастты кітапша.\n\nТуғаннан бастап қолайлы.' };
    let prompt = '';
    global.fetch = async (url, init) => {
      prompt = JSON.parse(init.body).systemInstruction.parts[0].text;
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }) };
    };
    const text = await aiMod.rewriteDescription({}, { title: 'Первые слова', description: 'Книжка' });
    assert.equal(text, 'Сәбилерге арналған контрастты кітапша.\n\nТуғаннан бастап қолайлы.\n\nКонтрастная книжка для малышей.\n\nПодходит с рождения.');
    assert.match(prompt, /казахский/);
    answer = { ru: 'Контрастная книжка для малышей.', kk: '' };
    await assert.rejects(aiMod.rewriteDescription({}, { title: 't', description: 'd' }), /перевод на казахский/);
  } finally {
    global.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
    globalThis.__GB_CARDS_AI_DOWN = { until: 0, reason: '', model: '' };
    delete require.cache[require.resolve('../lib/cards/ai')];
  }
});

test('AI description of a bilingual card: only the Russian part goes to the AI, result is KZ then RU', async () => {
  const { service, deps } = fakes();
  let sent = '';
  deps.ai.rewriteDescription = async (req, { description }) => { sent = description; return 'Жаңа сипаттама, балаларға арналған кітап.\n\nНовое описание книги для детей.'; };
  const { card } = await service.createFromWb({}, { url: '1' });
  const bilingual = 'Ескі қазақша сипаттама, кітап балаларға арналған.\n\nСтарое русское описание книги.';
  const r = await service.aiDescription({}, { id: card.id, description: bilingual });
  assert.equal(sent, 'Старое русское описание книги.');
  assert.ok(r.description.startsWith('Жаңа сипаттама'), r.description);
  assert.ok(r.description.indexOf('Новое описание') > 0);
});

// ---------- «Крупный шрифт» = «Да» and the automatic KZ/RU description ----------
const KZRU = 'Жаңа сипаттама, балаларға арналған кітап.\n\nНовое описание книги для детей.';

test('large print: empty → «Да» without AI, WB / user value wins, other attributes untouched', async () => {
  const lp = (extra) => ({ code: 'Kids books*Large font', title: 'Крупный шрифт', type: 'enum', mandatory: true, multiValued: false, dictionary: true, values: [{ code: 'n', name: 'Нет' }, { code: 'y', name: 'Да' }], ...extra });
  assert.equal(mapping.largePrintYes(lp()), 'y');
  assert.deepEqual(mapping.largePrintYes(lp({ multiValued: true })), ['y']);
  assert.equal(mapping.largePrintYes(lp({ type: 'boolean', dictionary: false, values: [] })), true);
  assert.equal(mapping.largePrintYes(lp({ values: [{ code: 'n', name: 'Нет' }] })), null);
  assert.equal(mapping.largePrintYes({ code: 'Books*Font', title: 'Шрифт', type: 'string' }), null);

  const { service, deps } = fakes();
  let asked = [];
  deps.kaspi.attributesInfo = async () => ({ attributes: [...ATTRS, lp()], partial: false, stats: {} });
  deps.ai.fillAttributes = async (req, { attrs }) => { asked = attrs.map((a) => a.code); return { values: {}, by: 'heuristic', error: 'AI недоступен: исчерпан лимит Gemini' }; };
  const { card } = await service.createFromWb({}, { url: '1' });
  await service.autoCategory({}, { id: card.id });
  const r = await service.autoAttributes({}, { id: card.id });
  assert.equal(r.card.attributes['Kids books*Large font'], 'y');
  assert.ok(!asked.includes('Kids books*Large font'));
  assert.ok(!r.card.auto.fill.missing.includes('Крупный шрифт'));
  const f = await service.autofill({}, { id: card.id, attributes: { 'Kids books*Large font': 'n' } });
  assert.equal(f.attributes['Kids books*Large font'], undefined, 'the user value is not replaced');
});

test('automatic description: on open, never over a text typed by hand or changed meanwhile', async () => {
  const { service, deps } = fakes();
  let calls = 0;
  deps.ai.rewriteDescription = async () => { calls += 1; return KZRU; };
  const { card } = await service.createFromWb({}, { url: '1' });
  assert.equal((await service.view(card.id, 'https://s')).needsKk, true);
  const r = await service.autoDescription({}, { id: card.id });
  assert.ok(r.description.startsWith('Жаңа'));
  assert.equal((await service.view(card.id, 'https://s')).needsKk, false);
  assert.equal((await service.autoDescription({}, { id: card.id })).skipped, true);
  assert.equal(calls, 1);

  const b = (await service.createFromWb({}, { url: '1' })).card;
  await service.save({ id: b.id, patch: { description: b.description, price: 7000 } });
  assert.equal((await service.view(b.id, 'https://s')).needsKk, true, 'saving other fields keeps the automation');
  deps.ai.rewriteDescription = async () => { await service.save({ id: b.id, patch: { description: 'Мой текст о книге.' } }); return KZRU; };
  assert.equal((await service.autoDescription({}, { id: b.id })).skipped, true);
  assert.ok((await service.find(b.id)).description.startsWith('Мой текст'));
  assert.equal((await service.view(b.id, 'https://s')).needsKk, false);
});

test('description cron: only new unfinished cards after 10 minutes, stops on the AI limit', async () => {
  let t = 1_000_000_000;
  const { service, deps } = fakes({ now: () => t });
  let mode = 'ok'; let calls = 0;
  deps.ai.rewriteDescription = async () => { calls += 1; if (mode === 'limit') throw new Error('AI недоступен: исчерпан лимит Gemini'); return KZRU; };
  await service.createFromWb({}, { url: '1' });
  await service.createFromWb({}, { url: '1' });
  assert.equal((await service.descriptionsCron({})).queue, 0, 'the browser goes first');
  t += 11 * 60_000;
  mode = 'limit';
  assert.equal((await service.descriptionsCron({})).done, 0);
  assert.equal(calls, 1, 'no second card after the limit');
  mode = 'ok';
  assert.equal((await service.descriptionsCron({})).done, 2);
  assert.equal((await service.descriptionsCron({})).queue, 0);
});

test('description: Gemini limit → Agnes AI writes it', async () => {
  const realFetch = global.fetch;
  const env = { ...process.env };
  Object.assign(process.env, { GEMINI_API_KEY: 'g', AGNES_API_KEY: 'a' });
  globalThis.__GB_CARDS_AI_DOWN = { until: 0, reason: '', model: '' };
  delete require.cache[require.resolve('../lib/cards/ai')];
  try {
    global.fetch = async (url) => (/agnes/.test(url)
      ? { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({ kk: 'Балаларға арналған қызықты кітап.', ru: 'Интересная книга.' }) } }] }) }
      : { ok: false, status: 429, json: async () => ({ error: { message: 'quota' } }) });
    assert.match(await require('../lib/cards/ai').rewriteDescription({}, { title: 't', description: 'd' }), /^Балаларға[\s\S]*Интересная/);
  } finally {
    global.fetch = realFetch;
    for (const k of ['GEMINI_API_KEY', 'AGNES_API_KEY']) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
    globalThis.__GB_CARDS_AI_DOWN = { until: 0, reason: '', model: '' };
    delete require.cache[require.resolve('../lib/cards/ai')];
  }
});

test('author: nothing on WB or from AI → «Автор не найден», a later answer replaces it, a typed name stays', async () => {
  const author = { code: 'Kids books*Author', title: 'Автор', type: 'string', mandatory: true, multiValued: false, dictionary: false, values: [] };
  const K = author.code;
  assert.equal(mapping.authorStub({ code: 'x', title: 'Автор перевода', type: 'string' }), null);
  assert.deepEqual(mapping.authorStub({ ...author, multiValued: true }), ['Автор не найден']);
  const { service, deps } = fakes();
  deps.kaspi.attributesInfo = async () => ({ attributes: [...ATTRS, author], partial: false, stats: {} });
  let found = {}; let asked = [];
  deps.ai.fillAttributes = async (req, { attrs }) => { asked = attrs.map((a) => a.code); return { values: found, by: 'ai' }; };
  const { card } = await service.createFromWb({}, { url: '1' });
  await service.autoCategory({}, { id: card.id });
  let r = await service.autoAttributes({}, { id: card.id });
  assert.equal(r.card.attributes[K], 'Автор не найден');
  assert.ok(asked.includes(K), 'the AI is asked first');
  assert.ok(!r.card.auto.fill.missing.includes('Автор'));
  found = { [K]: 'Постников В.Ю.' };
  assert.equal((await service.autofill({}, { id: card.id, attributes: r.card.attributes })).attributes[K], 'Постников В.Ю.');
  r = await service.autoAttributes({}, { id: card.id });
  assert.equal(r.card.attributes[K], 'Постников В.Ю.');
  assert.equal(r.card.attrSource[K], 'ai');
  found = { [K]: 'Другой' };
  r = await service.autoAttributes({}, { id: card.id });
  assert.equal(r.card.attributes[K], 'Постников В.Ю.');
});

test('large print is «Да» even if WB says «Нет»; «не найденно» counts as no author', async () => {
  const large = { code: 'Kids books*Large font', title: 'Крупный шрифт', type: 'enum', mandatory: true, multiValued: false, dictionary: true, values: [{ code: 'n', name: 'Нет' }, { code: 'y', name: 'Да' }] };
  const author = { code: 'Kids books*Author', title: 'Автор', type: 'string', mandatory: true, multiValued: false, dictionary: false, values: [] };
  for (const v of ['не найденно', 'Не найдено', 'автор не найден', 'Автор не найденн', ['не найдено']]) assert.ok(mapping.isNoAuthor(v), String(v));
  for (const v of ['Ненайденов А.', 'Найденов И.', '', null]) assert.ok(!mapping.isNoAuthor(v), String(v));
  const { service, deps } = fakes();
  const parse = deps.wb.parse;
  deps.wb.parse = async (...a) => { const d = await parse(...a); return { ...d, options: [...(d.options || []), { name: 'Крупный шрифт', value: 'Нет' }] }; };
  deps.kaspi.attributesInfo = async () => ({ attributes: [...ATTRS, large, author], partial: false, stats: {} });
  deps.ai.fillAttributes = async () => ({ values: {}, by: 'ai' });
  const { card } = await service.createFromWb({}, { url: '1' });
  assert.ok(card.wb.options.some((o) => o.name === 'Крупный шрифт' && o.value === 'Нет'));
  await service.autoCategory({}, { id: card.id });
  const r = await service.autoAttributes({}, { id: card.id });
  assert.equal(r.card.attributes[large.code], 'y');
  assert.equal(r.card.attrSource[large.code], 'default');
  const saved = await service.save({ id: card.id, patch: { attributes: { ...r.card.attributes, [author.code]: 'не найденно', 'Kids books*Series': 'не найдено' } } });
  assert.equal(saved.card.attributes[author.code], 'Автор не найден');
  assert.equal(saved.card.attributes['Kids books*Series'], 'не найдено', 'only the author field is corrected');
});

test('Dahl reserve: only after Gemini fails, only for cards, key stays in the header', async () => {
  const realFetch = global.fetch;
  const saved = Object.fromEntries(['GEMINI_API_KEY', 'DAHL_API_KEY', 'AGNES_API_KEY', 'DAHL_MODEL'].map((k) => [k, process.env[k]]));
  const load = () => {
    globalThis.__GB_CARDS_AI_DOWN = { until: 0, reason: '', model: '' };
    for (const f of ['ai', 'dahl']) delete require.cache[require.resolve(`../lib/cards/${f}`)];
    return require('../lib/cards/ai');
  };
  const okDahl = (content, finish = 'stop') => ({ ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: finish, message: { content } }] }) });
  const quota = { ok: false, status: 429, json: async () => ({ error: { message: 'quota' } }) };
  const good = '<think>{"kk":"x"}</think>{"kk":"Балаларға арналған қызықты кітап.","ru":"Интересная книга."}';
  let dahlCalls = [];
  const serve = (gemini, answers) => { dahlCalls = []; global.fetch = async (url, init) => {
    if (!/dahl/.test(url)) return gemini;
    assert.ok(!String(url).includes('dahl_k') && !init.body.includes('dahl_k'));
    assert.equal(init.headers.Authorization, 'Bearer dahl_k');
    dahlCalls.push(JSON.parse(init.body).model);
    return answers[Math.min(dahlCalls.length, answers.length) - 1];
  }; };
  try {
    delete process.env.AGNES_API_KEY; delete process.env.DAHL_MODEL;
    Object.assign(process.env, { GEMINI_API_KEY: 'g', DAHL_API_KEY: 'dahl_k' });
    let m = load(); serve(quota, [okDahl(good)]);
    assert.match(await m.rewriteDescription({}, { title: 't', description: 'd' }), /^Балаларға[\s\S]*Интересная/);
    assert.equal(dahlCalls.length, 1);
    // buyers' texts (Kaspi robot) call chat without dahl: true
    await assert.rejects(m.chat(null, 's', 'отзыв'), /исчерпан лимит Gemini$/);
    assert.equal(dahlCalls.length, 1);
    // Gemini works → Dahl is not asked
    m = load(); serve({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Книга' }] } }] }) }, [okDahl('x')]);
    assert.equal(await m.rewriteTitle({}, { title: 'x' }), 'Книга');
    assert.equal(dahlCalls.length, 0);
    // cut answer / unknown model → the next model
    m = load(); serve(quota, [{ ok: false, status: 404, json: async () => ({}) }, okDahl('{"a"', 'length'), okDahl('Название')]);
    assert.equal(await m.rewriteTitle({}, { title: 'x' }), 'Название');
    assert.equal(new Set(dahlCalls).size, 3);
    // no tokens left → clear message, no more requests for a while
    m = load(); serve(quota, [{ ok: false, status: 402, json: async () => ({}) }]);
    await assert.rejects(m.rewriteTitle({}, { title: 'x' }), /^Error: AI недоступен: исчерпан лимит Gemini; Dahl: закончились токены/);
    await assert.rejects(m.rewriteTitle({}, { title: 'x' }), /закончились токены/);
    assert.equal(dahlCalls.length, 1);
  } finally {
    global.fetch = realFetch;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    load();
    for (const f of ['ai', 'dahl']) delete require.cache[require.resolve(`../lib/cards/${f}`)];
  }
});

test('reserve order for card fields: Gemini limit → Agnes AI; Agnes limit → Dahl, and Agnes is not asked for a while', async () => {
  const realFetch = global.fetch;
  const keys = ['GEMINI_API_KEY', 'DAHL_API_KEY', 'AGNES_API_KEY'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const reset = () => { globalThis.__GB_CARDS_AI_DOWN = { until: 0, reason: '', model: '' }; for (const f of ['ai', 'dahl']) delete require.cache[require.resolve(`../lib/cards/${f}`)]; };
  const asked = [];
  let agnesOk = true;
  const answer = JSON.stringify({ pages: { value: '64', sure: true } });
  try {
    Object.assign(process.env, { GEMINI_API_KEY: 'g', DAHL_API_KEY: 'd', AGNES_API_KEY: 'a' });
    global.fetch = async (url) => {
      if (/agnes/.test(url)) {
        asked.push('agnes');
        return agnesOk ? { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: answer } }] }) } : { ok: false, status: 429, text: async () => '{}' };
      }
      if (/dahl/.test(url)) { asked.push('dahl'); return { ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: answer } }] }) }; }
      return { ok: false, status: 429, json: async () => ({ error: { message: 'quota', details: [{ violations: [{ quotaId: 'PerMinute' }] }] } }) };
    };
    reset();
    const m = require('../lib/cards/ai');
    const ask = () => m.completeFields({}, { fields: [{ code: 'pages', title: 'Страниц', kind: 'text' }], wb: { title: 't', options: [] } });
    assert.deepEqual(await ask(), { pages: { value: ['64'], sure: true } });
    assert.deepEqual(asked, ['agnes']);
    agnesOk = false;
    design.__test.TURNS.blockMs = 60_000;
    assert.deepEqual(await ask(), { pages: { value: ['64'], sure: true } });
    await ask();
    assert.deepEqual(asked, ['agnes', 'agnes', 'dahl', 'dahl']);
    await assert.rejects(m.chat(null, 's', 'отзыв покупателя'), /лимит Gemini$/);
    assert.equal(asked.length, 4, 'buyers\' texts never go to the reserve');
  } finally {
    global.fetch = realFetch;
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    reset();
    Object.assign(design.__test.TURNS, { times: [], blockedUntil: 0, blockMs: 10_000 });
  }
});

test('Agnes text requests wait for their turn instead of being refused', async () => {
  const { TURNS } = design.__test;
  const env = { k: process.env.AGNES_API_KEY, rpm: process.env.AGNES_TEXT_RPM };
  Object.assign(process.env, { AGNES_API_KEY: 'a', AGNES_TEXT_RPM: '3' });
  const now = Date.now();
  let sent = 0;
  const fetchImpl = async () => { sent += 1; return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'ok' } }] }) }; };
  try {
    Object.assign(TURNS, { times: [now - 59_900, now - 100, now - 50], blockedUntil: 0 });
    assert.equal(await design.agnesChat('s', 'u', { fetchImpl, timeout: 4000 }), 'ok');
    assert.ok(Date.now() - now >= 90, 'waited until the oldest request left the minute');
    await assert.rejects(design.agnesChat('s', 'u', { fetchImpl, timeout: 4000 }), (e) => e.code === 'ai_quota' && e.retryMs > 50_000);
    assert.equal(sent, 1, 'a request without a turn is not sent');
  } finally {
    Object.assign(TURNS, { times: [], blockedUntil: 0 });
    for (const [k, v] of [['AGNES_API_KEY', env.k], ['AGNES_TEXT_RPM', env.rpm]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('automatic cover: one draft per run, AI photo first, original second, limits and switch', async () => {
  const { deps } = fakes();
  const src = (n, i) => `https://basket-12.wbbasket.ru/vol1/part1/${n}/images/big/${i}.webp`;
  const mk = (id, extra = {}) => ({ id, sourceId: id, status: 'draft', title: id, images: [src(id, 1), src(id, 2)], createdAt: 1, wb: {}, ...extra });
  await deps.store.set('cards', [mk('1', { createdAt: 5 }), mk('2', { status: 'published', createdAt: 9 }), mk('3', { images: ['https://x.public.blob.vercel-storage.com/own.jpg'], createdAt: 9 }),
    mk('4', { designs: [{ id: 'd', sourceUrl: src('4', 1) }], createdAt: 9 }), mk('5'), mk('6', { createdAt: Date.now() })]);
  const jpg = await sharpLib({ create: { width: 20, height: 20, channels: 3, background: '#cde' } }).jpeg().toBuffer();
  deps.images.putJpeg = async (name) => `https://x.public.blob.vercel-storage.com/${name}`;
  deps.wb = { ...deps.wb, isWbImage: (u) => /wbbasket/.test(u), image: async () => jpg };
  let fail = null;
  let gen = 0;
  deps.design = { ...design, planBackground: async () => ({ background: 'x' }), generateImage: async () => { gen += 1; if (fail) throw fail; return jpg; } };
  const svc = createService(deps);
  const get = async (id) => (await deps.store.getValue('cards', [])).find((c) => c.id === id);

  await svc.saveSettings({ autoCover: false });
  assert.deepEqual(await svc.coversCron({}), { off: true });
  await svc.saveSettings({ autoCover: true });
  assert.equal((await svc.coversCron({})).done, '1', 'the newest suitable draft');
  let c = await get('1');
  assert.match(c.images[0], /design-/);
  assert.deepEqual(c.images.slice(1), [src('1', 1), src('1', 2)]);

  // a page opened before the cover saves the old list → the cover stays; deleted by the user → stays deleted
  const cover = c.images[0];
  assert.equal((await svc.save({ id: '1', patch: { images: [src('1', 1)] }, coverSeen: '' })).card.images[0], cover);
  assert.deepEqual((await svc.save({ id: '1', patch: { images: [src('1', 1)] }, coverSeen: cover })).card.images, [src('1', 1)]);

  // quota → pause, the attempt is not counted
  fail = Object.assign(new Error('лимит'), { code: 'ai_quota' });
  await svc.coversCron({});
  c = await get('5');
  assert.equal(c.auto.cover.state, 'pause');
  assert.equal(c.auto.cover.tries, 0);
  gen = 0;
  assert.deepEqual(await svc.coversCron({}), { paused: true });
  assert.equal(gen, 0);
  const age = async () => { const l = await deps.store.getValue('cards', []); l.find((x) => x.id === '5').auto.cover.at = 0; await deps.store.set('cards', l); };
  await age();
  fail = new Error('плохой ответ');
  for (let i = 0; i < 5; i += 1) await svc.coversCron({});
  assert.equal(gen, 3, 'at most 3 attempts');
  assert.equal((await get('5')).images.length, 2);
  assert.deepEqual(await svc.coversCron({}), { queue: 0 }, 'published, own cover, processed by hand and just added are skipped');
});
