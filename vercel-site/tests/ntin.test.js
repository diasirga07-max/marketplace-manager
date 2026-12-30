'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const codes = require('../lib/ntin/codes');
const match = require('../lib/ntin/match');
const builder = require('../lib/ntin/builder');
const kaspi = require('../lib/ntin/kaspi-nct');
const nkt = require('../lib/ntin/nkt');
const products = require('../lib/ntin/products');
const store = require('../lib/ntin/store');
const service = require('../lib/ntin/service');

// ---------- codes ----------

test('EAN-13: контрольная цифра, ISBN-10 → 13, NTIN', () => {
  assert.equal(codes.validEan13('9785699815272'), true);
  assert.equal(codes.validEan13('9785699815273'), false);
  assert.equal(codes.validEan13('978569981527'), false);
  assert.equal(codes.validNtin('0200256359062'), true);
  assert.equal(codes.validNtin('0200325650984'), true);
  assert.equal(codes.toEan13('978-5-699-81527-2'), '9785699815272');
  assert.equal(codes.toEan13('5-699-81527-X'), '');
  assert.equal(codes.toEan13('0-306-40615-2'), '9780306406157');
  assert.equal(codes.kaspiBarcodeOk('0200256359062'), true);
  assert.equal(codes.kaspiBarcodeOk('123'), false);
});

test('ISBN: сгенерированные разделом карточек 978-601 не передаются', () => {
  const withCheck = (d12) => d12 + codes.checkDigit(d12);
  const generated = withCheck('978601000000');
  const real = withCheck('978601000001');
  const gen = new Set([generated]);
  assert.equal(codes.validEan13(generated), true);
  assert.equal(codes.realIsbn(generated, { generated: gen, source: 'wb' }), '');
  // настоящий казахстанский ISBN с WB — принимается
  assert.equal(codes.realIsbn(real, { generated: gen, source: 'wb' }), real);
  // список сгенерированных не прочитан: 978-601 с нашей карточки Kaspi подозрителен
  assert.equal(codes.realIsbn(generated, { generated: null, source: 'kaspi' }), '');
  assert.equal(codes.realIsbn('9785699815272', { generated: null, source: 'kaspi' }), '9785699815272');
  // не книжный EAN — не ISBN
  assert.equal(codes.realIsbn('4607001771234'), '');
});

// ---------- match ----------

test('нормализация названий: регистр, ё, кавычки, «Книга:», «Кітап»', () => {
  assert.equal(match.normalize('Книга: «Мастер и Маргарита»'), 'мастер и маргарита');
  assert.equal(match.normalize('Кітап: Ёлка  "зелёная"'), 'елка зеленая');
  assert.equal(match.similarity('Книга: Мастер и Маргарита', 'МАСТЕР И МАРГАРИТА'), 1);
  assert.ok(match.similarity('Мастер и Маргарита', 'Собачье сердце') < 0.6);
});

test('решение по названию: выше порога (80 %) — авто; 50–80 % — выбор; ниже 50 % — нет в НКТ', () => {
  const items = [
    { ntin: '0200256359062', nameRu: 'Книга: Мастер и Маргарита, Булгаков М.' },
    { ntin: '0200000000001', nameRu: 'Собачье сердце' },
  ];
  const auto = match.decide({ name: 'Мастер и Маргарита', author: 'Булгаков Михаил' }, items);
  assert.equal(auto.decision, 'auto');
  assert.equal(auto.pick.ntin, '0200256359062');
  assert.match(auto.reason, /схожесть \d+%/);
  // автор в названии карточки чужой — схожесть падает (≈70 %) → выбор
  assert.equal(match.decide({ name: 'Мастер и Маргарита', author: 'Иванов Иван' }, items).decision, 'choice');
  // одинаковые названия выше порога — авто, даже если автор не совпал (автор решает только между несколькими)
  assert.equal(match.decide({ name: 'Мастер и Маргарита', author: 'Иванов Иван' }, [{ ntin: '0200256359062', nameRu: 'Мастер и Маргарита' }]).decision, 'auto');
  // порог из настроек: 99 % — уже выбор
  assert.equal(match.decide({ name: 'Мастер и Маргарита' }, [{ ntin: '0200325650984', nameRu: 'Мастер и Маргарита (комментарии)' }], { threshold: 99 }).decision, 'choice');
  // 60–80 % → выбор
  const mid = match.decide({ name: 'Мастер и Маргарита' }, [{ ntin: '0200256359062', nameRu: 'Мастер и Маргарита. Булгаков М.А.' }]);
  assert.equal(mid.decision, 'choice');
  assert.ok(mid.candidates[0].score >= 0.6 && mid.candidates[0].score <= 0.8);
  // 50–60 % → тоже выбор, ниже 50 % → нет в НКТ
  const low = match.decide({ name: 'Мастер и Маргарита' }, [{ ntin: '0200256359062', nameRu: 'Мастер Маргарита роман классика проза СССР' }]);
  assert.equal(low.decision, 'choice');
  assert.ok(low.candidates[0].score >= 0.5 && low.candidates[0].score < 0.6, String(low.candidates[0].score));
  // в «Нужен выбор» первым — лучший по тем же признакам
  const same = { nameRu: 'Мастер и Маргарита. Булгаков М.А.' };
  const order = match.decide({ name: 'Мастер и Маргарита', publisher: 'Эксмо' }, [{ ...same, ntin: 'C1' }, { ...same, ntin: 'C2', gtin: '9785699815272' }, { ...same, ntin: 'C3', brand: 'ЭКСМО' }]);
  assert.deepEqual(order.candidates.map((c) => c.ntin), ['C3', 'C2', 'C1']);
  // выключенная автопривязка → выбор
  assert.equal(match.decide({ name: 'Мастер и Маргарита' }, items.slice(0, 1), { autoName: false }).decision, 'choice');
  // ничего похожего → none
  assert.equal(match.decide({ name: 'Гарри Поттер и философский камень' }, items).decision, 'none');
});

