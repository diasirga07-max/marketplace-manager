'use strict';

// «Kaspi → WB»: клиент API WB (lib/cards/wb-content.js) и черновики (lib/cards/kaspi-wb-service.js).
// Внешние сервисы подменены: ни Kaspi, ни WB, ни Google Sheets, ни Blob здесь не вызываются.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const wbContent = require('../lib/cards/wb-content');
const imagesReal = require('../lib/cards/images');
const kaspiCardReal = require('../lib/cards/kaspi-card');
const {
  createKaspiWbService, wbPrice, fitTitle, dimsFromSpecs, charValue, heuristicChars, priceWithMarkup, isbnBarcode,
} = require('../lib/cards/kaspi-wb-service');

const FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures/kaspi-product-166628759.html'), 'utf8');
const BLOB = 'https://store.public.blob.vercel-storage.com';

// Характеристики предмета «Художественная литература» в форме ответа WB (charcType: 1 — строки, 4 — число).
const CHARCS = [
  { charcID: 1, name: 'Автор', required: true, unitName: '', maxCount: 3, charcType: 1, popular: true, existNamedField: false },
  { charcID: 2, name: 'Издательство', required: false, unitName: '', maxCount: 1, charcType: 1 },
  { charcID: 3, name: 'ISBN', required: false, unitName: '', maxCount: 1, charcType: 1 },
  { charcID: 4, name: 'Количество страниц', required: false, unitName: 'шт.', maxCount: 0, charcType: 4 },
  { charcID: 5, name: 'Год выпуска', required: false, unitName: '', maxCount: 0, charcType: 4 },
  { charcID: 6, name: 'Обложка', required: false, unitName: '', maxCount: 1, charcType: 1 },
  { charcID: 7, name: 'Жанры/тематика', required: true, unitName: '', maxCount: 3, charcType: 1 },
  { charcID: 8, name: 'Срок годности', required: false, unitName: 'дней', maxCount: 0, charcType: 4 },
  { charcID: 9, name: 'Наименование', required: true, unitName: '', maxCount: 1, charcType: 1, existNamedField: true },
  { charcID: 10, name: 'Служебная', required: false, unitName: '', maxCount: 1, charcType: 0 },
];

function fakeResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (n) => headers[String(n).toLowerCase()] ?? null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

async function withToken(fn) {
  const before = process.env.WB_CONTENT_TOKEN;
  process.env.WB_CONTENT_TOKEN = 'wb-test-token';
  try { return await fn(); } finally {
    if (before === undefined) delete process.env.WB_CONTENT_TOKEN; else process.env.WB_CONTENT_TOKEN = before;
  }
}

// ---------- чистые функции ----------

test('название ≤ 60 по границе слова; цена в валюте кабинета; габариты из характеристик', () => {
  assert.equal(fitTitle('Книга Лермонтов М. Ю: Герой нашего времени'), 'Книга Лермонтов М. Ю: Герой нашего времени');
  const long = fitTitle('Большая иллюстрированная энциклопедия для любознательных детей и их родителей, том 1');
  assert.ok(long.length <= 60);
  assert.ok(!/[\s,]$/.test(long));
  assert.equal(long, 'Большая иллюстрированная энциклопедия для любознательных');
  assert.equal(priceWithMarkup(2650, 10), 2920);
  assert.equal(wbPrice(2920, { currency: 'KZT' }), 2920);
  assert.equal(wbPrice(2920, { currency: 'RUB', rate: 6.2 }), 471);
  assert.equal(wbPrice(2920, { currency: 'RUB', rate: null }), null);
  assert.equal(wbPrice(2920, { currency: '' }), null);
  assert.deepEqual(dimsFromSpecs([{ name: 'Вес', value: '350 г' }, { name: 'Размер', value: '205 x 130 x 15 мм' }]), { weightBrutto: 0.35, length: 21, width: 13, height: 2 });
  assert.deepEqual(dimsFromSpecs([{ name: 'Вес', value: '0,4 кг' }, { name: 'Высота', value: '24 см' }]), { weightBrutto: 0.4, height: 24 });
});

test('значение характеристики: число / массив строк с лимитом maxCount; совпадение названий Kaspi → WB', () => {
  assert.equal(charValue({ type: 'number', value: '224 стр.' }), 224);
  assert.equal(charValue({ type: 'number', value: 'много' }), undefined);
  assert.equal(charValue({ type: 'number', value: '' }), null);
  assert.deepEqual(charValue({ type: 'strings', maxCount: 2, value: 'А; Б; В' }), ['А', 'Б']);
  const chars = CHARCS.filter((c) => c.charcType !== 0 && !c.existNamedField).map((c) => ({ id: c.charcID, name: c.name, type: c.charcType === 4 ? 'number' : 'strings', maxCount: c.maxCount, value: '' }));
  const specs = kaspiCardReal.parseHtml(FIXTURE, { code: '166628759' }).specs;
  const out = heuristicChars(chars, specs, { isbn: '978-5-392-44861-6' });
  assert.equal(out[1], 'Лермонтов М. Ю');
  assert.equal(out[2], 'Проспект');
  assert.equal(out[3], '978-5-392-44861-6');
  assert.equal(out[4], '64');
  assert.equal(out[5], '2025');
  assert.equal(out[6], 'мягкий переплет');
  assert.equal(out[7], 'русская классика');
  assert.equal(out[8], undefined, '«Срок годности» не путается с «Годом издания»');
});

// ---------- клиент API WB ----------

