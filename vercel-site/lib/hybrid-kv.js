'use strict';

// Хранилище раздела: Vercel Blob (lib/blob-kv.js), если задан BLOB_READ_WRITE_TOKEN, иначе — как раньше,
// скрытый лист общей Google Таблицы (lib/sheet-kv.js: память → Runtime Cache → лист).
// Лист упирается в общую квоту чтений и в занятые минуты не отвечает по 30–60 с — из-за этого падали
// cron NTIN, «Демпинга» и опрос заказов Flip. С Blob лист не читается и не пишется; первое чтение ключа
// переносит его из листа (сначала из памяти / Runtime Cache, затем лист не дольше MIGRATE_SHEET_MS).
// Блокировки (hasLock / setLock / releaseLock) остаются в Runtime Cache через sheetKv.
//
// createHybridKv({ sheetKv, ns, salt, label, memMs, globalKey })

const { createBlobKv } = require('./blob-kv');

const MIGRATE_SHEET_MS = 25_000;

function createHybridKv({ sheetKv, ns, salt, label, memMs, globalKey }) {
  // Ни в памяти, ни на листе не получилось — ошибка: «пусто» поверх данных не пишется, следующий вызов повторит.
  async function migrateFromSheet(key) {
    const local = await sheetKv.get(key, { local: true }).catch(() => null);
    if (local) return local;
    let timer;
    return Promise.race([
      sheetKv.get(key, { fresh: true }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Google Таблица не ответила за ${MIGRATE_SHEET_MS / 1000} с`)), MIGRATE_SHEET_MS); }),
    ]).finally(() => clearTimeout(timer));
  }

  const make = () => createBlobKv({ ns, salt, label, memMs, migrate: migrateFromSheet });
  const blobKv = globalKey ? (globalThis[globalKey] || (globalThis[globalKey] = make())) : make();
  const onBlob = () => blobKv.configured();

  return {
    durable: () => onBlob() || sheetKv.durable(),
    get: (key, options) => (onBlob() ? blobKv.get(key, options) : sheetKv.get(key, options)),
    getValue: (key, fallback, options) => (onBlob() ? blobKv.getValue(key, fallback, options) : sheetKv.getValue(key, fallback, options)),
    set: (key, value, options) => (onBlob() ? blobKv.set(key, value) : sheetKv.set(key, value, options)),
    status: () => (onBlob() ? { ...blobKv.status(), sheetLastError: sheetKv.status().lastError } : sheetKv.status()),
    hasLock: (name) => sheetKv.hasLock(name),
    setLock: (name, ttlMs) => sheetKv.setLock(name, ttlMs),
    releaseLock: (name) => sheetKv.releaseLock(name),
    blob: blobKv,
    sheet: sheetKv,
  };
}

module.exports = { createHybridKv, MIGRATE_SHEET_MS };
