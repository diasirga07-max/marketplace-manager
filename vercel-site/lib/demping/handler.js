'use strict';

// «Демпинг» API. Served by api/data.js with module=demping (/api/demping is rewritten here).
// Every op requires the GB_ACCESS_CODE (lib/access-guard.js), except:
//   op=cron — Vercel Cron, CRON_SECRET (как у Flip);
//   op=feed — XML-прокси grants-book-kaspi, Authorization: Bearer <DEMPING_FEED_SECRET>.
//   GET  op=health
//   GET  op=state[&force=1]                 товары в демпинге, счётчики, настройки бота, top (★ ТОП)
//   GET  op=catalog[&force=1]               компактный каталог «Прайс KASPI» для окна «Добавить товары» и вкладки «Все товары» (gzip;
//                                           общий кэш: память → Runtime Cache → Sheets, см. catalog.js)
//   GET  op=search&q=…                      поиск по каталогу (совместимость; окно фильтрует в браузере)
//   POST op=add      {skus:[…]}             до 500 за запрос; уже добавленные пропускаются без изменений
//   POST op=star     {sku, on} | {skus:[…], on}  ★ ТОП (только метка в GB_Demping, демпинг не меняет)
//   POST op=update   {items:[{sku, min?, max?, step?, lower?, raise?, enabled?, minFromRecommended?}]}
//   POST op=remove   {skus:[…]}
//   POST op=settings {botEnabled?, mode?: 'test'|'live', cityId?, merchantId?, minProfit?}
//   POST op=check    {skus:[…]}             «Проверить сейчас» (до 60 товаров за запрос)
//   GET  op=history[&sku=…]                 история изменений цены
//   GET  op=probe&sku=…|code=…[&transport=auto|all|relay|fetch|impit|proxy|wb-proxy#N]
//                                           диагностика витрины Kaspi: HTTP-статус, структура ответа и транспорт
//   GET  op=cron                            Vercel Cron, каждые 15 минут (в :07, :22, :37, :52 — не в одну минуту с Flip и карточками)
//   GET  op=feed                            {"ok":true,"mode":"live|test|off","updatedAt":"…","prices":{sku:price}}

const crypto = require('node:crypto');
const offers = require('./offers');
const service = require('./service');
const store = require('./store');
const catalog = require('./catalog');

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

function sameSecret(given, expected) {
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function authHeader(req) {
  const headers = req.headers || {};
  return String(headers.authorization || headers.Authorization || '');
}

// Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`.
function cronAuthorized(req) {
  const secret = String(process.env.CRON_SECRET || '').trim();
  if (!secret) return false;
  return sameSecret(authHeader(req), `Bearer ${secret}`);
}

// op=feed: 503 without DEMPING_FEED_SECRET, 401 for a wrong key. The secret is never logged or returned.
function feedAccess(req) {
  const secret = String(process.env.DEMPING_FEED_SECRET || '').trim();
  if (!secret) return { status: 503, error: 'DEMPING_FEED_SECRET не настроен' };
  const match = /^Bearer\s+(.+)$/i.exec(authHeader(req).trim());
  const given = match ? match[1].trim() : '';
  // Both comparisons run so timing does not depend on whether the header was present.
  const ok = sameSecret(given, secret);
  return ok && given ? { status: 200 } : { status: 401, error: 'Unauthorized' };
}

// op=catalog: the prepared body (JSON and its gzip) of the current cache version.
async function sendCatalog(req, res, force) {
  const started = Date.now();
  const got = await catalog.get({ force });
  const body = catalog.body(got.entry);
  const ms = Date.now() - started;
  const accept = String((req.headers || {})['accept-encoding'] || (req.headers || {})['Accept-Encoding'] || '');
  const gzip = /\bgzip\b/i.test(accept);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('X-Demping-Catalog', `${got.source}${got.stale ? '; stale' : ''}`);
  res.setHeader('X-Demping-Catalog-Age', String(Math.round(got.ageMs / 1000)));
  res.setHeader('Server-Timing', `catalog;dur=${ms};desc="${got.source}"`);
  if (gzip) res.setHeader('Content-Encoding', 'gzip');
  console.log(`[DEMPING] catalog source=${got.source}${got.stale ? ' stale' : ''} ms=${ms} rows=${got.entry.rows.length} bytes=${(gzip ? body.gzip : body.json).length}${gzip ? ' gzip' : ''}`);
  res.end(gzip ? body.gzip : body.json);
}

function statusFor(error) {
  const status = Number(error && error.status);
  if ([400, 404, 409, 503].includes(status)) return status;
  return 500;
}

async function handler(req, res) {
  const q = req.query || {};
  const op = String(q.op || 'health');
  try {
    if (op === 'feed') {
      const access = feedAccess(req);
      if (access.status !== 200) return send(res, access.status, { ok: false, error: access.error });
      const feed = await service.feed();
      if (!feed) return send(res, 503, { ok: false, error: 'Фид временно недоступен' });
      return send(res, 200, { ok: true, mode: feed.mode, updatedAt: feed.updatedAt, prices: feed.mode === 'live' ? feed.prices || {} : {} });
    }
    if (op === 'cron') {
      if (!cronAuthorized(req)) return send(res, 401, { ok: false, error: 'Unauthorized' });
      return send(res, 200, await service.cron());
    }
    if (op === 'health') {
      return send(res, 200, {
        ok: true,
        module: 'demping',
        cron: process.env.CRON_SECRET ? 'CRON_SECRET задан' : 'нет CRON_SECRET',
        feed: process.env.DEMPING_FEED_SECRET ? 'DEMPING_FEED_SECRET задан' : 'нет DEMPING_FEED_SECRET',
        proxy: process.env.KASPI_OFFERS_PROXY_URL ? 'KASPI_OFFERS_PROXY_URL задан' : 'без прокси',
        relay: offers.relayStatus(),
        transport: offers.autoTransport(),
        storage: store.storageStatus(),
        catalog: catalog.status(),
      });
    }
    if (op === 'state') return send(res, 200, await service.state({ force: q.force === '1' }));
    if (op === 'catalog') return sendCatalog(req, res, q.force === '1');
    if (op === 'search') return send(res, 200, await service.search(q.q || ''));
    if (op === 'history') return send(res, 200, await service.history({ sku: q.sku, limit: q.limit }));
    if (op === 'probe') return send(res, 200, await service.probe({ sku: q.sku, code: q.code, transport: q.transport }));
    const write = { add: 1, update: 1, remove: 1, settings: 1, check: 1, star: 1 };
    if (write[op]) {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Используйте POST' });
      const b = body(req);
      if (op === 'add') return send(res, 200, await service.addProducts(b.skus));
      if (op === 'star') return send(res, 200, await service.star(b));
      if (op === 'update') {
        const result = await service.updateProducts(b.items);
        return send(res, 200, result);
      }
      if (op === 'remove') return send(res, 200, await service.removeProducts(b.skus));
      if (op === 'settings') return send(res, 200, await service.saveSettings(b));
      if (op === 'check') return send(res, 200, await service.checkNow(b.skus));
    }
    return send(res, 404, { ok: false, error: 'Неизвестная операция' });
  } catch (error) {
    console.error('Demping API failed', { op, error: error && error.message });
    return send(res, statusFor(error), { ok: false, error: (error && error.message) || 'Ошибка сервера', fields: error && error.fields });
  }
}

function isPublic(req) {
  const op = req.query && req.query.op;
  return op === 'cron' || op === 'feed'; // both check their own secrets; everything else needs the access code
}

module.exports = { handler, isPublic, __test: { cronAuthorized, feedAccess } };
