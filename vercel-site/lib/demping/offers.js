'use strict';

// «Демпинг»: цены продавцов с витрины Kaspi (неофициальный публичный эндпоинт).
//   POST https://kaspi.kz/yml/offer-view/offers/{код}
// Формат сверен с github.com/nurzhanme/kaspi-offers-py и с живым ответом:
//   { offers: [{ merchantId, merchantName, merchantSku, price, kaspiDelivery, preorder, … }], total, offersCount }
// Kaspi может ответить 403/429/капчей — тогда 2 повтора с паузой, затем ошибка «Kaspi не отдал цены».
// Транспорт: fetch; при 403 — impit (браузерный TLS-отпечаток); если задан
// KASPI_OFFERS_PROXY_URL — impit через этот прокси (как WB_PROXY_URL у синхронизации WB).
// Нагрузка: не больше 3 запросов параллельно, пауза 300–700 мс, таймаут 10 с.

const BASE = 'https://kaspi.kz';
const DEFAULT_CITY = '710000000'; // Астана; Алматы — 750000000
const TIMEOUT_MS = 10_000;
const RETRIES = 2;
const PAGE_LIMIT = 64;
const MAX_PAGES = 4;
const CONCURRENCY = 3;
const PAUSE_MS = [300, 700];
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const RETRYABLE = new Set([403, 408, 425, 429, 500, 502, 503, 504]);

const STATE = globalThis.__GB_DEMPING_OFFERS || (globalThis.__GB_DEMPING_OFFERS = { impit: new Map() });