test('клиент WB: токен в Authorization без Bearer, предметы и характеристики, ошибки по-русски', async () => withToken(async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), init });
    const u = new URL(url);
    if (u.pathname === '/content/v2/object/all') return fakeResponse(200, { data: [{ subjectID: 11, parentID: 2, subjectName: 'Художественная литература', parentName: 'Книги' }], error: false, errorText: '' });
    if (u.pathname === '/content/v2/object/charcs/11') return fakeResponse(200, { data: CHARCS.map((c) => ({ ...c, subjectName: 'Художественная литература' })), error: false });
    if (u.pathname === '/content/v2/cards/upload') return fakeResponse(200, { data: null, error: true, errorText: 'Ошибка валидации', additionalErrors: { vendorCode: 'уже существует' } });
    return fakeResponse(401, { title: 'unauthorized', detail: 'token expired' });
  };
  const subjects = await wbContent.subjects({ name: 'литература', fetchImpl, pauseMs: 0 });
  assert.deepEqual(subjects, [{ id: 11, name: 'Художественная литература', parentId: 2, parentName: 'Книги' }]);
  assert.equal(seen[0].init.headers.Authorization, 'wb-test-token');
  assert.equal(new URL(seen[0].url).searchParams.get('name'), 'литература');
  assert.equal(new URL(seen[0].url).host, 'content-api.wildberries.ru');
  const charcs = await wbContent.charcs(11, { fetchImpl, pauseMs: 0 });
  assert.equal(charcs.length, CHARCS.length);
  assert.equal(charcs.find((c) => c.id === 4).type, 'number');
  assert.equal(charcs.find((c) => c.id === 1).type, 'strings');
  assert.equal(charcs.find((c) => c.id === 10).type, 'unused');
  assert.equal(charcs.find((c) => c.id === 9).named, true);
  await assert.rejects(wbContent.upload([{ subjectID: 11, variants: [] }], { fetchImpl, pauseMs: 0 }), (e) => e.code === 'wb_rejected' && /Ошибка валидации — vendorCode: уже существует/.test(e.message));
  await assert.rejects(wbContent.limits({ fetchImpl, pauseMs: 0, retries: 0 }), (e) => e.code === 'wb_auth' && /401/.test(e.message) && !/wb-test-token/.test(e.message));
}));

test('клиент WB: 429 повторяется после паузы из заголовка; список ошибок в новом и старом формате', async () => withToken(async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    if (calls === 1) return fakeResponse(429, { title: 'too many requests' }, { 'x-ratelimit-retry': '0' });
    if (new URL(url).pathname === '/content/v2/cards/error/list') {
      return fakeResponse(200, { data: { items: [{ batchUUID: 'b1', subjects: [], brands: [], vendorCodes: ['KITAPENT00010'], errors: { KITAPENT00010: ['Недопустимый бренд'] }, updatedAt: '2026-12-17T10:00:00Z' }], cursor: { next: false } }, error: false });
    }
    return fakeResponse(404, '');
  };
  const list = await wbContent.errorList({ fetchImpl, pauseMs: 0 });
  assert.equal(calls, 2);
  assert.deepEqual(list[0].errors, { KITAPENT00010: ['Недопустимый бренд'] });
  const old = await wbContent.errorList({ pauseMs: 0, fetchImpl: async () => fakeResponse(200, { data: [{ vendorCode: 'A1', errors: ['bad'], updatedAt: 'x' }], error: false }) });
  assert.deepEqual(old[0], { batchUUID: '', vendorCodes: ['A1'], errors: { A1: ['bad'] }, updatedAt: 'x' });
}));

test('клиент WB: без токена — понятная ошибка not_configured', async () => {
  const before = process.env.WB_CONTENT_TOKEN;
  const before2 = process.env.WB_API_TOKEN;
  delete process.env.WB_CONTENT_TOKEN;
  delete process.env.WB_API_TOKEN;
  try {
    assert.equal(wbContent.configured(), false);
    await assert.rejects(wbContent.subjects({ name: 'книги', pauseMs: 0, fetchImpl: async () => { throw new Error('не должен вызываться'); } }), (e) => e.code === 'not_configured' && /WB_CONTENT_TOKEN/.test(e.message));
  } finally {
    if (before !== undefined) process.env.WB_CONTENT_TOKEN = before;
    if (before2 !== undefined) process.env.WB_API_TOKEN = before2;
  }
});

// ---------- сервис ----------

function setup({ records = {}, price = {}, wbCards = [], wbErrors = [], aiAnswer = null, configured = true, aiImpl = null } = {}) {
  const db = { 'kwb-drafts': [], 'kwb-settings': { markupPercent: 10, copyright: false, currency: '', dims: {} }, 'kwb-learn': [], settings: {}, ...structuredClone(records) };
  const calls = { kaspi: 0, put: [], upload: [], media: [], subjects: [], charcs: 0, ai: 0, find: 0 };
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
  };
  const fakeSharp = () => ({ rotate() { return this; }, metadata: async () => ({ width: 900, height: 1200 }) });
  const ai = aiImpl || {
    chat: async (req, system) => { calls.ai += 1; if (/предмет/i.test(system)) return JSON.stringify({ id: 0 }); if (aiAnswer instanceof Error) throw aiAnswer; return JSON.stringify(aiAnswer || {}); },
    extractJson: (t) => JSON.parse(t),
  };
  const wbApi = {
    configured: () => configured,
    status: () => (configured ? 'токен WB задан' : 'нет WB_CONTENT_TOKEN'),
    subjects: async ({ name }) => { calls.subjects.push(name); return /литератур/i.test(name) ? [{ id: 11, name: 'Художественная литература', parentId: 2, parentName: 'Книги' }, { id: 12, name: 'Детская художественная литература', parentId: 2, parentName: 'Книги' }] : []; },
    charcs: async () => { calls.charcs += 1; return CHARCS.map((c) => ({ id: c.charcID, name: c.name, subjectName: 'Художественная литература', required: Boolean(c.required), unit: c.unitName, maxCount: c.maxCount, type: c.charcType === 4 ? 'number' : c.charcType === 0 ? 'unused' : 'strings', popular: Boolean(c.popular), named: Boolean(c.existNamedField) })); },
    upload: async (cards) => { calls.upload.push(cards); return { data: null, error: false }; },
    findCards: async () => { calls.find += 1; return structuredClone(wbCards); },
    errorList: async () => structuredClone(wbErrors),
    mediaSave: async (nmId, urls) => { calls.media.push({ nmId, urls }); return { error: false }; },
    currency: async () => 'KZT',
  };
  const deps = { store, kaspiCard, priceBook, images, design: { downloadImage: async () => Buffer.from('ext') }, ai, wbApi, sharp: fakeSharp, now: () => 1_800_000_000_000 };
  const service = createKaspiWbService(deps);
  return { service, db, calls, wbApi, deps };
}

