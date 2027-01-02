'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');

const wb = require('../lib/cards/wb');
const ai = require('../lib/cards/ai');
const price = require('../lib/cards/price');
const isbnLib = require('../lib/cards/isbn');
const tpl = require('../lib/cards/kaspi-template');
const zip = require('../lib/cards/zip');
const { createService } = require('../lib/cards/service');
const { createMassService } = require('../lib/cards/mass-service');
const handler = require('../lib/cards/handler');

// Атрибуты Kaspi API, построенные по шаблону: значения справочников с кодами, отличными от названий.
const ATTRS = tpl.load().attributes.map((c) => ({
  code: c.code, title: c.title, kaspiTitle: c.title, type: c.kind === 'text' ? 'string' : 'enum', mandatory: c.mandatory, multiValued: c.kind === 'many',
  dictionary: c.kind !== 'text', values: c.values.map((v, i) => ({ code: `v${i}`, name: v, kaspiName: v })),
}));
const codeOf = (title) => ATTRS.find((a) => a.title === title).code;
const valueCode = (title, name) => ATTRS.find((a) => a.title === title).values.find((v) => v.name === name).code;
const AI_VALUES = {
  [codeOf('Тип')]: valueCode('Тип', 'рабочая тетрадь'), [codeOf('Жанр')]: valueCode('Жанр', 'пособие'), [codeOf('Предмет')]: [valueCode('Предмет', 'математика'), valueCode('Предмет', 'логика')],
  [codeOf('Возраст')]: valueCode('Возраст', '6+'), [codeOf('Год издания')]: [valueCode('Год издания', '2025')], [codeOf('Язык издания')]: [valueCode('Язык издания', 'русский')],
  [codeOf('Переплет')]: valueCode('Переплет', 'мягкий переплет'), [codeOf('Количество страниц')]: '64',
};

function memStore() {
  const data = new Map();
  let last = Promise.resolve();
  const copy = (v) => (v == null ? v : structuredClone(v));
  return {
    data,
    durable: () => false,
    async getValue(key, fallback) { return data.has(key) ? copy(data.get(key)) : fallback; },
    async set(key, value) { data.set(key, copy(value)); return { persisted: true }; },
    // как в Blob: правки идут по очереди и не затирают друг друга
    update(key, fallback, fn) {
      const work = last.then(async () => { const v = await fn(data.has(key) ? copy(data.get(key)) : copy(fallback)); data.set(key, copy(v)); return v; });
      last = work.catch(() => {});
      return work;
    },
    status: () => ({}),
  };
}

const TPL = 'Master - Schoolbooks and study guides';
const KIDS = 'Master - Kids books';
const CATS = [{ code: TPL, title: 'Учебники и пособия' }, { code: KIDS, title: 'Детские книги' }, { code: 'Master - Literature in foreign languages', title: 'Литература на иностранных языках' }, { code: 'Master - Phones', title: 'Смартфоны' }];
// Другая категория: свои коды полей, часть названий совпадает с «Учебниками».
const KIDS_ATTRS = ATTRS.filter((a) => ['Автор/Редактор', 'Издательство', 'ISBN', 'Возраст', 'Язык издания'].includes(a.title)).map((a) => ({ ...a, code: a.code.replace(/^[^*]+/, 'Kids books'), values: a.values.map((v) => ({ ...v, code: `k${v.code}` })) }));
const FOREIGN = 'Master - Literature in foreign languages';
const FOREIGN_ATTRS = [...KIDS_ATTRS, { code: 'Literature in foreign languages*Illustrations1', title: 'Иллюстрации', kaspiTitle: 'Иллюстрации', type: 'boolean', mandatory: true, multiValued: false, dictionary: false, values: [] },
  { code: 'Books*Size', title: 'Формат', kaspiTitle: 'Формат', type: 'string', mandatory: false, multiValued: false, dictionary: false, values: [] }];

