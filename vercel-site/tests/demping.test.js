'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFake, install } = require('./helpers/fake-sheets');
const engine = require('../lib/demping/engine');
const costs = require('../lib/demping/costs');
const offers = require('../lib/demping/offers');
const store = require('../lib/demping/store');
const service = require('../lib/demping/service');
const handler = require('../lib/demping/handler');
const { findColumn } = require('../lib/column-map');

const ME = '30418106';
const mine = (price) => ({ merchantId: ME, merchantName: 'GRANTS BOOK - офиц. магазин', price });
const rival = (id, price, name = `Продавец ${id}`) => ({ merchantId: String(id), merchantName: name, price });

// ---------- engine: решения о цене ----------

test('снижение: лидер ≤ моей цены → лидер − шаг', () => {
  const d = engine.decide({ myPrice: 2650, leaderPrice: 2600, min: 2000, max: 3000, step: 10, lower: true, raise: true });
  assert.equal(d.price, 2590);
  assert.equal(d.changed, true);
  // равная цена тоже снижается
  assert.equal(engine.decide({ myPrice: 2650, leaderPrice: 2650, min: 2000, max: 3000, step: 10, lower: true, raise: false }).price, 2640);
  // Снижение ВЫКЛ — цена не меняется
  assert.equal(engine.decide({ myPrice: 2650, leaderPrice: 2600, min: 2000, max: 3000, step: 10, lower: false, raise: false }).price, 2650);
});

test('поднятие: лидер − шаг > моей цены → лидер − шаг; без поднятия — без изменений', () => {
  assert.equal(engine.decide({ myPrice: 2650, leaderPrice: 3000, min: 2000, max: 3500, step: 10, lower: true, raise: true }).price, 2990);
  const off = engine.decide({ myPrice: 2650, leaderPrice: 3000, min: 2000, max: 3500, step: 10, lower: true, raise: false });
  assert.equal(off.price, 2650);
  assert.equal(off.changed, false);
  // лидер − шаг = моя цена → уже оптимально
  assert.equal(engine.decide({ myPrice: 2990, leaderPrice: 3000, min: 2000, max: 3500, step: 10, raise: true }).changed, false);
});

test('зажим в [мин; макс]: упёрлись в минимум и ограничение максимумом', () => {
  const low = engine.decide({ myPrice: 2650, leaderPrice: 1000, min: 1500, max: 3000, step: 10, lower: true, raise: true });
  assert.equal(low.price, 1500);
  assert.equal(low.atMin, true);
  assert.equal(engine.statusOf({ market: engine.market([mine(1500), rival(1, 1000)], { merchantId: ME }), decision: low }).code, 'atMin');
  const high = engine.decide({ myPrice: 2650, leaderPrice: 5000, min: 1500, max: 3000, step: 10, lower: true, raise: true });
  assert.equal(high.price, 3000);
  assert.equal(high.atMax, true);
  // мы на минимуме, но дешевле лидера — это не «упёрлись»
  const cheaper = engine.decide({ myPrice: 1500, leaderPrice: 1505, min: 1500, max: 3000, step: 10, lower: true, raise: false });
  assert.equal(cheaper.price, 1500);
  assert.equal(cheaper.atMin, false);
  // цена ниже нового минимума поднимается до него
  assert.equal(engine.decide({ myPrice: 1000, leaderPrice: 5000, min: 1500, max: 3000, raise: false }).price, 1500);
});

test('нет конкурентов: Поднятие ВКЛ → макс. цена, иначе без изменений', () => {
  assert.equal(engine.decide({ myPrice: 2650, leaderPrice: null, min: 2000, max: 3200, raise: true }).price, 3200);
  const keep = engine.decide({ myPrice: 2650, leaderPrice: null, min: 2000, max: 3200, raise: false });
  assert.equal(keep.price, 2650);
  assert.equal(keep.changed, false);
  const m = engine.market([mine(2650)], { merchantId: ME });
  assert.equal(m.leaderPrice, null);
  assert.equal(m.place, 1);
  assert.equal(m.total, 1);
  assert.equal(engine.statusOf({ market: m, decision: keep }).code, 'noCompetitors');
});