async function readyDraft(s) {
  const { draft } = await s.service.fromKaspi({}, { url: 'https://kaspi.kz/shop/p/x-166628759/' });
  await s.service.autoSubject({}, { id: draft.id });
  await s.service.saveSettings({ currency: 'KZT', dims: { length: 21, width: 14, height: 2, weightBrutto: 0.3 } });
  const chars = (await s.service.get({ id: draft.id })).draft.chars;
  await s.service.save({ id: draft.id, patch: { dims: { length: 21, width: 14, height: 2, weightBrutto: 0.3 }, description: 'Роман о Печорине.', chars: chars.map((c) => (c.id === 7 && !c.value ? { id: 7, value: 'классика' } : c)) } });
  await s.service.photos({ id: draft.id });
  return draft.id;
}

test('fromKaspi: черновик с артикулом и ценой из прайса, штрихкод из ISBN; повтор не создаёт дубль', async () => {
  const s = setup({ price: { 166628759: { sku: 'kitapent00010', basePrice: 2650 } } });
  const { draft, existing } = await s.service.fromKaspi({}, { url: 'https://kaspi.kz/shop/p/x-166628759/' });
  assert.equal(existing, false);
  assert.equal(draft.source, 'kaspi');
  assert.equal(draft.title, 'Книга Лермонтов М. Ю: Герой нашего времени');
  assert.equal(draft.brand, 'Проспект');
  assert.equal(draft.article, 'KITAPENT00010');
  assert.equal(draft.basePrice, 2650);
  assert.equal(draft.price, 2920);
  assert.equal(draft.barcode, '9785392448616');
  assert.equal(draft.images.length, 4);
  assert.equal(draft.kaspiSpecs.length, 10);
  assert.ok(draft.notes.description, 'нет описания на Kaspi — подсказка');
  const again = await s.service.fromKaspi({}, { url: '166628759' });
  assert.equal(again.existing, true);
  assert.equal(s.calls.kaspi, 1);
  assert.equal(s.db['kwb-drafts'].length, 1);
});

test('fromKaspi из закладки: страница не запрашивается, чужой код — отказ', async () => {
  const s = setup();
  const { draft } = await s.service.fromKaspi({}, { url: 'https://kaspi.kz/shop/p/x-166628759/', html: FIXTURE });
  assert.equal(draft.kaspi.via, 'browser');
  assert.equal(s.calls.kaspi, 0);
  await assert.rejects(s.service.fromKaspi({}, { url: 'https://kaspi.kz/shop/p/x-111111111/', html: FIXTURE }), /не совпадают со ссылкой/);
});

