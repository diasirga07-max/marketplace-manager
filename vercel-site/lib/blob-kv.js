'use strict';

// Хранилище «ключ → JSON» в Vercel Blob — вместо общей Google Таблицы, которая под нагрузкой
// (общая квота чтений на все разделы) не отвечает по 30–60 с: из-за неё падали cron NTIN и «Демпинга».
// Каждое сохранение — НОВЫЙ неизменяемый blob  <ns>/db/<secret>/<key>/<ms с нулями>-<rand>.json,
// последний находится через list() (он согласован сразу, а перезаписанный публичный blob CDN может отдавать
// старым). Старые версии удаляются в фоне (последние KEEP остаются). <secret> выводится из токена Blob,
// поэтому адреса не угадать.
//
// createBlobKv({ ns, salt, label, memMs, migrate })
//   migrate(key) → { savedAt, value } | null: первое чтение ключа, которого в Blob ещё нет, — перенос
//   (например, из Google Таблицы). null тоже запоминается (пустая версия), чтобы не спрашивать таблицу снова.
//   memMs: сколько миллисекунд отвечать из памяти без list() (по умолчанию 3 с; можно по ключу).

const crypto = require('node:crypto');

const KEEP = 5;

function createBlobKv({ ns, salt, label = ns, memMs = 3000, migrate = null } = {}) {
  const MEM = new Map();
  const STATE = { lastError: '', lastReadMs: 0, lastWriteMs: 0, lastStamp: 0 };
  let SDK = null;

  const sdk = () => SDK || require('@vercel/blob');
  const token = () => String(process.env.BLOB_READ_WRITE_TOKEN || '').trim();
  const configured = () => Boolean(token()) || Boolean(SDK);
  const memFor = (key) => (typeof memMs === 'function' ? memMs(key) : memMs);

  function prefix(key) {
    const secret = crypto.createHash('sha256').update(`${salt}:${token()}`).digest('hex').slice(0, 24);
    return `${ns}/db/${secret}/${key}/`;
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
  // Не прочиталось — последнее значение из памяти (если не fresh), иначе ошибка (не «пусто»).
  async function get(key, { fresh = false } = {}) {
    const mem = MEM.get(key);
    if (!fresh && mem && Date.now() - mem.readAt < memFor(key)) return mem.entry;
    const t = Date.now();
    try {
      const all = await versions(key);
      const latest = all[all.length - 1];
      let entry = null;
      if (latest) {
        entry = mem && mem.url === latest.url ? mem.entry : await readBlob(latest.url);
        MEM.set(key, { entry, url: latest.url, readAt: Date.now() });
      } else if (migrate) {
        const old = await migrate(key); // ошибка переноса — исключение: не записываем «пусто» поверх данных
        const res = await set(key, old ? old.value : null);
        if (!res.persisted) throw new Error(`перенос ${key}: ${res.reason}`);
        if (old) console.log(`[${label}] хранилище: ${key} перенесён из Google Таблицы в Blob`);
        entry = res.entry;
      }
      STATE.lastReadMs = Date.now() - t;
      return entry;
    } catch (error) {
      STATE.lastError = `read ${key}: ${error.message}`;
      console.warn(`${label} blob`, STATE.lastError);
      if (mem && !fresh) return mem.entry;
      throw error;
    }
  }

  async function getValue(key, fallback, options) {
    const entry = await get(key, options);
    return entry && entry.value != null ? entry.value : fallback;
  }

  // Время версии строго растёт: две записи в одну миллисекунду иначе сортировались бы по случайному хвосту.
  function nextStamp() {
    STATE.lastStamp = Math.max(Date.now(), STATE.lastStamp + 1);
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
      console.warn(`${label} blob`, STATE.lastError);
      return { entry, persisted: false, reason: error.message };
    }
    waitUntil(versions(key).then(async (all) => {
      const old = all.slice(0, Math.max(0, all.length - KEEP));
      if (old.length) await sdk().del(old.map((b) => b.url));
    }).catch((e) => console.warn(`${label} blob cleanup`, e.message)));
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

  return { configured, get, getValue, set, status, __setSdk, __test: { prefix } };
}

function waitUntil(promise) {
  try {
    const fns = require('@vercel/functions');
    if (typeof fns.waitUntil === 'function') { fns.waitUntil(promise); return; }
  } catch { /* не на Vercel */ }
  promise.catch(() => {});
}

module.exports = { createBlobKv };