test('несколько выше порога: схожесть → автор → издательство → язык → GTIN → свежая', () => {
  const base = { nameRu: 'Мастер и Маргарита' };
  const pick = (product, list) => match.decide(product, list).pick.ntin;
  // одинаковая схожесть, у одной совпал автор
  assert.equal(pick({ name: 'Мастер и Маргарита', author: 'Булгаков' }, [
    { ...base, ntin: 'A1' }, { ...base, ntin: 'A2', brand: 'Булгаков' },
  ]), 'A2');
  // автор одинаково, совпало издательство
  assert.equal(pick({ name: 'Мастер и Маргарита', publisher: 'Эксмо' }, [
    { ...base, ntin: 'P1', brand: 'АСТ' }, { ...base, ntin: 'P2', brand: 'ЭКСМО' },
  ]), 'P2');
  // язык: казахское издание
  assert.equal(pick({ name: 'Абай жолы', language: 'Казахский' }, [
    { ntin: 'L1', nameRu: 'Abai zholy' }, { ntin: 'L2', nameRu: 'Абай жолы' },
  ]), 'L2');
  // у одной есть GTIN
  assert.equal(pick({ name: 'Мастер и Маргарита' }, [{ ...base, ntin: 'G1' }, { ...base, ntin: 'G2', gtin: '9785699815272' }]), 'G2');
  // всё равно — самая свежая
  const fresh = match.decide({ name: 'Мастер и Маргарита' }, [{ ...base, ntin: 'F1', updatedAt: 1000 }, { ...base, ntin: 'F2', updatedAt: 5000 }]);
  assert.equal(fresh.pick.ntin, 'F2');
  assert.match(fresh.reason, /2 карточек — выбрана по признаку «свежее»/);
  // максимальная схожесть важнее всего
  assert.equal(pick({ name: 'Мастер и Маргарита', author: 'Булгаков' }, [{ ...base, ntin: 'S1' }, { ntin: 'S2', nameRu: 'Мастер и Маргарита роман', brand: 'Булгаков' }]), 'S1');
});

// ---------- builder ----------

test('тело заявки НКТ для книги: ОКТРУ/ТН ВЭД по умолчанию, measure, gtin только настоящий', () => {
  const schema = [
    { code: 'name_ru', nameRu: 'Наименование', isRequired: true },
    { code: 'a4282e5d', nameRu: 'Наименование производителя', isRequired: true },
    { code: 'gov_attr', nameRu: 'Гос', isRequired: true, isGov: true },
  ];
  const r = builder.buildRequest({ sku: 'KITAPENT00016', name: 'Булгаков М.: Мастер и Маргарита', author: 'Булгаков Михаил Афанасьевич', publisher: 'АСТ', country: 'Россия', isbn: '9785699815272' }, { schema, nameKk: '' });
  assert.equal(r.body.oktru, builder.BOOK_OKTRU);
  assert.equal(r.body.autoPublication, true);
  assert.equal(r.body.isGov, false);
  const a = Object.fromEntries(r.body.attributes.map((x) => [x.code, x.value !== undefined ? x.value : x.attributes]));
  assert.equal(a.name_ru, 'Книга «Мастер и Маргарита», Булгаков М. А.');
  assert.equal(a.name_kk, '«Мастер и Маргарита» кітабы, Булгаков М. А.');
  assert.equal(a.short_name_ru, 'Мастер и Маргарита');
  assert.equal(a.country, 'RU');
  assert.equal(a.tnved, '4901990000');
  assert.deepEqual(a.measure, [{ code: 'measure_unit', value: '796' }, { code: 'quantity', value: '1' }]);
  assert.equal(a.a4282e5d, 'АСТ');
  assert.equal(a.article, 'KITAPENT00016');
  assert.equal(a.gtin, '9785699815272');
  assert.equal(a.gov_attr, undefined);
  assert.deepEqual(r.missing, []);
  const noIsbn = builder.buildRequest({ sku: 'X', name: 'Сказки', country: 'KZ' });
  assert.equal(noIsbn.body.attributes.some((x) => x.code === 'gtin'), false);
});

test('тело заявки: комплект → 839, нет страны → нужны данные, не книга без похожих → нужна категория', () => {
  const set = builder.buildRequest({ sku: 'S', name: 'Гарри Поттер. Комплект из 7 книг', country: 'GB' });
  assert.equal(set.fields.measure_unit, '839');
  const noCountry = builder.buildRequest({ sku: 'S', name: 'Сказки' });
  assert.deepEqual(noCountry.missing.map((m) => m.code), ['country']);
  const notBook = builder.buildRequest({ sku: 'S', name: 'Ручка шариковая', isBook: false, country: 'CN' });
  assert.equal(notBook.needCategory, true);
  const fromSimilar = builder.buildRequest({ sku: 'S', name: 'Ручка шариковая', isBook: false }, { similar: { categoryCode: '1111-0001-0001-100000001', tnved: '9608101000', country: 'CN' } });
  assert.equal(fromSimilar.needCategory, false);
  assert.equal(fromSimilar.fields.country, 'CN');
  assert.equal(fromSimilar.fields.tnved, '9608101000');
  const kz = builder.buildRequest({ sku: 'S', name: 'Абай жолы', author: 'Әуезов Мұхтар', language: 'Казахский', country: 'KZ' });
  assert.equal(kz.fields.name_kk, '«Абай жолы» кітабы, Әуезов М.');
  assert.equal(builder.countryCode('Китай'), 'CN');
  assert.equal(builder.countryCode('kz'), 'KZ');
});

// ---------- Kaspi ----------

test('Kaspi /nct: пачки по 50 и разбор статусов', async () => {
  assert.equal(kaspi.chunks(Array.from({ length: 120 }, (_, i) => i)).map((c) => c.length).join(','), '50,50,20');
  assert.equal(kaspi.interpret('OK').state, 'done');
  assert.equal(kaspi.interpret('ALREADY_ADDED').state, 'done');
  assert.equal(kaspi.interpret('NOT_FOUND').state, 'retry');
  assert.equal(kaspi.interpret('MASTER_SKU_NOT_FOUND').state, 'sku');
  assert.equal(kaspi.interpret('FOUND_MULTIPLE').state, 'error');
  process.env.KASPI_API_TOKEN = 'test-token-xyz';
  let sent = null;
  const res = await kaspi.sendBatch([{ masterSku: 'KITAPENT00016', barcode: '0200256359062' }], {
    fetchImpl: async (url, init) => { sent = { url, init }; return new Response(JSON.stringify({ merchantUid: '30418106', items: [{ masterSku: 'KITAPENT00016', barcode: '0200256359062', status: 'OK' }] }), { status: 200 }); },
  });
  assert.match(sent.url, /\/nct$/);
  assert.equal(sent.init.headers['Content-Type'], 'application/vnd.api+json');
  assert.equal(sent.init.headers['X-Auth-Token'], 'test-token-xyz');
  assert.deepEqual(JSON.parse(sent.init.body), { items: [{ masterSku: 'KITAPENT00016', barcode: '0200256359062' }] });
  assert.equal(res.items[0].status, 'OK');
  await assert.rejects(kaspi.sendBatch([{ masterSku: 'A', barcode: '0200256359062' }], { fetchImpl: async () => new Response('{"message":"forbidden"}', { status: 403 }) }), /Kaspi Кассой/);
  delete process.env.KASPI_API_TOKEN;
});

// ---------- НКТ ----------

