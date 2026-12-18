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
async function migrate(key) {
  if (BLOB_ONLY.test(key)) return null;
  const entry = await sheetStore.get(key).catch(() => null);
  if (!entry) return null;
  await writeBlob(key, entry);
  console.log(`[cards] хранилище: ${key} перенесён из Google-таблицы в Blob`);
  return entry;
}

async function writeBlob(key, entry) {
  const { put } = sdk();
  const name = `${prefix(key)}${String(entry.savedAt).padStart(15, '0')}-${crypto.randomBytes(4).toString('hex')}.json`;
  const body = JSON.stringify(entry);
  const blob = await put(name, body, {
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
  return { url: (blob && blob.url) || '', body };
}

async function get(key, { fresh = false } = {}) {
  if (!configured()) return sheetStore.get(key, { fresh });
  const mem = MEM.get(key);
  if (!fresh && mem && Date.now() - mem.readAt < 2000) return mem.entry;
  const t = Date.now();
  try {
    const all = await versions(key);
    const latest = all[all.length - 1];
    let entry = null;
    if (latest) {
      entry = mem && mem.url === latest.url ? mem.entry : await readBlob(latest.url);
      MEM.set(key, { entry, url: latest.url, readAt: Date.now() });
    } else {
      entry = await migrate(key);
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
    const written = await writeBlob(key, entry);
    // Remember what was written (a copy, so later changes of `value` by the caller do not leak in):
    // the next read of this key only lists versions and skips the download when the newest one is ours.
    MEM.set(key, { entry: JSON.parse(written.body), url: written.url, readAt: Date.now() });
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