test('свой оффер исключается из конкурентов: по merchantId и запасной вариант по имени', () => {
  const list = [mine(2600), rival(1, 2700), rival(2, 2800)];
  const byId = engine.market(list, { merchantId: ME });
  assert.equal(byId.myKaspiPrice, 2600);
  assert.equal(byId.leaderPrice, 2700);
  assert.equal(byId.competitors.length, 2);
  assert.equal(byId.place, 1);
  // без merchantId в настройках — по имени «GRANTS BOOK»
  const byName = engine.market([rival(1, 2500), { merchantId: '999', merchantName: 'GRANTS BOOK - офиц. магазин', price: 2600 }], { merchantId: '' });
  assert.equal(byName.myKaspiPrice, 2600);
  assert.equal(byName.leaderPrice, 2500);
  assert.equal(byName.place, 2);
  // merchantId задан — чужой продавец с похожим именем не считается моим
  const other = engine.market([{ merchantId: '555', merchantName: 'Grants Book Shop', price: 2000 }, mine(2600)], { merchantId: ME });
  assert.equal(other.leaderPrice, 2000);
  // моего оффера нет в выдаче
  const absent = engine.market([rival(1, 2500)], { merchantId: ME });
  assert.equal(absent.mine, null);
  assert.equal(engine.statusOf({ market: absent, decision: null }).code, 'noOffer');
});

test('позиция «N из M» — порядок продавцов в ответе Kaspi', () => {
  const tie = engine.market([mine(2650), rival(1, 2650), rival(2, 2700)], { merchantId: ME });
  assert.equal(tie.place, 1);
  assert.equal(tie.total, 3);
  const second = engine.market([rival(1, 2600), rival(2, 2600), mine(2650), rival(3, 2700)], { merchantId: ME });
  assert.equal(second.place, 3);
  assert.equal(second.total, 4);
  assert.equal(second.leaderPrice, 2600);
  // цены приходят дробными строками/числами — целые ₸
  assert.equal(engine.market([{ merchantId: ME, merchantName: 'x', price: '2650.0' }], { merchantId: ME }).myKaspiPrice, 2650);
});

test('более дорогой продавец выше нас (бонус): место 2, лидер по цене прежний, цена не меняется', () => {
  // живой ответ Kaspi по 154037693 от 25.12.2026
  const list = [rival(1, 3080, 'Mektep books'), mine(2998), rival(2, 2999, 'CHOICE STORE'), rival(3, 4160, 'EVRIKA')];
  const m = engine.market(list, { merchantId: ME });
  assert.equal(m.place, 2);
  assert.equal(m.firstIsMine, false);
  assert.deepEqual([m.firstName, m.firstPrice], ['Mektep books', 3080]);
  assert.deepEqual(m.outrankedBy, { name: 'Mektep books', price: 3080 });
  assert.equal(m.leaderPrice, 2999);
  const decision = engine.decide({ myPrice: 2998, leaderPrice: m.leaderPrice, min: 2170, max: 3050, step: 1 });
  assert.equal(decision.price, 2998);
  assert.equal(engine.statusOf({ market: m, decision }).code, 'notFirst');
  // выше стоит более дешёвый — это обычная цена, не бонус
  assert.equal(engine.market([rival(1, 2900), mine(2998)], { merchantId: ME }).outrankedBy, null);
});

test('проверка ввода: мин > 0, мин ≤ макс, 50–150% базовой, без мин. цены не включить', () => {
  const base = { basePrice: 2650 }; // 50–150%: 1325…3975
  assert.equal(engine.validate({ min: 2000, max: 3000, step: 10 }, base).ok, true);
  assert.match(engine.validate({ min: 0 }, base).errors.min, /Больше 0/);
  assert.match(engine.validate({ min: -5 }, base).errors.min, /Больше 0/);
  assert.match(engine.validate({ min: 12.5 }, base).errors.min, /Целое/);
  assert.match(engine.validate({ min: 1300 }, base).errors.min, /50–150%/);
  assert.match(engine.validate({ max: 4000 }, base).errors.max, /50–150%/);
  assert.match(engine.validate({ min: 3000, max: 2500 }, base).errors.min, /больше макс/);
  assert.match(engine.validate({ min: null, enabled: true }, base).errors.enabled, /мин. цену/);
  assert.equal(engine.validate({ max: '' }, base).value.max, 2650); // по умолчанию = базовая
  assert.equal(engine.validate({ step: '' }, base).value.step, 10);
  assert.deepEqual(engine.bounds(2650), { lo: 1325, hi: 3975, base: 2650 });
});

// ---------- costs: рекомендуемая мин. цена ----------