test('НКТ: разбор карточки поиска и выбор последней активной по GTIN', () => {
  const card = nkt.normalizeCard({ id: 33006431, ntin: '0200256359062', gtin: '9785699815272', nameRu: '  Книга: Мастер и Маргарита ', fullCategoryCode: '1028-0001-0001-100008367', categoryNameRuL4: 'Печатные книги', updatedAt: 1769601825, attributes: [{ code: 'tnved', value: '4901990000' }, { code: 'country', value: 'RU' }, { code: 'a4282e5d', value: 'Эксмо' }] });
  assert.equal(card.nameRu, 'Книга: Мастер и Маргарита');
  assert.equal(card.tnved, '4901990000');
  assert.equal(card.country, 'RU');
  assert.equal(card.manufacturer, 'Эксмо');
  assert.equal(card.url, 'https://nationalcatalog.kz/product/33006431');
  assert.equal(card.updatedAt, 1769601825000);
  const a = { ntin: '1', active: true, updatedAt: 10 };
  const b = { ntin: '2', active: true, updatedAt: 20 };
  assert.equal(nkt.pickLatest([a, b]).ntin, '2');
  assert.equal(nkt.pickLatest([a, { ...b, updatedAt: 10 }]), null);
  assert.equal(nkt.pickLatest([a, { ...b, active: false }]).ntin, '1');
  assert.equal(nkt.__test.flattenSchema([{ code: 'measure', isRequired: true, attributes: [{ code: 'measure_unit', isRequired: true }] }]).find((x) => x.code === 'measure_unit').parent, 'measure');
});

test('НКТ: ключ не попадает в текст ошибки', () => {
  process.env.NKT_API_KEY = 'secret-key-123';
  assert.equal(nkt.__test.redact('bad key secret-key-123 X-API-KEY: secret-key-123'), 'bad key *** X-API-KEY: ***');
  delete process.env.NKT_API_KEY;
});

// ---------- сервис: поиск, Kaspi, статусы заявки ----------

function stub(obj, name, fn) {
  const orig = obj[name];
  obj[name] = fn;
  return () => { obj[name] = orig; };
}

test('поиск: ISBN → одна карточка → found (isbn); пробный режим не шлёт в Kaspi', async () => {
  const undo = [
    stub(products, 'enrich', async () => ({ enrichedAt: 1, isbn: '9785699815272', author: 'Булгаков', isBook: true })),
    stub(nkt, 'byGtin', async () => [{ ntin: '0200256359062', gtin: '9785699815272', nameRu: 'Книга: Мастер и Маргарита', url: 'https://nationalcatalog.kz/product/1', active: true }]),
  ];
  try {
    const ctx = service.__test.createContext({ dry: true });
    const rec = { sku: 'KITAPENT00016', name: 'Мастер и Маргарита', status: 'no_barcode' };
    await service.__test.searchOne(rec, ctx, { settings: { autoName: true }, generated: new Set() });
    assert.equal(rec.status, 'found');
    assert.equal(rec.ntin, '0200256359062');
    assert.equal(rec.matchSource, 'isbn');
    let called = false;
    undo.push(stub(kaspi, 'sendBatch', async () => { called = true; return { items: [] }; }));
    await service.__test.sendKaspi([rec], ctx);
    assert.equal(called, false);
    assert.deepEqual(rec.preview.kaspi.body, { items: [{ masterSku: 'KITAPENT00016', barcode: '0200256359062' }] });
    assert.equal(rec.status, 'found');
  } finally { undo.reverse().forEach((u) => u()); }
});

test('поиск: без ISBN — выше 80 % авто (схожесть сохраняется), 60–80 % need_choice; ничего → not_in_nkt', async () => {
  const undo = [
    stub(products, 'enrich', async () => ({ enrichedAt: 1, isBook: true })),
    stub(nkt, 'searchPublic', async () => ({ total: 2, items: [{ ntin: '0200256359062', nameRu: 'Книга: Мастер и Маргарита', category: 'Печатные книги', categoryCode: '1028-0001-0001-100008367', tnved: '4901990000', country: 'RU', updatedAt: 1 }, { ntin: '0200325650984', nameRu: 'МАСТЕР И МАРГАРИТА', category: 'Печатные книги', updatedAt: 2 }] })),
  ];
  try {
    const ctx = service.__test.createContext({ dry: true });
    const auto = { sku: 'A0', name: 'Мастер и Маргарита', status: 'no_barcode' };
    await service.__test.searchOne(auto, ctx, { settings: { autoName: true }, generated: new Set() });
    assert.equal(auto.status, 'found');
    assert.equal(auto.matchSource, 'name');
    assert.equal(auto.ntin, '0200325650984'); // обе 100 % — самая свежая
    assert.equal(auto.matchScore, 1);
    assert.equal(auto.autoCandidates.length, 2);
    assert.match(auto.note, /Автопривязка: схожесть 100%/);

    undo.push(stub(nkt, 'searchPublic', async () => ({ total: 2, items: [{ ntin: '0200256359062', nameRu: 'Мастер и Маргарита. Булгаков М.А.', category: 'Печатные книги', categoryCode: '1028-0001-0001-100008367', tnved: '4901990000', country: 'RU' }, { ntin: '0200325650984', nameRu: 'Мастер и Маргарита. Комментарии к роману', category: 'Печатные книги' }] })));
    const rec = { sku: 'A1', name: 'Мастер и Маргарита', status: 'no_barcode' };
    await service.__test.searchOne(rec, ctx, { settings: { autoName: true }, generated: new Set() });
    assert.equal(rec.status, 'need_choice');
    assert.equal(rec.candidates.length, 2);
    assert.equal(rec.similar.categoryCode, '1028-0001-0001-100008367');
    undo.push(stub(nkt, 'searchPublic', async () => ({ total: 1, items: [{ ntin: '0200000000001', nameRu: 'Шины зимние' }] })));
    const rec2 = { sku: 'A2', name: 'Тайна старого маяка', status: 'no_barcode' };
    await service.__test.searchOne(rec2, ctx, { settings: { autoName: true }, generated: new Set() });
    assert.equal(rec2.status, 'not_in_nkt');
  } finally { undo.reverse().forEach((u) => u()); }
});

test('Kaspi: OK → done, NOT_FOUND → kaspi_pending, через 3 суток → kaspi_error, артикул → sku_error', async () => {
  const undo = [stub(kaspi, 'sendBatch', async (items) => ({ items: items.map((x) => ({ ...x, status: { A: 'OK', B: 'NOT_FOUND', C: 'NOT_FOUND', D: 'MASTER_SKU_NOT_FOUND' }[x.masterSku] })) }))];
  try {
    const ctx = service.__test.createContext({ dry: false });
    const recs = ['A', 'B', 'C', 'D'].map((sku) => ({ sku, status: 'found', ntin: '0200256359062' }));
    recs[2].kaspiFirstNotFoundAt = Date.now() - 4 * 86_400_000;
    await service.__test.sendKaspi(recs, ctx);
    assert.deepEqual(recs.map((r) => r.status), ['done', 'kaspi_pending', 'kaspi_error', 'sku_error']);
    assert.equal(service.__test.kaspiDue(recs[1]), false); // только что отправлен — ждём следующего cron
  } finally { undo.forEach((u) => u()); }
});

