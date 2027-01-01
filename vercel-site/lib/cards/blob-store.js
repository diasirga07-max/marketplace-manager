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
const { promisify } = require('node:util');
const zlib = require('node:zlib');
const sheetStore = require('./store');

const gunzip = promisify(zlib.gunzip);
const gzip = promisify(zlib.gzip);
const GZIP_FROM = 100_000;

const KEEP = 5;
const KEEP_MS = 10 * 60_000; // a version is not deleted while a slow request may still be building on it
const UPDATE_TRIES = 10;
const CLEAN_MS = 30_000;
const CLEANED = new Map(); // key → time of the last cleanup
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
    const page = await list({ prefix: prefix(key), limit: 1000, cursor, abortSignal: AbortSignal.timeout(20_000) }); // a hung call must not block every later save
    out.push(...page.blobs);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return out.sort((a, b) => (a.pathname < b.pathname ? -1 : 1));
}

// A version is plain JSON or the same JSON gzipped (first two bytes 1f 8b): both are understood.
async function downloadText(url) {
  const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Blob ${r.status}`);
  const data = Buffer.from(await r.arrayBuffer());
  return (data[0] === 0x1f && data[1] === 0x8b ? await gunzip(data) : data).toString('utf8');
}

async function readBlob(url) {
  return JSON.parse(await downloadText(url));
}

// The newest version as text. Versions never change, so the same name means the same content: no second download.
// Text, not an object: a caller cannot spoil the copy the next save is built on.
const RAW = new Map(); // key → { pathname, text }
async function readText(key, latest) {
  const raw = RAW.get(key);
  if (raw && raw.pathname === latest.pathname) return raw.text;
  const text = await downloadText(latest.url);
  RAW.set(key, { pathname: latest.pathname, text });
  return text;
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
  const text = typeof entry === 'string' ? entry : JSON.stringify(entry);
  const packed = text.length > GZIP_FROM; // the file of all cards is over 10 MB: uploading it took 3–4 s
  await put(name, packed ? await gzip(text, { level: 3 }) : text, {
    access: 'public',
    contentType: packed ? 'application/gzip' : 'application/json',
    addRandomSuffix: false,
    allowOverwrite: false, // update() relies on it: a taken name is refused
    cacheControlMaxAge: 365 * 86400,
  });
  // Clean up old versions in the background, not after every one of many quick saves.
  if (Date.now() - (CLEANED.get(key) || 0) < CLEAN_MS) return;
  CLEANED.set(key, Date.now());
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
      entry = mem && mem.pathname === latest.pathname ? mem.entry : JSON.parse(await readText(key, latest));
      if (entry && entry.absent) entry = null;
      MEM.set(key, { entry, pathname: latest.pathname, readAt: Date.now() });
    } else {
      entry = await migrate(key, deadline);
      if (entry) MEM.set(key, { entry, pathname: '', readAt: Date.now() });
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
// Changes that arrive while a save is running are collected and go out together in the NEXT save: ten cards in work
// cost one write of the big JSON instead of ten writes one after another.
const QUIET = new AsyncLocalStorage(); // see quiet()
const QUEUES = new Map(); // key → { running, waiting: [{ fallback, fn, later, resolve, reject }] }

function update(key, fallback, fn) {
  return new Promise((resolve, reject) => {
    const q = QUEUES.get(key) || { running: false, waiting: [] };
    QUEUES.set(key, q);
    q.waiting.push({ fallback, fn, later: QUIET.getStore(), resolve, reject });
    if (!q.running) { q.running = true; drain(key, q); }
  });
}

// A long background job (quiet) gives way for a moment after several saves in a row: another server has to download,
// change and upload the file between them, otherwise it loses every time and fails after UPDATE_TRIES.
const GIVE_WAY_AFTER = 4;
const GIVE_WAY_MS = 1500;

async function drain(key, q) {
  let inRow = 0;
  while (q.waiting.length) {
    // the sheet store has no cheap way to repeat a change, so there they still go one by one
    const group = q.waiting.splice(0, configured() ? q.waiting.length : 1);
    try {
      await updateNow(key, group);
    } catch (error) {
      group.forEach((x) => x.reject(error)); // already answered ones ignore it
    }
    inRow = group.every((x) => x.later) ? inRow + 1 : 0;
    if (q.waiting.length && inRow >= GIVE_WAY_AFTER) {
      inRow = 0;
      await new Promise((r) => { setTimeout(r, GIVE_WAY_MS); });
    }
  }
  QUEUES.delete(key);
}

// Applies the changes one after another. A change that throws is left out (only its own caller gets the error) and
// the others start again from an untouched copy. Returns null when nothing is left to save.
async function applyAll(group, fresh) {
  for (;;) {
    const live = group.filter((x) => !x.failed);
    if (!live.length) return null;
    let value = fresh(live[0].fallback);
    let failed = null;
    for (const x of live) {
      try { value = await x.fn(value); } catch (error) { failed = x; x.failed = true; x.reject(error); break; }
    }
    if (!failed) return { value, live };
  }
}

async function updateNow(key, group) {
  if (!configured()) {
    const entry = await sheetStore.get(key, { fresh: true });
    const done = await applyAll(group, (fallback) => structuredClone(entry ? entry.value : fallback));
    if (!done) return;
    const saved = await sheetStore.set(key, done.value);
    if (saved && saved.persisted === false && sheetStore.durable()) throw new Error(`Не удалось сохранить: ${saved.reason}`);
    done.live.forEach((x) => x.resolve(done.value));
    return;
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
    const text = latest ? await readText(key, latest) : '';
    const done = await applyAll(group, (fallback) => {
      const base = text ? JSON.parse(text) : null;
      return base && !base.absent ? base.value : structuredClone(fallback);
    });
    if (!done) return;
    const number = latest ? Number(latest.pathname.slice(prefix(key).length).split('-')[0]) + 1 : 1;
    const name = `${prefix(key)}${String(number).padStart(15, '0')}-next.json`;
    const body = JSON.stringify({ savedAt: Date.now(), writeId, value: done.value });
    let ok = false;
    try {
      await writeBlob(key, body, name);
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
      RAW.set(key, { pathname: name, text: body });
      MEM.set(key, { entry: JSON.parse(body), pathname: name, readAt: Date.now() });
      STATE.lastWriteMs = Date.now() - started;
      if (key === 'cards' && STATE.lastWriteMs > 8000) console.log(`[cards] хранилище: ${key} записан за ${STATE.lastWriteMs}ms, правок ${done.live.length}, ${Math.round(body.length / 1024)} КБ`);
      if (!BLOB_ONLY.test(key)) {
        if (done.live.some((x) => !x.later)) historyCopy(key, done.value);
        else new Set(done.live.map((x) => x.later)).forEach((later) => later.set(key, done.value));
      }
      done.live.forEach((x) => x.resolve(done.value));
      return;
    }
    console.log(`[cards] хранилище: ${key} — одновременная запись, повтор ${attempt}`);
    await new Promise((r) => { setTimeout(r, 30 + Math.random() * 120 * attempt); });
  }
  throw new Error('Не удалось сохранить: карточки сейчас меняют другие запросы — повторите');
}

// A long background job saves the cards hundreds of times; a history copy of every save would use up the shared
// Google Sheets quota (see BLOB_ONLY). Inside quiet(fn) the copies are put off: one per key when fn has finished.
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
    MEM.set(key, { entry, pathname: '', readAt: Date.now() });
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