function setup({ pick = () => ({ code: TPL, by: 'ai' }), aiValues = () => AI_VALUES, attrs: apiAttrs = ATTRS, completeFields = async () => ({}), busyFor = () => 0, details = async () => ({}), importProducts, subject = 'Книги', nkt = { status: 'not_in_nkt', ntin: '' }, drawError, now = () => Date.now() } = {}) {
  const calls = { imported: [], files: [], drawn: 0, fetching: 0, maxFetching: 0 };
  const store = memStore();
  const images = {
    blobConfigured: () => true,
    async publish(src) { return src.includes('.blob.') ? src : `https://x.public.blob.vercel-storage.com/${src.match(/\/(\d+)\/images/)[1]}-${src.match(/(\d+)\.webp/)[1]}.jpg`; },
    async putJpeg(name) { return `https://x.public.blob.vercel-storage.com/${name}`; },
    toJpeg: (b) => sharp(b).jpeg().toBuffer(),
  };
  const jpg = sharp({ create: { width: 40, height: 40, channels: 3, background: '#fff' } }).jpeg().toBuffer();
  const design = {
    cfConfigured: () => true, downloadImage: () => jpg, planBackground: async () => ({}), bookPrompt: () => 'p', toSquareJpeg: async (b) => b,
    async generateImage() { calls.drawn += 1; if (drawError) throw drawError; return jpg; },
  };
  const fakeWb = {
    ...wb,
    image: () => jpg,
    async parse(url) {
      const nm = String(wb.parseNmId(url));
      calls.fetching += 1; calls.maxFetching = Math.max(calls.maxFetching, calls.fetching);
      await new Promise((r) => { setTimeout(r, 2); });
      calls.fetching -= 1;
      return {
        source: 'WB', sourceId: nm, sourceUrl: url, title: `${subject === 'Книги' ? 'Рабочая тетрадь' : 'Чехол'} ${nm}`, brand: 'Эксмо', subject, subjectRoot: '', photoTotal: 8,
        description: 'Тетрадь для занятий математикой дома и в школе. '.repeat(4), options: [], wbPriceRub: null,
        images: Array.from({ length: 8 }, (_, i) => `https://basket-01.wbbasket.ru/vol1/part1/${nm}/images/big/${i + 1}.webp`),
      };
    },
  };
  const kaspi = {
    configured: () => true,
    async categories() { return CATS; },
    async attributesInfo(code) { return { attributes: code === KIDS ? KIDS_ATTRS : code === FOREIGN ? FOREIGN_ATTRS : apiAttrs, partial: false, stats: {} }; },
    async schema() { return null; },
    async importStatus(code) { calls.status = (calls.status || 0) + 1; return { code, status: calls.kaspiStatus || 'UPLOADED' }; },
    async importResult(code) { const no = Number(code.split('-')[1]) - 1; return { errors: 0, total: calls.imported[no].length, result: Object.fromEntries(calls.imported[no].map((p) => [p.sku, { state: 'FINISHED' }])) }; },
    async importProducts(body) { calls.imported.push(body); return importProducts ? importProducts(body, calls) : { code: `IMP-${calls.imported.length}`, status: 'UPLOADED' }; },
  };
  const fakeAi = {
    ...ai,
    async fillAttributes(req, { attrs, wb: w }) { const v = aiValues(w); return { values: Object.fromEntries(attrs.filter((a) => a.code in v).map((a) => [a.code, v[a.code]])), by: 'ai' }; },
    async pickCategory(req, o) { calls.picked = (calls.picked || 0) + 1; calls.pool = o.categories.map((c) => c.code); return pick(o); },
    async translateLabels() { return {}; },
    async rewriteDescription() { return `Үйде және мектепте математикамен айналысуға арналған дәптер.\n\n${'Тетрадь для занятий математикой дома и в школе. '.repeat(3)}`; },
  };
  const service = createService({
    store, wb: fakeWb, kaspi, ai: fakeAi, images, design,
    price: { ...price, nextWbSku: async ({ book, extra }) => price.__testNextWbSku({ book, extra, sheet: [] }) },
    isbn: { ...isbnLib, async lookup() { return ''; } },
  });
  const barcodes = () => ({ async find({ id }) { const c = await service.patchCard(id, (x) => { x.nkt = { ...nkt }; }); return { nkt: c.nkt }; } });
  // one request for all empty fields: aiValues (Kaspi codes) first, then the test's own completeFields
  const askFields = async (req, o) => {
    calls.fieldRequests = (calls.fieldRequests || 0) + 1;
    const own = await completeFields(req, o);
    const v = aiValues(o.wb);
    const ready = o.fields.map((f) => {
      const a = tpl.attrOf(f, apiAttrs);
      const raw = a && (v[a.code] === undefined ? v[f.code] : v[a.code]);
      return raw == null ? null : [f.code, { value: [raw].flat().map((x) => ((a.values || []).find((y) => y.code === x) || { name: x }).name), sure: true }];
    }).filter(Boolean);
    return { ...Object.fromEntries(ready), ...own };
  };
  const mass = createMassService({ store, service, wb: fakeWb, images, design, barcodes, ai: { completeFields: askFields, busyFor }, isbn: { details }, pollMs: 2, now, putFile: async (name, data) => { calls.files.push({ name, data }); return `https://blob/${name}`; } });
  const run = async () => { for (let i = 0; i < 20; i += 1) { const r = await mass.step({}, { origin: 'https://site' }); if (!r.more) return; } };
  return { calls, mass, run, service, store };
}
const links = (n, from = 1000001) => Array.from({ length: n }, (_, i) => `https://www.wildberries.ru/catalog/${from + i}/detail.aspx`);