test('статус заявки НКТ: completed / rejected+ntin / readyToPublish / дубли ≥95', async () => {
  const calls = [];
  const undo = [
    stub(nkt, 'publish', async (id) => { calls.push(['publish', id]); }),
    stub(nkt, 'duplicates', async () => [{ ntin: '0200256359062', gtin: '9785699815272', name: 'Книга: Мастер и Маргарита', similarity: 97 }]),
    stub(nkt, 'duplicateDecision', async (id, d, n) => { calls.push(['dup', id, d, n]); }),
  ];
  try {
    const ctx = service.__test.createContext({ dry: false });
    const cases = [
      [{ code: 'completed', ntinCode: '0200256359062' }, 'found'],
      [{ code: 'rejected', ntinCode: '0200256359062' }, 'found'],
      [{ code: 'rejected', comment: 'Плохое фото' }, 'nkt_rejected'],
      [{ code: 'readyToPublish' }, 'nkt_moderation'],
      [{ code: 'underRevision', nextAction: 'DUPLICATES' }, 'nkt_moderation'],
      [{ code: 'underRevision', comment: 'Исправьте название' }, 'nkt_revision'],
      [{ code: 'cancelled' }, 'nkt_cancelled'],
    ];
    for (const [st, expected] of cases) {
      undo.push(stub(nkt, 'status', async () => ({ revisionDetails: [], ...st })));
      const rec = { sku: 'S', nktRequestId: '4125', status: 'nkt_moderation', isbn: '9785699815272', name: 'Мастер и Маргарита' };
      await service.__test.pollOne(rec, ctx);
      assert.equal(rec.status, expected, st.code);
    }
    assert.deepEqual(calls, [['publish', '4125'], ['dup', '4125', 'USE_EXISTING', '0200256359062']]);
  } finally { undo.reverse().forEach((u) => u()); }
});

test('создание заявки в пробном режиме: тело в preview, в НКТ ничего не уходит', async () => {
  let created = false;
  const undo = [
    stub(nkt, 'createRequest', async () => { created = true; return '1'; }),
  ];
  try {
    const ctx = service.__test.createContext({ dry: true });
    const rec = { sku: 'KITAPENT00016', name: 'Тайна старого маяка', author: 'Иванов Иван', publisher: 'Фолиант', country: 'KZ', language: 'Русский', isBook: true, enrichedAt: 1, status: 'not_in_nkt', images: [] };
    await service.__test.createOne(rec, ctx, { schema: null, generated: new Set() });
    assert.equal(created, false);
    assert.equal(rec.status, 'not_in_nkt');
    assert.equal(rec.preview.nkt.body.oktru, builder.BOOK_OKTRU);
    assert.ok(rec.preview.nkt.body.attributes.find((a) => a.code === 'name_kk').value.includes('кітабы'));
  } finally { undo.forEach((u) => u()); }
});

test('ручные поля: проверка ОКТРУ, ТН ВЭД, страны, GTIN', () => {
  const clean = service.__test.cleanOverrides;
  assert.deepEqual(clean({ oktru: '1028-0001-0001-100008367', tnved: '4901 99 000 0', country: 'Россия' }), { oktru: '1028-0001-0001-100008367', tnved: '4901990000', country: 'RU' });
  assert.throws(() => clean({ oktru: '12' }), /ОКТРУ/);
  assert.throws(() => clean({ tnved: '49' }), /ТН ВЭД/);
  assert.throws(() => clean({ country: 'Атлантида' }), /ISO/);
  assert.throws(() => clean({ gtin: '4607001771234' }), /ISBN/);
});

test('очередь поиска: без штрихкода, не искали; ошибки — не больше 3 попыток; заявки не трогаем', () => {
  const list = [{ sku: 'A' }, { sku: 'B', barcode: '1' }, { sku: 'C' }, { sku: 'D' }, { sku: 'E' }, { sku: 'F' }];
  const records = { C: { status: 'found' }, D: { status: 'error', searchTries: 3 }, E: { status: 'error', searchTries: 1 }, F: { status: 'error', nktRequestId: '1' } };
  assert.deepEqual(service.__test.pendingSearch(list, records).map((p) => p.sku), ['A', 'E']);
});

test('NTIN_DRY_RUN: по умолчанию пробный режим', () => {
  assert.equal(service.dryRun({}), true);
  assert.equal(service.dryRun({ NTIN_DRY_RUN: 'true' }), true);
  assert.equal(service.dryRun({ NTIN_DRY_RUN: 'false' }), false);
  assert.equal(service.dryRun({ NTIN_DRY_RUN: '0' }), false);
});

test('счётчики и вкладки', () => {
  const list = [{ sku: 'A' }, { sku: 'B', barcode: '123' }, { sku: 'C' }, { sku: 'D' }, { sku: 'E' }];
  const records = { C: { status: 'done' }, D: { status: 'need_choice' }, E: { status: 'nkt_moderation' } };
  const c = service.counts(list, records);
  assert.equal(c.total, 5);
  assert.equal(c.withBarcode, 2);
  assert.equal(c.without, 3);
  assert.equal(c.choice, 1);
  assert.equal(c.moderation, 1);
  assert.equal(service.tab('kaspi_error'), 'errors');
  assert.equal(service.tab('nkt_revision'), 'data');
});

test('хранилище: модуль загружается без Google Sheets', () => {
  assert.equal(typeof store.saveRecords, 'function');
});

test('Kaspi: MASTER_SKU_NOT_FOUND по артикулу → повтор с кодом товара Kaspi', async () => {
  const seen = [];
  const undo = [stub(kaspi, 'sendBatch', async (items) => { seen.push(items.map((x) => x.masterSku)); return { items: items.map((x) => ({ ...x, status: x.masterSku === '166628759' ? 'OK' : 'MASTER_SKU_NOT_FOUND' })) }; })];
  try {
    const ctx = service.__test.createContext({ dry: false });
    const rec = { sku: 'KITAPENT00016', kaspiCode: '166628759', status: 'found', ntin: '0200256359062' };
    await service.__test.sendKaspi([rec], ctx);
    assert.deepEqual(seen, [['KITAPENT00016'], ['166628759']]);
    assert.equal(rec.status, 'done');
    assert.equal(rec.kaspiMasterSku, '166628759');
  } finally { undo.forEach((u) => u()); }
});

