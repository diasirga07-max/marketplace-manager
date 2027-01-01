'use strict';

// Simultaneous saves of the cards: nothing is lost (lib/cards/blob-store.js update).
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (name, exports) => { const f = require.resolve(name); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
const blobs = new Map();
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
let afterPut = null;
let sheet = async () => null;
stub('@vercel/blob', {
  async put(pathname, body, options) {
    await pause(Math.random() * 6);
    if (blobs.has(pathname)) { assert.equal(options.allowOverwrite, false); throw new Error('Vercel Blob: This blob already exists'); }
    blobs.set(pathname, { pathname, url: `https://blob.test/${pathname}`, body, uploadedAt: new Date() });
    if (afterPut) afterPut(pathname);
    return {};
  },
  async list({ prefix }) { await pause(Math.random() * 3); return { blobs: [...blobs.values()].filter((b) => b.pathname.startsWith(prefix)), hasMore: false }; },
  async del(urls) { for (const [k, b] of blobs) if (urls.includes(b.url)) blobs.delete(k); },
});
stub('../lib/cards/store', { durable: () => true, get: (k) => sheet(k), set: async () => ({ persisted: true }), status: () => ({}) });
process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_test_secret';
global.fetch = async (url) => { const b = [...blobs.values()].find((x) => x.url === url); return { ok: Boolean(b), status: b ? 200 : 404, arrayBuffer: async () => Buffer.from(b.body) }; };
// Every load is another server instance with its own memory.
const instance = () => {
  delete globalThis.__GB_CARDS_BLOB_MEM;
  delete require.cache[require.resolve('../lib/cards/blob-store')];
  return require('../lib/cards/blob-store');
};
const { updateList } = require('../lib/cards/update');

test('four servers save different cards at the same time — every change stays', async () => {
  const servers = [instance(), instance(), instance(), instance()];
  await servers[0].set('cards', Array.from({ length: 16 }, (_, i) => ({ id: i, n: 0 })));
  await Promise.all(Array.from({ length: 16 }, (_, i) => updateList(servers[i % 4], 'cards', (list) => { list[i].n += 1; list.push({ id: `new${i}` }); })));
  const list = await instance().getValue('cards', [], { fresh: true });
  assert.deepEqual(list.slice(0, 16).map((c) => c.n), Array(16).fill(1));
  assert.equal(new Set(list.map((c) => c.id)).size, 32);
  assert.equal(list.length, 32, 'a repeated attempt adds nothing twice');
});

test('an old-style write after update() is still the newest one', async () => {
  const s = instance();
  await s.set('cards', [{ id: 'z' }]);
  assert.deepEqual(await instance().getValue('cards', [], { fresh: true }), [{ id: 'z' }]);
});

test('the write succeeded but the answer was lost — the change is applied once', async () => {
  afterPut = () => { afterPut = null; throw new Error('This blob already exists'); };
  let runs = 0;
  await updateList(instance(), 'cards', (list) => { runs += 1; list.push({ id: 'once' }); });
  assert.equal(runs, 1);
  assert.equal((await instance().getValue('cards', [], { fresh: true })).filter((c) => c.id === 'once').length, 1);
});

test('an error inside the change or a silent Google Sheet writes nothing', async () => {
  const before = blobs.size;
  const s = instance();
  await assert.rejects(updateList(s, 'cards', (list) => { list.length = 0; throw new Error('стоп'); }), /стоп/);
  assert.equal((await s.getValue('cards', [])).length, 2, 'memory is not spoiled');
  sheet = async () => { throw new Error('timeout'); };
  await assert.rejects(updateList(s, 'flip-drafts', (list) => { list.push({}); }), /timeout/);
  assert.equal(blobs.size, before);
});

test('changes that arrive during a save go out together; one bad change does not spoil the others', async () => {
  const s = instance();
  await s.set('mass-group', []);
  let puts = 0;
  let reads = 0;
  const realFetch = global.fetch;
  global.fetch = (url) => { reads += 1; return realFetch(url); };
  const count = (name) => { if (name.includes('/mass-group/')) puts += 1; afterPut = count; };
  afterPut = count;
  const work = Array.from({ length: 12 }, (_, i) => updateList(s, 'mass-group', (list) => { list.push(i); if (i === 5) throw new Error('стоп'); return i; }));
  const r = await Promise.allSettled(work);
  await updateList(s, 'mass-group', (list) => { list.push('last'); });
  afterPut = null;
  global.fetch = realFetch;
  assert.equal(r[5].status, 'rejected');
  assert.match(r[5].reason.message, /стоп/);
  assert.deepEqual(r.filter((x) => x.status === 'fulfilled').map((x) => x.value), [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(await instance().getValue('mass-group', [], { fresh: true }), [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 'last']);
  assert.ok(puts <= 3, `12 + 1 changes in ${puts} writes`);
  assert.ok(reads <= 1, `the own latest version is not downloaded again (${reads})`);
});

test('an object returned to a caller is not the copy the next save is built on', async () => {
  const s = instance();
  await updateList(s, 'mass-own', (list) => { list.push({ id: 1, name: 'a' }); });
  (await s.getValue('mass-own', []))[0].name = 'испорчено';
  await updateList(s, 'mass-own', (list) => { list.push({ id: 2 }); });
  assert.equal((await instance().getValue('mass-own', [], { fresh: true }))[0].name, 'a');
});

test('a gzipped version is read like a plain one', async () => {
  const s = instance();
  const name = `${s.__test.prefix('mass-gz')}${'1'.padStart(15, '0')}-next.json`;
  blobs.set(name, { pathname: name, url: `https://blob.test/${name}`, body: require('node:zlib').gzipSync(JSON.stringify({ savedAt: 1, value: [{ id: 'қ' }] })), uploadedAt: new Date() });
  assert.deepEqual(await s.getValue('mass-gz', [], { fresh: true }), [{ id: 'қ' }]);
  await updateList(s, 'mass-gz', (list) => { list.push({ id: 2 }); });
  assert.equal((await instance().getValue('mass-gz', [], { fresh: true })).length, 2);
});

test('a big value is stored gzipped and comes back unchanged', async () => {
  const s = instance();
  const big = Array.from({ length: 2000 }, (_, i) => ({ id: i, text: 'Тетрадь для занятий — қазақша '.repeat(5) }));
  await updateList(s, 'mass-big', (list) => { list.push(...big); });
  const b = [...blobs.values()].find((x) => x.pathname.includes('/mass-big/'));
  assert.equal(b.body[0], 0x1f);
  assert.ok(b.body.length < JSON.stringify(big).length / 4);
  assert.deepEqual(await instance().getValue('mass-big', [], { fresh: true }), big);
});

test('a background job gives way: another server saves in the middle of it', async () => {
  const [job, user] = [instance(), instance()];
  let order = 0;
  let last = 0;
  const work = job.quiet(async () => { await Promise.all([1, 2].map(async () => { for (let i = 0; i < 12; i += 1) await updateList(job, 'mass-way', (list) => { list.push('job'); }); })); last = ++order; });
  await new Promise((r) => { setTimeout(r, 15); });
  await updateList(user, 'mass-way', (list) => { list.push('user'); });
  const mine = ++order;
  await work;
  assert.ok(mine < last);
  assert.equal((await instance().getValue('mass-way', [], { fresh: true })).length, 25);
});