test('template: fields, lists and macros survive filling', () => {
  const t = tpl.load();
  assert.equal(t.category, 'Master - Schoolbooks and study guides');
  assert.deepEqual(t.attributes.filter((c) => c.mandatory).map((c) => c.title), ['Тип', 'Жанр', 'Автор/Редактор', 'Издательство', 'ISBN', 'Количество страниц', 'Возраст', 'Название книги/журнала', 'Год издания', 'Язык издания', 'Переплет']);
  assert.equal(tpl.brand('эксмо'), 'Эксмо');
  assert.equal(tpl.brand('Неизвестный бренд 123'), 'Noname');
  const out = zip.read(tpl.fill([{ merchant_sku: 'WBBOOK00001', name: 'А & Б <1> $& "x"' }]));
  for (const f of t.files) if (f.name !== 'xl/worksheets/sheet2.xml') assert.ok(out.find((x) => x.name === f.name).data.equals(f.data), f.name);
  const sheet = out.find((f) => f.name === 'xl/worksheets/sheet2.xml').data.toString();
  assert.match(sheet, /<row r="4"><c r="A4"[^>]*><is><t xml:space="preserve">WBBOOK00001</);
  assert.ok(sheet.includes('А &amp; Б &lt;1&gt; $&amp; "x"'));
});

test('16 links → parts of 7, 7 and 2, every product filled as in the template', async () => {
  const { calls, mass, run, store } = setup();
  const r = await mass.enqueue({ urls: [...links(16), links(1)[0], 'abc'] });
  assert.equal(r.added, 16); assert.equal(r.repeated.length, 1); assert.deepEqual(r.invalid, ['abc']);
  await run();
  const q = await mass.view();
  assert.deepEqual(calls.imported.map((x) => x.length), [7, 7, 2], JSON.stringify(q.jobs.map((j) => [j.stage, j.message])));
  assert.equal(q.counts.sent, 16);
  assert.equal(calls.fieldRequests, 16, 'one AI request for the fields of one product');
  assert.ok(calls.maxFetching > 1, 'several WB products are read at once — the articles still differ (see below)');
  const products = calls.imported.flat();
  assert.equal(new Set(products.map((p) => p.sku)).size, 16, 'articles do not repeat');
  const p = products[0];
  assert.equal(p.category, 'Master - Schoolbooks and study guides');
  assert.equal(p.brand, 'Эксмо');
  assert.equal(p.images.length, 5, 'template limit: 4 photos + the copyright sheet');
  assert.match(p.images[0].url, /design-/, 'AI cover goes first');
  const attr = (title) => p.attributes.find((a) => a.code === codeOf(title)).value;
  assert.equal(attr('ISBN'), 'Без ISBN', 'an invented ISBN is never sent');
  assert.equal(attr('Издательство'), 'Эксмо');
  assert.equal((await store.getValue('cards')).every((c) => c.status === 'review' && !c.isbn), true);

  const x = await mass.file({}, { kind: 'zip', batch: 1, origin: 'https://site' });
  assert.equal(x.count, 7);
  const names = zip.read(calls.files[0].data).map((f) => f.name);
  assert.equal(names.length, 1 + 7 * 5);
  assert.ok(names.includes(`images/${p.sku}/5.jpg`));
  const inner = zip.read(zip.read(calls.files[0].data)[0].data).find((f) => f.name === 'xl/worksheets/sheet2.xml').data.toString();
  assert.ok(inner.includes('>математика, логика<') && inner.includes('>мягкий переплет<'), 'names, not API codes');
  await mass.enqueue({ urls: links(1) });
  await run();
  assert.equal((await mass.view()).counts.skipped, 1, 'the same product is not sent twice');
});

test('missing mandatory fields wait for the user, then the product is sent', async () => {
  const { calls, mass, run } = setup({ aiValues: () => ({ ...AI_VALUES, [codeOf('Возраст')]: undefined, [codeOf('Количество страниц')]: undefined }) });
  await mass.enqueue({ urls: links(1), noIsbn: false });
  await run();
  let [j] = (await mass.view()).jobs;
  assert.equal(j.stage, 'attention');
  assert.deepEqual(j.missing.map((m) => m.title), ['ISBN', 'Количество страниц', 'Возраст']);
  assert.equal(calls.imported.length, 0);
  await assert.rejects(mass.fix({}, { id: j.id, values: { [codeOf('Возраст')]: '99+' } }), /из списка/);
  await assert.rejects(mass.fix({}, { id: j.id, values: { [codeOf('ISBN')]: '9786010000002' } }), /ISBN неверный/);
  await mass.fix({}, { id: j.id, values: { [codeOf('Возраст')]: '6+', [codeOf('Количество страниц')]: '48', [codeOf('ISBN')]: '978-5-699-12014-7' } });
  await run();
  [j] = (await mass.view()).jobs;
  assert.equal(j.stage, 'sent', j.message);
  assert.equal(calls.imported[0][0].attributes.find((a) => a.code === codeOf('Возраст')).value, valueCode('Возраст', '6+'));
});

