'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const tpl = require('../lib/reviews/template');
const { createService, robotView } = require('../lib/reviews/service');
const kaspiReviews = require('../lib/reviews/kaspi');

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 28, 7, 0, 0);

function memoryStore({ durable = true } = {}) {
  const data = new Map();
  const locks = new Set();
  return {
    data,
    durable: () => durable,
    get: async (k) => (data.has(k) ? { savedAt: 1, value: structuredClone(data.get(k)) } : null),
    getValue: async (k, fallback) => (data.has(k) ? structuredClone(data.get(k)) : fallback),
    set: async (k, v) => { data.set(k, structuredClone(v)); return { persisted: true }; },
    hasLock: async (n) => locks.has(n),
    setLock: async (n) => { locks.add(n); },
    releaseLock: async (n) => { locks.delete(n); },
    status: () => ({ storage: 'memory' }),
  };
}

function fakeKaspi(orders, states = {}) {
  return {
    DELIVERED_WINDOW_DAYS: 3,
    calls: 0,
    async deliveredOrders({ known }) {
      this.calls += 1;
      return { listed: orders.length, orders: orders.map((o) => (known.has(o.code) ? { ...o, items: undefined, known: true } : o)) };
    },
    async currentState(code) { return states[code] || { found: true, skip: '' }; },
  };
}

const order = (code, extra = {}) => ({
  code,
  orderId: `id-${code}`,
  createdAt: NOW - 2 * DAY,
  completedAt: NOW - DAY,
  firstName: 'АЙГЕРИМ',
  skip: '',
  items: [{ name: 'Книга А', productCode: '117155763', codeSource: 'masterproduct.code' }],
  ...extra,
});

// ---------- template ----------
test('renders the default template with name, product and review link', () => {
  const r = tpl.renderMessage({ firstName: 'АЙГЕРИМ', orderCode: '1088036093', items: [{ name: 'Книга А', productCode: '117155763' }] });
  assert.equal(r.ok, true);
  assert.match(r.text, /^Айгерим, сіздің «Книга А» тапсырысыңыз жеткізілді 📚/);
  assert.match(r.text, /\nАйгерим, ваш заказ «Книга А» доставлен 📚/);
  const link = 'https://kaspi.kz/shop/review/productreview?orderCode=1088036093&productCode=117155763&rating=5';
  assert.equal(r.text.split(link).length - 1, 2);
  assert.match(r.text, /С уважением, GRANTS BOOK$/);
});

test('without a name: «Сәлеметсіз бе» for the Kazakh part, «Здравствуйте» for the Russian part', () => {
  const r = tpl.renderMessage({ firstName: '', orderCode: '1', items: [{ name: 'Книга', productCode: '123456' }] });
  assert.match(r.text, /^Сәлеметсіз бе, сіздің «Книга»/);
  assert.match(r.text, /\nЗдравствуйте, ваш заказ «Книга» доставлен/);
  assert.doesNotMatch(r.text, /\{Имя\}/);
});

test('several products: names joined, one link per product', () => {
  const r = tpl.renderMessage({
    firstName: 'Ербол', orderCode: '42',
    items: [{ name: 'Книга А', productCode: '111111' }, { name: 'Книга Б', productCode: '222222' }, { name: 'Книга А', productCode: '111111' }],
  });
  assert.match(r.text, /«Книга А», «Книга Б»/);
  assert.match(r.text, /«Книга А»: https:\/\/kaspi\.kz\/shop\/review\/productreview\?orderCode=42&productCode=111111&rating=5/);
  assert.match(r.text, /«Книга Б»: https:\/\/kaspi\.kz\/shop\/review\/productreview\?orderCode=42&productCode=222222&rating=5/);
  assert.equal(r.links.length, 2);
});

test('no Kaspi product code → placeholder 0 for the robot to fill; template without {ссылка} is rejected', () => {
  const r = tpl.renderMessage({ orderCode: '1', items: [{ name: 'X', productCode: '' }] });
  assert.equal(r.ok, true);
  assert.equal(r.pending, true);
  assert.equal(r.links[0].productCode, tpl.PENDING_CODE);
  assert.match(r.text, /productCode=0&rating=5/);
  assert.equal(tpl.renderMessage({ orderCode: '1', items: [] }).ok, false);
  assert.match(tpl.validateTemplate('Спасибо!'), /\{ссылка\}/);
});

test('name normalisation keeps mixed case and fixes all-caps', () => {
  assert.equal(tpl.normalizeName('АННА-МАРИЯ'), 'Анна-Мария');
  assert.equal(tpl.normalizeName('McDonald'), 'McDonald');
  assert.equal(tpl.normalizeName('  '), '');
});

