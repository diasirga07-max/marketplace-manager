'use strict';

// Slow Google Sheets (from 9 Dec the Flip poll and the demping cron stopped on 10-second read limits):
//   - reads take a per-call limit; cron jobs read with PATIENT, pages keep the quick 10 s;
//   - the Flip poll rewrites the sheet only when the pending queue really changed.
// No real Google, Flip or Vercel calls: global fetch and the Sheets module are replaced.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const sheets = require('../lib/google-sheets');
const { createFake, install } = require('./helpers/fake-sheets');

function withServiceAccount(fn) {
  return async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
    const before = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    const fetchBefore = global.fetch;
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({
      client_email: 'test@example.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    });
    try { await fn(); } finally {
      global.fetch = fetchBefore;
      if (before === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON; else process.env.GOOGLE_SERVICE_ACCOUNT_JSON = before;
    }
  };
}

// Answers the token request at once; a Sheets read answers after `delayMs` unless aborted first.
function slowSheets(delayMs) {
  const calls = { reads: 0 };
  global.fetch = async (url, init = {}) => {
    if (String(url).includes('oauth2.googleapis.com')) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'tok', expires_in: 3600 }) };
    }
    calls.reads += 1;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, delayMs);
      if (init.signal) init.signal.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal.reason); });
    });
    return { ok: true, status: 200, text: async () => JSON.stringify({ values: [['ok']] }) };
  };
  return calls;
}

test('read limits: pages 10 s × 4, cron jobs PATIENT (longer wait, fewer tries)', () => {
  const { readLimits } = sheets.__test;
  assert.deepEqual(readLimits(), { timeoutMs: 10_000, attempts: 4 });
  assert.deepEqual(readLimits(sheets.PATIENT), { timeoutMs: sheets.PATIENT.timeoutMs, attempts: sheets.PATIENT.attempts });
  assert.ok(sheets.PATIENT.timeoutMs >= 25_000);
  assert.ok(sheets.PATIENT.timeoutMs * sheets.PATIENT.attempts <= 90_000, 'a patient read still fits well inside the 300 s function limit');
  assert.equal(readLimits({ attempts: 99 }).attempts, 6);
});

test('a read slower than its limit fails after the given tries; a longer limit lets it finish', withServiceAccount(async () => {
  const slow = slowSheets(150);
  await assert.rejects(sheets.getValues('T', 'A1', { timeoutMs: 40, attempts: 2 }), /abort|timeout/i);
  assert.equal(slow.reads, 2);

  const ok = slowSheets(150);
  assert.deepEqual(await sheets.getValues('T', 'A1', { timeoutMs: 1_000, attempts: 2 }), [['ok']]);
  assert.equal(ok.reads, 1);
}));

test('Flip poll: the same queue is not rewritten to the sheet; a new order is', async () => {
  const fake = createFake();
  const restore = install(fake);
  const keyBefore = process.env.FLIP_API_KEY;
  process.env.FLIP_API_KEY = 'test-key';
  const saJsonBefore = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  process.env.GOOGLE_SERVICE_ACCOUNT_JSON = '{}'; // store.durable() only checks that it is set
  try {
    const service = require('../lib/flip/service');
    let queue = [{ preorderId: 'p1', article: 'A-1', price: 1000 }];
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ data: [{ groupId: 'G1', groupStoreName: 'Алматы', items: queue }], meta: { pagination: { page: 1, pages: 1 } } }),
    });
    const writes = () => fake.calls.filter((c) => c[0] === 'putValues' && c[1] === 'GB_Flip' && c[2] !== 'A1').length;

    const first = await service.syncOrders({ fetchImpl });
    assert.equal(first.firstRun, true);
    const afterFirst = writes();
    assert.ok(afterFirst >= 2, 'first run stores both the seen ids and the snapshot');

    const second = await service.syncOrders({ fetchImpl });
    assert.equal(second.newOrders, 0);
    assert.equal(second.saved, 'cache');
    assert.equal(writes(), afterFirst, 'nothing changed — no sheet writes');

    queue = [...queue, { preorderId: 'p2', article: 'A-2', price: 500 }];
    const third = await service.syncOrders({ fetchImpl });
    assert.equal(third.newOrders, 1);
    assert.equal(third.saved, 'sheet');
    assert.ok(writes() >= afterFirst + 2, 'a new order is written to the sheet');
  } finally {
    restore();
    if (keyBefore === undefined) delete process.env.FLIP_API_KEY; else process.env.FLIP_API_KEY = keyBefore;
    if (saJsonBefore === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON; else process.env.GOOGLE_SERVICE_ACCOUNT_JSON = saJsonBefore;
  }
});

