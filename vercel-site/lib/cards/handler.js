'use strict';

// «Копирование карточек с МП» API — its own Vercel function api/cards.js (maxDuration 60 s).
// Long work is split into separate requests (parse → auto-category → auto-attributes), each step ≤ 20 s.
// Every op requires GB_ACCESS_CODE (lib/access-guard.js) except:
//   op=health, op=img (public JPG of a WB photo — Kaspi downloads it), op=cron (CRON_SECRET).
//   GET  op=list&status=&page=&q=      table
//   GET  op=get&id=                    one card
//   GET  op=next-sku&book=1         WB00001 / WBBOOK00001 (shared counter)
//   GET  op=categories                 Kaspi categories (24h cache)
//   GET  op=attributes&category=       Kaspi attributes + dictionary values (24h cache)
//   POST op=parse {url}                WB → new draft (WB data only)
//   POST op=auto-category {id}         Kaspi categories + AI pick → saved on the card
//   POST op=auto-attributes {id}       Kaspi attributes + AI fill → saved on the card
//   POST op=manual {...}               new draft from data typed by hand (when WB blocks the server)
//   POST op=save {id, patch}           «Сохранить черновик»
//   POST op=autofill {id, categoryCode}
//   POST op=ai-title / op=ai-description
//   POST op=upload {id, data(base64)}  own photo → JPG → Vercel Blob
//   POST op=validate {id}
//   POST op=publish {id}               → Kaspi import
//   POST op=check {id}                 «Проверить статус»
//   POST op=duplicate {id} / op=delete {id}
//   GET  op=price-preview&id=&wholesale=
//   POST op=price-add {id, wholesale}  row in «Прайс KASPI» (only after explicit confirmation in the UI)
//   POST op=xml-check {id}
//   GET  op=flip-probe-catalog        read-only Flip catalog endpoint discovery
//   GET  op=cron                       Vercel Cron every 15 min → status of every «На проверке Kaspi» card
//   GET  op=flip-data / POST op=flip-create-drafts|flip-save-draft|flip-save-settings|flip-delete-draft
//   GET  op=flip-probe-catalog        read-only Flip catalog endpoint discovery

const crypto = require('node:crypto');
const store = require('./blob-store');
const wb = require('./wb');
const kaspi = require('./kaspi');
const ai = require('./ai');
const images = require('./images');
const price = require('./price');
const design = require('./design');
const { createService } = require('./service');
const { timed } = require('./steps');
const flipProbe = require('../flip/probe');

const service = createService({ store, wb, kaspi, ai, images, price, design });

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

function origin(req) {
  const h = req.headers || {};
  const host = h['x-forwarded-host'] || h.host || process.env.VERCEL_PROJECT_PRODUCTION_URL || 'grants-book-kaspi-assistant.vercel.app';
  const proto = h['x-forwarded-proto'] || (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(String(host)) ? 'http' : 'https');
  return `${proto}://${host}`;
}

const POST_OPS = new Set(['upload-url', 'design', 'design-text', 'parse', 'auto-category', 'auto-attributes', 'save-settings', 'settings-image', 'change-category', 'manual', 'save', 'autofill', 'ai-title', 'ai-description', 'ai-description-save', 'fix-skus', 'upload', 'validate', 'publish', 'check', 'duplicate', 'delete', 'price-add', 'xml-check', 'flip-create-drafts', 'flip-save-draft', 'flip-save-settings', 'flip-delete-draft']);

function statusFor(error) {
  if (error && error.code === 'ai_quota') return 429;
  if (error && error.httpStatus && !error.status) return error.httpStatus;
  if (error && (error.code === 'not_configured' || error.code === 'ai_unavailable')) return 503;
  if (error && error.code === 'step_timeout') return 504;
  if (error && error.code === 'bad_request') return 400;
  if (error && (error.code === 'wb_blocked' || error.code === 'wb_not_found')) return 502;
  if (error && error.status) return 502;
  return 500;
}

async function img(req, res) {
  const src = String((req.query && req.query.u) || '');
  try {
    const jpg = await images.toJpeg(await wb.image(src));
    res.statusCode = 200;
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
    return res.end(jpg);
  } catch (error) {
    return send(res, error.code === 'bad_request' ? 400 : 502, { ok: false, error: error.message });
  }
}