// Настоящие коды Kaspi API короче кодов шаблона: «Books*Author», а не «Books*Harakteristiki.books*author».
const SHORT = ATTRS.map((a) => { const [head, , tail] = a.code.split('*'); return { ...a, code: `${head}*${tail[0].toUpperCase()}${tail.slice(1)}`, title: tail, kaspiTitle: tail }; });

test('API codes differ from the template codes: values are recognised and sent under the API codes', async () => {
  const short = (title) => SHORT[ATTRS.findIndex((a) => a.title === title)].code;
  const { calls, mass, run } = setup({ attrs: SHORT, aiValues: () => ({}), completeFields: async (req, { fields }) => Object.fromEntries(fields.filter((f) => f.title !== 'Автор/Редактор').map((f) => [f.code, { value: f.kind === 'text' ? ['64'] : [f.values[0]], sure: true }])) });
  await mass.enqueue({ urls: links(1) });
  await run();
  const [j] = (await mass.view()).jobs;
  assert.equal(j.stage, 'sent', j.message);
  const sent = calls.imported[0][0].attributes;
  assert.ok(sent.every((a) => SHORT.some((x) => x.code === a.code)), JSON.stringify(sent));
  assert.ok(sent.some((a) => a.code === short('Автор/Редактор')) && sent.some((a) => a.code === short('Жанр')));
});

test('a field saved earlier under the template code moves to the API code', async () => {
  const { mass, run, service, store } = setup({ attrs: SHORT });
  await mass.enqueue({ urls: links(1), autoSend: false });
  await run();
  const [{ id }] = await store.getValue('cards');
  await service.patchCard(id, (c) => { c.attributes[codeOf('Язык издания')] = 'английский, русский'; });
  const before = (await mass.view()).jobs[0];
  await mass.fix({}, { id: before.id, values: {} });
  await run();
  const [c] = await store.getValue('cards');
  assert.deepEqual(c.attributes['Books*Language'], [valueCode('Язык издания', 'английский'), valueCode('Язык издания', 'русский')]);
  assert.equal(codeOf('Язык издания') in c.attributes, false);
});

test('AI fills what it can; unsure facts are only suggested and wait for «Принять»', async () => {
  const gaps = Object.fromEntries(['Жанр', 'Возраст', 'Год издания', 'Количество страниц'].map((t) => [codeOf(t), undefined]));
  let known = false;
  const { calls, mass, run } = setup({
    aiValues: () => ({ ...AI_VALUES, ...gaps }),
    completeFields: async () => (known ? {
      [codeOf('Жанр')]: { value: ['пособие'], sure: false }, [codeOf('Возраст')]: { value: ['6+'], sure: false },
      [codeOf('Год издания')]: { value: ['2020'], sure: false }, [codeOf('Количество страниц')]: { value: ['около 128 стр.'], sure: false },
    } : {}),
  });
  await mass.enqueue({ urls: links(2) });
  await run();
  assert.equal((await mass.view()).counts.attention, 2);
  known = true;
  await mass.aiFill();
  await run();
  const q = await mass.view();
  for (const j of q.jobs) {
    assert.deepEqual(j.missing.map((m) => m.title), ['Количество страниц', 'Год издания']);
    assert.deepEqual(j.suggest, { [codeOf('Количество страниц')]: ['128'], [codeOf('Год издания')]: ['2020'] });
  }
  assert.equal(calls.imported.length, 0, 'a guess is never sent by itself');
  await mass.accept({}, {});
  await run();
  assert.equal((await mass.view()).counts.sent, 2);
});

test('the exact edition from Google Books is used before the AI', async () => {
  const { mass, run, store } = setup({
    nkt: { status: 'found', ntin: '9785699120147', source: 'best', score: 0.95 },
    aiValues: () => ({ ...AI_VALUES, [codeOf('Год издания')]: undefined, [codeOf('Количество страниц')]: undefined }),
    details: async (isbn) => (isbn === '9785699120147' ? { author: 'Иванов И.', year: '2019', pages: '96' } : {}),
  });
  await mass.enqueue({ urls: links(1) });
  await run();
  const [c] = await store.getValue('cards');
  assert.equal(c.attributes[codeOf('Количество страниц')], '96');
  assert.deepEqual(c.attributes[codeOf('Год издания')], [valueCode('Год издания', '2019')]);
  assert.equal(c.attributes[codeOf('Автор/Редактор')], 'Иванов И.');
});

