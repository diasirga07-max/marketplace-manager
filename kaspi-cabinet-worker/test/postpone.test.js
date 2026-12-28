'use strict';

// «Приёмка заказов»: даты переноса и перенос даты прибытия через страницу кабинета воркера.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createPostpone, pageScript, validate } = require('../src/postpone');

// Страница kaspi.kz: localStorage с merchantUid и XMLHttpRequest, на который отвечает routes().
function fakePage({ url = 'https://kaspi.kz/mc/#/orders', merchant = '30418106', routes }) {
  const calls = [];
  const state = { url, gotos: [] };
  class XHR {
    constructor() { this.headers = {}; }
    open(method, u) { this.method = method; this.u = u; }
    setRequestHeader(k, v) { this.headers[k] = v; }
    send() {
      calls.push({ method: this.method, url: this.u, headers: this.headers, withCredentials: this.withCredentials });
      const r = routes(this.method, this.u) || { status: 404, body: '' };
      this.status = r.status;
      this.responseText = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
      setTimeout(() => this.onloadend(), 0);
    }
  }
  const context = vm.createContext({
    XMLHttpRequest: XHR, Date, JSON, Number, Object, Promise, String, setTimeout, encodeURIComponent,
    localStorage: { getItem: (k) => (k === 'merchantUid' && merchant ? merchant : null) },
  });
  vm.runInContext(`var pageScript = ${pageScript.toString()};`, context);
  return {
    calls,
    state,
    page: {
      url: () => state.url,
      goto: async (u) => { state.gotos.push(u); state.url = u; },
      evaluate: (fn, arg) => context.pageScript(arg),
    },
  };
}

const DATES = { 1: '2026-12-14T18:59:50.000+00:00', 2: '2026-12-15T18:59:50.000+00:00' };

test('validate: только номера заказов и перенос на 1–30 дней', () => {
  assert.deepEqual(validate({ op: 'dates', codes: ['1179771194-1', '1179771194', 'abc'] }), { op: 'dates', payload: { codes: ['1179771194'] } });
  assert.equal(validate({ op: 'dates', codes: [] }), null);
  assert.equal(validate({ op: 'postpone', code: '1179771194', days: 0 }), null);
  assert.equal(validate({ op: 'postpone', code: '1179771194', days: 2, date: '15.12.2026' }), null);
  assert.deepEqual(validate({ op: 'postpone', code: '1179771194', days: 2, date: '2026-12-15' }), { op: 'postpone', payload: { code: '1179771194', days: 2, date: '2026-12-15' } });
});

test('dates: запрос идёт из страницы кабинета, даты — по Алматы', async () => {
  const p = fakePage({ routes: (m, u) => (m === 'GET' && u.includes('/availableDates/1179771194?_m=30418106') ? { status: 200, body: DATES } : { status: 200, body: {} }) });
  const postpone = createPostpone({ withCabinetPage: (fn) => fn(p.page), cabinetUrl: 'https://kaspi.kz/mc/' });
  const r = await postpone.dates({ codes: ['1179771194', '1173406496'] });
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r.results)), {
    1179771194: { ok: true, options: [{ days: 1, date: '2026-12-14' }, { days: 2, date: '2026-12-15' }] },
    1173406496: { ok: true, options: [] },
  });
  assert.equal(p.calls[0].headers['X-Auth-Version'], '3');
  assert.equal(p.calls[0].withCredentials, true);
});

test('postpone: перечитывает даты и пишет ?days=N&_m=…; страница не на kaspi.kz — сначала кабинет', async () => {
  const p = fakePage({ url: 'about:blank', routes: (m, u) => (m === 'GET' ? { status: 200, body: DATES } : { status: 200, body: '' }) });
  const postpone = createPostpone({ withCabinetPage: (fn) => fn(p.page), cabinetUrl: 'https://kaspi.kz/mc/' });
  const r = await postpone.postpone({ code: '1179771194', days: 2, date: '2026-12-15' });
  assert.equal(r.ok, true);
  assert.deepEqual(p.state.gotos, ['https://kaspi.kz/mc/']);
  const post = p.calls.find((c) => c.method === 'POST');
  assert.equal(post.url, 'https://mc.shop.kaspi.kz/mc/api/order/postpone/1179771194?days=2&_m=30418106');
});

test('postpone: дату, которую Kaspi уже не предлагает, не пишет', async () => {
  const p = fakePage({ routes: (m) => (m === 'GET' ? { status: 200, body: { 1: DATES[1] } } : { status: 200, body: '' }) });
  const postpone = createPostpone({ withCabinetPage: (fn) => fn(p.page), cabinetUrl: 'https://kaspi.kz/mc/' });
  const r = await postpone.postpone({ code: '1179771194', days: 2, date: '2026-12-15' });
  assert.equal(r.code, 'DATE_NOT_AVAILABLE');
  assert.equal(p.calls.filter((c) => c.method === 'POST').length, 0);
});