test('diffOrders marks a run with no new and no expired ids as unchanged', () => {
  const service = require('../lib/flip/service');
  const snapshot = { groups: [{ items: [{ preorderId: 'a' }, { preorderId: 'b' }] }] };
  const first = service.diffOrders(null, snapshot, 1000);
  assert.equal(first.changed, true);
  const again = service.diffOrders(first.next, snapshot, 2000);
  assert.equal(again.changed, false);
  const more = service.diffOrders(first.next, { groups: [{ items: [{ preorderId: 'a' }, { preorderId: 'b' }, { preorderId: 'c' }] }] }, 3000);
  assert.equal(more.changed, true);
});

test('Kaspi robot day report reads the sheet with its longer limit, inside the worker\'s 60 s wait', async () => {
  const robot = require('../lib/kaspi-robot/handler');
  assert.ok(robot.ROBOT_READ.timeoutMs > 10_000);
  assert.ok(robot.ROBOT_READ.timeoutMs * robot.ROBOT_READ.attempts * 2 < 60_000, 'two reads still fit the worker wait');
  const seen = [];
  const orig = { configured: sheets.configured, ensureSheet: sheets.ensureSheet, getValues: sheets.getValues, putValues: sheets.putValues };
  sheets.configured = () => true;
  sheets.ensureSheet = async (title, header, opts) => { seen.push(['ensure', opts && opts.read]); return false; };
  sheets.getValues = async (sheet, range, read) => { seen.push(['get', read]); return [['Дата'], ['2026-12-12']]; };
  sheets.putValues = async (sheet, range) => { seen.push(['put', range]); };
  try {
    const out = await robot.report({ date: '2026-12-13' });
    assert.equal(out.ok, true);
    assert.equal(seen[0][1], robot.ROBOT_READ);
    assert.equal(seen[1][1], robot.ROBOT_READ);
    assert.equal(seen[2][1], 'A3:F3');
  } finally { Object.assign(sheets, orig); }
});

test('Flip poll goes on with its own cached state when Google Sheets does not answer at all', async () => {
  const fake = createFake();
  const restore = install(fake);
  const keyBefore = process.env.FLIP_API_KEY;
  process.env.FLIP_API_KEY = 'test-key';
  const saJsonBefore = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  process.env.GOOGLE_SERVICE_ACCOUNT_JSON = '{}';
  const reads = { getValues: sheets.getValues, batchGetValues: sheets.batchGetValues, sheetTitles: sheets.sheetTitles };
  try {
    const service = require('../lib/flip/service');
    const queue = [{ preorderId: 'q1', article: 'B-1', price: 700 }];
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ data: [{ groupId: 'G1', groupStoreName: 'Алматы', items: queue }], meta: { pagination: { page: 1, pages: 1 } } }),
    });
    await service.syncOrders({ fetchImpl });
    const hang = async () => { throw new Error('The operation was aborted due to timeout'); };
    sheets.getValues = hang;
    sheets.batchGetValues = hang;
    sheets.sheetTitles = hang;
    const again = await service.syncOrders({ fetchImpl });
    assert.equal(again.ok, true);
    assert.equal(again.newOrders, 0, 'the cached copy already knows q1');
  } finally {
    Object.assign(sheets, reads);
    restore();
    if (keyBefore === undefined) delete process.env.FLIP_API_KEY; else process.env.FLIP_API_KEY = keyBefore;
    if (saJsonBefore === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON; else process.env.GOOGLE_SERVICE_ACCOUNT_JSON = saJsonBefore;
  }
});

test('sheet-kv: a fresh read without staleOk still fails when the sheet does not answer', async () => {
  const fake = createFake();
  const restore = install(fake);
  const saJsonBefore = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  process.env.GOOGLE_SERVICE_ACCOUNT_JSON = '{}';
  const reads = { getValues: sheets.getValues, batchGetValues: sheets.batchGetValues, sheetTitles: sheets.sheetTitles };
  try {
    const { createSheetStore } = require('../lib/sheet-kv');
    const store = createSheetStore({ tab: 'GB_Test', namespace: 'test-stale-v1', globalKey: '__GB_TEST_STALE', tag: 't', label: 'Test' });
    await store.set('k', { n: 1 });
    const hang = async () => { throw new Error('The operation was aborted due to timeout'); };
    sheets.getValues = hang;
    sheets.batchGetValues = hang;
    sheets.sheetTitles = hang;
    await assert.rejects(store.get('k', { fresh: true }), /timeout/);
    const stale = await store.get('k', { fresh: true, staleOk: true });
    assert.equal(stale.stale, true);
    assert.deepEqual(stale.value, { n: 1 });
  } finally {
    Object.assign(sheets, reads);
    restore();
    if (saJsonBefore === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON; else process.env.GOOGLE_SERVICE_ACCOUNT_JSON = saJsonBefore;
  }
});
