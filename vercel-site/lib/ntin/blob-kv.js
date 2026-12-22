'use strict';

// Хранилище раздела NTIN в Vercel Blob (общая реализация — lib/blob-kv.js). Копии в Google Таблицу нет —
// чтобы не тратить её квоту. Адреса: ntin/db/<secret>/<key>/… — те же, что раньше.

const { createBlobKv } = require('../blob-kv');

const KV = globalThis.__GB_NTIN_BLOB_KV || (globalThis.__GB_NTIN_BLOB_KV = createBlobKv({ ns: 'ntin', salt: 'gb-ntin', label: 'NTIN' }));

module.exports = KV;
