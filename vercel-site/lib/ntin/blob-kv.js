'use strict';

// Хранилище раздела NTIN в Vercel Blob — вместо общей Google Таблицы, которая под нагрузкой
// (квота чтений на всех разделы, пересчёт Apps Script) не отвечает по 30 с и больше: из-за неё падали
// cron NTIN, поиск и сохранение снимка кабинета. Тот же приём, что у карточек (lib/cards/blob-store.js):
// каждое сохранение — НОВЫЙ неизменяемый blob  ntin/db/<secret>/<key>/<ms с нулями>-<rand>.json,
// последний находится через list() (он согласован сразу, а перезаписанный публичный blob CDN может отдавать
// старым). Старые версии удаляются в фоне (последние KEEP остаются). <secret> выводится из токена Blob,
// поэтому адреса не угадать. Копии в Google Таблицу нет — чтобы не тратить её квоту.

const crypto = require('node:crypto');

const KEEP = 5;
const MEM = globalThis.__GB_NTIN_BLOB_MEM || (globalThis.__GB_NTIN_BLOB_MEM = new Map());
const STATE = globalThis.__GB_NTIN_BLOB_STATE || (globalThis.__GB_NTIN_BLOB_STATE = { lastError: '', lastReadMs: 0, lastWriteMs: 0 });

let SDK = null;
function sdk() {
  return SDK || require('@vercel/blob');
}

function token() {
  return String(process.env.BLOB_READ_WRITE_TOKEN || '').trim();
}

function configured() {
  return Boolean(token()) || Boolean(SDK);
}

function prefix(key) {
  const secret = crypto.createHash('sha256').update(`gb-ntin:${token()}`).digest('hex').slice(0, 24);
  return `ntin/db/${secret}/${key}/`;
}

function waitUntil(promise) {
  try {
    const fns = require('@vercel/functions');
    if (typeof fns.waitUntil === 'function') { fns.waitUntil(promise); return; }
  } catch { /* не на Vercel */ }
  promise.catch(() => {});
}

async function versions(key) {
  const out = [];
  let cursor;
  do {
    const page = await sdk().list({ prefix: prefix(key), limit: 1000, cursor });
    out.push(...page.blobs);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return out.sort((a, b) => (a.pathname < b.pathname ? -1 : 1));
}

async function readBlob(url) {
  if (SDK && typeof SDK.read === 'function') return SDK.read(url);
  const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`Blob ${r.status}`);
  return r.json();
}

// get(key) → { savedAt, value } | null. fresh — без памяти (cron, перед записью).
// Не прочиталось — последнее значение из памяти, если есть, иначе ошибка (не «пусто»).
async function get(key, { fresh = false } = {}) {
  const mem = MEM.get(key);
  if (!fresh && mem && Date.now() - mem.readAt < 3000) return mem.entry;
  const t = Date.now();
  try {
    const all = await versions(key);
    const latest = all[all.length - 1];
    let entry = null;
    if (latest) {
      entry = mem && mem.url === latest.url ? mem.entry : await readBlob(latest.url);
      MEM.set(key, { entry, url: latest.url, readAt: Date.now() });
    }
    STATE.lastReadMs = Date.now() - t;
    return entry;
  } catch (error) {
    STATE.lastError = `read ${key}: ${error.message}`;
    console.warn('NTIN blob', STATE.lastError);
    if (mem && !fresh) return mem.entry;
    throw error;
  }
}

async function getValue(key, fallback, options) {
  const entry = await get(key, options);
  return entry && entry.value != null ? entry.value : fallback;
}

// Время версии строго растёт: две записи в одну миллисекунду иначе сортировались бы по случайному хвосту имени.
function nextStamp() {
  STATE.lastStamp = Math.max(Date.now(), (STATE.lastStamp || 0) + 1);
  return STATE.lastStamp;
}

async function set(key, value) {
  const entry = { savedAt: nextStamp(), value };
  const t = Date.now();
  try {
    const name = `${prefix(key)}${String(entry.savedAt).padStart(15, '0')}-${crypto.randomBytes(4).toString('hex')}.json`;
    const res = await sdk().put(name, JSON.stringify(entry), {
      access: 'public',
      contentType: 'application/json',
      addRandomSuffix: false,
      cacheControlMaxAge: 365 * 86400,
    });
    MEM.set(key, { entry, url: (res && res.url) || '', readAt: Date.now() });
    STATE.lastWriteMs = Date.now() - t;
  } catch (error) {
    STATE.lastError = `write ${key}: ${error.message}`;
    console.warn('NTIN blob', STATE.lastError);
    return { entry, persisted: false, reason: error.message };
  }
  waitUntil(versions(key).then(async (all) => {
    const old = all.slice(0, Math.max(0, all.length - KEEP));
    if (old.length) await sdk().del(old.map((b) => b.url));
  }).catch((e) => console.warn('NTIN blob cleanup', e.message)));
  return { entry, persisted: true };
}

function status() {
  return { storage: 'vercel-blob', lastReadMs: STATE.lastReadMs, lastWriteMs: STATE.lastWriteMs, lastError: STATE.lastError };
}

// Для тестов: подменить SDK (list / put / del / read) и сбросить память.
function __setSdk(fake) {
  SDK = fake;
  MEM.clear();
}

module.exports = { configured, get, getValue, set, status, __setSdk, __test: { prefix } };
