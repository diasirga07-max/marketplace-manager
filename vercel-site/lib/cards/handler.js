'use strict';

// «Копирование карточек с МП» API — its own Vercel function api/cards.js (maxDuration 300 s, vercel.json).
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
//   GET  op=chatgpt-photo&url=         photo bytes for «Открыть в ChatGPT» (WB / Kaspi CDN / our Blob only, lib/cards/chatgpt.js)
//   POST op=chatgpt-result {kind, id, data(base64)}  finished photo → Blob → added to the card / Flip draft / WB draft
//   POST op=chatgpt-template {template}  prompt of «Открыть в ChatGPT» ('' → text of «Дизайн по шаблону»)
//   POST op=validate {id}
//   POST op=publish {id}               → Kaspi import
//   POST op=check {id}                 «Проверить статус»
//   POST op=duplicate {id} / op=delete {id}
//   GET  op=price-preview&id=&wholesale=
//   POST op=price-add {id, wholesale}  row in «Прайс KASPI» (only after explicit confirmation in the UI)
//   POST op=xml-check {id}
//   GET  op=desc-cron                  Vercel Cron: описания KZ/RU новых карточек, если ИИ был недоступен
//   GET  op=cover-cron                 Vercel Cron: AI cover for the next draft (service.coversCron)
//   GET  op=cron                       Vercel Cron every 15 min → status of every «На проверке Kaspi» card
//                                      (+ Flip drafts «Отправлено / На модерации Flip», lib/cards/flip-service.js)
// «Kaspi → Flip» (lib/cards/flip-service.js), all under GB_ACCESS_CODE:
//   GET  op=flip-data                  sources (published WB → Kaspi cards), drafts, counts, settings, relay status
//   GET  op=flip-get&id=               one draft
//   GET  op=flip-categories            Flip categories I chose before (learned)
//   GET  op=flip-probe-catalog&part=N  read-only Flip catalog method discovery (8 GETs per part): status + shape, no values
//   POST op=flip-from-kaspi {url}      Kaspi link/code → draft (page through the Apps Script relay)
//   POST op=flip-create-drafts {sourceIds}  published WB → Kaspi cards → drafts (no Kaspi requests)
//   POST op=flip-manual {...}          draft typed by hand (relay not configured / Kaspi did not answer)
//   POST op=flip-save-draft {id, patch} / op=flip-delete-draft {id} / op=flip-save-settings {markupPercent, copyright}
//   POST op=flip-price {id, article}   price from «Прайс KASPI» (column N) + Flip markup
//   POST op=flip-duplicates {id}       my products on Flip (orders/sales API) + flip.kz storefront search by ISBN/barcode
//   POST op=flip-photos {id}           next photos → JPG → Vercel Blob (≤ 4 per request)
//   POST op=flip-preview {id}          checks + exactly what would be sent
//   POST op=flip-submit {id, confirm, previewHash}  409 confirm_required without confirmation after preview; 409 flip_api_unconfirmed until Flip product methods are confirmed
// «Kaspi → WB» (lib/cards/kaspi-wb-service.js + lib/cards/wb-content.js, токен WB_CONTENT_TOKEN), all under GB_ACCESS_CODE:
//   GET  op=kwb-data                   drafts, counts, settings, relay / WB token status
//   GET  op=kwb-get&id=                one draft
//   GET  op=kwb-subjects&q=            WB subjects search (Content API)
//   POST op=kwb-from-kaspi {url, html?} Kaspi link/code (or page data from the «→ WB» bookmarklet) → draft
//   POST op=kwb-manual {...}           draft typed by hand
//   POST op=kwb-auto-subject {id}      step 2: WB subject (learned → search → AI) + its characteristics
//   POST op=kwb-subject {id, subjectId, subjectName, parentName}  manual subject choice (remembered)
//   POST op=kwb-autofill {id}          step 3: AI fills empty WB characteristics from Kaspi data
//   POST op=kwb-ai-title {id}          title ≤ 60 chars (AI), not saved
//   POST op=kwb-ai-dims {id}           package size and weight of this card estimated by AI (saved)
//   POST op=kwb-save {id, patch} / op=kwb-delete {id} / op=kwb-save-settings {...} / op=kwb-currency
//   POST op=kwb-price {id, article}    price from «Прайс KASPI» (column N) + WB markup
//   POST op=kwb-photos {id}            next photos → JPG ≥ 700×900 → Vercel Blob (≤ 4 per request)
//   POST op=kwb-preview {id}           checks + exactly what would be sent
//   POST op=kwb-submit {id}            POST /content/v2/cards/upload (refused when the vendorCode already exists on WB)
//   POST op=kwb-check {id}             found by vendorCode → «Создана на WB» + photos (media/save); error list → «Ошибка»
//   cron (op=cron) also checks «Отправлено на WB» drafts
//   Автодобавление (очередь ссылок): GET op=kwb-queue · POST op=kwb-enqueue {urls} · POST op=kwb-auto-step (шаги, пока
//   укладываются в 55 с) · POST op=kwb-queue-retry {id} · POST op=kwb-queue-clear · GET op=kwb-auto-cron (Vercel Cron, CRON_SECRET)