class KaspiOffersError extends Error {
  constructor(message, { status = 0, kind = 'http' } = {}) {
    super(message);
    this.name = 'KaspiOffersError';
    this.status = status;
    this.kind = kind;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanCode(code) {
  const text = String(code ?? '').trim();
  return /^\d{3,15}$/.test(text) ? text : '';
}

function cleanCity(cityId) {
  const text = String(cityId ?? '').trim();
  return /^\d{6,12}$/.test(text) ? text : DEFAULT_CITY;
}

// Proxy URL as pasted into Vercel: tolerates quotes, a missing scheme and host:port:user:pass.
function normalizeProxy(value) {
  let s = String(value || '').trim().replace(/^['"]|['"]$/g, '').trim();
  if (!s) return '';
  s = s.replace(/^KASPI_OFFERS_PROXY_URL\s*=\s*/i, '');
  const four = s.match(/^(?:(https?|socks5h?):\/\/)?([^:\s/@]+):(\d+):([^:\s]+):(.+)$/i);
  if (four) {
    const [, scheme = 'http', host, port, user, pass] = four;
    return `${scheme}://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
  }
  return /^(?:https?|socks5h?):\/\//i.test(s) ? s : `http://${s}`;
}

function proxyFromEnv() {
  return normalizeProxy(process.env.KASPI_OFFERS_PROXY_URL);
}

function buildRequest(code, cityId, page = 0) {
  return {
    url: `${BASE}/yml/offer-view/offers/${code}`,
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      Accept: 'application/json',
      Referer: `${BASE}/shop/p/-${code}/?c=${cityId}`,
      'X-KS-City': cityId,
      'User-Agent': USER_AGENT,
      'Accept-Language': 'ru-RU,ru;q=0.9',
    },
    body: JSON.stringify({
      cityId,
      id: code,
      merchantUID: [],
      limit: PAGE_LIMIT,
      page,
      sortOption: 'PRICE',
      highRating: null,
      searchText: null,
      zoneId: ['Magnum_ZONE1'],
      installationId: '-1',
    }),
  };
}

async function impitClient(proxyUrl) {
  const key = proxyUrl || 'direct';
  if (!STATE.impit.has(key)) {
    STATE.impit.set(key, import('impit').then(({ Impit }) => new Impit({
      browser: 'chrome',
      timeout: TIMEOUT_MS,
      ...(proxyUrl ? { proxyUrl } : {}),
    })));
  }
  return STATE.impit.get(key);
}

// One HTTP exchange. Returns { status, contentType, text, ms, transport }; network
// errors and timeouts are thrown as KaspiOffersError.
async function send(request, { transport, proxyUrl, fetchImpl, timeoutMs }) {
  const started = Date.now();
  const init = { method: 'POST', headers: request.headers, body: request.body, signal: AbortSignal.timeout(timeoutMs) };
  try {
    let response;
    if (transport === 'fetch') {
      response = await fetchImpl(request.url, { ...init, cache: 'no-store', redirect: 'follow' });
    } else {
      const client = await impitClient(transport === 'proxy' ? proxyUrl : '');
      response = await client.fetch(request.url, init);
    }
    const text = await response.text();
    const contentType = (response.headers && typeof response.headers.get === 'function' && response.headers.get('content-type')) || '';
    return { status: response.status, contentType, text, ms: Date.now() - started, transport };
  } catch (error) {
    const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError' || /timed? ?out/i.test(error.message || ''));
    const label = transport === 'proxy' ? 'прокси KASPI_OFFERS_PROXY_URL' : transport;
    throw new KaspiOffersError(timeout ? `Kaspi не ответил за ${Math.round(timeoutMs / 1000)} с (${label})` : `Сеть (${label}): ${error && error.message ? error.message : error}`, { kind: timeout ? 'timeout' : 'network' });
  }
}

// Kaspi answers with an HTML page (captcha / block) instead of JSON when it limits requests.
function parse(reply) {
  const text = String(reply.text || '');
  const head = text.trimStart().slice(0, 1);
  if (reply.status === 200 && head !== '<' && !/text\/html/i.test(reply.contentType)) {
    try {
      const json = JSON.parse(text);
      if (json && typeof json === 'object' && !Array.isArray(json)) return json;
    } catch { /* fall through */ }
    throw new KaspiOffersError('Kaspi вернул ответ не в формате JSON', { status: reply.status, kind: 'parse' });
  }
  if (reply.status === 200 || head === '<') {
    throw new KaspiOffersError(`Kaspi вернул страницу вместо данных (вероятно, капча), HTTP ${reply.status}`, { status: reply.status, kind: 'blocked' });
  }
  if (reply.status === 403 || reply.status === 429) {
    throw new KaspiOffersError(`Kaspi ограничил запросы (HTTP ${reply.status})`, { status: reply.status, kind: 'blocked' });
  }
  if (reply.status === 404) throw new KaspiOffersError('Kaspi: товар с таким кодом не найден (404)', { status: 404, kind: 'not_found' });
  throw new KaspiOffersError(`Kaspi: HTTP ${reply.status}`, { status: reply.status, kind: 'http' });
}

function normalizeOffer(offer) {
  const o = offer && typeof offer === 'object' ? offer : {};
  const price = Number(o.price);
  return {
    merchantId: o.merchantId == null ? '' : String(o.merchantId).trim(),
    merchantName: String(o.merchantName || '').trim(),
    merchantSku: o.merchantSku == null ? '' : String(o.merchantSku).trim(),
    price: Number.isFinite(price) && price > 0 ? Math.round(price) : null,
    kaspiDelivery: Boolean(o.kaspiDelivery),
    preorder: Number(o.preorder) || 0,
    merchantRating: Number(o.merchantRating) || null,
  };
}

function offersOf(json) {
  const list = Array.isArray(json.offers) ? json.offers : Array.isArray(json.data && json.data.offers) ? json.data.offers : [];
  return list.map(normalizeOffer).filter((offer) => offer.price != null);
}

function totalOf(json, fallback) {
  for (const key of ['offersCount', 'total']) {
    const n = Number(json[key]);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return fallback;
}

// One page with retries. On 403 from plain fetch the next attempts go through impit.
async function requestPage(code, cityId, page, options) {
  const { retries = RETRIES, sleepImpl = sleep } = options;
  let transport = options.transport;
  let lastError = null;
  const attempts = [];
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let reply = null;
    try {
      reply = await send(buildRequest(code, cityId, page), { ...options, transport });
      const json = parse(reply);
      attempts.push({ transport, status: reply.status, ms: reply.ms });
      return { json, reply, attempts };
    } catch (error) {
      lastError = error instanceof KaspiOffersError ? error : new KaspiOffersError(error.message || String(error));
      attempts.push({ transport, status: reply ? reply.status : (lastError.status || null), error: lastError.message });
      const retryable = ['blocked', 'timeout', 'network'].includes(lastError.kind) || RETRYABLE.has(lastError.status);
      if (!retryable || attempt === retries) break;
      if (transport === 'fetch' && lastError.kind === 'blocked' && options.allowImpit !== false) transport = 'impit';
      await sleepImpl(1000 * (attempt + 1) + Math.floor(Math.random() * 500));
    }
  }
  lastError.attempts = attempts;
  throw lastError;
}

// All offers of one product (several pages when there are more than 64 sellers).
async function fetchOffers(code, options = {}) {
  const id = cleanCode(code);
  if (!id) throw new KaspiOffersError('Нет кода товара Kaspi', { kind: 'no_code' });
  const cityId = cleanCity(options.cityId);
  const proxyUrl = options.proxyUrl === undefined ? proxyFromEnv() : normalizeProxy(options.proxyUrl);
  const settings = {
    retries: options.retries ?? RETRIES,
    sleepImpl: options.sleepImpl || sleep,
    fetchImpl: options.fetchImpl || fetch,
    timeoutMs: options.timeoutMs || TIMEOUT_MS,
    proxyUrl,
    allowImpit: options.allowImpit,
    transport: options.transport || (proxyUrl ? 'proxy' : 'fetch'),
  };
  const offers = [];
  let total = 0;
  const attempts = [];
  for (let page = 0; page < (options.maxPages || MAX_PAGES); page += 1) {
    const { json, attempts: tries } = await requestPage(id, cityId, page, settings);
    attempts.push(...tries);
    const list = offersOf(json);
    offers.push(...list);
    total = totalOf(json, offers.length);
    if (list.length < PAGE_LIMIT || offers.length >= total) break;
  }
  return { code: id, cityId, offers, total: Math.max(total, offers.length), attempts, checkedAt: Date.now() };
}

// Runs fn over items with at most `limit` requests in flight and a random pause before each.
async function mapLimit(items, fn, { limit = CONCURRENCY, pause = PAUSE_MS, sleepImpl = sleep, shouldStop = () => false } = {}) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length && !shouldStop()) {
      const index = next++;
      if (pause && pause[1] > 0) await sleepImpl(pause[0] + Math.floor(Math.random() * (pause[1] - pause[0] + 1)));
      try { results[index] = { ok: true, value: await fn(items[index], index) }; }
      catch (error) { results[index] = { ok: false, error }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// Diagnostics for op=probe: HTTP status and the shape of the answer.
async function probe(code, options = {}) {
  const id = cleanCode(code);
  const cityId = cleanCity(options.cityId);
  const proxyUrl = options.proxyUrl === undefined ? proxyFromEnv() : normalizeProxy(options.proxyUrl);
  const transport = options.transport || (proxyUrl ? 'proxy' : 'fetch');
  const result = { ok: false, code: id, cityId, transport, proxy: Boolean(proxyUrl), region: process.env.VERCEL_REGION || '' };
  if (!id) return { ...result, error: 'Нет кода товара Kaspi' };
  const request = buildRequest(id, cityId, 0);
  result.request = { method: 'POST', url: request.url, headers: { ...request.headers }, body: JSON.parse(request.body) };
  try {
    const reply = await send(request, { transport, proxyUrl, fetchImpl: options.fetchImpl || fetch, timeoutMs: options.timeoutMs || TIMEOUT_MS });
    Object.assign(result, { httpStatus: reply.status, ms: reply.ms, contentType: reply.contentType, bytes: reply.text.length });
    try {
      const json = parse(reply);
      const raw = Array.isArray(json.offers) ? json.offers : [];
      result.ok = true;
      result.topKeys = Object.keys(json);
      result.offersCount = json.offersCount ?? null;
      result.total = json.total ?? null;
      result.offerKeys = raw[0] && typeof raw[0] === 'object' ? Object.keys(raw[0]).sort() : [];
      result.offers = offersOf(json).slice(0, 10).map((offer) => ({
        merchantId: offer.merchantId, merchantName: offer.merchantName, price: offer.price, merchantSku: offer.merchantSku,
      }));
    } catch (error) {
      result.error = error.message;
      result.bodyStart = reply.text.slice(0, 300);
    }
  } catch (error) {
    result.error = error.message;
  }
  return result;
}

module.exports = {
  CONCURRENCY,
  DEFAULT_CITY,
  KaspiOffersError,
  TIMEOUT_MS,
  buildRequest,
  cleanCity,
  cleanCode,
  fetchOffers,
  mapLimit,
  normalizeOffer,
  normalizeProxy,
  parse,
  probe,
};
