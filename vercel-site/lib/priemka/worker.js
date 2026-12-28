'use strict';

// Запросы к серверу входа в кабинет Kaspi (kaspi-cabinet-worker) для «Приёмки заказов».

const { kaspiWorkerSecret } = require('../kaspi-worker-secret');

const WORKER_TIMEOUT = { dates: 170_000, postpone: 90_000, arrival: 60_000 };
const WORKER_PATH = { dates: '/postpone/dates', postpone: '/postpone', arrival: '/orders/arrival' };

function workerConfig() {
  const url = String(process.env.KASPI_WORKER_URL || '').trim().replace(/\/+$/, '');
  const secret = kaspiWorkerSecret();
  return { url, secret, configured: Boolean(url && secret) };
}

// Сайт ничего не хранит: запрос сразу уходит воркеру, ответ — обратно в раздел.
async function callWorker(op, payload, fetchImpl = globalThis.fetch) {
  const cfg = workerConfig();
  if (!cfg.configured) {
    return { status: 503, data: { ok: false, code: 'WORKER_OFF', error: 'Сервер входа в кабинет Kaspi не подключён к сайту (нет KASPI_WORKER_URL на Vercel)' } };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), WORKER_TIMEOUT[op]);
  try {
    const response = await fetchImpl(`${cfg.url}${WORKER_PATH[op]}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
      cache: 'no-store',
    });
    let data = {};
    try { data = await response.json(); } catch { data = {}; }
    if (response.status === 401) return { status: 502, data: { ok: false, code: 'WORKER_AUTH', error: 'Воркер не принял секрет сайта: проверьте GB_ACCESS_CODE на воркере и на Vercel' } };
    if (!response.ok) return { status: 502, data: { ok: false, code: data.code || 'WORKER_ERROR', error: data.error || `Воркер ответил HTTP ${response.status}` } };
    return { status: 200, data };
  } catch (error) {
    const aborted = error && error.name === 'AbortError';
    return { status: 504, data: { ok: false, code: 'WORKER_TIMEOUT', error: aborted ? 'Воркер не ответил вовремя — попробуйте ещё раз' : `Воркер недоступен: ${(error && error.message) || error}` } };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { callWorker, workerConfig };
