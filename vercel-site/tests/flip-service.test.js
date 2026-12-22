'use strict';

// «Kaspi → Flip»: черновики (lib/cards/flip-service.js) и проверка дублей (lib/flip/duplicates.js).
// Все внешние зависимости — подделки: ни Kaspi, ни Flip, ни Google Sheets, ни Blob здесь не вызываются.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFlipService, priceWithMarkup, normalizeCharacteristics, SUBMIT_BLOCKED } = require('../lib/cards/flip-service');
const kaspiCardReal = require('../lib/cards/kaspi-card');
const duplicates = require('../lib/flip/duplicates');

const FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures/kaspi-product-166628759.html'), 'utf8');
const BLOB = 'https://store.public.blob.vercel-storage.com';

function setup({ records = {}, price = {}, aiPick = '' } = {}) {
  const db = { cards: [], 'flip-drafts': [], 'flip-settings': { markupPercent: 10, copyright: true }, 'flip-learn': [], settings: {}, ...structuredClone(records) };
  const calls = { kaspi: 0, put: [], dup: 0, ai: 0 };
  const store = {
    getValue: async (key, fallback) => structuredClone(key in db ? db[key] : fallback),
    set: async (key, value) => { db[key] = structuredClone(value); return { persisted: true }; },
    durable: () => true,
  };
  const kaspiCard = {
    parseCode: kaspiCardReal.parseCode,
    parseHtml: kaspiCardReal.parseHtml,
    productUrl: kaspiCardReal.productUrl,
    isKaspiImage: kaspiCardReal.isKaspiImage,
    maxImageUrl: kaspiCardReal.maxImageUrl,
    relayStatus: () => 'настроен',
    fetchProduct: async (code) => { calls.kaspi += 1; return { ...kaspiCardReal.parseHtml(FIXTURE, { code }), via: 'relay' }; },
    fetchImages: async (urls) => new Map(urls.map((u) => [kaspiCardReal.maxImageUrl(u), Buffer.from('img')])),
  };
  const priceBook = { find: async ({ sku, kaspiCode }) => (sku && price[sku]) || (kaspiCode && price[kaspiCode]) || null };
  const images = {
    blobConfigured: () => true,
    toJpeg: async (buf) => Buffer.concat([Buffer.from('JPG:'), buf]),
    putJpeg: async (name) => { calls.put.push(name); return `${BLOB}/${name}`; },
    publish: async (u) => `${BLOB}/cards/wb/${u.split('/').pop()}`,
  };
  const ai = { chat: async () => { calls.ai += 1; return JSON.stringify({ category: aiPick }); }, extractJson: (t) => JSON.parse(t) };
  const dups = { check: async () => { calls.dup += 1; return { checkedAt: 1, mine: [], catalog: [{ produceId: '5539157', title: 'Герой', url: duplicates.productUrl('5539157'), image: '', query: '9785392448616' }], errors: [] }; } };
  const service = createFlipService({
    store, kaspiCard, priceBook, images, ai, duplicates: dups,
    design: { downloadImage: async () => Buffer.from('ext') },
    wb: { isWbImage: (u) => /wbbasket/.test(u) },
    flipClient: { configured: () => true },
  });
  return { service, db, calls };
}

test('цена Flip = колонка N + наценка, вверх до 10 ₸; характеристики из разных форм', () => {
  assert.equal(priceWithMarkup(2650, 0), 2650);
  assert.equal(priceWithMarkup(2650, 10), 2920);
  assert.equal(priceWithMarkup(2001, 0), 2010);
  assert.equal(priceWithMarkup(null, 10), null);
  assert.deepEqual(normalizeCharacteristics('Автор: Лермонтов\nмусор\nСтраниц: 224'), [{ name: 'Автор', value: 'Лермонтов' }, { name: 'Страниц', value: '224' }]);
  assert.deepEqual(normalizeCharacteristics({ Жанр: ['роман', 'классика'] }), [{ name: 'Жанр', value: 'роман, классика' }]);
});

