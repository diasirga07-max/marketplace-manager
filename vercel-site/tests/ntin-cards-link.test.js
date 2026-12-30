'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCardsLink, toRecord } = require('../lib/ntin/cards-link');
const service = require('../lib/ntin/service');
const nkt = require('../lib/ntin/nkt');

const NTIN = '0200256359062';
const NTIN2 = '0200325650984';
const ISBN = '9785699815272';

function memStore(cards) {
  let value = JSON.stringify(cards);
  return {
    getValue: async () => JSON.parse(value),
    set: async (_k, v) => { value = JSON.stringify(v); return { persisted: true }; },
  };
}
const card = (x = {}) => ({ id: 'a', sku: 'WBBOOK00001', title: 'Мастер и Маргарита', isbn: ISBN, isbnSource: 'wb', status: 'draft', images: [], wb: { subject: 'Книги', options: [{ name: 'Автор', value: 'Булгаков Михаил' }] }, ...x });
const found = async (rec) => Object.assign(rec, { status: 'found', ntin: NTIN, ntinName: 'Мастер', matchSource: 'isbn' });

test('ISBN для НКТ: с WB и вручную — да; сгенерированный и из Google Books — нет', () => {
  assert.equal(toRecord(card()).isbn, ISBN);
  assert.equal(toRecord(card({ isbnSource: 'manual' })).isbn, ISBN);
  assert.equal(toRecord(card({ isbnSource: 'generated' })).isbn, '');
  assert.equal(toRecord(card({ isbnSource: 'search' })).isbn, '');
  assert.equal(toRecord(card()).author, 'Булгаков Михаил');
});

test('настоящий поиск по ISBN: одна карточка НКТ → NTIN сохранён в карточке', async () => {
  const was = nkt.byGtin;
  let asked = '';
  nkt.byGtin = async (g) => { asked = g; return [{ ntin: NTIN, nameRu: 'Мастер и Маргарита', url: 'u' }]; };
  try {
    const store = memStore([card()]);
    const r = await createCardsLink({ store, search: service.searchCard }).find({ id: 'a' });
    assert.equal(asked, ISBN);
    assert.equal(r.nkt.status, 'found');
    assert.equal(r.nkt.ntin, NTIN);
    assert.equal((await store.getValue())[0].nkt.source, 'isbn');
  } finally { nkt.byGtin = was; }
});

test('штрихкод вручную: проверка цифр и поиск по нему (не только 978)', async () => {
  let rec;
  const link = createCardsLink({ store: memStore([card({ isbn: '' })]), search: async (r) => { rec = { ...r }; return found(r); } });
  await assert.rejects(link.find({ id: 'a', code: '4607001771235' }), /контрольной/);
  await link.find({ id: 'a', code: '4870235770032' });
  assert.equal(rec.isbn, '4870235770032');
});

test('выбор вручную не затирается поиском, который ещё шёл', async () => {
  const store = memStore([card()]);
  const link = createCardsLink({ store, search: async (r) => { await link.choose({ id: 'a', ntin: NTIN2 }); return found(r); } });
  const r = await link.find({ id: 'a' });
  assert.equal(r.nkt.ntin, NTIN2);
  assert.equal(r.nkt.source, 'manual');
});

test('публикация → запись NTIN; в Kaspi только когда товар появился в кабинете', async () => {
  const nktOk = { status: 'found', ntin: NTIN, name: 'Мастер', source: 'isbn' };
  const store = memStore([card({ status: 'published', nkt: nktOk }), card({ id: 'b', sku: 'WBBOOK00002', nkt: nktOk })]);
  const cards = createCardsLink({ store, search: found });
  const ctx = service.__test.createContext({ dry: true });
  const records = {};
  const { adoptCard, releaseWaiting, kaspiDue } = service.__test;
  const ready = await cards.ready();
  assert.deepEqual(ready.map((c) => c.sku), ['WBBOOK00001']); // черновик не берётся
  assert.equal(adoptCard(ready[0], records, ctx), true);
  const rec = records.WBBOOK00001;
  assert.equal(rec.status, 'found');
  assert.equal(kaspiDue(rec), false);
  assert.equal(releaseWaiting([{ sku: 'OTHER' }], records, ctx, { complete: true }), 0);
  assert.equal(releaseWaiting([{ sku: 'WBBOOK00001' }], records, ctx, { complete: true }), 1);
  assert.equal(kaspiDue(rec), true);
  await cards.markAdopted(ready);
  assert.equal((await cards.ready()).length, 0);
});

