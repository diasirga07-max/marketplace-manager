'use strict';

// Fast storage for «Копирование карточек»: Vercel Blob instead of the Google Sheet.
//   key 'cards' → JSON with all cards, key 'learn' → remembered category choices.
// Every save writes a NEW immutable blob  cards/db/<secret>/<key>/<zero-padded ms>-<rand>.json
// and the newest one is found with list() — list is strongly consistent, while an overwritten
// public blob can be served stale by the CDN. Old versions are deleted (the last 5 are kept).
// <secret> is derived from the Blob token, so the public URLs cannot be guessed.
// The Google Sheet tab GB_Cards stays as a background copy for history (written after the response).
// If Blob is not configured, the Google Sheet store is used as before.

const crypto = require('node:crypto');
const sheetStore = require('./store');

const KEEP = 5;
const MEM = globalThis.__GB_CARDS_BLOB_MEM || (globalThis.__GB_CARDS_BLOB_MEM = new Map());
const STATE = globalThis.__GB_CARDS_BLOB_STATE || (globalThis.__GB_CARDS_BLOB_STATE = { lastError: '', lastReadMs: 0, lastWriteMs: 0 });

function token() {
  return String(process.env.BLOB_READ_WRITE_TOKEN || '').trim();
}

function configured() {
  return Boolean(token());
}

function prefix(key) {
  const secret = crypto.createHash('sha256').update(`gb-cards:${token()}`).digest('hex').slice(0, 24);
  return `cards/db/${secret}/${key}/`;
}

function sdk() {
  return require('@vercel/blob');
}

function waitUntil(promise) {
  try {
    const fns = require('@vercel/functions');
    if (typeof fns.waitUntil === 'function') { fns.waitUntil(promise); return; }
  } catch { /* not on Vercel */ }
  promise.catch(() => {});
}