test('fromKaspi: черновик со всеми полями, ценой из прайса и запомненной категорией; повтор не создаёт дубль', async () => {
  const { service, db, calls } = setup({
    price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 } },
    records: { 'flip-learn': [{ kaspiCode: 'Fiction', kaspiTitle: 'Художественная литература', category: 'Книги / Художественная литература', categoryId: '' }] },
  });
  const { draft, existing } = await service.fromKaspi({}, { url: 'https://kaspi.kz/shop/p/x-166628759/' });
  assert.equal(existing, false);
  assert.equal(draft.source, 'kaspi');
  assert.equal(draft.title, 'Книга Лермонтов М. Ю: Герой нашего времени');
  assert.equal(draft.brand, 'Проспект');
  assert.equal(draft.characteristics.length, 10);
  assert.equal(draft.images.length, 4);
  assert.equal(draft.isbn, '978-5-392-44861-6');
  assert.equal(draft.article, 'KITAPENT00010');
  assert.equal(draft.basePrice, 2650);
  assert.equal(draft.price, 2920);
  assert.equal(draft.category, 'Книги / Художественная литература');
  assert.equal(draft.categoryBy, 'learned');
  assert.equal(draft.status, 'draft');
  assert.ok(draft.notes.description); // у образца на Kaspi нет описания
  const again = await service.fromKaspi({}, { url: '166628759' });
  assert.equal(again.existing, true);
  assert.equal(again.draft.id, draft.id);
  assert.equal(calls.kaspi, 1);
  assert.equal(db['flip-drafts'].length, 1);
  await assert.rejects(service.fromKaspi({}, { url: 'https://example.com/x' }), /kaspi\.kz/);
});

test('fromCards: опубликованные карточки WB → Kaspi пачкой, без Kaspi; черновые и повторные пропускаются', async () => {
  const { service, db, calls } = setup({
    price: { KITAPENT00123: { sku: 'KITAPENT00123', basePrice: 2000 } },
    records: {
      'flip-settings': { markupPercent: 5, copyright: false },
      cards: [
        { id: 'wb-1', status: 'published', sku: 'KITAPENT00123', title: 'Книга', description: 'Описание', brand: 'Изд', images: ['https://basket-01.wbbasket.ru/1.webp', '/cards-copyright.jpg?v=2'], isbn: '9780000000002', wb: { options: [{ name: 'Автор', value: 'Иванов' }] } },
        { id: 'wb-2', status: 'draft', sku: 'KITAPENT00124', title: 'Черновик' },
      ],
    },
  });
  const data = await service.data();
  assert.deepEqual(data.sources.map((s) => s.id), ['wb-1']);
  assert.equal(data.flipApi.submit, false);
  const { created, skipped } = await service.fromCards({}, { sourceIds: ['wb-1', 'wb-2'] });
  assert.equal(created.length, 1);
  assert.equal(created[0].article, 'KITAPENT00123');
  assert.equal(created[0].price, 2100);
  assert.equal(created[0].copyright, false);
  assert.equal(created[0].isbn, '9780000000002');
  assert.deepEqual(created[0].images, ['https://basket-01.wbbasket.ru/1.webp']); // лист «Авторское право» WB → Kaspi не переносится
  assert.deepEqual(created[0].characteristics.map((c) => c.name), ['ISBN', 'Автор']);
  assert.equal(skipped[0].id, 'wb-2');
  const second = await service.fromCards({}, { sourceIds: ['wb-1'] });
  assert.equal(second.created.length, 0);
  assert.equal(second.skipped[0].reason, 'черновик Flip уже есть');
  assert.equal(calls.kaspi, 0);
  assert.equal(db.cards[0].status, 'published'); // карточка WB → Kaspi не меняется
  assert.equal((await service.data()).sources[0].draftId, created[0].id);
});

test('save: ручная категория запоминается и подставляется следующему товару той же категории Kaspi', async () => {
  const { service, db } = setup();
  const { draft } = await service.manual({}, { title: 'Книга', kaspiCategory: 'Детективы', article: 'kitapent00001', characteristics: 'Автор: Кристи' });
  assert.equal(draft.article, 'KITAPENT00001');
  assert.equal(draft.category, '');
  assert.ok(draft.notes.category);
  const saved = (await service.save({ id: draft.id, patch: { category: 'Детективы и триллеры', price: 1990 } })).draft;
  assert.equal(saved.categoryBy, 'manual');
  assert.equal(saved.priceBy, 'manual');
  assert.equal(db['flip-learn'][0].category, 'Детективы и триллеры');
  const next = (await service.manual({}, { title: 'Другая', kaspiCategory: 'Детективы' })).draft;
  assert.equal(next.category, 'Детективы и триллеры');
  assert.equal(next.categoryBy, 'learned');
  await assert.rejects(service.save({ id: next.id, patch: { article: 'KITAPENT00001' } }), /уже в другом черновике/);
  await assert.rejects(service.save({ id: next.id, patch: { price: -5 } }), /больше 0/);
  assert.deepEqual((await service.categories()).categories.map((c) => c.title), ['Детективы и триллеры']);
});