test('готовое и заявки НКТ не перезаписываются; ручной выбор заменяет старый NTIN', () => {
  const { adoptCard } = service.__test;
  const ctx = service.__test.createContext({ dry: true });
  const c = card({ status: 'published', nkt: { status: 'found', ntin: NTIN2, source: 'name' } });
  assert.equal(adoptCard(c, { [c.sku]: { sku: c.sku, status: 'done', ntin: NTIN } }, ctx), false);
  assert.equal(adoptCard(c, { [c.sku]: { sku: c.sku, status: 'nkt_moderation', nktRequestId: 1 } }, ctx), false);
  c.nkt.source = 'manual';
  const records = { [c.sku]: { sku: c.sku, status: 'done', ntin: NTIN } };
  assert.equal(adoptCard(c, records, ctx), true);
  assert.equal(records[c.sku].ntin, NTIN2);
  assert.equal(records[c.sku].prevNtin, NTIN);
});

test('cron ищет недавно опубликованные без результата; ошибки — не больше 3 раз', async () => {
  const now = Date.now();
  const p = { status: 'published', publishedAt: now };
  const store = memStore([
    card({ ...p, id: '1', sku: 'S1' }), card({ ...p, id: '2', sku: 'S2', nkt: { status: 'error', tries: 3 } }),
    card({ ...p, id: '3', sku: 'S3', publishedAt: now - 30 * 86_400_000 }), card({ ...p, id: '4', sku: 'S4', nkt: { status: 'not_in_nkt' } }), card({ ...p, id: '5', sku: 'S5' }),
  ]);
  const seen = [];
  await createCardsLink({ store, search: async (r) => { seen.push(r.sku); return found(r); } }).searchMissing({ skip: (s) => s === 'S5' });
  assert.deepEqual(seen, ['S1']);
});

test('быстрый путь: API Kaspi OK → «Готово»; другой ответ или отказ → товар ждёт кабинет', async () => {
  const kaspi = require('../lib/ntin/kaspi-nct');
  const was = { send: kaspi.sendBatch, conf: kaspi.configured };
  const rec = (sku) => ({ sku, ntin: NTIN, status: 'found', waitProduct: true });
  const ctx = service.__test.createContext({ dry: false });
  kaspi.configured = () => true;
  try {
    const a = rec('A'); const b = rec('B');
    kaspi.sendBatch = async () => ({ items: [{ masterSku: 'A', status: 'OK' }, { masterSku: 'B', status: 'MASTER_SKU_NOT_FOUND' }] });
    assert.equal(await service.__test.sendNewViaApi([a, b], ctx), 1);
    assert.equal(a.status, 'done');
    assert.equal(b.status, 'found');
    assert.equal(b.waitProduct, true);
    kaspi.sendBatch = async () => { throw new Error('403'); };
    assert.equal(await service.__test.sendNewViaApi([b], ctx), 0);
    assert.equal(b.status, 'found');
    let called = false;
    kaspi.sendBatch = async () => { called = true; return { items: [] }; };
    await service.__test.sendNewViaApi([b], service.__test.createContext({ dry: true }));
    assert.equal(called, false);
  } finally { kaspi.sendBatch = was.send; kaspi.configured = was.conf; }
});

test('несколько похожих: сам привязывается самый высокий процент; старые «выберите товар» тоже', async () => {
  const { pickBest } = require('../lib/ntin/cards-link');
  const candidates = [{ ntin: NTIN, name: 'A', score: 0.64 }, { ntin: '0200000000000', name: 'неверный код', score: 0.79 }, { ntin: NTIN2, name: 'B', score: 0.75 }];
  const link = createCardsLink({ store: memStore([card()]), search: async (r) => Object.assign(r, { status: 'need_choice', candidates }) });
  const r = await link.find({ id: 'a' });
  assert.equal(r.nkt.status, 'found');
  assert.equal(r.nkt.ntin, NTIN2);
  assert.equal(r.nkt.source, 'best');
  assert.equal(r.nkt.candidates.length, 3);
  const old = createCardsLink({ store: memStore([card({ status: 'published', nkt: { status: 'need_choice', candidates } })]), search: found });
  assert.equal((await old.ready())[0].nkt.ntin, NTIN2);
  const manual = { status: 'found', source: 'manual', ntin: NTIN, candidates };
  assert.equal(pickBest(manual), manual);
  assert.equal(pickBest({ status: 'need_choice', candidates: [] }).status, 'need_choice');
});

test('новая карточка: кандидат 50–59 % сам не привязывается, остаётся на выбор', () => {
  const { pickBest } = require('../lib/ntin/cards-link');
  const low = pickBest({ status: 'need_choice', candidates: [{ ntin: NTIN, name: 'A', score: 0.55 }] });
  assert.equal(low.status, 'need_choice');
  assert.equal(low.ntin, undefined);
  const mixed = pickBest({ status: 'need_choice', candidates: [{ ntin: NTIN, name: 'A', score: 0.58 }, { ntin: NTIN2, name: 'B', score: 0.6 }] });
  assert.equal(mixed.status, 'found');
  assert.equal(mixed.ntin, NTIN2);
});
