'use strict';

// Key-value storage for «Показатели качества», on top of the storage the
// project already uses (see lib/analytics/store.js):
//   memory → Vercel Runtime Cache → hidden Google Sheet tab «GB_Качество»
// Values are JSON, gzip+base64, split into ≤45 000-char cells (D..Z).
//
// With BLOB_READ_WRITE_TOKEN the storage is Vercel Blob (lib/blob-kv.js), as in
// NTIN and «Демпинг»: ~12 000 orders no longer fit a sheet write before its
// timeout, so every refresh lost its progress. A key missing in Blob is copied
// from the old storage on first read. Blob URLs are public (only unguessable)
// and orders carry «Имя Ф», so values are encrypted. Locks: Runtime Cache.

const zlib = require('node:zlib');
const crypto = require('node:crypto');
const sheets = require('../google-sheets');
const { createBlobKv } = require('../blob-kv');

const TAB = 'GB_Качество';
const HEADER = ['key', 'savedAt', 'parts', 'data…'];
const CHUNK = 45_000;
const MAX_PARTS = 23; // columns D..Z
const NAMESPACE = 'grants-book-quality-v1';

const STATE = globalThis.__GB_QUALITY_STORE || (globalThis.__GB_QUALITY_STORE = {
  memory: new Map(),
  index: null,
  indexAt: 0,
  functionsPromise: null,
  lastError: '',
});

function noteError(context, error) {
  STATE.lastError = `${context}: ${error && error.message ? error.message : String(error)}`;
  console.warn('Quality storage', STATE.lastError);
}

async function vercelFunctions() {
  if (!STATE.functionsPromise) STATE.functionsPromise = import('@vercel/functions').catch(() => null);
  return STATE.functionsPromise;
}

async function runtimeCache() {
  const fns = await vercelFunctions();
  if (!fns || typeof fns.getCache !== 'function') return null;
  try { return fns.getCache({ namespace: NAMESPACE }); } catch { return null; }
}

async function rcGet(key) {
  const cache = await runtimeCache();
  if (!cache) return null;
  try { return (await cache.get(key)) || null; } catch { return null; }
}

async function rcSet(key, value, ttl) {
  const cache = await runtimeCache();
  if (!cache) return;
  try { await cache.set(key, value, { ttl, tags: ['grants-book-quality'] }); } catch (error) { noteError('Runtime Cache', error); }
}

async function waitUntil(promise) {
  const fns = await vercelFunctions();
  const guarded = Promise.resolve(promise).catch((error) => noteError('background', error));
  if (fns && typeof fns.waitUntil === 'function') fns.waitUntil(guarded);
  return guarded;
}

function pack(value) {
  return zlib.gzipSync(Buffer.from(JSON.stringify(value)), { level: 9 }).toString('base64');
}

function unpack(text) {
  return JSON.parse(zlib.gunzipSync(Buffer.from(text, 'base64')).toString('utf8'));
}

async function sheetIndex(force = false) {
  if (!sheets.configured()) return new Map();
  if (!force && STATE.index && Date.now() - STATE.indexAt < 20_000) return STATE.index;
  await sheets.ensureSheet(TAB, HEADER);
  const rows = await sheets.getValues(TAB, 'A2:C200');
  const index = new Map();
  rows.forEach((row, i) => {
    if (row[0]) index.set(String(row[0]), { row: i + 2, savedAt: Number(row[1]) || 0, parts: Number(row[2]) || 0 });
  });
  STATE.index = index;
  STATE.indexAt = Date.now();
  return index;
}

// Large values span several rows: `key`, `key~1`, `key~2`… (23 cells each).
const MAX_ROWS = 8;
function rowKey(key, i) {
  return i ? `${key}~${i}` : key;
}

// Reloadable from Kaspi: an unreadable old copy must not block the section.
const RELOADABLE = new Set(['dataset', 'refreshStatus']);

const blob = createBlobKv({
  ns: 'quality',
  salt: 'gb-quality',
  label: 'Quality',
  memMs: (key) => (key === 'dataset' ? 30_000 : 15_000),
  migrate: async (key) => {
    const old = await legacyGet(key, { strict: !RELOADABLE.has(key) });
    return old ? { value: seal(old.value) } : null;
  },
});

function cipherKey() {
  return crypto.createHash('sha256').update(`gb-quality-data:${process.env.BLOB_READ_WRITE_TOKEN || ''}`).digest();
}

function seal(value) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', cipherKey(), iv);
  const data = Buffer.concat([c.update(zlib.gzipSync(Buffer.from(JSON.stringify(value)))), c.final()]);
  return { sealed: Buffer.concat([iv, c.getAuthTag(), data]).toString('base64') };
}