test('хранилище NTIN: таблица не ответила — записи не затираются', async () => {
  const { createFake, install } = require('./helpers/fake-sheets');
  const fake = createFake();
  const restore = install(fake);
  const storePath = require.resolve('../lib/ntin/store');
  delete require.cache[storePath];
  delete globalThis.__GB_NTIN_KV;
  const store = require('../lib/ntin/store');
  try {
    await store.saveRecords({ A: { sku: 'A', status: 'found' } });
    const sheets = require('../lib/google-sheets');
    const getValues = sheets.getValues;
    const batch = sheets.batchGetValues;
    let reads = 0;
    sheets.getValues = async () => { reads += 1; throw new Error('The operation was aborted due to timeout'); };
    sheets.batchGetValues = sheets.getValues;
    globalThis.__GB_NTIN_KV.indexAt = 0;
    // Известно из кэша — изменение сливается с ним.
    const r = await store.saveRecords({ B: { sku: 'B', status: 'not_in_nkt' } });
    assert.ok(reads > 0, 'таблица действительно не ответила');
    assert.deepEqual(Object.keys(r.all).sort(), ['A', 'B']);
    assert.deepEqual(Object.keys(await store.recordsCached()).sort(), ['A', 'B']);
    // Ничего не известно — сохранение отказывается, а не пишет список из одного товара.
    globalThis.__GB_NTIN_KV.memory.clear();
    globalThis.__GB_NTIN_KV.indexAt = 0;
    const fns = globalThis.__GB_NTIN_KV.functionsPromise;
    globalThis.__GB_NTIN_KV.functionsPromise = Promise.resolve(null); // нет и Runtime Cache
    assert.equal(await store.recordsCached(), null);
    await assert.rejects(store.saveRecords({ C: { sku: 'C' } }), /сохранение отложено/);
    globalThis.__GB_NTIN_KV.functionsPromise = fns;
    sheets.getValues = getValues;
    sheets.batchGetValues = batch;
    globalThis.__GB_NTIN_KV.indexAt = 0;
    const back = await store.records({ fresh: true });
    assert.ok(back.A && back.B && !back.C);
    // Лист догнан: без кэша из него читается тот же список.
    globalThis.__GB_NTIN_KV.memory.clear();
    globalThis.__GB_NTIN_KV.functionsPromise = Promise.resolve(null);
    const fromSheet = await store.records({ fresh: true });
    assert.deepEqual(Object.keys(fromSheet).sort(), ['A', 'B']);
  } finally {
    restore();
    delete require.cache[storePath];
    delete globalThis.__GB_NTIN_KV;
  }
});

function fakeBlobSdk() {
  const files = new Map();
  let n = 0;
  return {
    files,
    list: async ({ prefix }) => ({ blobs: [...files.keys()].filter((k) => k.startsWith(prefix)).map((pathname) => ({ pathname, url: `blob://${pathname}` })), hasMore: false }),
    put: async (name, body) => { n += 1; files.set(name, body); return { url: `blob://${name}` }; },
    del: async (urls) => { for (const u of urls) files.delete(String(u).replace('blob://', '')); },
    read: async (url) => JSON.parse(files.get(String(url).replace('blob://', ''))),
    get writes() { return n; },
  };
}

test('хранилище NTIN в Vercel Blob: без Google Таблицы, записи сливаются, журнал не затирается', async () => {
  const sheets = require('../lib/google-sheets');
  const blob = require('../lib/ntin/blob-kv');
  const storePath = require.resolve('../lib/ntin/store');
  delete require.cache[storePath];
  const store = require('../lib/ntin/store');
  const fake = fakeBlobSdk();
  const before = { getValues: sheets.getValues, batchGetValues: sheets.batchGetValues, putValues: sheets.putValues };
  const noSheet = async () => { throw new Error('таблицу трогать нельзя'); };
  Object.assign(sheets, { getValues: noSheet, batchGetValues: noSheet, putValues: noSheet });
  blob.__setSdk(fake);
  try {
    assert.equal(store.status().storage, 'vercel-blob');
    assert.deepEqual(await store.records({ fresh: true }), {});
    await store.saveRecords({ A: { sku: 'A', status: 'found' } });
    await store.saveRecords({ B: { sku: 'B', status: 'not_in_nkt' } });
    assert.deepEqual(Object.keys(await store.records({ fresh: true })).sort(), ['A', 'B']);
    await store.saveRecords({ A: null });
    assert.deepEqual(Object.keys(await store.records({ fresh: true })), ['B']);
    await store.saveCabinet({ at: 1, field: 'barcode', items: [{ sku: 'B', barcode: null }] });
    assert.equal((await store.cabinet()).items.length, 1);
    await store.saveSettings({ autoAll: true });
    assert.equal((await store.settings()).autoAll, true);
    await store.appendLog([{ text: 'первое' }]);
    await store.appendLog([{ text: 'второе' }]);
    assert.deepEqual((await store.log()).map((x) => x.text), ['второе', 'первое']);
    // Blob не ответил — запись товаров отказывается, а не пишет список из одного товара.
    const list = fake.list;
    fake.list = async () => { throw new Error('Blob 503'); };
    await assert.rejects(store.saveRecords({ C: { sku: 'C' } }), /сохранение отложено/);
    await store.appendLog([{ text: 'потеряется, но журнал цел' }]);
    fake.list = list;
    assert.deepEqual(Object.keys(await store.records({ fresh: true })), ['B']);
    assert.equal((await store.log()).length, 2);
    // Ключи лежат под секретным префиксом ntin/db/<hash>/<key>/.
    assert.ok([...fake.files.keys()].every((k) => /^ntin\/db\/[0-9a-f]{24}\/(records|cabinet|settings|log)\/\d{15}-[0-9a-f]{8}\.json$/.test(k)));
  } finally {
    blob.__setSdk(null);
    Object.assign(sheets, before);
    delete require.cache[storePath];
  }
});

test('полный список кабинета (файл штрихкодов): товары только из «Прайс KASPI» не считаются', () => {
  const products = require('../lib/ntin/products');
  const catalog = [
    { sku: 'A', name: 'Мастер и Маргарита', kaspiUrl: 'https://kaspi.kz/shop/p/-123456789/', kaspiCode: '123456789', photo: '', category: '' },
    { sku: 'OLD', name: 'Снят с продажи', kaspiUrl: '', kaspiCode: '', photo: '', category: '' },
  ];
  const cabinet = [{ sku: 'A', name: '', barcode: null }, { sku: 'B', name: '', barcode: '0200356133364' }];
  const full = products.merge(catalog, cabinet, { complete: true });
  assert.deepEqual(full.map((p) => [p.sku, p.name, p.barcode]), [['A', 'Мастер и Маргарита', null], ['B', '', '0200356133364']]);
  const partial = products.merge(catalog, cabinet);
  assert.deepEqual(partial.map((p) => p.sku).sort(), ['A', 'B', 'OLD']);
});