async function handler(req, res) {
  const q = req.query || {};
  const op = String(q.op || 'health');
  const started = Date.now();
  if (op !== 'health' && op !== 'img') res.on && res.on('finish', () => console.log(`[cards] op=${op} ${res.statusCode} ${Date.now() - started}ms`));
  try {
    if (POST_OPS.has(op) && req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { ok: false, error: 'Нужен POST' });
    }
    if (op === 'health' && q.selftest === '1') {
      // Draws the Kazakh/Russian captions locally (fonts + satori + resvg + sharp) — no AI calls, no secrets.
      const t = Date.now();
      const sharp = require('sharp');
      const bg = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#ffffff' } }).jpeg().toBuffer();
      const out = await design.compose(bg, { kz_title: 'ӘҒҚҢӨҰҮҺІ әғқңөұүһі', kz_points: ['Қатты беттер'], ru_title: 'Проверка шрифтов', ru_points: ['Плотные страницы'] }, { theme: 'light', text_color: '#111111', accent_color: '#2e7d32', font: 'sans' });
      if (q.image === '1') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'no-store');
        return res.end(out);
      }
      return send(res, 200, { ok: true, render: 'ok', bytes: out.length, ms: Date.now() - t });
    }
    if (op === 'health') {
      return send(res, 200, {
        ok: true,
        kaspi: kaspi.configured() ? 'KASPI_API_TOKEN задан' : 'нет KASPI_API_TOKEN',
        blob: images.blobConfigured() ? 'Vercel Blob подключён' : 'нет BLOB_READ_WRITE_TOKEN — фото отдаются через op=img',
        ai: ai.aiStatus(),
        imageAi: design.cfConfigured() ? 'Cloudflare Workers AI подключён' : 'нет CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN',
        cron: process.env.CRON_SECRET ? 'CRON_SECRET задан' : 'нет CRON_SECRET',
        ...store.status(),
        probe: await store.probe().catch((e) => ({ ok: false, reason: e.message })),
      });
    }
    if (op === 'img') return img(req, res);
    if (op === 'cron') {
      if (!cronAuthorized(req)) return send(res, 401, { ok: false, error: 'Unauthorized' });
      return send(res, 200, { ok: true, ...(await service.cron()) });
    }
    const b = body(req);
    switch (op) {
      case 'list': return send(res, 200, { ok: true, ...(await service.list({ status: q.status, page: q.page, q: q.q })) });
      case 'get': return send(res, 200, { ok: true, ...(await service.view(String(q.id || ''), origin(req))) });
      case 'settings': return send(res, 200, { ok: true, ...(await service.settings({ origin: origin(req) })) });
      case 'save-settings': return send(res, 200, { ok: true, ...(await service.saveSettings({ ...b, origin: origin(req) })) });
      case 'settings-image': return send(res, 200, { ok: true, ...(await service.settingsImage({ ...b, origin: origin(req) })) });
      case 'change-category': return send(res, 200, { ok: true, ...(await service.changeCategory(req, b)) });
      case 'next-sku': return send(res, 200, { ok: true, sku: await service.nextSku({ book: q.book === '1' }) });
      case 'categories': return send(res, 200, { ok: true, categories: await timed('Kaspi категории', (signal) => kaspi.categories({ signal })) });
      case 'attributes': {
        const info = await service.attributesRu(req, String(q.category || ''));
        return send(res, 200, { ok: true, attributes: info.attributes, partial: info.partial });
      }
      case 'auto-category': return send(res, 200, { ok: true, ...(await service.autoCategory(req, b)) });
      case 'auto-attributes': return send(res, 200, { ok: true, ...(await service.autoAttributes(req, b)) });
      case 'parse': return send(res, 200, { ok: true, ...(await service.createFromWb(req, b)) });
      case 'manual': return send(res, 200, { ok: true, ...(await service.createManual(req, b)) });
      case 'save': return send(res, 200, { ok: true, ...(await service.save(b)) });
      case 'autofill': return send(res, 200, { ok: true, ...(await service.autofill(req, b)) });
      case 'ai-title': return send(res, 200, { ok: true, ...(await service.aiTitle(req, b)) });
      case 'ai-description': return send(res, 200, { ok: true, ...(await service.aiDescription(req, b)) });
      case 'ai-description-save': return send(res, 200, { ok: true, ...(await service.aiDescriptionSave(req, b)) });
      case 'fix-skus': return send(res, 200, { ok: true, ...(await service.repairSkus()) });
      case 'ids': return send(res, 200, { ok: true, ...(await service.ids({ status: q.status, q: q.q })) });
      case 'upload': return send(res, 200, { ok: true, ...(await service.upload(b)) });
      case 'upload-url': return send(res, 200, { ok: true, ...(await service.uploadUrl(b)) });
      case 'design': return send(res, 200, { ok: true, ...(await service.designPhoto(req, b)) });
      case 'design-text': return send(res, 200, { ok: true, ...(await service.designText(b)) });
      case 'validate': return send(res, 200, { ok: true, ...(await service.validate(req, { ...b, origin: origin(req) })) });
      case 'publish': return send(res, 200, await service.publish(req, { ...b, origin: origin(req) }));
      case 'check': return send(res, 200, { ok: true, ...(await service.check(b)) });
      case 'duplicate': return send(res, 200, { ok: true, ...(await service.duplicate(b)) });
      case 'delete': return send(res, 200, { ok: true, ...(await service.remove(b)) });
      case 'price-preview': return send(res, 200, { ok: true, ...(await service.pricePreview({ id: String(q.id || ''), wholesale: q.wholesale })) });
      case 'price-add': return send(res, 200, { ok: true, ...(await service.priceAdd(b)) });
      case 'xml-check': return send(res, 200, { ok: true, ...(await service.xmlCheck(b)) });
      case 'flip-data': return send(res, 200, { ok: true, ...(await service.flipData()) });
      case 'flip-create-drafts': return send(res, 200, { ok: true, ...(await service.flipCreateDrafts(b)) });
      case 'flip-save-draft': return send(res, 200, { ok: true, ...(await service.flipSaveDraft(b)) });
      case 'flip-save-settings': return send(res, 200, { ok: true, ...(await service.flipSaveSettings(b)) });
      case 'flip-delete-draft': return send(res, 200, { ok: true, ...(await service.flipDeleteDraft(b)) });
      case 'flip-probe-catalog': {
        if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return send(res, 405, { ok: false, error: 'Нужен GET' }); }
        return send(res, 200, await flipProbe.probeCatalog());
      }
      default: return send(res, 400, { ok: false, error: `Неизвестная операция ${op}` });
    }
  } catch (error) {
    console.error('cards', op, error);
    return send(res, statusFor(error), { ok: false, code: error.code || '', error: error.message || String(error) });
  }
}

function isPublic(req) {
  const op = String((req.query && req.query.op) || 'health');
  return op === 'health' || op === 'cron' || op === 'img';
}

module.exports = { handler, isPublic, service };