// ---------- kaspi helpers ----------
test('product code: only the numeric masterproduct code; the seller article is never used', () => {
  assert.deepEqual(kaspiReviews.pickProductCode({ product: { attributes: { code: '160428768' } } }), { productCode: '160428768', codeSource: 'masterproduct.code' });
  // Order 1160522435: seller article 167445435 is NOT the Kaspi product code (160428768).
  assert.equal(kaspiReviews.pickProductCode({ product: { attributes: { code: 'abc' } }, merchant: { attributes: { code: '167445435' } } }).productCode, '');
  assert.equal(kaspiReviews.pickProductCode({ merchant: { attributes: { code: '146453310_166683933' } } }).productCode, '');
  assert.equal(kaspiReviews.pickProductCode({}).productCode, '');
});

test('skip reasons: only COMPLETED without return/cancel may get a message', () => {
  assert.equal(kaspiReviews.skipReason({ status: 'COMPLETED', state: 'ARCHIVE' }), '');
  assert.match(kaspiReviews.skipReason({ status: 'RETURNED' }), /RETURNED/);
  assert.equal(kaspiReviews.skipReason({ status: 'COMPLETED', state: 'KASPI_DELIVERY_RETURN_REQUESTED' }), 'возврат');
  assert.equal(kaspiReviews.skipReason({ status: 'COMPLETED', cancellationReason: 'X' }), 'отмена');
});

// ---------- service ----------
test('scan stores delivered orders; entries are fetched only once', async () => {
  const store = memoryStore();
  const kaspi = fakeKaspi([order('A'), order('B', { skip: 'отмена' })]);
  const s = createService({ store, kaspi, now: () => NOW });
  const r1 = await s.scan();
  assert.equal(r1.added, 2);
  const r2 = await s.scan();
  assert.equal(r2.added, 0);
  const saved = store.data.get('reviews:orders').orders;
  assert.equal(saved.A.items.length, 1, 'items kept after a scan of a known order');
  const list = await s.list();
  assert.deepEqual(list.rows.map((r) => [r.code, r.status]).sort(), [['A', 'pending'], ['B', 'skipped']]);
});

test('scan marks an order that is no longer COMPLETED as skipped', async () => {
  const store = memoryStore();
  const orders = [order('A')];
  const s = createService({ store, kaspi: fakeKaspi(orders), now: () => NOW });
  await s.scan();
  orders.length = 0;
  await s.scan();
  const row = (await s.list()).rows.find((r) => r.code === 'A');
  assert.equal(row.status, 'skipped');
});

test('autoSend OFF: live queue is empty; DRY_RUN queue still lists pending orders', async () => {
  const store = memoryStore();
  const s = createService({ store, kaspi: fakeKaspi([order('A')]), now: () => NOW });
  await s.scan();
  assert.equal((await s.settings()).autoSend, false);
  assert.equal((await s.queue({ dryRun: false })).items.length, 0);
  const dry = await s.queue({ dryRun: true });
  assert.equal(dry.items.length, 1);
  assert.match(dry.items[0].message, /productreview\?orderCode=A&productCode=117155763/);
});

test('claim → sent: never queued or claimed again (server dedup)', async () => {
  const store = memoryStore();
  const s = createService({ store, kaspi: fakeKaspi([order('A')]), now: () => NOW });
  await s.scan();
  await s.saveSettings({ autoSend: true });
  assert.equal((await s.queue({ dryRun: false })).items.length, 1);
  assert.deepEqual(await s.claim({ code: 'A' }), { ok: true });
  assert.equal((await s.queue({ dryRun: false })).items.length, 0, 'sending is not re-queued');
  assert.equal((await s.claim({ code: 'A' })).reason, 'already');
  await s.report({ code: 'A', status: 'sent' });
  assert.equal((await s.claim({ code: 'A' })).reason, 'already');
  await s.report({ code: 'A', status: 'error', error: 'x' });
  assert.equal(store.data.get('reviews:status').A.status, 'sent', 'a late error never overwrites «sent»');
  assert.equal((await s.list()).rows[0].statusLabel, 'отправлено');
});

test('claim re-checks Kaspi: a returned order becomes skipped', async () => {
  const store = memoryStore();
  const s = createService({ store, kaspi: fakeKaspi([order('A')], { A: { found: true, skip: 'возврат' } }), now: () => NOW });
  await s.scan();
  const r = await s.claim({ code: 'A' });
  assert.equal(r.ok, false);
  assert.equal(store.data.get('reviews:status').A.status, 'skipped');
});

