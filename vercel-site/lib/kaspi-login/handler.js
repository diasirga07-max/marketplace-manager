'use strict';

const { kaspiWorkerSecret } = require('../kaspi-worker-secret');

// «Нужен код»: связь сайта с воркером входа в кабинет Kaspi (папка kaspi-cabinet-worker).
// Served by api/data.js with module=kaspi-login (/api/kaspi-login is rewritten there).
// Every op requires GB_ACCESS_CODE (lib/access-guard.js) except op=health.
//   GET  op=health
//   GET  op=status            состояние входа: ok / code_needed / captcha_needed / …
//   POST op=code {code}       код подтверждения от Kaspi, введённый на сайте
//   POST op=relogin           «Повторить вход»
//
// Сайт ничего не хранит: код сразу уходит воркеру (KASPI_WORKER_URL) с заголовком
// Authorization: Bearer KASPI_WORKER_SECRET и нигде не пишется в журнал.
// Логин и пароль Kaspi на сайт не попадают вообще — они есть только у воркера.

const TIMEOUT_MS = 15_000;

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.end(JSON.stringify(data));
}

function body(req) {
  let value = req.body || {};
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = {}; }
  }
  return value && typeof value === 'object' ? value : {};
}

function workerConfig() {
  const url = String(process.env.KASPI_WORKER_URL || '').trim().replace(/\/+$/, '');
  const secret = kaspiWorkerSecret();
  return { url, secret, configured: Boolean(url && secret) };
}

// Только поля, которые нужны баннеру. Ничего лишнего от воркера наружу не отдаём.
function publicState(data) {
  const pick = (k) => (data && data[k] != null ? data[k] : undefined);
  return {
    status: String(pick('status') || 'unknown'),
    message: String(pick('message') || '').slice(0, 400),
    updatedAt: Number(pick('updatedAt')) || 0,
    sessionSavedAt: Number(pick('sessionSavedAt')) || 0,
    expiresAt: Number(pick('expiresAt')) || 0,
    codeAttempt: Number(pick('codeAttempt')) || 0,
    waitingForCode: Boolean(pick('waitingForCode')),
  };
}

async function callWorker(path, { method = 'GET', payload, fetchImpl = globalThis.fetch } = {}) {
  const cfg = workerConfig();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${cfg.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${cfg.secret}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: ctrl.signal,
      cache: 'no-store',
    });
    let data = {};
    try { data = await response.json(); } catch { data = {}; }
    return { status: response.status, data };
  } finally {
    clearTimeout(timer);
  }
}

function createHandler({ fetchImpl } = {}) {
  return async function handler(req, res) {
    const q = req.query || {};
    const op = String(q.op || 'health');
    const cfg = workerConfig();
    try {
      if ((op === 'code' || op === 'relogin') && req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return send(res, 405, { ok: false, error: 'Нужен POST' });
      }
      if (op === 'health') return send(res, 200, { ok: true, configured: cfg.configured });
      if (!cfg.configured) {
        return send(res, 200, { ok: true, configured: false, status: 'not_configured', message: 'Воркер входа в Kaspi не подключён: нет KASPI_WORKER_URL (или GB_ACCESS_CODE)' });
      }
      switch (op) {
        case 'status': {
          const r = await callWorker('/status', { fetchImpl });
          if (r.status !== 200) return send(res, 502, { ok: false, configured: true, status: 'offline', error: r.data.error || `Воркер ответил HTTP ${r.status}` });
          return send(res, 200, { ok: true, configured: true, ...publicState(r.data) });
        }
        case 'code': {
          const code = String(body(req).code == null ? '' : body(req).code).replace(/\s+/g, '');
          if (!/^[0-9A-Za-z]{3,12}$/.test(code)) return send(res, 400, { ok: false, error: 'Код должен быть из 3–12 цифр или букв' });
          const r = await callWorker('/code', { method: 'POST', payload: { code }, fetchImpl });
          const ok = r.status === 200 && r.data.ok !== false;
          return send(res, ok ? 200 : (r.status === 429 ? 429 : 409), { ok, configured: true, error: ok ? undefined : (r.data.error || `Воркер ответил HTTP ${r.status}`), ...publicState(r.data) });
        }
        case 'relogin': {
          const r = await callWorker('/relogin', { method: 'POST', payload: {}, fetchImpl });
          const ok = r.status === 202 || r.status === 200;
          return send(res, ok ? 200 : 502, { ok, configured: true, error: ok ? undefined : (r.data.error || `Воркер ответил HTTP ${r.status}`), ...publicState(r.data) });
        }
        default:
          return send(res, 400, { ok: false, error: `Неизвестная операция ${op}` });
      }
    } catch (error) {
      // Без тела запроса: в нём мог быть код.
      console.warn('kaspi-login', op, error && error.name === 'AbortError' ? 'timeout' : (error && error.message));
      const offline = error && (error.name === 'AbortError' || /fetch failed|ECONN|ENOTFOUND/i.test(String(error.message)));
      return send(res, 502, { ok: false, configured: true, status: 'offline', error: offline ? 'Воркер входа в Kaspi не отвечает' : 'Ошибка связи с воркером' });
    }
  };
}

const handler = createHandler();

function isPublic(req) {
  return String((req.query && req.query.op) || 'health') === 'health';
}

module.exports = { handler, isPublic, createHandler, publicState };
