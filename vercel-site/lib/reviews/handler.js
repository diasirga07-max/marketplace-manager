'use strict';

// «Отзывы» API. Served by api/data.js with module=reviews (/api/reviews is rewritten there).
// Every op requires GB_ACCESS_CODE (lib/access-guard.js) except op=cron (CRON_SECRET).
//   GET  op=health
//   GET  op=ping                     access-code check for the Chrome extension (no data)
//   GET  op=list                     table, settings, robot status
//   GET  op=preview[&code]           messages that would be sent — nothing is sent
//   GET  op=probe                    1–2 real orders: which field is the Kaspi product code
//   POST op=settings {autoSend, template, greetingKz, greetingRu, resetTemplate}
//   POST op=scan                     «Обновить из Kaspi» now
//   POST op=test {code}              «Отправить тест»: the extension sends this one order
//   GET  op=cron                     Vercel Cron every 20 min (CRON_SECRET) → scan
// Chrome extension (same access code, taken from the site by grants-bridge.js):
//   GET  op=queue&dryRun=1|0
//   POST op=claim {code, testId}     re-check Kaspi, mark «sending»
//   POST op=report {code, status, error, beforeSend, testId, detail}
//   POST op=heartbeat {...}

const crypto = require('node:crypto');
const kaspi = require('./kaspi');
const store = require('./store');
const { createService } = require('./service');

const service = createService({ store, kaspi });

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

function cronAuthorized(req) {
  const secret = String(process.env.CRON_SECRET || '').trim();
  if (!secret) return false;
  const headers = req.headers || {};
  const given = String(headers.authorization || headers.Authorization || '');
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(`Bearer ${secret}`).digest();
  return crypto.timingSafeEqual(a, b);
}

const POST_OPS = new Set(['settings', 'scan', 'test', 'claim', 'report', 'heartbeat']);

function statusFor(error) {
  if (error && error.code === 'not_configured') return 503;
  if (error && error.code === 'bad_request') return 400;
  if (error && error.status) return 502;
  return 500;
}

async function handler(req, res) {
  const q = req.query || {};
  const op = String(q.op || 'health');
  try {
    if (POST_OPS.has(op) && req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { ok: false, error: 'Нужен POST' });
    }
    if (op === 'health') {
      return send(res, 200, { ok: true, kaspi: kaspi.configured() ? 'KASPI_API_TOKEN задан' : 'нет KASPI_API_TOKEN', cron: process.env.CRON_SECRET ? 'CRON_SECRET задан' : 'нет CRON_SECRET', ...store.status() });
    }
    if (op === 'cron') {
      if (!cronAuthorized(req)) return send(res, 401, { ok: false, error: 'Unauthorized' });
      return send(res, 200, await service.scan());
    }
    const b = body(req);
    switch (op) {
      // Cheap protected op: the Chrome extension checks its access code with it (guard ran already).
      case 'ping': return send(res, 200, { ok: true, pong: true });
      case 'list': return send(res, 200, { ok: true, ...(await service.list()) });
      case 'preview': return send(res, 200, { ok: true, ...(await service.preview({ code: q.code })) });
      case 'probe': return send(res, 200, await kaspi.probe({ limit: Number(q.limit) || 2 }));
      case 'settings': return send(res, 200, { ok: true, ...(await service.saveSettings(b)) });
      case 'scan': return send(res, 200, await service.scan());
      case 'test': return send(res, 200, { ok: true, ...(await service.requestTest(b)) });
      case 'queue': return send(res, 200, { ok: true, ...(await service.queue({ dryRun: q.dryRun !== '0' })) });
      case 'claim': return send(res, 200, await service.claim(b));
      case 'report': return send(res, 200, await service.report(b));
      case 'heartbeat': return send(res, 200, { ok: true, ...(await service.heartbeat(b)) });
      default: return send(res, 400, { ok: false, error: `Неизвестная операция ${op}` });
    }
  } catch (error) {
    console.error('reviews', op, error);
    return send(res, statusFor(error), { ok: false, error: error.message || String(error) });
  }
}

// Only health and the cron (which checks CRON_SECRET itself) skip the access code.
function isPublic(req) {
  const op = String((req.query && req.query.op) || 'health');
  return op === 'health' || op === 'cron';
}

module.exports = { handler, isPublic, service };
