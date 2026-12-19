'use strict';

// Key-value storage on top of the storage the project already uses:
//   memory → Vercel Runtime Cache → a hidden Google Sheet tab
// Values are JSON, gzip+base64, split into ≤45 000-char cells (D..Z).
// The Google Sheet is the durable copy; Runtime Cache and memory only speed up reads.
// One store per section: createSheetStore({ tab: 'GB_Flip', namespace, globalKey, tag, label }).

const zlib = require('node:zlib');
const sheets = require('./google-sheets');

const HEADER = ['key', 'savedAt', 'parts', 'data…'];
const CHUNK = 45_000;
const MAX_PARTS = 23; // columns D..Z
const MAX_ROWS = 8;

function pack(value) {
  return zlib.gzipSync(Buffer.from(JSON.stringify(value)), { level: 9 }).toString('base64');
}

function unpack(text) {
  return JSON.parse(zlib.gunzipSync(Buffer.from(text, 'base64')).toString('utf8'));
}

// cacheFirst: a Runtime Cache hit is returned at once (every write goes to Runtime Cache first),
// the Google Sheet is re-checked in the background at most once a minute per key. Without it every
// read waits for Google Sheets, which on a big spreadsheet takes seconds (up to 20+ s under load).
function createSheetStore({ tab, namespace, globalKey, tag, label = tab, cacheFirst = false }) {
  const TAB = tab;
  const STATE = globalThis[globalKey] || (globalThis[globalKey] = {
    memory: new Map(),
    index: null,
    indexAt: 0,
    functionsPromise: null,
    lastError: '',
    checkedAt: new Map(),
  });
  if (!STATE.checkedAt) STATE.checkedAt = new Map();

  function noteError(context, error) {
    STATE.lastError = `${context}: ${error && error.message ? error.message : String(error)}`;
    console.warn(`${label} storage`, STATE.lastError);
  }

  async function vercelFunctions() {
    if (!STATE.functionsPromise) STATE.functionsPromise = import('@vercel/functions').catch(() => null);
    return STATE.functionsPromise;
  }

  async function runtimeCache() {
    const fns = await vercelFunctions();
    if (!fns || typeof fns.getCache !== 'function') return null;
    try { return fns.getCache({ namespace }); } catch { return null; }
  }

  async function rcGet(key) {
    const cache = await runtimeCache();
    if (!cache) return null;
    try { return (await cache.get(key)) || null; } catch { return null; }
  }

  async function rcSet(key, value, ttl) {
    const cache = await runtimeCache();
    if (!cache) return;
    try { await cache.set(key, value, { ttl, tags: [tag] }); } catch (error) { noteError('Runtime Cache', error); }
  }

  function durable() {
    return sheets.configured();
  }

  // force: re-read unless this instance read the index within maxAgeMs (a write right after a read
  // in the same run reuses it instead of asking the spreadsheet again). read: QUICK_READ or PATIENT.
  async function sheetIndex(force = false, { read, maxAgeMs = 0 } = {}) {
    if (!sheets.configured()) return new Map();
    const age = Date.now() - STATE.indexAt;
    if (STATE.index && (force ? age < maxAgeMs : age < 20_000)) return STATE.index;
    await sheets.ensureSheet(TAB, HEADER, { read });
    const rows = await sheets.getValues(TAB, 'A2:C200', read);
    const index = new Map();
    rows.forEach((row, i) => {
      if (row[0]) index.set(String(row[0]), { row: i + 2, savedAt: Number(row[1]) || 0, parts: Number(row[2]) || 0 });
    });
    STATE.index = index;
    STATE.indexAt = Date.now();
    return index;
  }

  function rowKey(key, i) {
    return i ? `${key}~${i}` : key;
  }

  async function background(promise) {
    const fns = await vercelFunctions();
    if (fns && typeof fns.waitUntil === 'function') { try { fns.waitUntil(promise); return; } catch { /* not in a request */ } }
    promise.catch(() => {});
  }

  // get(key) → { value, savedAt } | null. `fresh` skips memory (used by cron jobs).
  // staleOk (with fresh): when Google Sheets does not answer at all, answer with the Runtime Cache copy
  // ({ ..., stale: true }) instead of failing. Only for a key that this same job writes on every change,
  // so the cache copy is its own last write (e.g. Flip orders-seen).
  // local: memory / Runtime Cache only, without asking Google Sheets (the last known value).
  // deadline (ms): wait for Google Sheets no longer than this; then answer with the last known value
  // (Runtime Cache / memory) or nothing, while the read finishes in the background and warms the cache.
  async function get(key, { fresh = false, sheetCheck = false, deadline = 0, local = false, staleOk = false } = {}) {
    const mem = STATE.memory.get(key);
    if (!fresh && !sheetCheck && mem && Date.now() - mem.readAt < 15_000) return mem.entry;
    const cached = fresh ? null : await rcGet(`kv:${key}`);
    let entry = cached && cached.savedAt ? cached : null;
    if (cacheFirst && entry && !fresh && !sheetCheck && sheets.configured()) {
      STATE.memory.set(key, { entry, readAt: Date.now() });
      const last = STATE.checkedAt.get(key) || 0;
      if (Date.now() - last > 60_000) {
        STATE.checkedAt.set(key, Date.now());
        background(get(key, { sheetCheck: true }).catch((e) => noteError(`check ${key}`, e)));
      }
      return entry;
    }
    if (sheetCheck) STATE.checkedAt.set(key, Date.now());
    // Cron jobs (fresh) and background checks wait for a slow spreadsheet; pages keep the quick limit.
    const sheetRead = fresh || sheetCheck ? sheets.PATIENT : undefined;
    if (sheets.configured() && !local) {
      const fromSheet = async () => {
        const index = await sheetIndex(fresh, { read: sheetRead });
        const meta = index.get(key);
        if (meta && meta.parts > 0 && (!entry || meta.savedAt > entry.savedAt)) {
          const rowsNeeded = Math.ceil(meta.parts / MAX_PARTS);
          const metas = Array.from({ length: rowsNeeded }, (_, i) => index.get(rowKey(key, i)));
          if (metas.every(Boolean)) {
            const values = await sheets.batchGetValues(TAB, metas.map((m) => `A${m.row}:Z${m.row}`), sheetRead);
            let text = '';
            values.forEach((rows, i) => {
              const row = (rows && rows[0]) || [];
              const take = Math.min(MAX_PARTS, meta.parts - i * MAX_PARTS);
              text += row.slice(3, 3 + take).join('');
            });
            const read = { savedAt: meta.savedAt, value: unpack(text) };
            rcSet(`kv:${key}`, read, 7 * 86_400);
            STATE.memory.set(key, { entry: read, readAt: Date.now() });
            return read;
          }
        }
        return null;
      };
      try {
        const work = fromSheet();
        let read;
        if (deadline > 0 && !fresh) {
          let timer;
          read = await Promise.race([work, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`Google Таблица не ответила за ${deadline} мс`)), deadline); })])
            .finally(() => clearTimeout(timer));
          background(work.catch(() => null));
        } else {
          read = await work;
        }
        if (read) entry = read;
      } catch (error) {
        noteError(`read ${key}`, error);
        if (fresh && staleOk) {
          const copy = await rcGet(`kv:${key}`);
          if (copy && copy.savedAt) {
            console.warn(`${label} storage read ${key}: Google Таблица не ответила, взята копия из кэша от ${new Date(copy.savedAt).toISOString()}`);
            return { ...copy, stale: true };
          }
        }
        if (fresh) throw error; // cron jobs must not act on a state they could not read
      }
    }
    if (!entry && mem) entry = mem.entry;
    if (entry) STATE.memory.set(key, { entry, readAt: Date.now() });
    return entry;
  }

  async function getValue(key, fallback, options) {
    const entry = await get(key, options);
    return entry ? entry.value : fallback;
  }

  // cacheOnly: refresh memory + Runtime Cache only, leave the Google Sheet as it is (for a value that
  // did not really change, e.g. the same pending orders fetched again — no need to rewrite the sheet).
  async function set(key, value, { cacheOnly = false } = {}) {
    const entry = { savedAt: Date.now(), value };
    STATE.memory.set(key, { entry, readAt: Date.now() });
    await rcSet(`kv:${key}`, entry, 7 * 86_400);
    if (cacheOnly) return { entry, persisted: false, cacheOnly: true, reason: 'сохранено только в кэш (значение не изменилось)' };
    if (!sheets.configured()) return { entry, persisted: false, reason: 'GOOGLE_SERVICE_ACCOUNT_JSON не настроен — сохранено только во временный кэш' };
    try {
      const text = pack(value);
      const parts = [];
      for (let i = 0; i < text.length; i += CHUNK) parts.push(text.slice(i, i + CHUNK));
      const rowsNeeded = Math.max(1, Math.ceil(parts.length / MAX_PARTS));
      if (rowsNeeded > MAX_ROWS) throw new Error(`значение ${key} слишком большое (${parts.length} частей)`);
      const index = await sheetIndex(true, { read: sheets.PATIENT, maxAgeMs: 5_000 });
      let next = Math.max(1, ...[...index.values()].map((m) => m.row)) + 1;
      // Continuation rows first, the head row (with savedAt) last.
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
    return { storage: sheets.configured() ? 'google-sheets + runtime-cache' : 'runtime-cache (нет GOOGLE_SERVICE_ACCOUNT_JSON)', tab: TAB, lastError: STATE.lastError };
  }

  return { durable, get, getValue, hasLock, releaseLock, set, setLock, status, __test: { pack, unpack } };
}

module.exports = { createSheetStore, __test: { pack, unpack } };