test('barcode: a confident NKT match gives the real ISBN, a doubtful one does not', async () => {
  for (const [score, isbn] of [[0.95, '9785699120147'], [0.65, '']]) {
    const { mass, run } = setup({ nkt: { status: 'found', ntin: '9785699120147', source: 'best', score } });
    await mass.enqueue({ urls: links(1) });
    await run();
    const [j] = (await mass.view()).jobs;
    assert.equal(j.isbn, isbn); assert.equal(j.nkt.ntin, '9785699120147');
  }
});

test('not a book → asks; «Всё равно добавить» continues; design can be switched off', async () => {
  const { calls, mass, run } = setup({ subject: 'Чехлы' });
  await mass.enqueue({ urls: links(1), design: false });
  await run();
  let [j] = (await mass.view()).jobs;
  assert.equal(j.askForce, true);
  await mass.retry({ id: j.id, mode: 'force' });
  await run();
  [j] = (await mass.view()).jobs;
  assert.equal(j.stage, 'sent', j.message); assert.equal(j.askForce, false);
  assert.equal(calls.drawn, 0);
});

test('AI limit: the product waits instead of going out without a design', async () => {
  const { calls, mass, run } = setup({ drawError: Object.assign(new Error('квота'), { code: 'ai_quota' }) });
  await mass.enqueue({ urls: links(8) });
  await run();
  const q = await mass.view();
  assert.equal(q.counts.active, 8);
  assert.ok(q.jobs.every((j) => j.waiting), JSON.stringify(q.jobs));
  assert.ok(calls.drawn <= 4, 'after the first refusals the rest do not ask the AI again');
  assert.equal(calls.imported.length, 0);
  for (const j of q.jobs) await mass.retry({ id: j.id, mode: 'no-design' });
  await run();
  assert.equal((await mass.view()).counts.sent, 8);
});

test('Kaspi refuses a part → products go one by one, only the bad one stays', async () => {
  const { calls, mass, run } = setup({
    importProducts(body, c) {
      if (body.some((p) => /1000003/.test(p.title))) throw Object.assign(new Error('Kaspi 400: bad product'), { status: 400 });
      return { code: `IMP-${c.imported.length}` };
    },
  });
  await mass.enqueue({ urls: links(7) });
  await run();
  const q = await mass.view();
  assert.equal(calls.imported[0].length, 7);
  assert.equal(q.counts.sent, 6);
  assert.match(q.jobs.find((j) => j.stage === 'attention').message, /bad product/);
});

test('without auto-send products wait for the button; pause stops the queue', async () => {
  const { calls, mass, run } = setup();
  await mass.enqueue({ urls: links(2), autoSend: false });
  await mass.pause({ paused: true });
  await run();
  assert.equal((await mass.view()).counts.active, 2);
  await mass.pause({ paused: false });
  await run();
  assert.equal((await mass.view()).counts.ready, 2);
  assert.equal(calls.imported.length, 0);
  await mass.sendReady();
  await run();
  assert.deepEqual(calls.imported.map((x) => x.length), [2]);
});

test('status of one product in a shared import', () => {
  const { service } = setup();
  const i = service.__test.interpret;
  const res = { errors: 1, total: 2, result: { ' A': { state: 'FINISHED' }, B: { state: 'ERROR', errors: ['Плохое фото'] } } };
  assert.equal(i({ status: 'FINISHED' }, res, 'A').status, 'published');
  assert.equal(i({ status: 'FINISHED' }, res, 'B').error, 'Плохое фото');
  assert.equal(i({ status: 'FINISHED' }, res, 'C').status, 'error');
  assert.equal(i({ status: 'FINISHED' }, { errors: 0, total: 1, result: { A: { state: 'FINISHED' } } }, 'A').status, 'published');
  assert.equal(i({ status: 'FINISHED' }, { errors: 1, total: 1, result: { A: {} } }, 'A').status, 'error');
});

test('access: only the cron is public', () => {
  assert.equal(handler.isPublic({ query: { op: 'mass-cron' } }), true);
  for (const op of ['mass-queue', 'mass-enqueue', 'mass-step', 'mass-file']) assert.equal(handler.isPublic({ query: { op } }), false);
});

test('«too many requests per minute» from the cover AI: a minute of waiting, not half an hour', async () => {
  const drawError = Object.assign(new Error('Agnes AI: слишком много запросов в минуту'), { code: 'ai_quota', retryMs: 60_000 });
  const { mass, run, store } = setup({ drawError });
  await mass.enqueue({ urls: links(2) });
  await run();
  const { jobs } = await store.getValue('mass-queue');
  for (const j of jobs) {
    assert.equal(j.stage, 'cover');
    assert.match(j.message, /ждёт ИИ/);
    assert.ok(j.lockUntil - Date.now() <= 61_000, `about a minute: ${j.lockUntil - Date.now()}`);
  }
});