test('предмет WB: точное совпадение с категорией Kaspi, характеристики без служебных, заполнены по названиям; выбор вручную запоминается', async () => {
  const s = setup();
  const { draft } = await s.service.fromKaspi({}, { url: '166628759' });
  const r = await s.service.autoSubject({}, { id: draft.id });
  assert.equal(r.picked, true);
  assert.equal(r.draft.subjectId, 11);
  assert.equal(r.draft.subjectBy, 'search');
  assert.deepEqual(r.draft.chars.map((c) => c.id).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(r.draft.chars[0].required, true, 'обязательные сверху');
  const byId = Object.fromEntries(r.draft.chars.map((c) => [c.id, c.value]));
  assert.equal(byId[1], 'Лермонтов М. Ю');
  assert.equal(byId[4], '64');
  assert.equal(byId[8], '');
  // ручной выбор другого предмета: значения с теми же id переносятся только при том же предмете
  const chosen = await s.service.chooseSubject({}, { id: draft.id, subjectId: 12, subjectName: 'Детская художественная литература', parentName: 'Книги' });
  assert.equal(chosen.draft.subjectId, 12);
  assert.equal(chosen.draft.subjectBy, 'manual');
  assert.equal(s.db['kwb-learn'][0].subjectId, 12);
  assert.equal(s.db['kwb-learn'][0].kaspiCode, 'Fiction');
  // следующий товар той же категории Kaspi — из запомненного, без поиска
  s.db['kwb-drafts'] = [];
  const before = s.calls.subjects.length;
  const { draft: d2 } = await s.service.fromKaspi({}, { url: '166628759' });
  const r2 = await s.service.autoSubject({}, { id: d2.id });
  assert.equal(r2.draft.subjectId, 12);
  assert.equal(r2.draft.subjectBy, 'learned');
  assert.equal(s.calls.subjects.length, before);
});

test('autofill: AI заполняет только пустые; число проверяется; без AI — понятная заметка', async () => {
  const s = setup({ aiAnswer: { 7: ['русская классика', 'роман'], 8: 'нет', 1: 'Другой автор' } });
  const { draft } = await s.service.fromKaspi({}, { url: '166628759' });
  await s.service.autoSubject({}, { id: draft.id });
  const r = await s.service.autofill({}, { id: draft.id });
  const byId = Object.fromEntries(r.draft.chars.map((c) => [c.id, c.value]));
  assert.equal(byId[7], 'русская классика', 'жанр уже был заполнен по названию — AI его не трогает');
  assert.equal(byId[1], 'Лермонтов М. Ю');
  assert.equal(byId[8], '', '«нет» — не число');
  const s2 = setup({ aiAnswer: new Error('AI недоступен: нет ключа GEMINI_API_KEY') });
  const { draft: d2 } = await s2.service.fromKaspi({}, { url: '166628759' });
  await s2.service.autoSubject({}, { id: d2.id });
  const r2 = await s2.service.autofill({}, { id: d2.id });
  assert.match(r2.draft.notes.chars, /GEMINI_API_KEY/);
});

test('предпросмотр: без валюты и габаритов отправка закрыта; payload в формате cards/upload', async () => {
  const s = setup({ price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 } } });
  const { draft } = await s.service.fromKaspi({}, { url: '166628759' });
  await s.service.autoSubject({}, { id: draft.id });
  const p0 = await s.service.preview({ id: draft.id, origin: 'https://site' });
  assert.equal(p0.ready, false);
  const fields = p0.errors.map((e) => e.field);
  for (const f of ['description', 'dims', 'currency', 'images']) assert.ok(fields.includes(f), f);
  const id = await readyDraft(s);
  const p = await s.service.preview({ id, origin: 'https://site' });
  assert.deepEqual(p.errors, []);
  assert.equal(p.ready, true);
  const [card] = p.payload;
  assert.equal(card.subjectID, 11);
  const v = card.variants[0];
  assert.equal(v.vendorCode, 'KITAPENT00010');
  assert.equal(v.brand, 'Проспект');
  assert.deepEqual(v.dimensions, { length: 21, width: 14, height: 2, weightBrutto: 0.3 });
  assert.deepEqual(v.sizes, [{ price: 2920, skus: ['9785392448616'] }]);
  const ch = Object.fromEntries(v.characteristics.map((c) => [c.id, c.value]));
  assert.deepEqual(ch[1], ['Лермонтов М. Ю']);
  assert.equal(ch[4], 64);
  assert.equal(ch[5], 2025);
  assert.ok(!(8 in ch), 'пустые характеристики не отправляются');
  assert.ok(!(9 in ch), 'характеристики-поля (Наименование) не дублируются');
  assert.equal(p.photos.length, 4);
  assert.ok(p.photos.every((u) => u.startsWith(BLOB)));
  // рубли по курсу
  await s.service.saveSettings({ currency: 'RUB', rate: 6.2 });
  const pr = await s.service.preview({ id, origin: 'https://site' });
  assert.deepEqual(pr.payload[0].variants[0].sizes[0].price, 471);
  await assert.rejects(s.service.saveSettings({ currency: 'RUB', rate: '' }), /курс/);
});

test('отправка: cards/upload → «Отправлено»; проверка: нашлась → «Создана на WB» и фото; ошибка WB → «Ошибка»', async () => {
  const s = setup({ price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 } } });
  const id = await readyDraft(s);
  const sent = await s.service.submit({ id, origin: 'https://site' });
  assert.equal(sent.draft.status, 'sent');
  assert.equal(s.calls.upload.length, 1);
  assert.equal(s.calls.upload[0][0].variants[0].vendorCode, 'KITAPENT00010');
  await assert.rejects(s.service.submit({ id, origin: 'https://site' }), /уже отправлена/);
  await assert.rejects(s.service.save({ id, patch: { title: 'x' } }), /уже отправлена/);
  // WB ещё не создал — ждём
  const wait = await s.service.check({ id, origin: 'https://site' });
  assert.equal(wait.draft.status, 'sent');
  assert.match(wait.draft.notes.wait, /30 минут/);
  // карточка появилась
  s.wbApi.findCards = async () => [{ nmId: 555, vendorCode: 'kitapent00010', title: 'Герой нашего времени', photos: [], skus: [] }];
  const done = await s.service.check({ id, origin: 'https://site' });
  assert.equal(done.draft.status, 'created');
  assert.equal(done.draft.nmId, 555);
  assert.ok(done.draft.photosAt > 0);
  assert.equal(s.calls.media.length, 1);
  assert.equal(s.calls.media[0].nmId, 555);
  assert.equal(s.calls.media[0].urls.length, 4);
  await s.service.check({ id, origin: 'https://site' });
  assert.equal(s.calls.media.length, 1, 'фото загружаются один раз — существующие фото WB не перезаписываются');
});