function bruteMin(c, minProfit) {
  for (let p = 10; p <= 200000; p += 10) if (costs.profitAt(p, c) >= minProfit - 1e-9) return p;
  return null;
}

test('рекомендуемая мин. цена: наименьшая P кратная 10 с прибылью ≥ мин. прибыли', () => {
  const c = costs.costsOf({ cost: 1500, tax: 0.03, commission: 0.125, pack: 40, delivery: 10, ads: 0 });
  // 2010: 2010×0,845 − (1550 + 149) = −0,55; 2020: +7,9
  assert.equal(costs.recommendedMin(c, 0), 2020);
  assert.ok(costs.profitAt(2020, c) >= 0);
  assert.ok(costs.profitAt(2010, c) < 0);
  assert.equal(costs.recommendedMin(c, 500), bruteMin(c, 500));
  // доставка Kaspi по ступеням
  assert.deepEqual([1000, 1001, 3000, 5000, 10000, 10001].map(costs.kaspiDelivery), [49, 149, 149, 199, 799, 1299]);
  // проценты «3» и «12,5» читаются как доли
  assert.deepEqual([costs.rate('3'), costs.rate('12,5'), costs.rate(0.125)], [0.03, 0.125, 0.125]);
  // случайные товары — совпадает с полным перебором (ступени доставки делают прибыль немонотонной)
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < 300; i += 1) {
    const x = costs.costsOf({ cost: Math.round(rnd() * 15000), tax: 0.03, commission: 0.125, pack: Math.round(rnd() * 100), delivery: Math.round(rnd() * 50), ads: Math.round(rnd() * 300) });
    const target = Math.round(rnd() * 2000) - 200;
    assert.equal(costs.recommendedMin(x, target), bruteMin(x, target), JSON.stringify({ x, target }));
  }
});

// ---------- «Прайс KASPI»: заголовки, артикул, код товара ----------

test('артикул с \\n в начале и заголовок «Ссылка товара КASPI» (кириллическая К)', () => {
  assert.equal(store.cleanSku('\nWBFIC0015'), 'WBFIC0015');
  assert.equal(store.cleanSku(' \r\n WBKIDS905 '), 'WBKIDS905');
  const headers = ['Артикул', 'Ссылка товара КASPI', 'Цена Kaspi округл. до 10 (₸)'];
  assert.equal(findColumn(headers, 'kaspiPrice', 'kaspiUrl'), 1);
  assert.equal(findColumn(headers, 'kaspiPrice', 'basePrice'), 2);
  const { kaspiCodeFrom } = service.__test;
  assert.equal(kaspiCodeFrom('', 'https://kaspi.kz/shop/p/lermontov-m-ju-geroi-166628759/'), '166628759');
  assert.equal(kaspiCodeFrom('', 'https://kaspi.kz/shop/p/x-166628759/?c=750000000'), '166628759');
  assert.equal(kaspiCodeFrom(222222222, 'https://kaspi.kz/shop/p/x-111111111/'), '222222222');
  assert.equal(kaspiCodeFrom('', 'https://kaspi.kz/shop/p/no-code/?c=750000000'), '');
});

// ---------- offers.js: запрос, ретраи, капча ----------

function reply(status, body, type = 'application/json') {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { status, headers: { get: () => type }, text: async () => text };
}

test('витрина Kaspi: формат запроса по ТЗ и разбор ответа', async () => {
  let seen = null;
  const fetchImpl = async (url, init) => { seen = { url, init }; return reply(200, { offers: [mine(2650), rival(1, '2600.0')], total: 2, offersCount: 2 }); };
  const r = await offers.fetchOffers('166628759', { cityId: '710000000', fetchImpl, proxyUrl: '' });
  assert.equal(seen.url, 'https://kaspi.kz/yml/offer-view/offers/166628759');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers['X-KS-City'], '710000000');
  assert.equal(seen.init.headers.Referer, 'https://kaspi.kz/shop/p/-166628759/?c=710000000');
  assert.equal(seen.init.headers['Content-Type'], 'application/json; charset=UTF-8');
  assert.match(seen.init.headers['User-Agent'], /Mozilla\/5\.0/);
  assert.deepEqual(JSON.parse(seen.init.body), {
    cityId: '710000000', id: '166628759', merchantUID: [], limit: 64, page: 0, sortOption: 'PRICE',
    highRating: null, searchText: null, zoneId: ['Magnum_ZONE1'], installationId: '-1',
  });
  assert.deepEqual(r.offers.map((o) => [o.merchantId, o.price]), [[ME, 2650], ['1', 2600]]);
  assert.equal(r.total, 2);
});