test('status check: one Kaspi request per import and one save for all cards, nothing saved without changes', async () => {
  const { calls, mass, run, service, store } = setup();
  await mass.enqueue({ urls: links(14) });
  await run();
  let writes = 0;
  const update = store.update;
  store.update = (key, ...rest) => { if (key === 'cards') writes += 1; return update(key, ...rest); };
  await service.cron();
  assert.deepEqual([calls.status, writes], [2, 0], 'still on review');
  calls.kaspiStatus = 'FINISHED';
  const r = await service.cron();
  assert.deepEqual([calls.status, writes], [4, 1]);
  assert.equal(r.checked, 14);
  assert.ok(r.results.every((x) => x.status === 'published'));
  assert.ok((await store.getValue('cards')).every((c) => c.status === 'published' && c.checkedAt));
  assert.equal((await service.cron()).checked, 0);
});

test('no text AI is free → a waiting product does not touch the cards and its waits are not counted', async () => {
  let busy = 0;
  let down = true;
  const { mass, store, calls } = setup({ aiValues: () => ({}), busyFor: () => busy, completeFields: async () => { if (down) throw new Error('AI недоступен: исчерпан лимит Gemini'); return {}; } });
  await mass.enqueue({ urls: links(1) });
  const step = () => mass.step({}, { origin: 'https://site' });
  const job = async () => (await store.getValue('mass-queue')).jobs[0];
  const unlock = () => store.update('mass-queue', null, (q) => { q.jobs[0].lockUntil = 0; return q; });
  await step();
  assert.equal((await job()).waits, 1);
  const before = JSON.stringify(await store.getValue('cards'));
  busy = 5 * 60_000;
  await unlock();
  await step();
  let j = await job();
  assert.equal(j.waits, 1);
  assert.match(j.message, /^В очереди к ИИ — продолжится сам через 5 мин$/);
  assert.equal(JSON.stringify(await store.getValue('cards')), before);
  assert.equal(calls.fieldRequests, 1);
  busy = 0; down = false;
  await unlock();
  await step();
  j = await job();
  assert.notEqual(j.stage, 'attrs');
});

test('image limit for the whole day: the product waits rarer and rarer and does not fall into «Нужно дополнить»', async () => {
  const { mass, store } = setup({ drawError: Object.assign(new Error('лимит'), { code: 'ai_quota', retryMs: 60_000 }) });
  await mass.enqueue({ urls: links(1) });
  const job = async () => (await store.getValue('mass-queue')).jobs[0];
  let total = 0;
  for (let i = 0; i < 90; i += 1) {
    await store.update('mass-queue', null, (q) => { q.jobs[0].lockUntil = 0; return q; });
    const t = Date.now();
    await mass.step({}, { origin: 'https://site' });
    total += (await job()).lockUntil - t;
  }
  const j = await job();
  assert.equal(j.stage, 'cover');
  assert.equal(j.waiting, true);
  assert.match(j.message, /продолжится сам через 15 мин/);
  assert.ok(total > 15 * 3600_000, `${total / 3600_000} h`);
});

test('each book gets its own category: fields of that category, no template category for everything', async () => {
  const { calls, mass, run } = setup({ pick: ({ wb: w }) => ({ code: /1000002/.test(w.title) ? KIDS : TPL, by: 'ai' }) });
  await mass.enqueue({ urls: links(2) });
  await run();
  assert.equal((await mass.view()).counts.sent, 2, JSON.stringify((await mass.view()).jobs.map((j) => j.message)));
  assert.deepEqual(calls.pool, [TPL, KIDS, FOREIGN], 'only book categories are offered');
  const sent = calls.imported.flat();
  const kids = sent.find((p) => p.category === KIDS);
  assert.ok(kids.attributes.length && kids.attributes.every((a) => a.code.startsWith('Kids books*')), JSON.stringify(kids.attributes));
  assert.ok(sent.some((p) => p.category === TPL));
  assert.equal((await mass.file({}, { kind: 'xlsm', origin: 'https://site' })).count, 1, 'Excel: only the template category');
});

test('no AI answer → the product waits, a keyword guess is not used; the user can choose', async () => {
  const wait = setup({ pick: () => ({ code: KIDS, by: 'keywords', aiError: 'AI недоступен' }) });
  await wait.mass.enqueue({ urls: links(1) });
  await wait.run();
  assert.equal((await wait.mass.view()).jobs[0].waiting, true);
  const { calls, mass, run } = setup();
  await mass.enqueue({ urls: links(1), autoSend: false });
  await run();
  const [j] = (await mass.view()).jobs;
  await mass.chooseCategory({ id: j.id, category: KIDS });
  await run();
  await mass.sendReady();
  await run();
  assert.equal(calls.imported[0][0].category, KIDS);
  assert.equal(calls.picked, 1);
});

