'use strict';

// Chrome extension 1.6.0: перенос «Планируемой даты прибытия» через кабинет Kaspi (kaspi-postpone.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EXT } = require('./helpers/extension-sandbox');

const SOURCE = fs.readFileSync(path.join(EXT, 'kaspi-postpone.js'), 'utf8');

// A kaspi.kz page: localStorage + XMLHttpRequest answered by `routes(method, url)`.
function page({ merchant = '30418106', routes }) {
  const calls = [];
  class XHR {
    constructor() { this.headers = {}; this.status = 0; this.responseText = ''; }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.headers[k] = v; }
    send(body) {
      calls.push({ method: this.method, url: this.url, headers: this.headers, withCredentials: this.withCredentials, body });
      const r = routes(this.method, this.url) || { status: 404, body: '' };
      this.status = r.status;
      this.responseText = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
      setTimeout(() => this.onloadend && this.onloadend(), 0);
    }
  }
  const store = merchant ? { merchantUid: merchant } : {};
  const context = vm.createContext({
    XMLHttpRequest: XHR, Date, JSON, Number, Object, Promise, String, setTimeout, encodeURIComponent,
    localStorage: { getItem: (k) => (k in store ? store[k] : null) },
    chrome: { runtime: { onMessage: { addListener() {} } } },
  });
  vm.runInContext(SOURCE, context, { filename: 'kaspi-postpone.js' });
  return { run: (op, payload) => context.gbKaspiPostponePage(op, payload), calls };
}

const DATES = { 1: '2026-12-14T18:59:50.000+00:00', 2: '2026-12-15T18:59:50.000+00:00' };
const AVAILABLE = /\/mc\/api\/order\/postpone\/availableDates\/(\d+)\?_m=30418106$/;

test('dates: Kaspi options become {days, date} in Almaty time; {} means no postponing', async () => {
  const p = page({ routes: (m, url) => {
    const code = (url.match(AVAILABLE) || [])[1];
    if (m === 'GET' && code === '1179771194') return { status: 200, body: DATES };
    if (m === 'GET' && code === '1173406496') return { status: 200, body: {} };
    return null;
  } });
  const r = await p.run('dates', { codes: ['1179771194', '1173406496'] });
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r.results)), {
    1179771194: { ok: true, options: [{ days: 1, date: '2026-12-14' }, { days: 2, date: '2026-12-15' }] },
    1173406496: { ok: true, options: [] },
  });
  for (const c of p.calls) {
    assert.equal(c.method, 'GET');
    assert.match(c.url, /^https:\/\/mc\.shop\.kaspi\.kz\/mc\/api\/order\/postpone\/availableDates\//);
    assert.equal(c.withCredentials, true);
    assert.equal(c.headers['X-Auth-Version'], '3');
  }
});

test('dates: an expired Kaspi session stops the batch with NOT_LOGGED_IN', async () => {
  const p = page({ routes: () => ({ status: 403, body: '' }) });
  const r = await p.run('dates', { codes: ['1', '2', '3', '4', '5', '6'].map((x) => '11797711' + x + '0') });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'NOT_LOGGED_IN');
  assert.ok(p.calls.length <= 4, 'stops after the first failures');
});

test('no merchant in the Kaspi page → NOT_LOGGED_IN without any request', async () => {
  const p = page({ merchant: '', routes: () => ({ status: 200, body: DATES }) });
  const r = await p.run('dates', { codes: ['1179771194'] });
  assert.equal(r.code, 'NOT_LOGGED_IN');
  assert.equal(p.calls.length, 0);
});

test('postpone: re-checks Kaspi options, then POSTs ?days=N&_m=merchant', async () => {
  let posted = false;
  const p = page({ routes: (m, url) => {
    if (m === 'GET' && AVAILABLE.test(url)) return { status: 200, body: posted ? { 1: '2026-12-16T18:59:50.000+00:00' } : DATES };
    if (m === 'POST') { posted = true; return { status: 200, body: '' }; }
    return null;
  } });
  const r = await p.run('postpone', { code: '1179771194', days: 2, date: '2026-12-15' });
  assert.equal(r.ok, true);
  assert.equal(r.date, '2026-12-15');
  const post = p.calls.find((c) => c.method === 'POST');
  assert.equal(post.url, 'https://mc.shop.kaspi.kz/mc/api/order/postpone/1179771194?days=2&_m=30418106');
  assert.equal(post.withCredentials, true);
  assert.equal(post.headers['X-Auth-Version'], '3');
  assert.equal(post.body, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(r.optionsAfter)), [{ days: 1, date: '2026-12-16' }]);
});

test('postpone: nothing is written when Kaspi no longer offers the date', async () => {
  const p = page({ routes: (m, url) => (m === 'GET' && AVAILABLE.test(url) ? { status: 200, body: { 1: DATES[1] } } : { status: 200, body: '' }) });
  const missing = await p.run('postpone', { code: '1179771194', days: 2, date: '2026-12-15' });
  assert.equal(missing.code, 'DATE_NOT_AVAILABLE');
  const changed = await p.run('postpone', { code: '1179771194', days: 1, date: '2026-12-20' });
  assert.equal(changed.code, 'DATE_CHANGED');
  assert.equal(p.calls.filter((c) => c.method === 'POST').length, 0);
});

