'use strict';

// Wildberries public card data (no auth):
//   basket-NN.wbbasket.ru/vol{vol}/part{part}/{nm}/info/ru/card.json  → name, brand, description, options, photo count
//   basket-NN.wbbasket.ru/vol{vol}/part{part}/{nm}/images/big/{i}.webp → photos (all of them)
//   card.wb.ru/cards/v4/detail (v2 fallback)                          → price (optional, often blocked for datacenter IPs)
// The basket number depends on vol and changes over time, so it is discovered by probing
// basket-01…basket-MAX in parallel and remembered per vol.

const { cached } = require('./cache');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';
const TIMEOUT = 8000;
const MAX_BASKET = 80;
const MAX_PHOTOS = 60; // all WB photos are taken (WB keeps up to 30); the user deletes extra ones
const BASKETS = globalThis.__GB_WB_BASKETS || (globalThis.__GB_WB_BASKETS = new Map());

class WbError extends Error {
  constructor(message, code = 'wb_error', status = 0) {
    super(message);
    this.code = code;
    this.httpStatus = status;
  }
}

// Accepts wildberries.ru/catalog/123/detail.aspx, global.wildberries.ru/…, wb.ru/…, ?nm=123 or a bare article.
function parseNmId(input) {
  const s = String(input || '').trim();
  if (/^\d{4,15}$/.test(s)) return Number(s);
  const m = s.match(/\/catalog\/(\d{4,15})(?:[/?#]|$)/i) || s.match(/[?&](?:nm|card|article)=(\d{4,15})(?:&|$)/i);
  return m ? Number(m[1]) : null;
}

function paths(nm) {
  const vol = Math.floor(nm / 100000);
  const part = Math.floor(nm / 1000);
  return { vol, part, base: `/vol${vol}/part${part}/${nm}` };
}

function basketHost(n) {
  return `basket-${String(n).padStart(2, '0')}.wbbasket.ru`;
}

async function get(url, { json = true, timeout = TIMEOUT } = {}) {
  const r = await fetch(url, {
    headers: {
      'user-agent': UA,
      accept: json ? 'application/json, text/plain, */*' : 'image/avif,image/webp,image/*,*/*;q=0.8',
      'accept-language': 'ru-RU,ru;q=0.9',
      referer: 'https://www.wildberries.ru/',
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(timeout),
  });
  if (!r.ok) {
    const err = new WbError(`WB ${r.status} ${new URL(url).hostname}`, r.status === 403 || r.status === 429 ? 'wb_blocked' : 'wb_http', r.status);
    throw err;
  }
  return json ? r.json() : Buffer.from(await r.arrayBuffer());
}

// Probe all baskets in parallel; first 200 wins. Result is remembered per vol (memory + Runtime Cache).
async function findBasket(nm) {
  const { vol, base } = paths(nm);
  if (BASKETS.has(vol)) return BASKETS.get(vol);
  const host = await cached(`wb-basket:${vol}`, 7 * 86400, async () => {
    const path = `${base}/info/ru/card.json`;
    const ctrl = new AbortController();
    let blocked = 0;
    const tries = Array.from({ length: MAX_BASKET }, (_, i) => basketHost(i + 1)).map(async (h) => {
      const r = await fetch(`https://${h}${path}`, {
        method: 'GET',
        headers: { 'user-agent': UA, accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(TIMEOUT)]),
      });
      if (r.status === 403 || r.status === 429) blocked += 1;
      if (!r.ok) throw new Error(String(r.status));
      return h;
    });
    try {
      const winner = await Promise.any(tries);
      ctrl.abort();
      return winner;
    } catch {
      if (blocked > 0) throw new WbError('Wildberries блокирует запросы с сервера (403/429). Вставьте данные вручную.', 'wb_blocked', 403);
      throw new WbError(`Товар ${nm} не найден на Wildberries (card.json не отвечает ни на одном basket-сервере)`, 'wb_not_found', 404);
    }
  });
  BASKETS.set(vol, host);
  return host;
}

function priceFromDetail(json) {
  const products = (json && (json.products || (json.data && json.data.products))) || [];
  const p = products[0];
  if (!p) return null;
  const sizes = Array.isArray(p.sizes) ? p.sizes : [];
  for (const s of sizes) {
    const pr = s && s.price;
    if (pr && (pr.product || pr.total)) return Math.round(Number(pr.product || pr.total) / 100);
  }
  if (p.salePriceU) return Math.round(Number(p.salePriceU) / 100);
  return null;
}

// Price is optional (card.wb.ru often answers datacenter IPs with an empty body): v4 and v2 in
// parallel, 5 s total, never fails the copy.
async function detail(nm) {
  const started = Date.now();
  const one = async (v) => {
    const json = await get(`https://card.wb.ru/cards/${v}/detail?appType=1&curr=rub&dest=-1257786&nm=${nm}`, { timeout: 5000 });
    const products = (json && (json.products || (json.data && json.data.products))) || [];
    if (!products.length) throw new Error('пусто');
    return { product: products[0], price: priceFromDetail(json) };
  };
  try {
    const r = await Promise.any([one('v4'), one('v2')]);
    console.log(`[cards] WB цена ok ${Date.now() - started}ms price=${r.price}`);
    return r;
  } catch {
    console.log(`[cards] WB цена нет ${Date.now() - started}ms (card.wb.ru не ответил — цена не нужна)`);
    return null;
  }
}

function optionsFrom(card) {
  const out = [];
  const seen = new Set();
  const push = (name, value) => {
    name = String(name || '').trim();
    value = String(value == null ? '' : value).trim();
    if (!name || !value || seen.has(name)) return;
    seen.add(name);
    out.push({ name, value });
  };
  (Array.isArray(card.options) ? card.options : []).forEach((o) => push(o.name, o.value));
  (Array.isArray(card.grouped_options) ? card.grouped_options : []).forEach((g) => {
    (Array.isArray(g.options) ? g.options : []).forEach((o) => push(o.name, o.value));
  });
  return out;
}

async function parse(input) {
  const nm = parseNmId(input);
  if (!nm) throw new WbError('Не удалось распознать ссылку или артикул Wildberries', 'bad_request', 400);
  let t = Date.now();
  const host = await findBasket(nm);
  console.log(`[cards] WB basket ok ${Date.now() - t}ms ${host}`);
  const { base } = paths(nm);
  t = Date.now();
  const [card, det] = await Promise.all([
    get(`https://${host}${base}/info/ru/card.json`, { timeout: 8000 }),
    detail(nm),
  ]);
  console.log(`[cards] WB card.json+цена ok ${Date.now() - t}ms`);
  const p = det && det.product;
  const photoCount = Number((card.media && card.media.photo_count) || (p && (p.pics || p.picsCount)) || 0);
  const count = Math.min(MAX_PHOTOS, photoCount || 1);
  const images = Array.from({ length: count }, (_, i) => `https://${host}${base}/images/big/${i + 1}.webp`);
  return {
    source: 'WB',
    sourceId: String(nm),
    sourceUrl: `https://www.wildberries.ru/catalog/${nm}/detail.aspx`,
    title: String(card.imt_name || (p && p.name) || '').trim(),
    brand: String((card.selling && card.selling.brand_name) || (p && p.brand) || '').trim(),
    description: String(card.description || '').trim(),
    subject: String(card.subj_name || '').trim(),
    subjectRoot: String(card.subj_root_name || '').trim(),
    options: optionsFrom(card),
    images,
    photoTotal: photoCount,
    wbPriceRub: det ? det.price : null,
    basket: host,
  };
}

const IMAGE_HOST = /^basket-\d{2,3}\.wbbasket\.ru$/i;
function isWbImage(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && IMAGE_HOST.test(u.hostname) && /\/images\/(big|c516x688|c246x328)\/\d+\.(webp|jpg)$/i.test(u.pathname);
  } catch {
    return false;
  }
}

async function image(url) {
  if (!isWbImage(url)) throw new WbError('Недопустимый адрес фото WB', 'bad_request', 400);
  return get(url, { json: false, timeout: 15000 });
}

module.exports = { WbError, image, isWbImage, parse, parseNmId, __test: { optionsFrom, paths, priceFromDetail } };