test('неверный запрос → 400 без похода в кабинет', async () => {
  let opened = false;
  const postpone = createPostpone({ withCabinetPage: async () => { opened = true; }, cabinetUrl: 'https://kaspi.kz/mc/' });
  await assert.rejects(postpone.postpone({ code: 'x', days: 1 }), (e) => e.status === 400);
  assert.equal(opened, false);
});

test('сервер воркера: маршруты /postpone закрыты секретом и отдают результат', async () => {
  const { createServer } = require('../src/server');
  const gate = { snapshot: () => ({ status: 'ok' }) };
  const server = createServer({ secret: 's3cret', gate, onRelogin() {}, onSession() {}, routes: {
    'POST /postpone/dates': async (body) => ({ ok: true, results: { [body.codes[0]]: { ok: true, options: [] } } }),
  } });
  await new Promise((r) => server.listen(0, r));
  const { port } = server.address();
  try {
    const url = `http://127.0.0.1:${port}/postpone/dates`;
    const body = JSON.stringify({ codes: ['1179771194'] });
    const denied = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });
    assert.equal(denied.status, 401);
    const ok = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer s3cret' } });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, results: { 1179771194: { ok: true, options: [] } } });
  } finally {
    server.close();
  }
});

// Быстрый путь: API кабинета из Node с куками контекста, без страницы и очереди робота.
function fakeContext(routes, { merchant = '30418106' } = {}) {
  const calls = [];
  return {
    calls,
    storageState: async () => ({ cookies: [], origins: [{ origin: 'https://kaspi.kz', localStorage: merchant ? [{ name: 'merchantUid', value: merchant }] : [] }] }),
    request: {
      fetch: async (url, opts) => {
        calls.push({ url, method: opts.method, headers: opts.headers });
        const r = routes(opts.method, url, calls.length) || { status: 404, body: '' };
        return { status: () => r.status, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
      },
    },
  };
}

test('быстрый путь: даты без открытия страницы, X-Auth-Version и _m=merchantUid', async () => {
  const ctx = fakeContext((m, u) => (u.includes('/availableDates/1179771194?_m=30418106') ? { status: 200, body: DATES } : { status: 200, body: {} }));
  let pageUsed = false;
  const postpone = createPostpone({ withCabinetPage: async () => { pageUsed = true; }, cabinetUrl: 'https://kaspi.kz/mc/', getContext: () => ctx });
  const r = await postpone.dates({ codes: ['1179771194', '1173406496'] });
  assert.equal(pageUsed, false);
  assert.deepEqual(r.results['1179771194'].options, [{ days: 1, date: '2026-12-14' }, { days: 2, date: '2026-12-15' }]);
  assert.deepEqual(r.results['1173406496'].options, []);
  assert.equal(ctx.calls[0].headers['X-Auth-Version'], '3');
  assert.equal(ctx.calls[0].headers.Origin, 'https://kaspi.kz');
});

test('быстрый путь: перенос перечитывает даты и пишет POST …?days=N&_m=…', async () => {
  const ctx = fakeContext((m) => (m === 'GET' ? { status: 200, body: DATES } : { status: 200, body: '' }));
  const postpone = createPostpone({ withCabinetPage: async () => assert.fail('страница не нужна'), cabinetUrl: 'https://kaspi.kz/mc/', getContext: () => ctx });
  const r = await postpone.postpone({ code: '1179771194', days: 2, date: '2026-12-15' });
  assert.equal(r.ok, true);
  const post = ctx.calls.find((c) => c.method === 'POST');
  assert.equal(post.url, 'https://mc.shop.kaspi.kz/mc/api/order/postpone/1179771194?days=2&_m=30418106');
});

test('куки устарели (403): один вход заново и повтор; не помогло — через страницу кабинета', async () => {
  let logins = 0;
  let expired = true;
  const ctx = fakeContext(() => (expired ? { status: 403, body: '' } : { status: 200, body: DATES }));
  const postpone = createPostpone({
    withCabinetPage: async () => assert.fail('после входа страница не нужна'),
    cabinetUrl: 'https://kaspi.kz/mc/',
    getContext: () => ctx,
    ensureLogin: async () => { logins += 1; expired = false; return { ok: true }; },
  });
  const r = await postpone.dates({ codes: ['1179771194'] });
  assert.equal(logins, 1);
  assert.equal(r.results['1179771194'].options.length, 2);

  let slow = 0;
  const always403 = fakeContext(() => ({ status: 403, body: '' }));
  const p2 = createPostpone({ withCabinetPage: async () => { slow += 1; return { ok: true, results: {} }; }, cabinetUrl: 'https://kaspi.kz/mc/', getContext: () => always403, ensureLogin: async () => ({ ok: true }) });
  await p2.dates({ codes: ['1179771194'] });
  assert.equal(slow, 1);
});

test('сбой одного заказа (таймаут Kaspi) не роняет весь список дат', async () => {
  const ctx = fakeContext((m, u) => (u.includes('/1173406496?') ? { status: 200, body: DATES } : null));
  ctx.request.fetch = (orig => async (url, opts) => {
    if (url.includes('/1179771194?')) throw new Error('apiRequestContext.fetch: Timeout 20000ms exceeded.\nCall log: …');
    return orig(url, opts);
  })(ctx.request.fetch);
  const postpone = createPostpone({ withCabinetPage: async () => assert.fail('страница не нужна'), cabinetUrl: 'https://kaspi.kz/mc/', getContext: () => ctx });
  const r = await postpone.dates({ codes: ['1179771194', '1173406496'] });
  assert.equal(r.ok, true);
  assert.equal(r.results['1179771194'].ok, false);
  assert.match(r.results['1179771194'].error, /Timeout 20000ms/);
  assert.doesNotMatch(r.results['1179771194'].error, /Call log/);
  assert.equal(r.results['1173406496'].options.length, 2);
});

test('вкладка кабинета упала (Page crashed): вход/пересоздание и повтор, без «Ошибка воркера»', async () => {
  let recreated = 0;
  let dead = true;
  const good = fakeContext(() => ({ status: 200, body: DATES }));
  const crashed = fakeContext(() => null);
  crashed.storageState = async () => { throw new Error('browserContext.storageState: Target page, context or browser has been closed'); };
  const postpone = createPostpone({
    withCabinetPage: async () => assert.fail('после пересоздания страница не нужна'),
    cabinetUrl: 'https://kaspi.kz/mc/',
    getContext: () => (dead ? crashed : good),
    ensureLogin: async () => { recreated += 1; dead = false; return { ok: true }; },
  });
  const r = await postpone.dates({ codes: ['1179771194'] });
  assert.equal(recreated, 1);
  assert.equal(r.results['1179771194'].options.length, 2);
});

test('сервер воркера: непредвиденная ошибка показывает причину, без секрета', async () => {
  const { createServer } = require('../src/server');
  const { createLoginGate } = require('../src/login-gate');
  process.env.KASPI_PASSWORD = 'Very-Secret-999';
  const server = createServer({
    secret: 's3cret',
    gate: createLoginGate(),
    onRelogin() {},
    onSession: async () => {},
    routes: { 'POST /postpone/dates': async () => { throw new Error('page.goto: Page crashed Very-Secret-999\nCall log:\n  - navigating'); } },
  });
  await new Promise((r) => server.listen(0, r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/postpone/dates`, { method: 'POST', body: '{}', headers: { Authorization: 'Bearer s3cret' } });
    assert.equal(res.status, 500);
    const j = await res.json();
    assert.equal(j.error, 'Ошибка воркера: page.goto: Page crashed ***');
  } finally {
    server.close();
    delete process.env.KASPI_PASSWORD;
  }
});

test('arrival: «Планируемая дата прибытия» из карточки заказа кабинета, день — по Алматы', async () => {
  const ctx = fakeContext(() => null);
  const bodies = [];
  ctx.request.fetch = async (url, opts) => {
    bodies.push({ url, opts, body: JSON.parse(opts.data) });
    const code = JSON.parse(opts.data).variables.orderCode;
    const plannedPointDeliveryDate = code === '1197911260' ? '2026-12-28T18:59:50.000Z' : null;
    return { status: () => 200, text: async () => JSON.stringify({ data: { merchant: { orderDetail: { code, delivery: { plannedPointDeliveryDate } } } } }) };
  };
  const postpone = createPostpone({ withCabinetPage: async () => assert.fail('страница не нужна'), cabinetUrl: 'https://kaspi.kz/mc/', getContext: () => ctx });
  const r = await postpone.arrival({ codes: ['1197911260', '1179771194'] });
  assert.deepEqual(r.results['1197911260'], { ok: true, date: '2026-12-28' });
  assert.equal(r.results['1179771194'].ok, false);
  assert.equal(bodies[0].opts.method, 'POST');
  assert.equal(bodies[0].opts.headers['Content-Type'], 'application/json');
  assert.equal(bodies[0].body.variables.merchantUid, '30418106');
});

test('arrival: нет входа в кабинет → 503, без очереди страницы', async () => {
  const ctx = fakeContext(() => ({ status: 403, body: '' }));
  const postpone = createPostpone({ withCabinetPage: async () => assert.fail('страница не нужна'), cabinetUrl: 'https://kaspi.kz/mc/', getContext: () => ctx });
  await assert.rejects(postpone.arrival({ codes: ['1197911260'] }), (e) => e.status === 503);
});