test('ошибка WB из списка несозданных; повторная отправка после правки', async () => {
  const s = setup({
    price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 } },
    wbErrors: [
      { batchUUID: 'old', vendorCodes: ['KITAPENT00010'], errors: { KITAPENT00010: ['старая ошибка'] }, updatedAt: '2020-01-01T00:00:00Z' },
      { batchUUID: 'new', vendorCodes: ['KITAPENT00010'], errors: { KITAPENT00010: ['Недопустимый бренд', 'Описание слишком длинное'] }, updatedAt: new Date(1_800_000_000_000).toISOString() },
    ],
  });
  const id = await readyDraft(s);
  await s.service.submit({ id, origin: 'https://site' });
  const r = await s.service.check({ id, origin: 'https://site' });
  assert.equal(r.draft.status, 'error');
  assert.equal(r.draft.error, 'Недопустимый бренд; Описание слишком длинное');
  const fixed = await s.service.save({ id, patch: { brand: 'Проспект' } });
  assert.equal(fixed.draft.status, 'draft');
  await s.service.submit({ id, origin: 'https://site' });
  assert.equal(s.calls.upload.length, 2);
});

test('артикул уже есть на WB — карточка не создаётся; без токена — отказ в предпросмотре', async () => {
  const s = setup({ price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 } }, wbCards: [{ nmId: 777, vendorCode: 'KITAPENT00010', title: 'x', photos: [], skus: [] }] });
  const id = await readyDraft(s);
  await assert.rejects(s.service.submit({ id, origin: 'https://site' }), (e) => e.code === 'wb_exists' && /777/.test(e.message));
  assert.equal(s.calls.upload.length, 0);
  assert.equal((await s.service.get({ id })).draft.status, 'draft');
  const s2 = setup({ configured: false });
  const { draft } = await s2.service.fromKaspi({}, { url: '166628759' });
  await assert.rejects(s2.service.autoSubject({}, { id: draft.id }), (e) => e.code === 'not_configured');
  const pv = await s2.service.preview({ id: draft.id, origin: 'https://site' });
  assert.ok(pv.errors.some((e) => e.field === 'token'));
});

test('cron проверяет только отправленные карточки', async () => {
  const s = setup({ price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 } } });
  const id = await readyDraft(s);
  assert.deepEqual(await s.service.cron({ origin: 'https://site' }), { pending: 0, checked: 0 });
  await s.service.submit({ id, origin: 'https://site' });
  s.wbApi.findCards = async () => [{ nmId: 9, vendorCode: 'KITAPENT00010', title: '', photos: [], skus: [] }];
  const r = await s.service.cron({ origin: 'https://site' });
  assert.equal(r.checked, 1);
  assert.equal(r.results[0].status, 'created');
});

test('фото для WB: маленькое фото дополняется до 900×1200, большое не меняется', async () => {
  const s = setup();
  const svc = createKaspiWbService({ store: { getValue: async (k, f) => f, set: async () => ({}) }, kaspiCard: {}, priceBook: {}, images: imagesReal, design: {}, ai: {}, wbApi: s.wbApi });
  const small = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#cc0000' } }).png().toBuffer();
  const out = await sharp(await svc.__test.wbJpeg(small)).metadata();
  assert.equal(out.format, 'jpeg');
  assert.ok(out.width >= 700 && out.height >= 900, `${out.width}×${out.height}`);
  const big = await sharp({ create: { width: 900, height: 1200, channels: 3, background: '#00cc00' } }).jpeg().toBuffer();
  const out2 = await sharp(await svc.__test.wbJpeg(big)).metadata();
  assert.deepEqual([out2.width, out2.height], [900, 1200]);
});

test('одинаковый артикул в двух черновиках: сохранение не блокируется, предпросмотр показывает ошибку', async () => {
  const s = setup({ price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 }, 222222222: { sku: 'KITAPENT00010', basePrice: 1000 } } });
  const id = await readyDraft(s);
  const { draft: other } = await s.service.fromKaspi({}, { url: '222222222', html: FIXTURE.replace(/166628759/g, '222222222') });
  assert.equal(other.article, 'KITAPENT00010', 'прайс дал тот же артикул');
  await s.service.save({ id: other.id, patch: { title: 'Другая книга', article: 'KITAPENT00010' } }); // артикул не менялся — можно
  const pv = await s.service.preview({ id, origin: 'https://site' });
  assert.ok(pv.errors.some((e) => e.field === 'article' && /Другая книга/.test(e.message)));
  await assert.rejects(s.service.submit({ id, origin: 'https://site' }), /уже в другом черновике/);
  await s.service.save({ id: other.id, patch: { article: 'KITAPENT00099' } });
  await assert.rejects(s.service.save({ id, patch: { article: 'KITAPENT00099' } }), /уже в другом черновике/);
  const pv2 = await s.service.preview({ id, origin: 'https://site' });
  assert.deepEqual(pv2.errors, []);
});

test('штрихкод из ISBN: ISBN-13 как есть, верный ISBN-10 → EAN-13 978…, неверный — пусто', () => {
  assert.equal(isbnBarcode('978-5-392-44861-6'), '9785392448616');
  assert.equal(isbnBarcode('9965-07-369-4'), '9789965073694');
  assert.equal(isbnBarcode('0-306-40615-2'), '9780306406157');
  assert.equal(isbnBarcode('9965-07-369-5'), '', 'неверная контрольная цифра ISBN-10');
  assert.equal(isbnBarcode('12345'), '');
});

// ---------- автодобавление ----------

const LONG_TITLE_HTML = FIXTURE.replace(/Книга Лермонтов М\. Ю: Герой нашего времени/g, 'Сборник заданий И.П Рустюмова., С.Т Рустюмова: Математикадан ҰБТ дайындық тренажеры');