test('Kaspi через кабинет (воркер): пробно — превью; загрузка → ждём; штрихкод в файле кабинета → done', async () => {
  const env = { url: process.env.KASPI_WORKER_URL, code: process.env.GB_ACCESS_CODE, via: process.env.NTIN_KASPI_VIA };
  process.env.KASPI_WORKER_URL = 'https://worker.example';
  process.env.GB_ACCESS_CODE = 'test-secret';
  delete process.env.NTIN_KASPI_VIA;
  const sent = [];
  const undo = [
    stub(kaspi, 'sendBatch', async () => { throw new Error('API Kaspi не должен вызываться'); }),
    stub(products, 'uploadViaWorker', async (items) => { sent.push(items); return { uploaded: items.length, accepted: true, status: 200, message: 'Файл успешно загружен', responses: [] }; }),
  ];
  try {
    assert.equal(service.kaspiVia(), 'worker');
    assert.equal(service.kaspiVia({ ...process.env, NTIN_KASPI_VIA: 'api' }), 'api');
    const dry = service.__test.createContext({ dry: true });
    const d = { sku: 'A', status: 'found', ntin: '0200256359062' };
    await service.__test.sendKaspi([d], dry);
    assert.equal(sent.length, 0);
    assert.deepEqual(d.preview.kaspi.body, { items: [{ sku: 'A', barcode: '0200256359062' }] });

    const ctx = service.__test.createContext({ dry: false });
    const recs = ['A', 'B'].map((sku) => ({ sku, status: 'found', ntin: '0200256359062' }));
    await service.__test.sendKaspi(recs, ctx);
    assert.deepEqual(sent, [[{ sku: 'A', barcode: '0200256359062' }, { sku: 'B', barcode: '0200256359062' }]]);
    assert.deepEqual(recs.map((r) => r.status), ['kaspi_pending', 'kaspi_pending']);
    assert.equal(service.__test.kaspiDue(recs[0]), false); // повтор — только через 6 часов
    assert.equal(service.__test.kaspiDue({ ...recs[0], kaspiSentAt: Date.now() - 7 * 3600_000 }), true);

    const records = { A: recs[0], B: recs[1] };
    const n = service.confirmFromCabinet([{ sku: 'A', barcode: '0200256359062' }, { sku: 'B', barcode: null }], records, ctx);
    assert.equal(n, 1);
    assert.equal(records.A.status, 'done');
    assert.equal(records.B.status, 'kaspi_pending');
  } finally {
    undo.forEach((u) => u());
    for (const [k, v] of [['KASPI_WORKER_URL', env.url], ['GB_ACCESS_CODE', env.code], ['NTIN_KASPI_VIA', env.via]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('скорость: запросы НКТ стартуют не чаще 2 в секунду, но не ждут ответа предыдущего; пачка идёт параллельно', async () => {
  const { throttled } = nkt.__test;
  const starts = [];
  const t0 = Date.now();
  await Promise.all([0, 1, 2].map(() => throttled(async () => { starts.push(Date.now() - t0); await new Promise((r) => setTimeout(r, 900)); })));
  const total = Date.now() - t0;
  assert.ok(starts[1] - starts[0] >= 480 && starts[2] - starts[1] >= 480, `интервал: ${starts}`);
  assert.ok(total < 2 * 900 + 400, `не последовательно: ${total} мс`);

  let active = 0;
  let peak = 0;
  const undo = [
    stub(products, 'generatedIsbns', async () => new Set()),
    stub(service.__test, 'searchOne', async () => {}),
  ];
  const searchUndo = stub(products, 'enrich', async () => { active += 1; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 30)); active -= 1; return { enrichedAt: 1 }; });
  const pubUndo = stub(nkt, 'searchPublic', async () => ({ total: 0, items: [] }));
  try {
    const ctx = service.__test.createContext({ dry: true });
    const list = Array.from({ length: 8 }, (_, i) => ({ sku: `S${i}`, name: `Товар ${i}` }));
    const records = {};
    const done = await service.__test.processBatch(list.map((p) => p.sku), ctx, { records, list, settings: { autoName: true }, create: false });
    assert.equal(done.length, 8);
    assert.ok(peak > 1, `одновременно обрабатывалось: ${peak}`);
  } finally { [...undo, searchUndo, pubUndo].reverse().forEach((u) => u()); }
});

test('ИИ: уверенный выбор → «Найдено» (ИИ); сомнение → подсказка; нет похожих → поиск по очищенному названию', async () => {
  const aiMatch = require('../lib/ntin/ai-match');
  const cands = [
    { ntin: '0200256359062', nameRu: 'Мастер и Маргарита. Булгаков М.А.', category: 'Печатные книги' },
    { ntin: '0200325650984', nameRu: 'Мастер и Маргарита. Комментарии к роману', category: 'Печатные книги' },
  ];
  const BULG = 'Мастер и Маргарита. Булгаков М.А.';
  const COMM = 'Мастер и Маргарита. Комментарии к роману';
  let answer = { name: BULG, confidence: 0.93, reason: 'то же издание' };
  const queries = [];
  const undo = [
    stub(aiMatch, 'configured', () => true),
    stub(aiMatch, 'pick', async (_p, list) => ({ ...answer, index: list.findIndex((c) => c.name === answer.name) })),
    stub(aiMatch, 'cleanQuery', async () => ({ title: 'Мастер и Маргарита', author: 'Булгаков' })),
    stub(products, 'enrich', async () => ({ enrichedAt: 1, isBook: true })),
    stub(nkt, 'searchPublic', async (q) => { queries.push(q); return /Книга подарочная/.test(q) ? { total: 0, items: [] } : { total: 2, items: cands }; }),
  ];
  try {
    const ctx = service.__test.createContext({ dry: true });
    const rec = { sku: 'A1', name: 'Мастер и Маргарита', status: 'no_barcode' };
    await service.__test.searchOne(rec, ctx, { settings: { autoName: true }, generated: new Set() });
    assert.equal(rec.status, 'found');
    assert.equal(rec.ntin, '0200256359062');
    assert.equal(rec.matchSource, 'ai');

    answer = { name: COMM, confidence: 0.6, reason: 'не уверен' };
    const rec2 = { sku: 'A2', name: 'Мастер и Маргарита', status: 'no_barcode' };
    await service.__test.searchOne(rec2, ctx, { settings: { autoName: true }, generated: new Set() });
    assert.equal(rec2.status, 'need_choice');
    assert.equal(rec2.aiPick.ntin, '0200325650984');
    assert.ok(rec2.aiCheckedAt);

    // ИИ выключен в настройках — ведёт себя как раньше
    const rec3 = { sku: 'A3', name: 'Мастер и Маргарита', status: 'no_barcode' };
    await service.__test.searchOne(rec3, ctx, { settings: { autoName: true, ai: false }, generated: new Set() });
    assert.equal(rec3.status, 'need_choice');
    assert.equal(rec3.aiPick, undefined);

    // грязное название: НКТ ничего не нашёл → ИИ чистит запрос → второй поиск
    answer = { name: BULG, confidence: 0.95, reason: 'та же книга' };
    queries.length = 0;
    const rec4 = { sku: 'A4', name: 'Книга подарочная твёрдый переплёт 2023 Мастер и Маргарита', status: 'no_barcode' };
    await service.__test.searchOne(rec4, ctx, { settings: { autoName: true }, generated: new Set() });
    assert.equal(queries.length, 2);
    assert.equal(queries[1], 'Мастер и Маргарита Булгаков');
    assert.equal(rec4.status, 'found');

    // разбор старых «Нужен выбор»: по одному разу на запись
    answer = { name: BULG, confidence: 0.9, reason: 'та же книга' };
    const records = { B1: { sku: 'B1', name: 'Мастер и Маргарита', status: 'need_choice', candidates: cands.map((c) => ({ ntin: c.ntin, name: c.nameRu, score: 0.8, authorOk: true })) } };
    const r = await service.__test.aiResolve(ctx, { records, settings: {} });
    assert.deepEqual([r.checked, r.found], [1, 1]);
    assert.equal(records.B1.status, 'found');
    assert.equal(records.B1.ntinName, 'Мастер и Маргарита. Булгаков М.А.');
    const again = await service.__test.aiResolve(ctx, { records, settings: {} });
    assert.equal(again.checked, 0);
  } finally { undo.reverse().forEach((u) => u()); }
});

test('ИИ: низкая схожесть названия или другой автор — сам не привязывает', async () => {
  const aiMatch = require('../lib/ntin/ai-match');
  const undo = [stub(aiMatch, 'configured', () => true), stub(aiMatch, 'pick', async () => ({ index: 0, confidence: 0.99, reason: 'та же' }))];
  try {
    const ctx = service.__test.createContext({ dry: true });
    const low = { sku: 'L', name: 'X', author: 'Пушкин', status: 'need_choice' };
    assert.equal(await service.__test.aiDecide(low, [{ ntin: '0200256359062', name: 'Y', score: 0.5, authorOk: true }], ctx, {}), false);
    const other = { sku: 'O', name: 'X', author: 'Пушкин', status: 'need_choice' };
    assert.equal(await service.__test.aiDecide(other, [{ ntin: '0200256359062', name: 'X', score: 0.9, authorOk: false }], ctx, {}), false);
    assert.equal(other.aiPick.ntin, '0200256359062');
  } finally { undo.reverse().forEach((u) => u()); }
});

test('Отправить все в Kaspi: только найденные без штрихкода в кабинете; уже со штрихкодом → «Готово»', () => {
  const list = [{ sku: 'A' }, { sku: 'B', barcode: '4600000000000' }, { sku: 'C' }, { sku: 'D' }, { sku: 'E' }, { sku: 'F', barcode: '4600000000001' }];
  const records = {
    A: { sku: 'A', status: 'found', ntin: '0200256359062' },
    B: { sku: 'B', status: 'found', ntin: '0200256359062' },
    C: { sku: 'C', status: 'kaspi_error', ntin: '0200256359062' },
    D: { sku: 'D', status: 'kaspi_pending', kaspiVia: 'worker', ntin: '0200256359062' },
    E: { sku: 'E', status: 'need_choice' },
    F: { sku: 'F', status: 'not_in_nkt', note: 'Пробный режим: заявка в НКТ не отправлена' },
  };
  assert.deepEqual(service.__test.kaspiAllQueue(list, records).map((r) => r.sku), ['A', 'C']);
  const ctx = service.__test.createContext({ dry: false });
  service.confirmFromCabinet(list, records, ctx);
  assert.equal(records.B.status, 'done');
  assert.equal(records.F.status, 'done');
  assert.match(records.F.note, /уже есть штрихкод/);
  assert.equal(records.A.status, 'found');
});

test('Kaspi через кабинет: 429 «Limit exceeded» — попытка не считается, повтор через час', async () => {
  const env = { url: process.env.KASPI_WORKER_URL, code: process.env.GB_ACCESS_CODE, via: process.env.NTIN_KASPI_VIA };
  process.env.KASPI_WORKER_URL = 'https://worker.example';
  process.env.GB_ACCESS_CODE = 'test-secret';
  delete process.env.NTIN_KASPI_VIA;
  const undo = [stub(products, 'uploadViaWorker', async () => ({ uploaded: 2, accepted: false, status: 429, result: '{"logUid":"x","msg":"Limit exceeded"}', responses: [] }))];
  try {
    const ctx = service.__test.createContext({ dry: false });
    const recs = [{ sku: 'A', status: 'found', ntin: '0200256359062', kaspiTries: 1 }, { sku: 'B', status: 'kaspi_error', ntin: '0200256359062' }];
    const res = await service.__test.sendKaspi(recs, ctx);
    assert.equal(res.limited, true);
    assert.deepEqual(recs.map((r) => r.status), ['found', 'found']);
    assert.equal(recs[0].kaspiTries, 1);
    assert.equal(recs[0].lastError, '');
    assert.match(recs[0].note, /повторит сам через час/);
    assert.equal(service.__test.kaspiDue(recs[0]), false);
    assert.equal(service.__test.kaspiDue(recs[0], Date.now() + 61 * 60_000), true);
  } finally {
    undo.forEach((u) => u());
    for (const [k, v] of [['KASPI_WORKER_URL', env.url], ['GB_ACCESS_CODE', env.code], ['NTIN_KASPI_VIA', env.via]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('дубли НКТ: лучший дубль выше 80 → USE_EXISTING с его NTIN; 80 и ниже — выбор вручную', async () => {
  const calls = [];
  let dups = [];
  const undo = [
    stub(store, 'settings', async () => ({ autoThreshold: 80 })),
    stub(nkt, 'duplicates', async () => dups),
    stub(nkt, 'duplicateDecision', async (...a) => { calls.push(a); }),
  ];
  try {
    const ctx = service.__test.createContext({ dry: false });
    dups = [{ ntin: '0200325650984', name: 'Мастер и Маргарита (подарочное)', similarity: 82 }, { ntin: '0200256359062', name: 'Мастер и Маргарита', similarity: 88 }];
    const rec = { sku: 'D1', nktRequestId: '77', name: 'Мастер и Маргарита' };
    await service.__test.handleDuplicates(rec, ctx);
    assert.deepEqual(calls, [['77', 'USE_EXISTING', '0200256359062']]);
    assert.equal(rec.status, 'nkt_moderation');
    dups = [{ ntin: '0200256359062', name: 'Мастер и Маргарита', similarity: 80 }];
    const rec2 = { sku: 'D2', nktRequestId: '78', name: 'Мастер и Маргарита' };
    await service.__test.handleDuplicates(rec2, ctx);
    assert.equal(calls.length, 1);
    assert.equal(rec2.status, 'nkt_duplicates');
    // граница 80 не зависит от порога автопривязки
    undo.push(stub(store, 'settings', async () => ({ autoThreshold: 50 })));
    dups = [{ ntin: '0200256359062', name: 'Мастер и Маргарита', similarity: 70 }];
    await service.__test.handleDuplicates({ sku: 'D3', nktRequestId: '79', name: 'Мастер и Маргарита' }, ctx);
    assert.equal(calls.length, 1);
  } finally { undo.reverse().forEach((u) => u()); }
});

test('порог автопривязки в настройках: 50–99, по умолчанию 80', async () => {
  let saved = null;
  const undo = [stub(store, 'saveSettings', async (p) => { saved = p; return { settings: { autoThreshold: 80, ...p } }; })];
  try {
    await service.saveSettings({ autoThreshold: '85' });
    assert.deepEqual(saved, { autoThreshold: 85 });
    await assert.rejects(service.saveSettings({ autoThreshold: 40 }), /от 50 до 99/);
    await service.saveSettings({ autoThreshold: 50 });
    assert.deepEqual(saved, { autoThreshold: 50 });
  } finally { undo.forEach((u) => u()); }
});

test('«Исправить» автопривязку: новый NTIN уходит в Kaspi, старый штрихкод в кабинете не даёт «Готово»', async () => {
  const sent = [];
  let saved = {};
  const old = { sku: 'F1', name: 'Мастер и Маргарита', status: 'done', ntin: '0200325650984', ntinName: 'Комментарии', matchSource: 'name', matchScore: 0.82,
    autoCandidates: [{ ntin: '0200325650984', name: 'Комментарии', score: 0.82 }, { ntin: '0200256359062', name: 'Мастер и Маргарита. Булгаков', score: 0.78, url: 'https://nationalcatalog.kz/product/1' }] };
  const env = { url: process.env.KASPI_WORKER_URL, code: process.env.GB_ACCESS_CODE, dry: process.env.NTIN_DRY_RUN };
  process.env.KASPI_WORKER_URL = 'https://worker.example';
  process.env.GB_ACCESS_CODE = 'test-secret';
  process.env.NTIN_DRY_RUN = 'false';
  const undo = [
    stub(store, 'records', async () => ({ F1: { ...old } })),
    stub(store, 'saveRecords', async (c) => { saved = { ...saved, ...c }; return { persisted: true }; }),
    stub(store, 'appendLog', async () => {}),
    stub(products, 'uploadViaWorker', async (items) => { sent.push(items); return { accepted: true, status: 200 }; }),
  ];
  try {
    const r = await service.action('choose', { sku: 'F1', ntin: '0200256359062' });
    assert.deepEqual(sent, [[{ sku: 'F1', barcode: '0200256359062' }]]);
    const rec = saved.F1;
    assert.equal(r.record.ntin, '0200256359062');
    assert.equal(rec.status, 'kaspi_pending');
    assert.equal(rec.prevNtin, '0200325650984');
    assert.equal(rec.autoFixed, true);
    assert.equal(rec.matchScore, 0.78);
    assert.equal(rec.autoCandidates.length, 2);
    const ctx = service.__test.createContext({ dry: false });
    const records = { F1: rec };
    service.confirmFromCabinet([{ sku: 'F1', barcode: '0200325650984' }], records, ctx);
    assert.equal(records.F1.status, 'kaspi_pending'); // в кабинете ещё старый
    service.confirmFromCabinet([{ sku: 'F1', barcode: '0200256359062' }], records, ctx);
    assert.equal(records.F1.status, 'done');
  } finally {
    undo.reverse().forEach((u) => u());
    for (const [k, v] of [['KASPI_WORKER_URL', env.url], ['GB_ACCESS_CODE', env.code], ['NTIN_DRY_RUN', env.dry]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('«Искать» по строке: привязалось выше порога — NTIN сразу уходит в Kaspi', async () => {
  const sent = [];
  const keys = ['KASPI_WORKER_URL', 'GB_ACCESS_CODE', 'NTIN_DRY_RUN'];
  const env = keys.map((k) => process.env[k]);
  Object.assign(process.env, { KASPI_WORKER_URL: 'https://worker.example', GB_ACCESS_CODE: 'test-secret', NTIN_DRY_RUN: 'false' });
  const undo = [
    stub(store, 'records', async () => ({ Q1: { sku: 'Q1', name: 'Мастер и Маргарита', status: 'no_barcode', enrichedAt: 1 } })),
    stub(store, 'settings', async () => ({ autoName: true, ai: false, autoThreshold: 80 })),
    stub(store, 'saveRecords', async () => ({ persisted: true })),
    stub(store, 'appendLog', async () => {}),
    stub(store, 'hasLock', async () => false),
    stub(store, 'setLock', async () => {}),
    stub(store, 'releaseLock', async () => {}),
    stub(products, 'generatedIsbns', async () => new Set()),
    stub(products, 'uploadViaWorker', async (items) => { sent.push(items); return { accepted: true, status: 200 }; }),
    stub(nkt, 'searchPublic', async () => ({ total: 1, items: [{ ntin: '0200256359062', nameRu: 'Мастер и Маргарита' }] })),
  ];
  try {
    const r = await service.action('search', { sku: 'Q1' });
    assert.deepEqual(sent, [[{ sku: 'Q1', barcode: '0200256359062' }]]);
    assert.equal(r.record.status, 'kaspi_pending');
    assert.equal(r.record.matchScore, 1);
  } finally {
    undo.reverse().forEach((u) => u());
    keys.forEach((k, i) => { if (env[i] === undefined) delete process.env[k]; else process.env[k] = env[i]; });
  }
});

test('«Привязать самого похожего»: берётся кандидат с наибольшей схожестью', () => {
  const { bestCandidate, applyBest, createContext } = service.__test;
  const a = { ntin: '0200256359062', name: 'Шпагат джут 50 м', score: 0.71 };
  const b = { ntin: '0200325650984', name: 'Шпагат 857521209 50 м, джут', score: 0.88 };
  const bad = { ntin: '123', name: 'битый', score: 0.99 };
  assert.equal(bestCandidate([a, bad, b]).ntin, b.ntin);
  assert.equal(bestCandidate([{ ...a, score: 0.8, authorOk: false }, { ...b, score: 0.8, authorOk: true }]).ntin, b.ntin);
  assert.equal(bestCandidate([bad]), null);

  const ctx = createContext({ dry: true });
  const rec = { sku: 'S1', status: 'need_choice', candidates: [a, b] };
  assert.equal(applyBest(rec, ctx), true);
  assert.equal(rec.status, 'found');
  assert.equal(rec.ntin, b.ntin);
  assert.equal(rec.matchSource, 'best');
  assert.equal(rec.matchScore, 0.88);
  assert.equal(rec.autoCandidates.length, 2); // для «Исправить» во вкладке «Привязано автоматически»
  assert.equal(service.__test.kaspiDue(rec), true);
  assert.equal(applyBest({ sku: 'S2', status: 'found', candidates: [a] }, ctx), false);
  assert.equal(applyBest({ sku: 'S3', status: 'need_choice', candidates: [] }, ctx), false);
});