test('resend: new category, same article and photos, nothing goes out without the button, first N only', async () => {
  let kids = false;
  const { calls, mass, run, service, store } = setup({ pick: ({ wb: w }) => ({ code: kids && !/1000008/.test(w.title) ? KIDS : TPL, by: 'ai' }) });
  await mass.enqueue({ urls: links(9) });
  await run();
  assert.equal((await mass.resendList()).cards.length, 0, 'still on review');
  calls.kaspiStatus = 'FINISHED';
  await service.cron();
  const before = calls.imported.flat();
  const drawn = calls.drawn;
  const list = (await mass.resendList()).cards;
  assert.equal(list.length, 9);
  kids = true;
  const skip = list.find((c) => /1000009/.test(c.title));
  await mass.resend({ ids: list.filter((c) => c !== skip).map((c) => c.id) });
  await run();
  let q = await mass.view();
  assert.deepEqual([q.counts.ready, q.counts.skipped], [7, 1], JSON.stringify(q.jobs.map((j) => [j.stage, j.message])));
  assert.equal(calls.imported.flat().length, 9, 'nothing is sent by itself');
  const cards = await store.getValue('cards');
  assert.equal(cards.filter((c) => c.status === 'published').length, 2, 'the unmarked one and the one whose category was right are untouched');
  await mass.sendReady({ limit: 5 });
  await run();
  const again = calls.imported.flat().slice(9);
  assert.equal(again.length, 5);
  for (const p of again) {
    const old = before.find((x) => x.sku === p.sku);
    assert.equal(p.category, KIDS);
    assert.deepEqual(p.images, old.images);
    assert.equal(p.description, old.description);
    const lang = (x) => x.attributes.find((a) => /\*language$/i.test(a.code) || /language/i.test(a.code)).value;
    assert.deepEqual(lang(p), lang(old).map((v) => `k${v}`), 'the value moves to the code of the new category');
  }
  q = await mass.view();
  assert.equal(q.counts.ready, 2);
  assert.equal(calls.drawn, drawn, 'covers are not drawn again');
});

test('products queued before the update get a category before they are sent', async () => {
  const { calls, mass, run, store } = setup({ pick: () => ({ code: KIDS, by: 'ai' }) });
  await mass.enqueue({ urls: links(1), autoSend: false });
  await run();
  await store.update('mass-queue', null, (v) => { delete v.jobs[0].cat; v.jobs[0].opts.autoSend = true; return v; });
  await run();
  assert.equal(calls.picked, 2);
  assert.equal(calls.imported[0][0].category, KIDS);
});

test('refill by a list of articles: the given category without the AI, ahead of the queue, sent only by the button', async () => {
  const { calls, mass, run, service, store } = setup();
  await mass.enqueue({ urls: links(3) });
  await run();
  calls.kaspiStatus = 'FINISHED';
  await service.cron();
  const cards = await store.getValue('cards');
  await service.patchCard(cards[0].id, (c) => { c.attributes['Books*Size'] = '17x1 см'; });
  const asked = calls.fieldRequests;
  const picked = calls.picked;
  await assert.rejects(mass.resend({ skus: cards[0].sku }), /Выберите категорию/);
  await assert.rejects(mass.resend({ skus: cards[0].sku, category: 'Master - Phones' }), /книжной категории/);
  const r = await mass.resend({ skus: `${cards[0].sku}, ${cards[1].sku.toLowerCase()}\nWBBOOK99999`, category: FOREIGN, illustrated: true });
  assert.equal(r.added, 2); assert.deepEqual(r.notFound, ['WBBOOK99999']);
  assert.equal((await store.getValue('mass-queue')).jobs[0].direct, true);
  await run();
  const q = await mass.view();
  assert.equal(q.counts.ready, 2, JSON.stringify(q.jobs.map((j) => [j.stage, j.message])));
  assert.deepEqual([calls.fieldRequests, calls.picked], [asked, picked], 'the AI is not asked');
  assert.equal(calls.imported.flat().length, 3);
  await mass.sendReady();
  await run();
  const sent = calls.imported.flat().slice(3);
  assert.deepEqual(sent.map((p) => p.category), [FOREIGN, FOREIGN]);
  for (const p of sent) {
    assert.equal(p.attributes.find((a) => /Illustrations/.test(a.code)).value, true);
    assert.equal(p.attributes.some((a) => a.code === 'Books*Size'), false);
  }
});