function smartAi(calls = [], dimsAnswer = '{"length":14,"width":21,"height":2.2,"weightBrutto":0.31}') {
  return {
    chat: async (req, system) => {
      calls.push(system.slice(0, 40));
      if (/габариты/i.test(system)) return dimsAnswer;
      if (/предмет/i.test(system)) return '{"id":0}';
      if (/названия товаров/i.test(system)) return 'Математикадан ҰБТ дайындық тренажеры Рустюмова';
      if (/описание товара/i.test(system)) return 'Сборник заданий для подготовки к ЕНТ по математике. '.repeat(8);
      return JSON.stringify({ 7: ['классика'] });
    },
    extractJson: (t) => JSON.parse(t),
  };
}

test('автодобавление: без валюты очередь не принимает ссылки; общих габаритов больше не нужно', async () => {
  const s = setup();
  await assert.rejects(s.service.enqueue({ urls: ['166628759'] }), /валюту цен/);
  await s.service.saveSettings({ currency: 'KZT', dims: { length: 21, width: 14, height: 2, weightBrutto: 0.3 } });
  const r = await s.service.enqueue({ urls: ['166628759', 'не ссылка', '166628759'] });
  assert.equal(r.added, 1);
  assert.deepEqual(r.invalid, ['не ссылка']);
  assert.equal(r.skipped[0].reason, 'уже в очереди');
  assert.equal(r.counts.active, 1);
});

test('автодобавление: ссылка → Kaspi → предмет → характеристики → AI-описание → фото → отправка на WB без единого клика', async () => {
  const aiCalls = [];
  const s = setup({ price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 } }, aiImpl: smartAi(aiCalls) });
  await s.service.saveSettings({ currency: 'KZT', dims: { length: 21, width: 14, height: 2, weightBrutto: 0.3 } });
  await s.service.enqueue({ urls: ['https://kaspi.kz/shop/p/x-166628759/'] });
  const r = await s.service.autoStep({}, { origin: 'https://site' });
  assert.equal(r.busy, false);
  assert.equal(r.steps, 7, 'fetch, subject, fill, finish, dims, photos, send');
  const job = r.jobs[0];
  assert.equal(job.stage, 'sent', job.message);
  assert.equal(s.calls.upload.length, 1);
  const d = (await s.service.get({ id: job.draftId })).draft;
  assert.equal(d.status, 'sent');
  assert.match(d.description, /Сборник заданий для подготовки/);
  assert.match(d.notes.description, /написал AI/);
  assert.ok(d.images.every((u) => u.startsWith(BLOB)));
  assert.deepEqual(d.dims, { length: 21, width: 14, height: 3, weightBrutto: 0.31 }, 'свои габариты карточки: стороны по убыванию, целые см');
  assert.equal(d.dimsBy, 'ai');
  assert.deepEqual(s.calls.upload[0][0].variants[0].dimensions, { length: 21, width: 14, height: 3, weightBrutto: 0.31 });
  assert.equal(s.db['kwb-runner'].until, 0, 'аренда исполнителя снята');
  const again = await s.service.autoStep({}, { origin: 'https://site' });
  assert.equal(again.idle, true);
  // тот же товар второй раз — не ставится, он уже на WB
  const dup = await s.service.enqueue({ urls: ['166628759'] });
  assert.equal(dup.added, 0);
  assert.match(dup.skipped[0].reason, /уже отправлен/);
});

test('автодобавление: ошибка предпросмотра (нет артикула) — «Нужно поправить», после правки — «Повторить» и отправка', async () => {
  const s = setup({ price: {}, aiImpl: smartAi() });
  await s.service.saveSettings({ currency: 'KZT', dims: { length: 21, width: 14, height: 2, weightBrutto: 0.3 } });
  await s.service.enqueue({ urls: ['166628759'] });
  const r = await s.service.autoStep({}, { origin: 'https://site' });
  const job = r.jobs[0];
  assert.equal(job.stage, 'attention');
  assert.match(job.message, /артикул/i, 'артикула нет в прайсе — без него не отправить');
  assert.equal(s.calls.upload.length, 0);
  await s.service.save({ id: job.draftId, patch: { article: 'KITAPENT00077', price: 3000 } });
  const retry = await s.service.queueRetry({ id: job.id });
  assert.equal(retry.job.stage, 'subject');
  const r2 = await s.service.autoStep({}, { origin: 'https://site' });
  assert.equal(r2.jobs[0].stage, 'sent', r2.jobs[0].message);
  assert.equal(s.calls.upload[0][0].variants[0].vendorCode, 'KITAPENT00077');
  const cleared = await s.service.queueClear();
  assert.equal(cleared.counts.all, 0);
});

test('автодобавление: название длиннее 60 — AI-вариант вместо обрезанного', async () => {
  const s = setup({ price: { 154037693: { sku: 'KITAPENT00088', basePrice: 3517 } }, aiImpl: smartAi() });
  const { draft } = await s.service.fromKaspi({}, { url: '154037693', html: LONG_TITLE_HTML.replace(/166628759/g, '154037693') });
  assert.equal(draft.title.length <= 60, true);
  assert.match(draft.notes.title, /сокращено/);
  const r = await s.service.autoFinish({}, { id: draft.id });
  assert.equal(r.draft.title, 'Математикадан ҰБТ дайындық тренажеры Рустюмова');
  assert.deepEqual(r.fixed.sort(), ['description', 'title']);
});