test('claim refuses without durable storage', async () => {
  const s = createService({ store: memoryStore({ durable: false }), kaspi: fakeKaspi([order('A')]), now: () => NOW });
  await s.scan();
  assert.equal((await s.claim({ code: 'A' })).reason, 'no_storage');
});

test('errors before sending are retried up to 3 times; uncertain errors never', async () => {
  const store = memoryStore();
  const s = createService({ store, kaspi: fakeKaspi([order('A'), order('B')]), now: () => NOW });
  await s.scan();
  await s.saveSettings({ autoSend: true });
  for (let i = 0; i < 3; i += 1) {
    assert.ok((await s.queue({ dryRun: false })).items.some((x) => x.code === 'A'));
    await s.claim({ code: 'A' });
    await s.report({ code: 'A', status: 'error', error: 'чат не найден', beforeSend: true });
  }
  assert.ok(!(await s.queue({ dryRun: false })).items.some((x) => x.code === 'A'), 'stops after 3 attempts');
  await s.claim({ code: 'B' });
  await s.report({ code: 'B', status: 'error', error: 'нет подтверждения', beforeSend: false });
  assert.ok(!(await s.queue({ dryRun: false })).items.some((x) => x.code === 'B'));
  assert.match(store.data.get('reviews:status').B.error, /проверьте чат вручную/);
});

test('dry_run results are skipped by the next DRY_RUN cycle but sent when live', async () => {
  const store = memoryStore();
  const s = createService({ store, kaspi: fakeKaspi([order('A')]), now: () => NOW });
  await s.scan();
  await s.report({ code: 'A', status: 'dry_run', detail: 'would send' });
  assert.equal((await s.queue({ dryRun: true })).items.length, 0);
  await s.saveSettings({ autoSend: true });
  assert.equal((await s.queue({ dryRun: false })).items.length, 1);
});

test('test request is queued even with autoSend OFF, once', async () => {
  const store = memoryStore();
  const s = createService({ store, kaspi: fakeKaspi([order('A'), order('B')]), now: () => NOW });
  await s.scan();
  const { test: t } = await s.requestTest({ code: 'B' });
  const q = await s.queue({ dryRun: false });
  assert.deepEqual(q.items.map((x) => [x.code, x.test]), [['B', true]]);
  await s.claim({ code: 'B', testId: t.id });
  await s.report({ code: 'B', status: 'sent', testId: t.id });
  assert.equal((await s.queue({ dryRun: false })).items.length, 0);
  await assert.rejects(s.requestTest({ code: 'B' }), /отправлено/);
});

test('settings: template must keep {ссылка}', async () => {
  const s = createService({ store: memoryStore(), kaspi: fakeKaspi([]), now: () => NOW });
  await assert.rejects(s.saveSettings({ template: 'Спасибо' }), /ссылка/);
  const r = await s.saveSettings({ template: 'Спасибо, {Имя}! {ссылка}' });
  assert.equal(r.settings.template, 'Спасибо, {Имя}! {ссылка}');
});

test('robot status: online / no connection / needs login / error', () => {
  assert.equal(robotView({}, NOW).state, 'offline');
  assert.equal(robotView({ lastSeenAt: NOW - 60_000 }, NOW).label, 'Онлайн');
  assert.equal(robotView({ lastSeenAt: NOW - 30 * 60_000 }, NOW).label, 'Нет связи');
  assert.equal(robotView({ lastSeenAt: NOW, kaspi: 'needs_login' }, NOW).label, 'Нужен вход');
  assert.equal(robotView({ lastSeenAt: NOW, lastError: 'x', lastErrorAt: NOW, lastOkAt: NOW - 1 }, NOW).label, 'Ошибка');
  assert.equal(robotView({ lastSeenAt: NOW, lastError: 'x', lastErrorAt: NOW - 5, lastOkAt: NOW }, NOW).label, 'Онлайн');
});

test('heartbeat keeps the last log lines', async () => {
  const store = memoryStore();
  const s = createService({ store, kaspi: fakeKaspi([]), now: () => NOW });
  await s.heartbeat({ version: '1.5.0', dryRun: true, kaspi: 'ok', log: ['a', 'b'], ok: true });
  const r = await s.heartbeat({ log: ['c'] });
  assert.deepEqual(r.robot.log, ['a', 'b', 'c']);
  assert.equal(r.robot.dryRun, true);
});