test('postpone: a Kaspi error is reported with its status', async () => {
  const p = page({ routes: (m, url) => (m === 'GET' && AVAILABLE.test(url) ? { status: 200, body: DATES } : { status: 400, body: '<p>Нельзя перенести</p>' }) });
  const r = await p.run('postpone', { code: '1179771194', days: 1, date: '2026-12-14' });
  assert.equal(r.ok, false);
  assert.match(r.error, /HTTP 400.*Нельзя перенести/);
});

function background({ tabs = [{ id: 7, url: 'https://kaspi.kz/mc/#/orders', status: 'complete' }] } = {}) {
  const listeners = [];
  const executed = [];
  const chrome = {
    runtime: { onMessage: { addListener: (fn) => listeners.push(fn) }, lastError: null },
    tabs: {
      query: async () => tabs,
      get: async (id) => tabs.find((t) => t.id === id),
      create: async () => { throw new Error('should reuse the open Kaspi tab'); },
      remove() {},
    },
    scripting: { executeScript: async (opts) => { executed.push(opts); return [{ result: { ok: true, results: {} } }]; } },
  };
  const context = vm.createContext({ chrome, console, setTimeout, clearTimeout, Date, JSON, Promise, Number, String, Set, Array });
  vm.runInContext(SOURCE, context, { filename: 'kaspi-postpone.js' });
  const send = (message, sender) => new Promise((resolve) => {
    let async = false;
    for (const fn of listeners) if (fn(message, sender, resolve) === true) async = true;
    if (!async) setTimeout(() => resolve(undefined), 10);
  });
  return { send, executed };
}

const SITE = { url: 'https://grants-book-kaspi-assistant.vercel.app/' };

test('background: only the GRANTS BOOK site may ask, and requests are validated', async () => {
  const bg = background();
  const foreign = await bg.send({ type: 'KASPI_POSTPONE', op: 'dates', codes: ['1179771194'] }, { url: 'https://evil.vercel.app/' });
  assert.equal(foreign.code, 'FORBIDDEN');
  const bad = await bg.send({ type: 'KASPI_POSTPONE', op: 'postpone', code: '1179771194', days: 0 }, SITE);
  assert.equal(bad.code, 'BAD_REQUEST');
  const bad2 = await bg.send({ type: 'KASPI_POSTPONE', op: 'postpone', code: 'abc', days: 1 }, SITE);
  assert.equal(bad2.code, 'BAD_REQUEST');
  assert.equal(bg.executed.length, 0);
});

test('background: runs in the open kaspi.kz tab, page world, with cleaned codes', async () => {
  const bg = background();
  const r = await bg.send({ type: 'KASPI_POSTPONE', op: 'dates', codes: ['1179771194-1', '1179771194', 'x', '1175105714'] }, SITE);
  assert.equal(r.ok, true);
  assert.equal(bg.executed.length, 1);
  const call = bg.executed[0];
  assert.equal(call.target.tabId, 7);
  assert.equal(call.world, 'MAIN');
  assert.equal(call.func.name, 'gbKaspiPostponePage');
  assert.deepEqual(JSON.parse(JSON.stringify(call.args)), ['dates', { codes: ['1179771194', '1175105714'] }]);
});

test('extension package lists kaspi-postpone.js everywhere it must be', () => {
  const root = path.join(__dirname, '../..');
  const bg = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
  assert.match(bg, /importScripts\([^)]*'kaspi-postpone\.js'/);
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
  assert.ok(manifest.permissions.includes('scripting'));
  assert.ok(manifest.host_permissions.includes('https://kaspi.kz/*'));
  for (const wf of ['build-extension-zip.yml', 'package-grants-book-extension.yml']) {
    assert.match(fs.readFileSync(path.join(root, '.github/workflows', wf), 'utf8'), /kaspi-postpone\.js/, wf);
  }
  const version = fs.readFileSync(path.join(__dirname, '../public/extension-version.txt'), 'utf8').trim();
  assert.equal(version, manifest.version);
});

test('воркер (kaspi-cabinet-worker) переносит даты тем же кодом, что и расширение', () => {
  const { pageScript } = require('../../kaspi-cabinet-worker/src/postpone');
  const ext = SOURCE.slice(SOURCE.indexOf('async function gbKaspiPostponePage'), SOURCE.indexOf('function gbPostponeValid')).trim();
  const norm = (s) => s
    .replace(/^async function \w+\((?:\[op, payload\]|op, payload)\)/, 'async function f(op, payload)')
    .replace(/'Войдите в кабинет продавца Kaspi в этом Chrome'|'Нет входа в кабинет продавца Kaspi'/, 'LOGIN')
    .replace(/\s+/g, ' ');
  assert.equal(norm(pageScript.toString()), norm(ext));
});