test('автодобавление: Kaspi не отдал страницу — 3 попытки, потом «Ошибка» с подсказкой про закладку; занятый исполнитель не мешает', async () => {
  const s = setup({ aiImpl: smartAi() });
  await s.service.saveSettings({ currency: 'KZT', dims: { length: 21, width: 14, height: 2, weightBrutto: 0.3 } });
  await s.service.enqueue({ urls: ['166628759'] });
  s.db['kwb-runner'] = { until: 1_800_000_000_000 + 10_000, by: 'other' };
  const busy = await s.service.autoStep({}, {});
  assert.equal(busy.busy, true);
  s.db['kwb-runner'] = { until: 0 };
  const err = Object.assign(new Error('Kaspi не отдал серверу страницу товара'), { code: 'kaspi_unavailable' });
  const svc = createKaspiWbService({ ...s.deps, kaspiCard: { ...s.deps.kaspiCard, fetchProduct: async () => { throw err; } } });
  let last;
  for (let i = 0; i < 3; i += 1) last = await svc.autoStep({}, {});
  const job = last.jobs[0];
  assert.equal(job.stage, 'failed');
  assert.match(job.message, /закладку «→ WB»/);
});

test('габариты у каждой карточки свои: с Kaspi сохраняются, недостающее — AI, старые общие — пересчитываются, бред AI — «Нужно поправить»', async () => {
  const s = setup({ aiImpl: smartAi([], '{"length":3,"width":11,"height":16,"weightBrutto":0.02}') });
  // вес есть на Kaspi — остаётся, стороны оценивает AI
  const withWeight = FIXTURE.replace('"specifications":[', '"specifications":[{"code":"g","name":"Общие","features":[{"code":"weight","name":"Вес","featureValues":[{"value":"350 г"}]}]},');
  assert.ok(withWeight !== FIXTURE);
  const { draft } = await s.service.fromKaspi({}, { url: '166628759', html: withWeight });
  assert.equal(draft.dimsBy, 'kaspi');
  assert.equal(draft.dims.weightBrutto, 0.35);
  const r = await s.service.aiDims({}, { id: draft.id, fillOnly: true });
  assert.deepEqual(r.draft.dims, { length: 16, width: 11, height: 3, weightBrutto: 0.35 });
  assert.match(r.draft.notes.dims, /оценены AI/);
  // кнопка «Оценить AI» заменяет все значения
  const all = await s.service.aiDims({}, { id: draft.id });
  assert.equal(all.draft.dims.weightBrutto, 0.02);
  // ручная правка — «вручную», заметка снимается
  const manual = await s.service.save({ id: draft.id, patch: { dims: { length: 20, width: 13, height: 2, weightBrutto: 0.4 } } });
  assert.equal(manual.draft.dimsBy, 'manual');
  assert.equal(manual.draft.notes.dims, undefined);
  // неправдоподобный ответ AI → ошибка, черновик не меняется
  const bad = setup({ aiImpl: smartAi([], '{"length":900,"width":90,"height":50,"weightBrutto":20}') });
  const { draft: d2 } = await bad.service.fromKaspi({}, { url: '166628759' });
  await assert.rejects(bad.service.aiDims({}, { id: d2.id }), /неправдоподобные/);
  // настройки больше не хранят общих габаритов и не подставляют их в новые черновики
  const st = await bad.service.saveSettings({ currency: 'KZT', dims: { length: 90, width: 90, height: 50, weightBrutto: 20 } });
  assert.equal(st.settings.dims, undefined);
  const { draft: d3 } = await bad.service.fromKaspi({}, { url: '222222222', html: FIXTURE.replace(/166628759/g, '222222222') });
  assert.deepEqual(d3.dims, { length: null, width: null, height: null, weightBrutto: null });
});

test('очередь: старые черновики с общими габаритами из настроек получают свои (AI), а если AI не смог — «Нужно поправить»', async () => {
  const s = setup({ price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 } }, aiImpl: smartAi() });
  await s.service.saveSettings({ currency: 'KZT' });
  const { draft } = await s.service.fromKaspi({}, { url: '166628759' });
  s.db['kwb-drafts'][0].dims = { length: 90, width: 90, height: 50, weightBrutto: 20 }; // как было при общих настройках
  delete s.db['kwb-drafts'][0].dimsBy;
  await s.service.enqueue({ urls: ['166628759'] });
  const r = await s.service.autoStep({}, { origin: 'https://site' });
  assert.equal(r.jobs[0].stage, 'sent', r.jobs[0].message);
  assert.deepEqual((await s.service.get({ id: draft.id })).draft.dims, { length: 21, width: 14, height: 3, weightBrutto: 0.31 });
  const f = setup({ price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 } }, aiImpl: smartAi([], 'не json') });
  await f.service.saveSettings({ currency: 'KZT' });
  await f.service.enqueue({ urls: ['166628759'] });
  const r2 = await f.service.autoStep({}, { origin: 'https://site' });
  assert.equal(r2.jobs[0].stage, 'attention');
  assert.match(r2.jobs[0].message, /габариты и вес/);
});

test('бренд не найден на WB → карточка сама уходит заново без бренда, бренд запоминается для следующих товаров', async () => {
  const s = setup({
    price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 }, 222222222: { sku: 'KITAPENT00011', basePrice: 1000 } },
    wbErrors: [{ batchUUID: 'b', vendorCodes: ['KITAPENT00010'], errors: { KITAPENT00010: ['Бренд «Проспект» не найден'] }, updatedAt: new Date(1_800_000_000_000).toISOString() }],
  });
  const id = await readyDraft(s);
  await s.service.submit({ id, origin: 'https://site' });
  assert.equal(s.calls.upload[0][0].variants[0].brand, 'Проспект');
  const r = await s.service.check({ id, origin: 'https://site' });
  assert.equal(r.resent, true);
  assert.equal(r.draft.status, 'sent');
  assert.equal(r.draft.brand, '');
  assert.equal(r.draft.kaspiBrand, 'Проспект');
  assert.match(r.draft.notes.brand, /без бренда/);
  assert.equal(s.calls.upload.length, 2);
  assert.ok(!('brand' in s.calls.upload[1][0].variants[0]), 'вторая отправка — без бренда');
  assert.deepEqual(s.db['kwb-brand-missing'], ['проспект']);
  // ошибка от первой отправки в списке WB больше не считается (бренда в карточке уже нет)
  const again = await s.service.check({ id, origin: 'https://site' });
  assert.equal(again.draft.status, 'sent');
  assert.equal(s.calls.upload.length, 2);
  // следующий товар с тем же брендом — сразу без бренда
  const { draft: next } = await s.service.fromKaspi({}, { url: '222222222', html: FIXTURE.replace(/166628759/g, '222222222') });
  assert.equal(next.brand, '');
  assert.equal(next.kaspiBrand, 'Проспект');
  assert.match(next.notes.brand, /нет на WB/);
});