// «Массовое добавление по шаблону» (lib/cards/mass-service.js, страница /mass), all under GB_ACCESS_CODE:
//   GET  op=mass-queue                 queue + counts          GET op=mass-template   fields of the Excel template
//   POST op=mass-enqueue {urls, design, autoSend, noIsbn}      POST op=mass-step      run the queue (≤ 270 s)
//   POST op=mass-pause {paused} · mass-clear · mass-remove {id} · mass-retry {id, mode} · mass-fix {id, values}
//   POST op=mass-ai-fill               fill the missing fields once more   POST op=mass-accept {id}  accept the AI suggestions
//   POST op=mass-send                  send everything that is ready, 7 per import
//   POST op=mass-file {kind: xlsm|zip, batch}  filled template / archive for the cabinet
//   GET  op=mass-resend-list           sent cards of the template category   POST op=mass-resend {ids}  new category, then wait for mass-send
//   GET  op=mass-categories · mass-fields {id}               POST op=mass-category {id, category} · mass-send {limit}
//   GET  op=mass-cron                  Vercel Cron every minute (CRON_SECRET)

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
const flipClient = require('../flip/client');
const flipDuplicates = require('../flip/duplicates');
const kaspiCard = require('./kaspi-card');
const priceBook = require('./price-book');
const { createFlipService } = require('./flip-service');
const wbContent = require('./wb-content');
const { createKaspiWbService } = require('./kaspi-wb-service');
const { createChatgpt } = require('./chatgpt');
const { createMassService } = require('./mass-service');

const service = createService({ store, wb, kaspi, ai, images, price, design });
const flip = createFlipService({ store, kaspiCard, priceBook, images, design, wb, ai, duplicates: flipDuplicates, flipClient });
const kwb = createKaspiWbService({ store, kaspiCard, priceBook, images, design, ai, wbApi: wbContent });
const chatgpt = createChatgpt({ images, service, flip, kwb });
const mass = createMassService({ store, service, wb, images, design, barcodes: () => require('../ntin/service').cardsLink() });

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

const POST_OPS = new Set(['mass-enqueue', 'mass-step', 'mass-pause', 'mass-clear', 'mass-remove', 'mass-retry', 'mass-fix', 'mass-ai-fill', 'mass-accept', 'mass-send', 'mass-file', 'mass-resend', 'mass-category', 'ntin-find', 'ntin-choose', 'chatgpt-result', 'chatgpt-template', 'upload-url', 'design', 'design-text', 'parse', 'auto-category', 'auto-attributes', 'save-settings', 'settings-image', 'change-category', 'manual', 'save', 'autofill', 'ai-title', 'ai-description', 'ai-description-save', 'auto-description', 'fix-skus', 'upload', 'validate', 'publish', 'check', 'duplicate', 'delete', 'price-add', 'xml-check', 'flip-from-kaspi', 'flip-create-drafts', 'flip-manual', 'flip-save-draft', 'flip-save-settings', 'flip-delete-draft', 'flip-price', 'flip-duplicates', 'flip-photos', 'flip-preview', 'flip-submit',
  'kwb-from-kaspi', 'kwb-manual', 'kwb-auto-subject', 'kwb-subject', 'kwb-autofill', 'kwb-ai-title', 'kwb-save', 'kwb-delete', 'kwb-save-settings',
  'kwb-currency', 'kwb-price', 'kwb-photos', 'kwb-preview', 'kwb-submit', 'kwb-check', 'kwb-enqueue', 'kwb-auto-step', 'kwb-queue-retry', 'kwb-queue-clear', 'kwb-ai-dims']);

