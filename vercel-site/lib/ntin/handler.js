'use strict';

// «🏷 NTIN / Штрихкоды» API. Served by api/data.js with module=ntin (/api/ntin и /api/ntin/ping переписываются сюда).
// Все операции — по коду доступа GRANTS BOOK (lib/access-guard.js), кроме op=cron (Vercel Cron, CRON_SECRET).
//   GET  op=health
//   GET  op=state                       товары, записи, счётчики, настройки (gzip)
//   GET  op=log                         последние 200 действий
//   GET  op=csv                         SKU; название; ISBN; NTIN; статус
//   GET  op=ping                        доступность НКТ (ключ и публичный поиск) и Kaspi с серверов Vercel
//   POST op=run      {skus?, limit?, all?}   «Запустить автоматически»: пачка поиск → Kaspi → заявки НКТ
//   POST op=stop                        выключить автоматический режим (cron перестанет брать новые товары)
//   POST op=settings {autoName?, autoAll?}
//   POST op=choose-best {skus?}          «Нужен выбор» → кандидат с наибольшей схожестью → штрихкод в Kaspi
//   POST op=cabinet                     обновить список товаров из кабинета Kaspi (воркер /products-barcodes)
//   POST op=search|choose|manual|create|fix|kaspi|nkt-status|duplicate|reset  {sku, …}  действия по строке
//   GET  op=cron                        Vercel Cron, каждые 30 минут

const crypto = require('node:crypto');
const zlib = require('node:zlib');
const service = require('./service');
const store = require('./store');
const nkt = require('./nkt');
const kaspi = require('./kaspi-nct');

function send(res, status, data, req) {
  const json = Buffer.from(JSON.stringify(data));
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const accept = req ? String((req.headers || {})['accept-encoding'] || '') : '';
  if (json.length > 20_000 && /\bgzip\b/i.test(accept)) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    return res.end(zlib.gzipSync(json, { level: 6 }));
  }
  return res.end(json);
}

function body(req) {
  let value = req.body || {};
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = {}; }
  }
  return value && typeof value === 'object' ? value : {};
}

function sameSecret(given, expected) {
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function cronAuthorized(req) {
  const secret = String(process.env.CRON_SECRET || '').trim();
  if (!secret) return false;
  const headers = req.headers || {};
  return sameSecret(String(headers.authorization || headers.Authorization || ''), `Bearer ${secret}`);
}

function statusFor(error) {
  const status = Number(error && error.status);
  return [400, 404, 409, 503].includes(status) ? status : 500;
}

// Сообщения ошибок не должны содержать ключи: на всякий случай вычищаем оба.
function safeMessage(error) {
  return kaspi.redact(nkt.__test.redact((error && error.message) || 'Ошибка сервера')).slice(0, 600);
}

const ROW_OPS = new Set(['search', 'choose', 'manual', 'create', 'fix', 'kaspi', 'nkt-status', 'duplicate', 'reset']);

async function handler(req, res) {
  const q = req.query || {};
  const op = String(q.op || 'health');
  try {
    if (op === 'cron') {
      if (!cronAuthorized(req)) return send(res, 401, { ok: false, error: 'Unauthorized' });
      return send(res, 200, await service.cron());
    }
    if (op === 'cards-cron') {
      if (!cronAuthorized(req)) return send(res, 401, { ok: false, error: 'Unauthorized' });
      return send(res, 200, await service.cardsCron({ checkCards: () => (async () => require('../cards/handler').checkPending())().catch((e) => console.warn('[NTIN] статусы карточек', e.message)) }));
    }
    if (op === 'health') {
      return send(res, 200, {
        ok: true,
        module: 'ntin',
        dryRun: service.dryRun(),
        nkt: nkt.configured() ? 'NKT_API_KEY задан' : 'нет NKT_API_KEY',
        kaspi: kaspi.configured() ? 'токен Kaspi задан' : 'нет KASPI_API_TOKEN',
        cron: process.env.CRON_SECRET ? 'CRON_SECRET задан' : 'нет CRON_SECRET',
        nktViaWorker: Boolean(nkt.viaWorker()),
        storage: store.status(),
      });
    }
    if (op === 'state') return send(res, 200, await service.state(), req);
    if (op === 'log') return send(res, 200, await service.log(), req);
    if (op === 'ping') return send(res, 200, await service.ping());
    if (op === 'csv') {
      const text = await service.csv();
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="ntin-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      return res.end(text);
    }
    if (op === 'run' || op === 'stop' || op === 'settings' || op === 'cabinet' || op === 'kaspi-all' || op === 'ai-choice' || op === 'choose-best' || ROW_OPS.has(op)) {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Используйте POST' });
      const b = body(req);
      if (op === 'run') return send(res, 200, await service.run({ skus: b.skus, limit: b.limit, all: b.all === true }), req);
      if (op === 'stop') return send(res, 200, await service.saveSettings({ autoAll: false }));
      if (op === 'settings') return send(res, 200, await service.saveSettings(b));
      if (op === 'cabinet') return send(res, 200, await service.refreshCabinet());
      if (op === 'kaspi-all') return send(res, 200, await service.sendAllKaspi({ skus: b.skus }));
      if (op === 'ai-choice') return send(res, 200, await service.aiChoice());
      if (op === 'choose-best') return send(res, 200, await service.chooseBest({ skus: b.skus }), req);
      return send(res, 200, await service.action(op, b));
    }
    return send(res, 404, { ok: false, error: 'Неизвестная операция' });
  } catch (error) {
    const message = safeMessage(error);
    console.error('NTIN API failed', { op, error: message });
    return send(res, statusFor(error), { ok: false, error: message });
  }
}

function isPublic(req) {
  return Boolean(req.query && (req.query.op === 'cron' || req.query.op === 'cards-cron')); // cron checks CRON_SECRET itself
}

module.exports = { handler, isPublic, __test: { cronAuthorized, safeMessage } };