test('photos → Blob, preview с листом «Авторское право» последним, дубли; submit ничего не отправляет', async () => {
  const { service, calls } = setup({ price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 } } });
  const { draft } = await service.fromKaspi({}, { url: '166628759' });
  await service.save({ id: draft.id, patch: { description: 'Роман', category: 'Художественная литература' } });
  let pv = await service.preview({ id: draft.id, origin: 'https://site.example' });
  assert.equal(pv.ready, false);
  assert.ok(pv.errors.some((e) => e.field === 'images'));
  const ph = await service.photos({ id: draft.id, origin: 'https://site.example' });
  assert.equal(ph.converted, 4);
  assert.equal(ph.left, 0);
  assert.ok(ph.draft.images.every((u) => u.startsWith(BLOB)));
  assert.ok(calls.put.every((n) => /^cards\/flip\/166628759\/[0-9a-f]{12}\.jpg$/.test(n)));
  const dup = (await service.checkDuplicates({ id: draft.id })).draft.duplicates;
  assert.equal(dup.catalog[0].url, 'https://www.flip.kz/catalog?prod=5539157');
  pv = await service.preview({ id: draft.id, origin: 'https://site.example' });
  assert.equal(pv.ready, true);
  assert.equal(pv.payload.images.length, 5);
  assert.equal(pv.payload.images.at(-1), 'https://site.example/cards-copyright.jpg?v=2');
  assert.equal(pv.payload.price, 2920);
  assert.ok(pv.warnings.some((w) => w.field === 'duplicates'));
  assert.equal(pv.submit.available, false);
  await assert.rejects(service.submit({ id: draft.id }), (e) => e.code === 'confirm_required');
  await assert.rejects(service.submit({ id: draft.id, confirm: true, previewHash: 'stale', origin: 'https://site.example' }), (e) => e.code === 'confirm_required');
  await assert.rejects(service.submit({ id: draft.id, confirm: true, previewHash: pv.previewHash, origin: 'https://site.example' }), (e) => e.code === 'flip_api_unconfirmed' && e.message === SUBMIT_BLOCKED);
  const off = await service.save({ id: draft.id, patch: { copyright: false } });
  assert.equal((await service.preview({ id: off.draft.id, origin: 'https://site.example' })).payload.images.length, 4);
  assert.equal((await service.cron()).checked, 0);
});

test('duplicates: разбор выдачи flip.kz и совпадения с моими товарами по артикулу/штрихкоду', () => {
  const html = `<div><a href="/catalog?prod=5539157" class="product"><img class="image" src="//s.f.kz/prod/1_550.jpg" alt="Герой нашего времени &quot;Проспект&quot;"/></a>
    <a href="/catalog?prod=5539157" class="product"></a><a href="/catalog?prod=42" class="product"><img alt="Другая" src="https://s.f.kz/2.jpg"></a></div>`;
  assert.deepEqual(duplicates.parseSearch(html), [
    { produceId: '5539157', title: 'Герой нашего времени "Проспект"', url: 'https://www.flip.kz/catalog?prod=5539157', image: 'https://s.f.kz/prod/1_550.jpg' },
    { produceId: '42', title: 'Другая', url: 'https://www.flip.kz/catalog?prod=42', image: 'https://s.f.kz/2.jpg' },
  ]);
  const { fromOrders, fromSales } = duplicates.__test;
  const index = { items: [
    ...fromOrders({ groups: [{ items: [{ produceId: '777', title: 'Мой товар', article: 'kitapent00010', partnerCodes: 'X1, 9785392448616' }] }] }),
    ...fromSales([{ name: 'Продажа', barcode: '978-5-392-44861-6', supplierCodes: [] }]),
  ] };
  const byArticle = duplicates.matchMine(index, { article: 'KITAPENT00010' });
  assert.equal(byArticle[0].url, 'https://www.flip.kz/catalog?prod=777');
  const byIsbn = duplicates.matchMine(index, { isbn: '978-5-392-44861-6' });
  assert.deepEqual(byIsbn.map((m) => m.from).sort(), ['заказы', 'продажи']);
  assert.deepEqual(duplicates.matchMine(index, { article: 'KITAPENT99999', barcode: '123' }), []);
});

test('fromKaspi с данными страницы от закладки «→ Flip»: Kaspi с сервера не запрашивается', async () => {
  const { service, calls } = setup({ price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 } } });
  const { draft } = await service.fromKaspi({}, { url: 'https://kaspi.kz/shop/p/kniga-166628759/?c=750000000', html: FIXTURE });
  assert.equal(calls.kaspi, 0);
  assert.equal(draft.kaspi.via, 'browser');
  assert.equal(draft.title, 'Книга Лермонтов М. Ю: Герой нашего времени');
  assert.equal(draft.characteristics.length, 10);
  assert.equal(draft.images.length, 4);
  assert.equal(draft.price, 2920);
  await assert.rejects(setup().service.fromKaspi({}, { url: 'https://kaspi.kz/shop/p/x-111111111/', html: FIXTURE }), /не совпадают со ссылкой/);
  await assert.rejects(setup().service.fromKaspi({}, { url: '166628759', html: '<html>капча</html>' }), (e) => e.code === 'kaspi_parse');
});
