'use strict';

// Fast storage for «Копирование карточек»: Vercel Blob instead of the Google Sheet.
//   key 'cards' → JSON with all cards, key 'learn' → remembered category choices.
// Every save writes a NEW immutable blob  cards/db/<secret>/<key>/<zero-padded ms>-<rand>.json
// and the newest one is found with list() — list is strongly consistent, while an overwritten
// public blob can be served stale by the CDN. Old versions are deleted (the last 5 are kept).
// <secret> is derived from the Blob token, so the public URLs cannot be guessed.
// The Google Sheet tab GB_Cards stays as a background copy for history (written after the response).
// If Blob is not configured, the Google Sheet store is used as before.

const { AsyncLocalStorage } = require('node:async_hooks');
const crypto = require('node:crypto');
const sheetStore = require('./store');

const KEEP = 5;
const KEEP_MS = 10 * 60_000; // a version is not deleted while a slow request may still be building on it
const UPDATE_TRIES = 10;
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
const BLOB_ONLY = /^(kwb|mass)-/; // «Kaspi → WB» and «Массовое добавление»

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

async function writeBlob(key, entry, name = `${prefix(key)}${String(entry.savedAt).padStart(15, '0')}-${crypto.randomBytes(4).toString('hex')}.json`) {
  const { put } = sdk();
  await put(name, JSON.stringify(entry), {
    access: 'public',
    contentType: 'application/json',
    addRandomSuffix: false,
    allowOverwrite: false, // update() relies on it: a taken name is refused
    cacheControlMaxAge: 365 * 86400,
  });
  // Clean up old versions in the background.
  waitUntil(versions(key).then(async (all) => {
    const old = all.slice(0, Math.max(0, all.length - KEEP)).filter((b) => Date.now() - new Date(b.uploadedAt || 0).getTime() > KEEP_MS);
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

// Read → change → write without losing somebody else's change. The next version has a fixed name (the
// number of the version it was built on, plus one), and Blob refuses to create the same name twice: when another
// request was faster, fn runs again on ITS result. So fn may run several times and must only change its argument.
const QUEUES = new Map(); // requests of one instance go one after another instead of colliding

function update(key, fallback, fn) {
  const run = () => updateNow(key, fallback, fn);
  const work = (QUEUES.get(key) || Promise.resolve()).then(run, run);
  const tail = work.catch(() => {}).then(() => { if (QUEUES.get(key) === tail) QUEUES.delete(key); });
  QUEUES.set(key, tail);
  return work;
}

async function updateNow(key, fallback, fn) {
  if (!configured()) {
    const entry = await sheetStore.get(key, { fresh: true });
    const value = await fn(entry ? structuredClone(entry.value) : fallback);
    const saved = await sheetStore.set(key, value);
    if (saved && saved.persisted === false && sheetStore.durable()) throw new Error(`Не удалось сохранить: ${saved.reason}`);
    return value;
  }
  const started = Date.now();
  const writeId = crypto.randomUUID();
  for (let attempt = 1; attempt <= UPDATE_TRIES; attempt += 1) {
    let list = await versions(key);
    if (!list.length && !BLOB_ONLY.test(key)) {
      await adopt(key); // throws when the sheet did not answer: never start from an empty list by mistake
      list = await versions(key);
    }
    const latest = list[list.length - 1];
    const base = latest ? await readBlob(latest.url) : null;
    const value = await fn(base && !base.absent ? base.value : structuredClone(fallback));
    const number = latest ? Number(latest.pathname.slice(prefix(key).length).split('-')[0]) + 1 : 1;
    const name = `${prefix(key)}${String(number).padStart(15, '0')}-next.json`;
    const entry = { savedAt: Date.now(), writeId, value };
    let ok = false;
    try {
      await writeBlob(key, entry, name);
      ok = true;
    } catch (error) {
      // The SDK repeats a request after a network failure, so the name may be taken by this very write.
      const taken = (await versions(key)).find((b) => b.pathname === name);
      if (!taken) {
        STATE.lastError = `write ${key}: ${error.message}`;
        throw new Error(`Не удалось сохранить: ${error.message}`);
      }
      ok = (await readBlob(taken.url)).writeId === writeId;
    }
    if (ok) {
      MEM.set(key, { entry: structuredClone(entry), url: '', readAt: Date.now() });
      STATE.lastWriteMs = Date.now() - started;
      if (!BLOB_ONLY.test(key)) historyCopy(key, value);
      return value;
    }
    console.log(`[cards] хранилище: ${key} — одновременная запись, повтор ${attempt}`);
    await new Promise((r) => { setTimeout(r, 30 + Math.random() * 120 * attempt); });
  }
  throw new Error('Не удалось сохранить: карточки сейчас меняют другие запросы — повторите');
}

// A long background job saves the cards hundreds of times; a history copy of every save would use up the shared
// Google Sheets quota (see BLOB_ONLY). Inside quiet(fn) the copies are put off: one per key when fn has finished.
const QUIET = new AsyncLocalStorage();
async function quiet(fn) {
  const later = new Map();
  try {
    return await QUIET.run(later, fn);
  } finally {
    for (const [key, value] of later) historyCopy(key, value);
  }
}

// History copy in the Google Sheet — after the response, never blocks the user.
function historyCopy(key, value) {
  const later = QUIET.getStore();
  if (later) { later.set(key, value); return; }
  waitUntil(sheetStore.set(key, value).then((r) => {
    if (r && r.persisted === false) console.warn('[cards] история в GB_Cards не записана:', r.reason);
  }).catch((e) => console.warn('[cards] история в GB_Cards', e.message)));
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
  historyCopy(key, value);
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

module.exports = { configured, durable, get, getValue, probe, quiet, set, status, update, __test: { prefix } };