test('витрина Kaspi: 403/429 → 2 повтора с паузой, капча → ошибка без падения', async () => {
  const pauses = [];
  let n = 0;
  const flaky = async () => (++n < 3 ? reply(n === 1 ? 403 : 429, 'Forbidden', 'text/html') : reply(200, { offers: [mine(1000)], total: 1 }));
  const ok = await offers.fetchOffers('123456', { fetchImpl: flaky, proxyUrl: '', allowImpit: false, sleepImpl: async (ms) => pauses.push(ms) });
  assert.equal(ok.offers.length, 1);
  assert.equal(n, 3);
  assert.equal(pauses.length, 2);
  const captcha = async () => reply(200, '<html><body>captcha</body></html>', 'text/html');
  await assert.rejects(
    offers.fetchOffers('123456', { fetchImpl: captcha, proxyUrl: '', allowImpit: false, sleepImpl: async () => {} }),
    (e) => e.kind === 'blocked' && /капча/.test(e.message) && e.attempts.length === 3,
  );
  await assert.rejects(offers.fetchOffers('', {}), (e) => e.kind === 'no_code');
  assert.equal(offers.normalizeProxy('host.example:8080:user:p@ss'), 'http://user:p%40ss@host.example:8080');
  assert.equal(offers.normalizeProxy('"http://u:p@h:1"'), 'http://u:p@h:1');
});

test('mapLimit: не больше 3 запросов одновременно', async () => {
  let active = 0;
  let peak = 0;
  const results = await offers.mapLimit([...Array(10).keys()], async (i) => {
    active += 1; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active -= 1;
    return i * 2;
  }, { pause: [0, 0] });
  assert.equal(peak, 3);
  assert.deepEqual(results.map((r) => r.value), [...Array(10).keys()].map((i) => i * 2));
});

// ---------- полный путь на поддельной таблице ----------

const PRICE_HEADER = ['Артикул', 'Название', 'Цена оптовая', 'Налог', 'Комиссия Kaspi', 'Расходы на упаковку', 'Доставка', 'Цена за рекламу', 'Маржа', 'Цена Kaspi округл. до 10 (₸)', 'Количество', 'Дни доставки', 'Ссылка товара КASPI', 'Код товара Kaspi', '_PHOTO_URL_FOR_PRINT'];
const PRICE_ROWS = [
  ['\nWBFIC0015', 'Лермонтов: Герой нашего времени', 1500, 0.03, 0.125, 40, 10, 0, 0.2, 2650, 30, 2, 'https://kaspi.kz/shop/p/lermontov-166628759/', '', 'https://img.example/1.jpg'],
  ['WBKIDS905', 'Детский детектив', 1650, 0.03, 0.125, 40, 10, 0, 0.2, 2910, 30, 2, 'https://kaspi.kz/shop/p/detektiv-111111111/', 222222222, ''],
  ['NOCODE1', 'Без кода', 500, 0.03, 0.125, 40, 10, 0, 0.2, 1000, 5, 2, '', '', ''],
  ['NOBASE1', 'Без цены', 500, 0.03, 0.125, 40, 10, 0, 0.2, '', 5, 2, '', 333333333, ''],
];

function setup() {
  const fake = createFake();
  fake.seed('Прайс KASPI', [PRICE_HEADER, ...PRICE_ROWS]);
  const restore = install(fake);
  service.__test.reset();
  // Every test starts from an empty store: no memory copy and no (in-memory) Runtime Cache.
  const kvState = globalThis.__GB_DEMPING_KV;
  kvState.memory.clear();
  kvState.index = null;
  kvState.indexAt = 0;
  kvState.functionsPromise = Promise.resolve(null);
  globalThis.__GB_DEMPING_CATALOG.functionsPromise = Promise.resolve(null);
  const originalFetch = offers.fetchOffers;
  const originalMap = offers.mapLimit;
  const market = new Map();
  const fetchCalls = [];
  offers.fetchOffers = async (code, options) => {
    fetchCalls.push({ code, cityId: options.cityId });
    const value = market.get(code);
    if (value instanceof Error) throw value;
    return { code, offers: value || [], total: (value || []).length, attempts: [] };
  };
  offers.mapLimit = (items, fn, options = {}) => originalMap(items, fn, { ...options, pause: [0, 0] });
  return {
    fake,
    market,
    fetchCalls,
    restore() { restore(); offers.fetchOffers = originalFetch; offers.mapLimit = originalMap; service.__test.reset(); },
  };
}