test('one category for several products: for new links and for the marked ones in the queue', async () => {
  let down = true;
  const { calls, mass, run } = setup({ pick: () => (down ? { code: KIDS, by: 'keywords', aiError: 'AI недоступен' } : { code: TPL, by: 'ai' }) });
  await mass.enqueue({ urls: links(2), categories: [KIDS], autoSend: false });
  await run();
  assert.equal(calls.picked || 0, 0);
  assert.equal((await mass.view()).counts.ready, 2);
  await mass.enqueue({ urls: links(3, 2000001), autoSend: false });
  await run();
  const waiting = (await mass.view()).jobs.filter((j) => j.waiting);
  assert.equal(waiting.length, 3); assert.ok(waiting.every((j) => j.choose));
  const r = await mass.chooseCategory({ ids: waiting.map((j) => j.id), category: KIDS });
  assert.equal(r.changed, 3);
  await run();
  await mass.sendReady();
  await run();
  assert.deepEqual([...new Set(calls.imported.flat().map((p) => p.category))], [KIDS]);
  assert.equal(calls.imported.flat().length, 5);
  await assert.rejects(mass.chooseCategory({ ids: waiting.map((j) => j.id), category: TPL }), /до отправки/);
});

test('several categories: own links need no AI, the common list is picked only from the chosen ones', async () => {
  const { calls, mass, run } = setup({ pick: () => ({ code: FOREIGN, by: 'ai' }) });
  await assert.rejects(mass.enqueue({ urls: links(1), categories: ['Master - Phones'] }), /книжной категории/);
  const r = await mass.enqueue({
    categories: [KIDS, FOREIGN, TPL], autoSend: false, urls: links(1, 3000001),
    groups: [{ category: KIDS, urls: links(2).join('\n') }, { category: TPL, urls: links(1, 2000001) }, { category: FOREIGN, urls: '' }],
  });
  assert.equal(r.added, 4);
  await run();
  assert.equal(calls.picked, 1);
  assert.deepEqual([...calls.pool].sort(), [KIDS, FOREIGN, TPL].sort());
  const by = (await mass.view()).jobs.map((j) => j.category).sort();
  assert.equal(by.filter((c) => c === 'Детские книги').length, 2, JSON.stringify(by));
  const ready = (await mass.view()).jobs.filter((j) => j.stage === 'ready');
  assert.ok(ready.length >= 3);
  await mass.sendReady({ ids: [ready[0].id] });
  await run();
  assert.equal(calls.imported.flat().length, 1, 'only the marked product is sent');
});

test('fields of another category never reach the card or Kaspi', async () => {
  const { calls, mass, run, service, store } = setup();
  await mass.enqueue({ urls: links(1), categories: [KIDS], autoSend: false });
  await run();
  const [card] = await store.getValue('cards');
  // The category changes while the fields are being collected.
  const filling = service.autoAttributes({}, { id: card.id }, { useAi: false, after: () => assert.fail('fields of the old category were saved') });
  await service.patchCard(card.id, (c) => { c.categoryCode = TPL; c.attributes = {}; });
  await filling;
  assert.deepEqual((await store.getValue('cards'))[0].attributes, {});
  // Leftovers saved earlier are not sent.
  await service.patchCard(card.id, (c) => { Object.assign(c, { categoryCode: KIDS, attributes: { ...card.attributes, 'Other*Genre': 'x' } }); });
  await mass.sendReady();
  await run();
  const sent = calls.imported.flat();
  assert.equal(sent.length, 1, JSON.stringify((await mass.view()).jobs.map((j) => j.message)));
  assert.equal(sent[0].attributes.some((a) => a.code === 'Other*Genre'), false);
});

test('timing: work and waiting of each product, speed of the last hour, forecast', async () => {
  let clock = Date.parse('2027-01-02T10:00:00Z');
  const { mass, run, store } = setup({ now: () => (clock += 200) });
  await mass.enqueue({ urls: links(4), autoSend: false, categories: [KIDS] });
  assert.equal((await mass.view()).time.leftMs, 0, 'no forecast without data');
  await run();
  const v = await mass.view();
  assert.equal(v.counts.ready, 4, JSON.stringify(v.jobs.map((j) => j.message)));
  for (const { time: t } of v.jobs) assert.ok(t.from && t.done > t.from && t.work > 0 && t.work <= t.done - t.from, JSON.stringify(t));
  assert.equal(v.time.doneHour, 4);
  assert.ok(v.time.workMs > 0 && v.time.stages.some((x) => x.stage === 'fetch'));
  await store.update('mass-queue', null, (q) => { q.done = Array.from({ length: 30 }, (_, i) => ({ at: clock - i * 60_000, from: clock - i * 60_000 - 1000, work: 1000, times: {} })); q.jobs.forEach((j) => { j.stage = 'text'; j.lockUntil = clock + 1e9; }); return q; });
  const left = (await mass.view()).time.leftMs / 60_000;
  assert.ok(left > 3.5 && left < 4.5, `30 in half an hour → 4 products in about 4 minutes, got ${left}`);
  clock += 2 * 3600_000;
  assert.equal((await mass.view()).time.leftMs, 0, 'stalled: no invented forecast');
});