async function versions(key) {
  const { list } = sdk();
  const out = [];
  let cursor;
  do {
    const page = await list({ prefix: prefix(key), limit: 1000, cursor });
    out.push(...page.blobs);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return out.sort((a, b) => (a.pathname < b.pathname ? -1 : 1));
}

async function readBlob(url) {
  const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Blob ${r.status}`);
  return r.json();
}

// Keys that were created after the move to Blob and never lived in the Google Sheet («Kaspi → WB»):
// a missing key is simply empty — no slow sheet read (it timed out the */5 queue cron), and no history copy:
// the auto-add queue writes several times per step, and those copies used up the shared Google Sheets quota
// (429 «Read requests per minute») — Демпинг and Flip storage reads then timed out.
const BLOB_ONLY = /^kwb-/;

// Migration: the first read of a key that is not in Blob yet copies it from the Google Sheet.
// When the sheet answers that it has no such key either, an «absent» marker is saved in Blob: without it
// every request asked the slow sheet again (section settings that were never changed cost up to 40 s per
// «AI: KZ + RU»). The marker has savedAt 0, so any real value sorts after it. A failed sheet read
// (fresh: true throws) leaves no marker and is tried again later.
const SHEET_WAIT_MS = 40_000;
const RETRY_MS = 60_000;
const ADOPTING = new Map(); // key → running migration, shared by parallel requests
const MISSED = new Map(); // key → time until which quick reads do not wait for the sheet again

function adopt(key) {
  if (ADOPTING.has(key)) return ADOPTING.get(key);
  const work = (async () => {
    const entry = await sheetStore.get(key, { fresh: true });
    await writeBlob(key, entry || { savedAt: 0, value: null, absent: true });
    console.log(`[cards] хранилище: ${key} ${entry ? 'перенесён из Google-таблицы в Blob' : 'нет в Google-таблице — отмечено в Blob'}`);
    MISSED.delete(key);
    return entry || null;
  })().finally(() => ADOPTING.delete(key));
  ADOPTING.set(key, work);
  waitUntil(work.catch((e) => console.warn(`[cards] хранилище: ${key} не прочитан из Google-таблицы —`, e.message)));
  return work;
}

// deadline (ms): do not keep the user waiting longer; the migration goes on in the background.
async function migrate(key, deadline) {
  if (BLOB_ONLY.test(key)) return null;
  if (deadline && (MISSED.get(key) || 0) > Date.now()) return null;
  let timer;
  const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), deadline || SHEET_WAIT_MS); });
  try {
    const entry = await Promise.race([adopt(key).catch(() => undefined), limit]);
    if (entry === undefined) MISSED.set(key, Date.now() + RETRY_MS);
    return entry || null;
  } finally {
    clearTimeout(timer);
  }
}

async function writeBlob(key, entry) {
  const { put } = sdk();
  const name = `${prefix(key)}${String(entry.savedAt).padStart(15, '0')}-${crypto.randomBytes(4).toString('hex')}.json`;
  await put(name, JSON.stringify(entry), {
    access: 'public',
    contentType: 'application/json',
    addRandomSuffix: false,
    cacheControlMaxAge: 365 * 86400,
  });
  // Clean up old versions in the background.
  waitUntil(versions(key).then(async (all) => {
    const old = all.slice(0, Math.max(0, all.length - KEEP));
    if (old.length) await sdk().del(old.map((b) => b.url));
  }).catch((e) => console.warn('[cards] Blob cleanup', e.message)));
}

async function get(key, { fresh = false, deadline = 0 } = {}) {
  if (!configured()) return sheetStore.get(key, { fresh, deadline });
  const mem = MEM.get(key);
  if (!fresh && mem && Date.now() - mem.readAt < 2000) return mem.entry;
  const t = Date.now();
  try {
    const all = await versions(key);
    const latest = all[all.length - 1];
    let entry = null;
    if (latest) {
      entry = mem && mem.url === latest.url ? mem.entry : await readBlob(latest.url);
      if (entry && entry.absent) entry = null;
      MEM.set(key, { entry, url: latest.url, readAt: Date.now() });
    } else {
      entry = await migrate(key, deadline);
      if (entry) MEM.set(key, { entry, url: '', readAt: Date.now() });
    }
    STATE.lastReadMs = Date.now() - t;
    return entry;
  } catch (error) {
    STATE.lastError = `read ${key}: ${error.message}`;
    if (mem) return mem.entry;
    throw error;
  }
}

async function getValue(key, fallback, options) {
  const entry = await get(key, options);
  return entry ? entry.value : fallback;
}

async function set(key, value) {
  if (!configured()) return sheetStore.set(key, value);
  const entry = { savedAt: Date.now(), value };
  const t = Date.now();
  try {
    await writeBlob(key, entry);
    MEM.set(key, { entry, url: '', readAt: Date.now() });
    STATE.lastWriteMs = Date.now() - t;
  } catch (error) {
    STATE.lastError = `write ${key}: ${error.message}`;
    return { entry, persisted: false, reason: error.message };
  }
  if (BLOB_ONLY.test(key)) return { entry, persisted: true };
  // History copy in the Google Sheet — after the response, never blocks the user.
  waitUntil(sheetStore.set(key, value).then((r) => {
    if (r && r.persisted === false) console.warn('[cards] история в GB_Cards не записана:', r.reason);
  }).catch((e) => console.warn('[cards] история в GB_Cards', e.message)));
  return { entry, persisted: true };
}

function durable() {
  return configured() || sheetStore.durable();
}

function status() {
  return configured()
    ? { storage: 'vercel-blob (+ история в Google-таблице GB_Cards)', lastReadMs: STATE.lastReadMs, lastWriteMs: STATE.lastWriteMs, lastError: STATE.lastError }
    : sheetStore.status();
}

// Health probe: one list() round trip, no data returned.
async function probe() {
  if (!configured()) return { ok: false, reason: 'нет BLOB_READ_WRITE_TOKEN' };
  const t = Date.now();
  await versions('cards');
  return { ok: true, listMs: Date.now() - t };
}

module.exports = { configured, durable, get, getValue, probe, set, status, __test: { prefix } };