function unseal(value) {
  const raw = Buffer.from(value.sealed, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', cipherKey(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(zlib.gunzipSync(Buffer.concat([d.update(raw.subarray(28)), d.final()])).toString('utf8'));
}

const OPENED = new Map(); // key → last unsealed entry (blob entries are immutable)

// get(key) → { value, savedAt } | null
async function get(key, options) {
  if (!blob.configured()) return legacyGet(key, options);
  const entry = await blob.get(key);
  if (!entry || !entry.value) return null;
  const seen = OPENED.get(key);
  if (seen && seen.from === entry) return seen.entry;
  const opened = { savedAt: entry.savedAt, value: unseal(entry.value) };
  OPENED.set(key, { from: entry, entry: opened });
  return opened;
}

async function legacyGet(key, { maxMemoryAgeMs = 15_000, strict = false } = {}) {
  const mem = STATE.memory.get(key);
  if (mem && Date.now() - mem.readAt < maxMemoryAgeMs) return mem.entry;
  const cached = await rcGet(`kv:${key}`);
  let entry = cached && cached.savedAt ? cached : null;
  if (sheets.configured()) {
    try {
      const index = await sheetIndex();
      const meta = index.get(key);
      if (meta && meta.parts > 0 && (!entry || meta.savedAt > entry.savedAt)) {
        const rowsNeeded = Math.ceil(meta.parts / MAX_PARTS);
        const metas = Array.from({ length: rowsNeeded }, (_, i) => index.get(rowKey(key, i)));
        if (metas.every(Boolean)) {
          const values = await sheets.batchGetValues(TAB, metas.map((m) => `A${m.row}:Z${m.row}`));
          let text = '';
          values.forEach((rows, i) => {
            const row = (rows && rows[0]) || [];
            const take = Math.min(MAX_PARTS, meta.parts - i * MAX_PARTS);
            text += row.slice(3, 3 + take).join('');
          });
          entry = { savedAt: meta.savedAt, value: unpack(text) };
          rcSet(`kv:${key}`, entry, 7 * 86_400);
        }
      }
    } catch (error) {
      noteError(`read ${key}`, error);
      if (strict && !entry) throw error;
    }
  }
  if (!entry && mem) entry = mem.entry;
  if (entry) STATE.memory.set(key, { entry, readAt: Date.now() });
  return entry;
}

async function getValue(key, fallback) {
  const entry = await get(key);
  return entry ? entry.value : fallback;
}

async function set(key, value) {
  if (!blob.configured()) return legacySet(key, value);
  const saved = await blob.set(key, seal(value));
  return { entry: { savedAt: saved.entry.savedAt, value }, persisted: saved.persisted, reason: saved.reason };
}

async function legacySet(key, value) {
  const entry = { savedAt: Date.now(), value };
  STATE.memory.set(key, { entry, readAt: Date.now() });
  await rcSet(`kv:${key}`, entry, 7 * 86_400);
  if (!sheets.configured()) return { entry, persisted: false, reason: 'GOOGLE_SERVICE_ACCOUNT_JSON не настроен — сохранено только во временный кэш' };
  try {
    const text = pack(value);
    const parts = [];
    for (let i = 0; i < text.length; i += CHUNK) parts.push(text.slice(i, i + CHUNK));
    const rowsNeeded = Math.max(1, Math.ceil(parts.length / MAX_PARTS));
    if (rowsNeeded > MAX_ROWS) throw new Error(`значение ${key} слишком большое (${parts.length} частей)`);
    const index = await sheetIndex(true);
    let next = Math.max(1, ...[...index.values()].map((m) => m.row)) + 1;
    // Continuation rows first, the head row (with savedAt) last: readers never
    // see a new head pointing at missing rows.
    for (let i = rowsNeeded - 1; i >= 0; i -= 1) {
      const k = rowKey(key, i);
      const meta = index.get(k);
      const row = meta ? meta.row : next++;
      const chunk = parts.slice(i * MAX_PARTS, (i + 1) * MAX_PARTS);
      const cells = [k, entry.savedAt, i ? chunk.length : parts.length, ...chunk];
      while (cells.length < 3 + MAX_PARTS) cells.push('');
      await sheets.putValues(TAB, `A${row}:Z${row}`, [cells]);
      index.set(k, { row, savedAt: entry.savedAt, parts: i ? chunk.length : parts.length });
    }
    return { entry, persisted: true, parts: parts.length };
  } catch (error) {
    noteError(`write ${key}`, error);
    return { entry, persisted: false, reason: error.message };
  }
}

async function setLock(name, ttlMs) {
  await rcSet(`lock:${name}`, { until: Date.now() + ttlMs }, Math.ceil(ttlMs / 1000));
}

async function hasLock(name) {
  const lock = await rcGet(`lock:${name}`);
  return Boolean(lock && Number(lock.until) > Date.now());
}

async function releaseLock(name) {
  await rcSet(`lock:${name}`, { until: 0 }, 1);
}

function status() {
  if (blob.configured()) return blob.status();
  return { storage: sheets.configured() ? 'google-sheets + runtime-cache' : 'runtime-cache (нет GOOGLE_SERVICE_ACCOUNT_JSON)', tab: TAB, lastError: STATE.lastError };
}

module.exports = { get, getValue, hasLock, releaseLock, set, setLock, status, waitUntil, __test: { pack, unpack, blob } };