function fakeRes() {
  return {
    statusCode: 0, headers: {}, body: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(b) { this.body = b; },
    json() { return JSON.parse(this.body); },
  };
}

async function call(op, { method = 'GET', body, headers = {}, query = {} } = {}) {
  const res = fakeRes();
  await handler.handler({ method, query: { module: 'demping', op, ...query }, headers, body }, res);
  return { status: res.statusCode, json: res.json(), raw: res.body };
}

function withEnv(vars, fn) {
  return async () => {
    const before = {};
    for (const [k, v] of Object.entries(vars)) { before[k] = process.env[k]; if (v == null) delete process.env[k]; else process.env[k] = v; }
    try { await fn(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  };
}

const SECRET = 'feed-secret-0123456789abcdef';

test('добавление: рекомендованная мин., макс. = базовая, шаг 10, Снижение/Поднятие ВКЛ, Включён = НЕТ', async () => {
  const env = setup();
  try {
    const r = await service.addProducts(['WBFIC0015', 'WBKIDS905', 'NOCODE1', 'NOBASE1', 'NOPE']);
    assert.deepEqual(r.added, ['WBFIC0015', 'WBKIDS905']);
    assert.deepEqual(r.skipped.map((s) => [s.sku, s.reason]), [
      ['NOCODE1', 'Нет кода товара Kaspi'], ['NOBASE1', 'Нет базовой цены в прайсе'], ['NOPE', 'Нет в «Прайс KASPI»'],
    ]);
    assert.equal(env.fake.hidden.get('ДЕМПИНГ'), false, 'лист «ДЕМПИНГ» видимый');
    const rows = env.fake.rows('ДЕМПИНГ');
    assert.deepEqual(rows[0], store.HEADER);
    assert.deepEqual(rows[1], ['WBFIC0015', 'НЕТ', 2020, 2650, 10, 'ДА', 'ДА', '', '', '', '', '', '', '', '166628759']);
    assert.equal(rows[2][14], '222222222');
    // «Прайс KASPI» не изменился
    assert.deepEqual(env.fake.rows('Прайс KASPI'), [PRICE_HEADER, ...PRICE_ROWS].map((row) => { const c = row.slice(); while (c.length && c[c.length - 1] === '') c.pop(); return c; }));
    assert.ok(!env.fake.calls.some(([op, tab]) => ['putValues', 'batchPutValues', 'clearValues'].includes(op) && tab === 'Прайс KASPI'));
    const again = await service.addProducts(['WBFIC0015']);
    assert.deepEqual(again.skipped, [{ sku: 'WBFIC0015', reason: 'Уже в демпинге' }]);
    const found = await service.search('детектив');
    assert.deepEqual(found.items.map((i) => [i.sku, i.inDemping, i.eligible]), [['WBKIDS905', true, false]]);
  } finally { env.restore(); }
});

test('изменения: ошибки по полям, без мин. цены не включить, «рекомендованная + X»', async () => {
  const env = setup();
  try {
    await service.addProducts(['WBFIC0015', 'WBKIDS905']);
    const bad = await service.updateProducts([{ sku: 'WBFIC0015', min: 1000 }, { sku: 'WBKIDS905', min: 3000, max: 2950 }]);
    assert.match(bad.errors.WBFIC0015.min, /50–150%/);
    assert.match(bad.errors.WBKIDS905.min, /больше макс/);
    assert.deepEqual(bad.saved, []);
    await service.updateProducts([{ sku: 'WBKIDS905', min: '' }]);
    const noMin = await service.updateProducts([{ sku: 'WBKIDS905', enabled: true }]);
    assert.match(noMin.errors.WBKIDS905.enabled, /мин. цену/);
    const ok = await service.updateProducts([{ sku: 'WBFIC0015', enabled: true, step: 20 }, { sku: 'WBKIDS905', minFromRecommended: 50 }]);
    assert.deepEqual(ok.errors, {});
    const rows = env.fake.rows('ДЕМПИНГ');
    assert.equal(rows[1][1], 'ДА');
    assert.equal(rows[1][4], 20);
    const rec = costs.recommendedMin(costs.costsOf({ cost: 1650, tax: 0.03, commission: 0.125, pack: 40, delivery: 10, ads: 0 }), 0);
    assert.equal(rows[2][2], rec + 50);
  } finally { env.restore(); }
});

test('проверка: снижение под лидера, история, копия в лист, фид в боевом режиме', withEnv({ DEMPING_FEED_SECRET: SECRET }, async () => {
  const env = setup();
  try {
    await service.addProducts(['WBFIC0015', 'WBKIDS905']);
    await service.updateProducts([{ sku: 'WBFIC0015', enabled: true }, { sku: 'WBKIDS905', enabled: true }]);
    env.market.set('166628759', [rival(1, 2600, 'Book Store'), mine(2650), rival(2, 2700)]);
    env.market.set('222222222', new offers.KaspiOffersError('Kaspi ограничил запросы (HTTP 429)', { status: 429, kind: 'blocked' }));
    const r = await service.checkProducts(['WBFIC0015', 'WBKIDS905']);
    assert.equal(r.checked, 2);
    assert.equal(r.changed, 1);
    assert.equal(r.errors, 1);
    assert.deepEqual(env.fetchCalls.map((c) => c.code).sort(), ['166628759', '222222222']);
    const results = await store.getResults({ fresh: true });
    assert.equal(results.WBFIC0015.price, 2590);
    assert.equal(results.WBFIC0015.place, 2);
    assert.equal(results.WBFIC0015.total, 3);
    assert.equal(results.WBFIC0015.leaderName, 'Book Store');
    assert.equal(results.WBKIDS905.status.text, 'Kaspi не отдал цены');
    const hist = await store.getHistory({ fresh: true });
    assert.equal(hist.length, 1);
    assert.deepEqual([hist[0].sku, hist[0].from, hist[0].to, hist[0].leader, hist[0].mode], ['WBFIC0015', 2650, 2590, 2600, 'test']);
    const row = env.fake.rows('ДЕМПИНГ')[1];
    assert.deepEqual([row[7], row[8], row[9], row[10], row[11], row[13]], [2590, 2, 3, 2600, 'Book Store', 'Не на 1 месте']);

    // ТЕСТ → mode "test", prices пустые
    const testFeed = await call('feed', { headers: { authorization: `Bearer ${SECRET}` } });
    assert.equal(testFeed.status, 200);
    assert.equal(testFeed.json.mode, 'test');
    assert.deepEqual(testFeed.json.prices, {});

    // БОЕВОЙ → цены включённых товаров внутри [мин; макс]
    await service.saveSettings({ botEnabled: true, mode: 'live' });
    const live = await call('feed', { headers: { authorization: `Bearer ${SECRET}` } });
    assert.equal(live.status, 200);
    assert.deepEqual(Object.keys(live.json).sort(), ['mode', 'ok', 'prices', 'updatedAt']);
    assert.equal(live.json.ok, true);
    assert.equal(live.json.mode, 'live');
    assert.ok(!Number.isNaN(Date.parse(live.json.updatedAt)));
    assert.deepEqual(live.json.prices, { WBFIC0015: 2590 }); // у WBKIDS905 ещё нет цены демпинга
    assert.ok(!live.raw.includes(SECRET));

    // выключенный товар уходит из фида
    await service.updateProducts([{ sku: 'WBFIC0015', enabled: false }]);
    assert.deepEqual((await call('feed', { headers: { authorization: `Bearer ${SECRET}` } })).json.prices, {});

    // боевой режим, но бот остановлен → mode "off"
    await service.saveSettings({ botEnabled: false });
    const off = await call('feed', { headers: { authorization: `Bearer ${SECRET}` } });
    assert.equal(off.json.mode, 'off');
    assert.deepEqual(off.json.prices, {});
  } finally { env.restore(); }
}));

test('feed: без переменной — 503, неверный ключ или без заголовка — 401, секрет не попадает в ответ', async () => {
  await withEnv({ DEMPING_FEED_SECRET: null }, async () => {
    const r = await call('feed', { headers: { authorization: `Bearer ${SECRET}` } });
    assert.equal(r.status, 503);
  })();
  await withEnv({ DEMPING_FEED_SECRET: `  ${SECRET}\n` }, async () => {
    for (const headers of [{ authorization: 'Bearer wrong' }, {}, { authorization: SECRET }, { authorization: 'Bearer ' }]) {
      const r = await call('feed', { headers });
      assert.equal(r.status, 401, JSON.stringify(headers));
      assert.ok(!r.raw.includes(SECRET));
    }
    // значение переменной читается через trim; настройки по умолчанию — режим ТЕСТ
    const env = setup();
    try {
      const ok = await call('feed', { headers: { authorization: `Bearer ${SECRET}` } });
      assert.equal(ok.status, 200);
      assert.equal(ok.json.mode, 'test');
      assert.deepEqual(ok.json.prices, {});
    } finally { env.restore(); }
  })();
});

test('cron: бот выключен — ничего не делает; иначе только включённые товары и курсор', withEnv({ CRON_SECRET: 'cron-secret', GB_DEMPING_DEADLINE_MS: null }, async () => {
  const env = setup();
  try {
    assert.equal((await call('cron')).status, 401);
    await service.addProducts(['WBFIC0015', 'WBKIDS905']);
    await service.updateProducts([{ sku: 'WBFIC0015', enabled: true }]);
    env.market.set('166628759', [mine(2650), rival(1, 2600)]);
    const off = await call('cron', { headers: { authorization: 'Bearer cron-secret' } });
    assert.equal(off.json.skipped, 'Бот выключен');
    assert.equal(env.fetchCalls.length, 0);
    await service.saveSettings({ botEnabled: true });
    const on = await call('cron', { headers: { authorization: 'Bearer cron-secret' } });
    assert.equal(on.status, 200);
    assert.equal(on.json.checked, 1);
    assert.equal(on.json.finishedCycle, true);
    assert.deepEqual(env.fetchCalls.map((c) => c.code), ['166628759']); // выключенный WBKIDS905 не проверялся
    assert.equal((await store.getCursor()).cycle, 1);
  } finally { env.restore(); }
}));

test('api/data.js: op=feed и op=cron без кода доступа, остальное — только с GB_ACCESS_CODE', withEnv({ GB_ACCESS_CODE: 'code-123', DEMPING_FEED_SECRET: SECRET }, async () => {
  const route = require('../api/data');
  const env = setup();
  try {
    const run = async (op, headers = {}) => { const res = fakeRes(); await route({ method: 'GET', query: { module: 'demping', op }, headers }, res); return res; };
    assert.equal((await run('state')).statusCode, 401);
    assert.equal((await run('health')).statusCode, 401);
    assert.equal((await run('health', { 'x-gb-access': 'code-123' })).statusCode, 200);
    assert.equal((await run('feed', { authorization: `Bearer ${SECRET}` })).statusCode, 200);
    assert.equal((await run('feed', { authorization: 'Bearer nope' })).statusCode, 401);
  } finally { env.restore(); }
}));

test('state: счётчики и позиции для интерфейса', async () => {
  const env = setup();
  try {
    await service.addProducts(['WBFIC0015', 'WBKIDS905']);
    await service.updateProducts([{ sku: 'WBFIC0015', enabled: true, max: 3000 }, { sku: 'WBKIDS905', enabled: true }]);
    env.market.set('166628759', [mine(2650), rival(1, 2700)]);
    env.market.set('222222222', [rival(1, 1000), mine(2910)]);
    await service.checkProducts(['WBFIC0015', 'WBKIDS905']);
    const s = await service.state({ force: true });
    const by = Object.fromEntries(s.items.map((i) => [i.sku, i]));
    assert.equal(by.WBFIC0015.place, 1);
    assert.equal(by.WBFIC0015.price, 2690); // поднятие до лидер − шаг
    assert.equal(by.WBFIC0015.myKaspiPrice, 2650);
    assert.equal(by.WBKIDS905.status.code, 'atMin');
    assert.equal(by.WBKIDS905.price, by.WBKIDS905.min);
    assert.equal(by.WBFIC0015.quantity, 30);
    assert.equal(by.WBFIC0015.url, 'https://kaspi.kz/shop/p/lermontov-166628759/');
    assert.deepEqual(
      { inDemping: s.counters.inDemping, first: s.counters.first, notFirst: s.counters.notFirst, atMin: s.counters.atMin, errors: s.counters.errors },
      { inDemping: 2, first: 1, notFirst: 1, atMin: 1, errors: 0 },
    );
    const removed = await service.removeProducts(['WBKIDS905']);
    assert.deepEqual(removed.removed, ['WBKIDS905']);
    assert.equal(env.fake.rows('ДЕМПИНГ').length, 2);
  } finally { env.restore(); }
});