function statusFor(error) {
  if (error && error.code === 'flip_api_unconfirmed') return 409;
  if (error && error.code === 'wb_exists') return 409;
  if (error && ['wb_auth', 'wb_api', 'wb_rejected', 'wb_unavailable'].includes(error.code)) return 502;
  if (error && (error.code === 'confirm_required' || error.code === 'flip_duplicate')) return 409;
  if (error && ['kaspi_unavailable', 'kaspi_not_found', 'kaspi_parse'].includes(error.code)) return 502;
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
        aiReserve: [['GROQ_API_KEY', require('./groq')], ['DAHL_API_KEY', require('./dahl')]].map(([k, m]) => (m.configured() ? `${k} задан` : `нет ${k}`)).join(', '),
        imageAi: design.cfConfigured() ? 'Cloudflare Workers AI подключён' : 'нет CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN',
        openaiImage: require('./openai-image').configured() ? 'OPENAI_API_KEY задан' : 'нет OPENAI_API_KEY',
        cron: process.env.CRON_SECRET ? 'CRON_SECRET задан' : 'нет CRON_SECRET',
        flip: flipClient.configured() ? 'FLIP_API_KEY задан' : 'нет FLIP_API_KEY',
        wbSeller: wbContent.configured() ? 'WB_CONTENT_TOKEN задан' : 'нет WB_CONTENT_TOKEN',
        kaspiRelay: `ретранслятор Kaspi: ${kaspiCard.relayStatus()}`,
        ...store.status(),
        probe: await store.probe().catch((e) => ({ ok: false, reason: e.message })),
      });
    }
    if (op === 'img') return img(req, res);
    if (op === 'kwb-auto-cron') {
      if (!cronAuthorized(req)) return send(res, 401, { ok: false, error: 'Unauthorized' });
      const r = await kwb.autoStep(req, { origin: origin(req), budgetMs: 50_000 });
      return send(res, 200, { ok: true, busy: r.busy, idle: Boolean(r.idle), steps: r.steps, counts: r.counts });
    }
    if (op === 'mass-cron') {
      if (!cronAuthorized(req)) return send(res, 401, { ok: false, error: 'Unauthorized' });
      return send(res, 200, { ok: true, ...(await mass.step(req, { origin: origin(req) })) });
    }
    if (op === 'desc-cron') {
      if (!cronAuthorized(req)) return send(res, 401, { ok: false, error: 'Unauthorized' });
      return send(res, 200, { ok: true, ...(await service.descriptionsCron(req)) });
    }
    if (op === 'cover-cron') {
      if (!cronAuthorized(req)) return send(res, 401, { ok: false, error: 'Unauthorized' });
      const r = await service.coversCron(req);
      console.log('[cards] обложки', JSON.stringify(r));
      return send(res, 200, { ok: true, ...r });
    }
    if (op === 'cron') {
      if (!cronAuthorized(req)) return send(res, 401, { ok: false, error: 'Unauthorized' });
      const kaspiPart = await service.cron();
      const flipPart = await flip.cron().catch((e) => ({ error: e.message }));
      const wbPart = await kwb.cron({ origin: origin(req) }).catch((e) => ({ error: e.message }));
      return send(res, 200, { ok: true, ...kaspiPart, flip: flipPart, wb: wbPart });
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
      case 'ntin-find': return send(res, 200, { ok: true, ...(await require('../ntin/service').cardsLink().find({ id: String(b.id || ''), code: b.code })) });
      case 'ntin-choose': return send(res, 200, { ok: true, ...(await require('../ntin/service').cardsLink().choose({ id: String(b.id || ''), ntin: b.ntin })) });
      case 'save': return send(res, 200, { ok: true, ...(await service.save(b)) });
      case 'autofill': return send(res, 200, { ok: true, ...(await service.autofill(req, b)) });
      case 'ai-title': return send(res, 200, { ok: true, ...(await service.aiTitle(req, b)) });
      case 'ai-description': return send(res, 200, { ok: true, ...(await service.aiDescription(req, b)) });
      case 'ai-description-save': return send(res, 200, { ok: true, ...(await service.aiDescriptionSave(req, b)) });
      case 'auto-description': return send(res, 200, { ok: true, ...(await service.autoDescription(req, b)) });
      case 'fix-skus': return send(res, 200, { ok: true, ...(await service.repairSkus()) });
      case 'ids': return send(res, 200, { ok: true, ...(await service.ids({ status: q.status, q: q.q })) });
      case 'upload': return send(res, 200, { ok: true, ...(await service.upload(b)) });
      case 'upload-url': return send(res, 200, { ok: true, ...(await service.uploadUrl(b)) });
      case 'design': return send(res, 200, { ok: true, ...(await service.designPhoto(req, b)) });
      case 'design-text': return send(res, 200, { ok: true, ...(await service.designText(b)) });
      case 'chatgpt-photo': {
        const file = await chatgpt.photo({ url: q.url });
        res.statusCode = 200;
        res.setHeader('Content-Type', file.type);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        return res.end(file.buffer);
      }
      case 'chatgpt-result': return send(res, 200, { ok: true, ...(await chatgpt.result(b)) });
      case 'chatgpt-template': return send(res, 200, { ok: true, ...(await service.saveChatgptTemplate({ ...b, origin: origin(req) })) });
      case 'validate': return send(res, 200, { ok: true, ...(await service.validate(req, { ...b, origin: origin(req) })) });
      case 'publish': return send(res, 200, await service.publish(req, { ...b, origin: origin(req) }));
      case 'check': return send(res, 200, { ok: true, ...(await service.check(b)) });
      case 'duplicate': return send(res, 200, { ok: true, ...(await service.duplicate(b)) });
      case 'delete': return send(res, 200, { ok: true, ...(await service.remove(b)) });
      case 'price-preview': return send(res, 200, { ok: true, ...(await service.pricePreview({ id: String(q.id || ''), wholesale: q.wholesale })) });
      case 'price-add': return send(res, 200, { ok: true, ...(await service.priceAdd(b)) });
      case 'xml-check': return send(res, 200, { ok: true, ...(await service.xmlCheck(b)) });
      case 'flip-data': return send(res, 200, { ok: true, ...(await flip.data()) });
      case 'flip-get': return send(res, 200, { ok: true, ...(await flip.get({ id: String(q.id || '') })) });
      case 'flip-categories': return send(res, 200, { ok: true, ...(await flip.categories()) });
      case 'flip-from-kaspi': return send(res, 200, { ok: true, ...(await flip.fromKaspi(req, b)) });
      case 'flip-create-drafts': return send(res, 200, { ok: true, ...(await flip.fromCards(req, b)) });
      case 'flip-manual': return send(res, 200, { ok: true, ...(await flip.manual(req, b)) });
      case 'flip-save-draft': return send(res, 200, { ok: true, ...(await flip.save(b)) });
      case 'flip-save-settings': return send(res, 200, { ok: true, ...(await flip.saveSettings(b)) });
      case 'flip-delete-draft': return send(res, 200, { ok: true, ...(await flip.remove(b)) });
      case 'flip-price': return send(res, 200, { ok: true, ...(await flip.priceFor(b)) });
      case 'flip-duplicates': return send(res, 200, { ok: true, ...(await flip.checkDuplicates(b)) });
      case 'flip-photos': return send(res, 200, { ok: true, ...(await flip.photos({ ...b, origin: origin(req) })) });
      case 'flip-preview': return send(res, 200, { ok: true, ...(await flip.preview({ ...b, origin: origin(req) })) });
      case 'flip-submit': return send(res, 200, { ok: true, ...(await flip.submit({ ...b, origin: origin(req) })) });
      case 'flip-probe-catalog': return send(res, 200, await flipProbe.probeCatalog({ part: q.part || 1 }));
      case 'kwb-data': return send(res, 200, { ok: true, ...(await kwb.data()) });
      case 'kwb-get': return send(res, 200, { ok: true, ...(await kwb.get({ id: String(q.id || '') })) });
      case 'kwb-subjects': return send(res, 200, { ok: true, ...(await kwb.subjectsSearch({ q: q.q })) });
      case 'kwb-from-kaspi': return send(res, 200, { ok: true, ...(await kwb.fromKaspi(req, b)) });
      case 'kwb-manual': return send(res, 200, { ok: true, ...(await kwb.manual(req, b)) });
      case 'kwb-auto-subject': return send(res, 200, { ok: true, ...(await kwb.autoSubject(req, b)) });
      case 'kwb-subject': return send(res, 200, { ok: true, ...(await kwb.chooseSubject(req, b)) });
      case 'kwb-autofill': return send(res, 200, { ok: true, ...(await kwb.autofill(req, b)) });
      case 'kwb-ai-title': return send(res, 200, { ok: true, ...(await kwb.aiTitle(req, b)) });
      case 'kwb-ai-dims': return send(res, 200, { ok: true, ...(await kwb.aiDims(req, { id: b.id })) });
      case 'kwb-save': return send(res, 200, { ok: true, ...(await kwb.save(b)) });
      case 'kwb-delete': return send(res, 200, { ok: true, ...(await kwb.remove(b)) });
      case 'kwb-save-settings': return send(res, 200, { ok: true, ...(await kwb.saveSettings(b)) });
      case 'kwb-currency': return send(res, 200, { ok: true, ...(await kwb.detectCurrency()) });
      case 'kwb-price': return send(res, 200, { ok: true, ...(await kwb.priceFor(b)) });
      case 'kwb-photos': return send(res, 200, { ok: true, ...(await kwb.photos(b)) });
      case 'kwb-preview': return send(res, 200, { ok: true, ...(await kwb.preview({ ...b, origin: origin(req) })) });
      case 'kwb-submit': return send(res, 200, { ok: true, ...(await kwb.submit({ ...b, origin: origin(req) })) });
      case 'kwb-check': return send(res, 200, { ok: true, ...(await kwb.check({ ...b, origin: origin(req) })) });
      case 'kwb-queue': return send(res, 200, { ok: true, ...(await kwb.queueData()) });
      case 'kwb-enqueue': return send(res, 200, { ok: true, ...(await kwb.enqueue(b)) });
      case 'kwb-auto-step': return send(res, 200, { ok: true, ...(await kwb.autoStep(req, { origin: origin(req) })) });
      case 'kwb-queue-retry': return send(res, 200, { ok: true, ...(await kwb.queueRetry(b)) });
      case 'kwb-queue-clear': return send(res, 200, { ok: true, ...(await kwb.queueClear()) });
      case 'mass-queue': return send(res, 200, { ok: true, ...(await mass.view()) });
      case 'mass-template': return send(res, 200, { ok: true, ...mass.template() });
      case 'mass-enqueue': return send(res, 200, { ok: true, ...(await mass.enqueue(b)) });
      case 'mass-step': return send(res, 200, { ok: true, ...(await mass.step(req, { origin: origin(req) })) });
      case 'mass-pause': return send(res, 200, { ok: true, ...(await mass.pause(b)) });
      case 'mass-clear': return send(res, 200, { ok: true, ...(await mass.clear()) });
      case 'mass-remove': return send(res, 200, { ok: true, ...(await mass.remove(b)) });
      case 'mass-retry': return send(res, 200, { ok: true, ...(await mass.retry(b)) });
      case 'mass-fix': return send(res, 200, { ok: true, ...(await mass.fix(req, b)) });
      case 'mass-ai-fill': return send(res, 200, { ok: true, ...(await mass.aiFill()) });
      case 'mass-accept': return send(res, 200, { ok: true, ...(await mass.accept(req, b)) });
      case 'mass-send': return send(res, 200, { ok: true, ...(await mass.sendReady(b)) });
      case 'mass-fields': return send(res, 200, { ok: true, ...(await mass.fields(req, { id: String(q.id || '') })) });
      case 'mass-categories': return send(res, 200, { ok: true, ...(await mass.categories()) });
      case 'mass-category': return send(res, 200, { ok: true, ...(await mass.chooseCategory(b)) });
      case 'mass-resend-list': return send(res, 200, { ok: true, ...(await mass.resendList()) });
      case 'mass-resend': return send(res, 200, { ok: true, ...(await mass.resend(b)) });
      case 'mass-file': return send(res, 200, { ok: true, ...(await mass.file(req, { ...b, origin: origin(req) })) });
      default: return send(res, 400, { ok: false, error: `Неизвестная операция ${op}` });
    }
  } catch (error) {
    console.error('cards', op, error);
    return send(res, statusFor(error), { ok: false, code: error.code || '', error: error.message || String(error) });
  }
}

function isPublic(req) {
  const op = String((req.query && req.query.op) || 'health');
  return op === 'health' || op === 'cron' || op === 'img' || op === 'kwb-auto-cron' || op === 'mass-cron' || op === 'desc-cron' || op === 'cover-cron';
}

module.exports = { checkPending: () => service.cron(), handler, isPublic, service, flip, kwb, mass };