test('старые «Ошибки» из-за бренда переотправляет крон; без автоотправки — бренд убирается, отправка по кнопке', async () => {
  const s = setup({ price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 } } });
  const id = await readyDraft(s);
  await s.service.submit({ id, origin: 'https://site' });
  const row = s.db['kwb-drafts'].find((x) => x.id === id);
  row.status = 'error';
  row.error = 'Бренд «Проспект» не найден';
  const r = await s.service.cron({ origin: 'https://site' });
  assert.equal(r.checked, 1);
  assert.equal(r.results[0].status, 'sent');
  assert.equal(s.calls.upload.length, 2);
  const m = setup({ price: { 166628759: { sku: 'KITAPENT00010', basePrice: 2650 } }, wbErrors: [{ vendorCodes: ['KITAPENT00010'], errors: { KITAPENT00010: ['Бренд «Проспект» не найден'] }, updatedAt: '' }] });
  const id2 = await readyDraft(m);
  await m.service.saveSettings({ autoSend: false });
  await m.service.submit({ id: id2, origin: 'https://site' });
  const c = await m.service.check({ id: id2, origin: 'https://site' });
  assert.equal(c.resent, false);
  assert.equal(c.draft.status, 'error');
  assert.equal(c.draft.brand, '');
  assert.match(c.draft.error, /нажмите «На WB»/);
  assert.equal(m.calls.upload.length, 1);
});

test('скорость: за один запрос очередь ведёт до 3 товаров параллельно, ничего не теряя, и берёт следующие', async () => {
  const codes = ['166628759', '222222201', '222222202', '222222203', '222222204'];
  const price = Object.fromEntries(codes.map((c, i) => [c, { sku: `KITAPENT0020${i}`, basePrice: 1000 + i * 10 }]));
  const s = setup({ price });
  let inAi = 0;
  let maxAi = 0;
  const base = smartAi();
  const ai = {
    ...base,
    chat: async (...a) => {
      inAi += 1; maxAi = Math.max(maxAi, inAi);
      await new Promise((r) => setTimeout(r, 5));
      inAi -= 1;
      return base.chat(...a);
    },
  };
  const svc = createKaspiWbService({
    ...s.deps,
    ai,
    kaspiCard: { ...s.deps.kaspiCard, fetchProduct: async (code) => kaspiCardReal.parseHtml(FIXTURE.replace(/166628759/g, code), { code }) },
  });
  await svc.saveSettings({ currency: 'KZT' });
  await svc.enqueue({ urls: codes });
  const r = await svc.autoStep({}, { origin: 'https://site' });
  assert.equal(r.counts.sent, 5, r.jobs.map((j) => `${j.code}: ${j.message}`).join('\n'));
  assert.equal(r.steps, 35, '7 шагов × 5 товаров за один запрос');
  assert.equal(s.db['kwb-drafts'].length, 5, 'параллельные записи черновиков не затирают друг друга');
  assert.ok(s.db['kwb-drafts'].every((d) => d.status === 'sent' && d.images.every((u) => u.startsWith(BLOB))));
  assert.deepEqual(new Set(s.calls.upload.map((c) => c[0].variants[0].vendorCode)), new Set(codes.map((c, i) => `KITAPENT0020${i}`)));
  assert.equal(maxAi, 3, 'три товара одновременно');
  assert.equal(s.db['kwb-queue'].filter((j) => j.stage === 'sent').length, 5, 'итоги всех шагов записаны в очередь');
});

test('скорость: все фото товара готовятся за один шаг (пачками параллельно), а не по 4', async () => {
  const s = setup();
  const { draft } = await s.service.fromKaspi({}, { url: '166628759' });
  const many = Array.from({ length: 15 }, (_, i) => `https://resources.cdn-kaspi.kz/img/m/p/h${i}/x${i}.jpg?format=gallery-large`);
  s.db['kwb-drafts'][0].images = many;
  const r = await s.service.photos({ id: draft.id });
  assert.equal(r.converted, 15);
  assert.equal(r.left, 0);
  assert.equal(s.calls.put.length, 15);
});

test('скорость: шаг очереди не переживёт запрос — ожидания внутри урезаются до оставшегося времени', async () => {
  const { timed, withDeadline } = require('../lib/cards/steps');
  const t = Date.now();
  await assert.rejects(
    withDeadline(Date.now() + 300, () => timed('медленный шаг', () => new Promise((r) => setTimeout(r, 5000)), { budget: 20000 })),
    (e) => e.code === 'step_timeout' && /1 с/.test(e.message),
  );
  assert.ok(Date.now() - t < 2000, 'не ждём 20 с');
  // вне очереди бюджет прежний
  assert.equal(await timed('быстрый', async () => 7, { budget: 20000 }), 7);
});
