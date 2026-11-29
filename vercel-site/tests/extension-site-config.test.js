'use strict';

// Extension 1.5.3: the site address and access code live in ONE chrome.storage.local record
// (gbSite), written only by the background after the server accepted the code, and re-read
// by the robot before every request — so a restarted service worker sees what the popup saved.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createStorage, startWorker } = require('./helpers/extension-sandbox');

const CODE = 'Грантс-Бук 2026';
const PROD = 'https://grants-book-kaspi-assistant.vercel.app';

test('Cyrillic code saved from the popup is seen by the background after a service-worker restart', async () => {
  const storage = createStorage();
  const first = startWorker({ storage, accessCode: CODE });
  // popup.js → chrome.runtime.sendMessage({ type: 'REVIEWS_SAVE_SITE', ... })
  const saved = await first.message({ type: 'REVIEWS_SAVE_SITE', origin: '', accessCode: `  ${CODE} ` });
  assert.equal(saved.ok, true);
  assert.equal(saved.result.ok, true, JSON.stringify(saved));
  assert.equal(saved.site.status, 'ok');
  assert.equal(first.sent[0].headers['x-gb-access'], encodeURIComponent(CODE), 'checked with the server before saving');
  assert.deepEqual([...storage.data.keys()], ['gbSite'], 'exactly one storage key for address + code');

  // The worker is stopped: its memory is gone. A new one starts with the same storage.
  const second = startWorker({ storage, accessCode: CODE });
  const cfg = await second.context.gbrConfig();
  assert.equal(cfg.accessCode, CODE);
  assert.equal(cfg.origin, PROD);
  const queue = await second.context.gbrApi(cfg, 'queue', { params: { dryRun: '1' } });
  assert.equal(queue.ok, true);
  assert.equal(second.sent.at(-1).headers['x-gb-access'], encodeURIComponent(CODE));

  const status = await second.message({ type: 'REVIEWS_STATUS' });
  assert.equal(status.site.status, 'ok');
  assert.equal(status.site.hasCode, true);
  assert.ok(status.site.verifiedAt > 0);
});

test('the background re-reads the record before every request (no cached code)', async () => {
  const storage = createStorage();
  const worker = startWorker({ storage, accessCode: CODE });
  await worker.message({ type: 'REVIEWS_SAVE_SITE', accessCode: CODE });
  const cfgBefore = await worker.context.gbrConfig();
  assert.equal(cfgBefore.accessCode, CODE);
  // Someone (another popup window) changes the code directly in storage → next read sees it.
  const rec = storage.data.get('gbSite');
  storage.data.set('gbSite', { ...rec, accessCode: 'другой код' });
  assert.equal((await worker.context.gbrConfig()).accessCode, 'другой код');
});

test('a code the server rejects is not saved and never replaces a working one', async () => {
  const storage = createStorage();
  const worker = startWorker({ storage, accessCode: CODE });
  await worker.message({ type: 'REVIEWS_SAVE_SITE', accessCode: CODE });
  // A stale code from the site's localStorage (grants-bridge.js) …
  const fromSite = await worker.message({ type: 'REVIEWS_SITE_CONFIG', origin: PROD, accessCode: 'старый код' });
  assert.equal(fromSite.saved, false);
  // … and a wrong code typed in the popup.
  const typed = await worker.message({ type: 'REVIEWS_SAVE_SITE', accessCode: 'опечатка' });
  assert.equal(typed.result.reason, 'rejected');
  assert.match(typed.result.error, /отклонил код/);
  const rec = storage.data.get('gbSite');
  assert.equal(rec.accessCode, CODE);
  assert.equal(rec.status, 'ok');
});

test('«подключён» only after a real successful request; a rejected code shows «отклонил», not «нет кода»', async () => {
  const storage = createStorage({ gbSite: { origin: PROD, accessCode: 'неверный', status: 'ok', verifiedAt: 1 } });
  const worker = startWorker({ storage, accessCode: CODE });
  const verify = await worker.message({ type: 'REVIEWS_VERIFY_SITE' });
  assert.equal(verify.site.status, 'rejected');
  const cfg = await worker.context.gbrConfig();
  await assert.rejects(worker.context.gbrApi(cfg, 'queue'), /отклонил код доступа/);
  assert.equal((await worker.message({ type: 'REVIEWS_STATUS' })).site.status, 'rejected');

  const empty = startWorker({ storage: createStorage(), accessCode: CODE });
  await assert.rejects(empty.context.gbrApi(await empty.context.gbrConfig(), 'queue'), /Нет кода доступа/);
});

test('the site bridge may not move the robot to another deployment; old keys are migrated to production', async () => {
  const storage = createStorage({ gbSiteOrigin: 'https://grants-book-kaspi-assistant-5od0r67u1-dias10.vercel.app', gbAccessCode: CODE });
  const worker = startWorker({ storage, accessCode: CODE });
  const cfg = await worker.context.gbrConfig();
  assert.equal(cfg.origin, PROD, 'an old deployment (without Cyrillic decoding) is replaced by production');
  assert.equal(cfg.accessCode, CODE);
  assert.ok(!storage.data.has('gbSiteOrigin') && !storage.data.has('gbAccessCode'), 'old keys removed');
  const r = await worker.message({ type: 'REVIEWS_SITE_CONFIG', origin: 'https://grants-book-kaspi-assistant-abc123-dias10.vercel.app', accessCode: CODE });
  assert.equal(r.status, 'ok');
  assert.equal(storage.data.get('gbSite').origin, PROD);
});

test('a network failure keeps the typed code but does not claim «подключён»', async () => {
  const storage = createStorage();
  const worker = startWorker({ storage, accessCode: CODE, fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
  const r = await worker.message({ type: 'REVIEWS_SAVE_SITE', accessCode: CODE });
  assert.equal(r.saved, true);
  assert.equal(r.site.status, 'unverified');
  assert.equal((await worker.message({ type: 'REVIEWS_STATUS' })).site.status, 'unverified');
});
