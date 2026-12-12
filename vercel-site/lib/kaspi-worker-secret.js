'use strict';

// Общий секрет сайта и воркера Kaspi. Если KASPI_WORKER_SECRET не задан, он выводится
// из GB_ACCESS_CODE (HMAC-SHA256), который и так есть и на сайте, и на воркере, —
// так владельцу не нужно придумывать и вписывать ещё одну строку.
// Та же формула в kaspi-cabinet-worker/src/config.js.

const crypto = require('node:crypto');

function kaspiWorkerSecret(env = process.env) {
  const explicit = String(env.KASPI_WORKER_SECRET || '').trim();
  if (explicit) return explicit;
  const access = String(env.GB_ACCESS_CODE || '').trim();
  return access ? crypto.createHmac('sha256', access).update('kaspi-cabinet-worker').digest('hex') : '';
}

module.exports = { kaspiWorkerSecret };
