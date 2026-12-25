'use strict';

// «Демпинг»: цены продавцов с витрины Kaspi (неофициальный публичный эндпоинт).
//   POST https://kaspi.kz/yml/offer-view/offers/{код}
// Формат сверен с github.com/nurzhanme/kaspi-offers-py и с живым ответом:
//   { offers: [{ merchantId, merchantName, merchantSku, price, kaspiDelivery, preorder, … }], total, offersCount }
// Kaspi может ответить 403/429/капчей — тогда 2 повтора с паузой, затем ошибка «Kaspi не отдал цены».
// Через ретранслятор капча (403 / HTML-страница) выпадает случайно — такие коды ещё раз уходят в ретранслятор
// в конце запуска (отдельными пачками), и только потом ошибка; цена демпинга при ошибке прежняя.
// С серверов Vercel (AWS) витрина закрыта: POST → 405 Not Allowed, GET → 429, и с impit тоже.
// Транспорты (fetchMany):
//   1. ретранслятор Google Apps Script (kaspi-offers-relay/Code.gs), если заданы
//      KASPI_OFFERS_RELAY_URL и KASPI_RELAY_SECRET — коды уходят пачками по 5, до 2 пачек параллельно,
//      таймаут 90 с на пачку (KASPI_RELAY_TIMEOUT_MS); с IP Google Kaspi отвечает, скрипт спрашивает
//      коды по одному. Пачка не уложилась в таймаут — её коды получают ошибку kind='timeout'
//      («Kaspi не ответил вовремя»), цена демпинга не меняется. Не хватает времени до дедлайна запуска —
//      пачка не начинается (или обрезается), её коды остаются непроверенными и cron берёт их следующим запуском;
//   2. если ретранслятор недоступен (сеть, HTTP-ошибка, секрет) — прямой запрос: KASPI_OFFERS_PROXY_URL
//      (impit через прокси) или WB_PROXY_URL(S) при KASPI_OFFERS_USE_WB_PROXY=1, иначе fetch, а после 403/405 — impit.
// Нагрузка прямых запросов: не больше 3 параллельно, пауза 300–700 мс, таймаут 10 с.

const BASE = 'https://kaspi.kz';
const DEFAULT_CITY = '710000000'; // Астана; Алматы — 750000000
const TIMEOUT_MS = 10_000;
const RETRIES = 2;
const PAGE_LIMIT = 64;
const MAX_PAGES = 4;
const CONCURRENCY = 3;
const PAUSE_MS = [300, 700];
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const RETRYABLE = new Set([403, 405, 408, 425, 429, 500, 502, 503, 504]);
const RELAY_TIMEOUT_MS = 90_000;  // на одну пачку (KASPI_RELAY_TIMEOUT_MS, 5–240 с)
const RELAY_BATCH = 5;            // кодов в одном вызове ретранслятора (KASPI_RELAY_BATCH, до 50)
const RELAY_PARALLEL = 2;         // одновременных вызовов ретранслятора (KASPI_RELAY_PARALLEL, 1–2)
const RELAY_BLOCK_RETRIES = 1;     // капча (403 / HTML) через ретранслятор — ещё раз в конце запуска
const RELAY_MIN_START_MS = 15_000; // до дедлайна меньше — новую пачку не начинаем, коды ждут следующего запуска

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
  s = s.replace(/^[A-Z][A-Z0-9_]*\s*=\s*/, ''); // a whole «KEY=value» line pasted into Vercel
  const four = s.match(/^(?:(https?|socks5h?):\/\/)?([^:\s/@]+):(\d+):([^:\s]+):(.+)$/i);
  if (four) {
    const [, scheme = 'http', host, port, user, pass] = four;
    return `${scheme}://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
  }
  return /^(?:https?|socks5h?):\/\//i.test(s) ? s : `http://${s}`;
}

function proxyList(value) {
  return String(value || '').split(/[\n,;]+/).map(normalizeProxy).filter(Boolean);
}

// Residential proxies of the WB sync (api/wb-sheets-sync-v3.js). For Kaspi they are used only with
// KASPI_OFFERS_USE_WB_PROXY=1, or explicitly in op=probe (transport=all / wb-proxy#N).
function wbProxies() {
  return proxyList(process.env.WB_PROXY_URLS || process.env.WB_PROXY_URL || '');
}

function proxyFromEnv() {
  const own = normalizeProxy(process.env.KASPI_OFFERS_PROXY_URL);
  if (own) return own;
  if (/^(1|true|yes|да)$/i.test(String(process.env.KASPI_OFFERS_USE_WB_PROXY || '').trim())) return wbProxies()[0] || '';
  return '';
}

function buildRequest(code, cityId, page = 0) {
  return {
    url: `${BASE}/yml/offer-view/offers/${code}`,
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      Accept: 'application/json',
      Referer: `${BASE}/shop/p/-${code}/?c=${cityId}`,
      'X-KS-City': cityId,
      // Группа посетителя: без этой cookie Kaspi отдаёт офферы просто по цене, с ней (любое значение) —
      // в порядке, который видит покупатель (с учётом бонусов). Проверено 25.12.2026 на 154037693.
      Cookie: 'ks.tg=15',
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
      if (transport === 'fetch' && (lastError.kind === 'blocked' || lastError.status === 405) && options.allowImpit !== false) transport = 'impit';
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
  const last = attempts[attempts.length - 1];
  return { code: id, cityId, offers, total: Math.max(total, offers.length), attempts, transport: last ? last.transport : settings.transport, checkedAt: Date.now() };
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

// ---------- ретранслятор Google Apps Script (kaspi-offers-relay/Code.gs) ----------

class RelayError extends Error {
  constructor(message, { status = 0, kind = 'relay' } = {}) {
    super(message);
    this.name = 'RelayError';
    this.status = status;
    this.kind = kind; // 'timeout' — ретранслятор не успел; иначе 'relay'
  }
}

// { url, secret, batch, parallel, timeoutMs } when both KASPI_OFFERS_RELAY_URL and KASPI_RELAY_SECRET
// are set; else null.
function relayConfig(env = process.env) {
  const url = String(env.KASPI_OFFERS_RELAY_URL || '').trim().replace(/^['"]|['"]$/g, '').trim();
  const secret = String(env.KASPI_RELAY_SECRET || '').trim();
  if (!url || !secret || !/^https:\/\/\S+$/i.test(url)) return null;
  return {
    url,
    secret,
    batch: Math.max(1, Math.min(50, Math.floor(Number(env.KASPI_RELAY_BATCH)) || RELAY_BATCH)),
    parallel: Math.max(1, Math.min(RELAY_PARALLEL, Math.floor(Number(env.KASPI_RELAY_PARALLEL)) || RELAY_PARALLEL)),
    timeoutMs: Math.max(5_000, Math.min(240_000, Math.floor(Number(env.KASPI_RELAY_TIMEOUT_MS)) || RELAY_TIMEOUT_MS)),
  };
}

function relayStatus(env = process.env) {
  const url = String(env.KASPI_OFFERS_RELAY_URL || '').trim();
  const secret = String(env.KASPI_RELAY_SECRET || '').trim();
  if (!url && !secret) return 'не настроен';
  if (!url) return 'нет KASPI_OFFERS_RELAY_URL';
  if (!secret) return 'нет KASPI_RELAY_SECRET';
  return relayConfig(env) ? 'настроен' : 'KASPI_OFFERS_RELAY_URL должен начинаться с https://';
}

// Time the relay may spend on Kaspi: up to 10 s less than our timeout, so it answers with whatever it
// managed (the rest comes back as skipped) before we abort the request.
const relayBudget = (timeoutMs) => Math.max(1_000, timeoutMs - Math.min(10_000, Math.round(timeoutMs / 4)));

// POST {secret, codes, cityId, budgetMs} → [{code, status, ms, body}]. Apps Script answers through a 302
// to script.googleusercontent.com, which fetch follows. The secret never appears in errors or logs.
async function relayFetch(codes, cityId, { config = relayConfig(), fetchImpl = fetch, timeoutMs } = {}) {
  if (!config) throw new RelayError('Ретранслятор не настроен');
  timeoutMs = timeoutMs || config.timeoutMs || RELAY_TIMEOUT_MS;
  const started = Date.now();
  let response;
  try {
    response = await fetchImpl(config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: config.secret, codes, cityId, budgetMs: relayBudget(timeoutMs) }),
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new RelayError(timeout ? `Ретранслятор не ответил за ${Math.round(timeoutMs / 1000)} с` : `Ретранслятор: сеть — ${error && error.message ? error.message : error}`, { kind: timeout ? 'timeout' : 'relay' });
  }
  let text;
  try {
    text = await response.text(); // the body is under the same AbortSignal: a slow body is a timeout too
  } catch (error) {
    const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new RelayError(timeout ? `Ретранслятор не ответил за ${Math.round(timeoutMs / 1000)} с` : `Ретранслятор: сеть — ${error && error.message ? error.message : error}`, { kind: timeout ? 'timeout' : 'relay' });
  }
  if (!response.ok) throw new RelayError(`Ретранслятор: HTTP ${response.status}`, { status: response.status });
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new RelayError(text.trimStart().startsWith('<')
      ? 'Ретранслятор вернул страницу Google вместо JSON — проверьте, что веб-приложение развёрнуто с доступом «Все» и URL оканчивается на /exec'
      : 'Ретранслятор вернул не JSON');
  }
  if (!json || json.ok !== true || !Array.isArray(json.results)) {
    const error = json && json.error ? String(json.error).slice(0, 200) : 'неверный ответ';
    throw new RelayError(error === 'forbidden'
      ? 'Ретранслятор отклонил секрет: KASPI_RELAY_SECRET не совпадает с RELAY_SECRET в свойствах скрипта'
      : `Ретранслятор: ${error}`);
  }
  return { items: json.results, ms: Date.now() - started, scriptMs: Number.isFinite(Number(json.ms)) ? Number(json.ms) : null };
}

// One relay item {code, status, body} → Kaspi JSON (same checks as a direct answer).
function parseRelayItem(item) {
  const status = Number(item && item.status) || 0;
  if (!status) {
    throw new KaspiOffersError(`Kaspi не ответил ретранслятору${item && item.error ? `: ${String(item.error).slice(0, 160)}` : ''}`, { kind: 'network' });
  }
  const text = typeof item.body === 'string' ? item.body : item.body == null ? '' : JSON.stringify(item.body);
  return parse({ status, contentType: /^\s*</.test(text) ? 'text/html' : 'application/json', text });
}

// Error for codes whose relay batch ran out of time: the product keeps its dempinged price.
function relayTimeoutError(message) {
  const error = new KaspiOffersError(`Kaspi не ответил вовремя: ${message}`, { kind: 'timeout' });
  error.transport = 'relay';
  error.attempts = [{ transport: 'relay', status: null, error: message }];
  return error;
}

// «166628759=200/255ms 123=429→200/2610ms 456=пропущен» — what each code cost the relay.
function relayCodesLine(items) {
  return items.filter((x) => x && x.code != null).map((x) => {
    if (x.skipped) return `${x.code}=пропущен`;
    const ms = Number.isFinite(Number(x.ms)) ? `${Math.round(Number(x.ms))}ms` : '?';
    return `${x.code}=${x.firstStatus ? `${x.firstStatus}→` : ''}${Number(x.status) || 'сеть'}/${ms}`;
  }).join(' ');
}

// Offers of many products. With the relay: batches of `relay.batch` codes, up to `relay.parallel`
// batches at once, `relay.timeoutMs` per batch.
//   - batch timed out → its codes fail with kind 'timeout' («Kaspi не ответил вовремя»), no direct retry
//     (Vercel IPs are blocked anyway; the caller keeps the previous price);
//   - relay down otherwise (network, HTTP, wrong secret, bad JSON) or a code missing in the reply →
//     direct requests for those codes.
// options.deadline (ms since epoch) — the run must end by then: a batch is not started with less than
// RELAY_MIN_START_MS left, and a batch's timeout is cut to the time left. Codes of a batch cut by the
// deadline (timed out, or skipped by the relay) get no result at all — onResult is not called, so the
// caller sees them as not processed (the cron cursor carries them to the next run). stats.deferred.
// onResult(code, {ok, value|error}) is awaited after every product so the caller can save progress.
async function fetchMany(codes, options = {}) {
  const ids = [...new Set((Array.isArray(codes) ? codes : []).map(cleanCode).filter(Boolean))];
  const cityId = cleanCity(options.cityId);
  const shouldStop = options.shouldStop || (() => false);
  const onResult = options.onResult || (async () => {});
  const deadline = Number(options.deadline) || 0;
  const relay = options.relay === undefined ? relayConfig() : options.relay;
  const results = new Map();
  const stats = { relay: 0, direct: 0, relayFailed: 0, relayTimedOut: 0, relayBatches: 0, relayError: '', deferred: 0, blockedRetried: 0, blockedRecovered: 0 };
  const done = async (code, result) => { results.set(code, result); await onResult(code, result); };
  const direct = [];
  // Капча Kaspi выпадает случайно (тот же код в следующем запросе отвечает 200), поэтому коды с капчей
  // откладываются и в конце ещё раз уходят в ретранслятор отдельными пачками (новый вызов Apps Script —
  // обычно другой IP Google). Не хватило времени или снова капча — ошибка как раньше, цена прежняя.
  const blocked = new Map(); // code → последняя ошибка
  const tries = new Map();
  if (relay) {
    const size = Math.max(1, relay.batch || RELAY_BATCH);
    const batches = [];
    for (let i = 0; i < ids.length; i += size) batches.push(ids.slice(i, i + size));
    const fetchImpl = options.relayFetchImpl || options.fetchImpl || fetch;
    const fullTimeout = relay.timeoutMs || RELAY_TIMEOUT_MS;
    const runBatch = async (batch, timeoutMs, cut) => {
      stats.relayBatches += 1;
      let items;
      let ms = 0;
      let scriptMs = null;
      try {
        ({ items, ms, scriptMs } = await relayFetch(batch, cityId, { config: relay, fetchImpl, timeoutMs }));
      } catch (error) {
        if (error.kind === 'timeout' && cut) {
          console.warn(`[DEMPING] ${error.message} — время запуска вышло, ${batch.length} товаров перенесены на следующий запуск (коды ${batch.join(', ')})`);
          return;
        }
        stats.relayError = error.message;
        if (error.kind === 'timeout') {
          stats.relayTimedOut += batch.length;
          console.warn(`[DEMPING] ${error.message} — ${batch.length} товаров: «Kaspi не ответил вовремя», цена демпинга прежняя (коды ${batch.join(', ')})`);
          for (const code of batch) await done(code, { ok: false, error: relayTimeoutError(error.message) });
          return;
        }
        stats.relayFailed += batch.length;
        console.warn(`[DEMPING] ${error.message} — ${batch.length} товаров запрашиваю напрямую`);
        direct.push(...batch);
        return;
      }
      console.log(`[DEMPING] relay batch codes=${batch.length} ms=${ms}${scriptMs != null ? ` script=${scriptMs}` : ''} | ${relayCodesLine(items)}`);
      const byCode = new Map(items.filter((x) => x && x.code != null).map((x) => [String(x.code), x]));
      const skipped = [];
      for (const code of batch) {
        const item = byCode.get(code);
        if (!item) { direct.push(code); continue; }
        if (item.skipped) {
          // The relay ran out of its time budget before asking Kaspi about this code.
          skipped.push(code);
          if (cut) continue; // the run's deadline: next run
          stats.relayTimedOut += 1;
          await done(code, { ok: false, error: relayTimeoutError(`ретранслятор ${item.error ? String(item.error).slice(0, 80) : 'не успел запросить код'}`) });
          continue;
        }
        if (!blocked.has(code)) stats.relay += 1; // повтор после капчи не считаем второй раз
        try {
          const json = parseRelayItem(item);
          const offers = offersOf(json);
          if (blocked.has(code)) { blocked.delete(code); stats.blockedRecovered += 1; }
          await done(code, { ok: true, value: { code, cityId, offers, total: Math.max(totalOf(json, offers.length), offers.length), transport: 'relay', attempts: [{ transport: 'relay', status: item.status, ms: Number(item.ms) || 0 }], checkedAt: Date.now() } });
        } catch (error) {
          error.transport = 'relay';
          error.attempts = [{ transport: 'relay', status: item.status || null, error: error.message }];
          if (error.kind === 'blocked' && (tries.get(code) || 0) < RELAY_BLOCK_RETRIES) {
            tries.set(code, (tries.get(code) || 0) + 1);
            blocked.set(code, error);
            continue; // результат — после повтора
          }
          blocked.delete(code);
          await done(code, { ok: false, error });
        }
      }
      if (skipped.length) {
        console.warn(cut
          ? `[DEMPING] ретранслятор не успел до конца запуска — ${skipped.length} товаров перенесены на следующий запуск (коды ${skipped.join(', ')})`
          : `[DEMPING] ретранслятор не успел запросить ${skipped.length} кодов: «Kaspi не ответил вовремя», цена демпинга прежняя (коды ${skipped.join(', ')})`);
      }
    };
    let next = 0;
    const worker = async () => {
      while (next < batches.length && !shouldStop()) {
        let timeoutMs = fullTimeout;
        let cut = false;
        if (deadline) {
          const left = deadline - Date.now();
          if (left < RELAY_MIN_START_MS) break; // the rest waits for the next run
          if (left < timeoutMs) { timeoutMs = left; cut = true; }
        }
        const batch = batches[next];
        next += 1;
        await runBatch(batch, timeoutMs, cut);
      }
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(1, relay.parallel || 1), batches.length) }, worker));
    // Повтор кодов с капчей — теми же пачками, пока есть время.
    if (blocked.size && !shouldStop()) {
      const again = [...blocked.keys()];
      stats.blockedRetried = again.length;
      batches.length = 0;
      for (let i = 0; i < again.length; i += size) batches.push(again.slice(i, i + size));
      next = 0;
      await Promise.all(Array.from({ length: Math.min(Math.max(1, relay.parallel || 1), batches.length) }, worker));
      console.log(`[DEMPING] капча Kaspi: повторно запрошено ${again.length}, получено ${stats.blockedRecovered}`);
    }
    // Не успели повторить (время запуска) или повтор тоже не прошёл и ещё не отдан — прежняя ошибка.
    for (const [code, error] of blocked) if (!results.has(code) && !direct.includes(code)) await done(code, { ok: false, error });
  } else {
    direct.push(...ids);
  }
  if (direct.length && !shouldStop()) {
    const api = module.exports; // late-bound: tests replace fetchOffers / mapLimit
    await api.mapLimit(direct, async (code) => {
      let result;
      try { result = { ok: true, value: await api.fetchOffers(code, { cityId, fetchImpl: options.fetchImpl }) }; }
      catch (error) { result = { ok: false, error }; }
      stats.direct += 1;
      await done(code, result);
    }, { shouldStop, sleepImpl: options.sleepImpl, pause: options.pause });
  }
  stats.deferred = ids.filter((code) => !results.has(code)).length;
  return { results, stats };
}

// ---------- диагностика op=probe ----------

// Transports op=probe can try: relay, plain fetch, impit, own proxy, each WB proxy (at most 3).
function availableTransports() {
  const list = [];
  if (relayConfig()) list.push('relay');
  list.push('fetch', 'impit');
  if (normalizeProxy(process.env.KASPI_OFFERS_PROXY_URL)) list.push('proxy');
  wbProxies().slice(0, 3).forEach((_, i) => list.push(`wb-proxy#${i + 1}`));
  return list;
}

// The transport checks use when nothing fails: relay → proxy → fetch.
function autoTransport() {
  if (relayConfig()) return 'relay';
  return proxyFromEnv() ? 'proxy' : 'fetch';
}

async function probeOne(id, cityId, transport, options) {
  const out = { transport, ok: false };
  const started = Date.now();
  let reply;
  try {
    if (transport === 'relay') {
      const { items, scriptMs } = await relayFetch([id], cityId, { fetchImpl: options.relayFetchImpl || options.fetchImpl || fetch });
      const item = items.find((x) => x && String(x.code) === id);
      if (!item) throw new RelayError('Ретранслятор не вернул ответ по этому коду');
      if (Number.isFinite(Number(item.ms))) out.kaspiMs = Number(item.ms); // how long Kaspi took the relay
      if (scriptMs != null) out.scriptMs = scriptMs;
      const text = typeof item.body === 'string' ? item.body : '';
      reply = { status: Number(item.status) || 0, contentType: /^\s*</.test(text) ? 'text/html' : 'application/json', text, ms: Date.now() - started };
      if (!reply.status) throw new KaspiOffersError(`Kaspi не ответил ретранслятору${item.error ? `: ${item.error}` : ''}`, { kind: 'network' });
    } else {
      const wb = /^wb-proxy#(\d+)$/.exec(transport);
      const proxyUrl = wb ? wbProxies()[Number(wb[1]) - 1] : transport === 'proxy' ? normalizeProxy(process.env.KASPI_OFFERS_PROXY_URL) : '';
      if ((wb || transport === 'proxy') && !proxyUrl) throw new KaspiOffersError('Прокси не задан');
      reply = await send(buildRequest(id, cityId, 0), {
        transport: proxyUrl ? 'proxy' : transport, proxyUrl, fetchImpl: options.fetchImpl || fetch, timeoutMs: options.timeoutMs || TIMEOUT_MS,
      });
    }
    Object.assign(out, { httpStatus: reply.status, ms: reply.ms, contentType: reply.contentType, bytes: reply.text.length });
    out.json = parse(reply);
    out.ok = true;
    out.offersCount = offersOf(out.json).length;
  } catch (error) {
    out.error = error.message;
    if (out.ms == null) out.ms = Date.now() - started;
    if (reply && !out.ok) out.bodyStart = String(reply.text || '').slice(0, 300);
  }
  return out;
}

// op=probe: HTTP status and the shape of the answer, and which transport gave it.
//   transport=auto — the one checks use (relay if configured); all — every available transport.
async function probe(code, options = {}) {
  const id = cleanCode(code);
  const cityId = cleanCity(options.cityId);
  const available = options.transports || availableTransports(); // options.transports: tests only
  const mode = options.transport || 'auto';
  const result = {
    ok: false, code: id, cityId, mode, region: process.env.VERCEL_REGION || '',
    relay: relayStatus(), proxy: Boolean(proxyFromEnv()), wbProxies: wbProxies().length, available,
  };
  if (!id) return { ...result, error: 'Нет кода товара Kaspi' };
  let list;
  if (mode === 'all') list = available;
  else if (mode === 'auto') list = [autoTransport()];
  else if (available.includes(mode)) list = [mode];
  else return { ...result, error: `Транспорт «${mode}» недоступен. Есть: ${available.join(', ')}` };
  const request = buildRequest(id, cityId, 0);
  result.request = { method: 'POST', url: request.url, headers: { ...request.headers }, body: JSON.parse(request.body) };
  const tried = [];
  for (const transport of list) {
    if (tried.length) await (options.sleepImpl || sleep)(300);
    tried.push(await probeOne(id, cityId, transport, options));
  }
  const main = tried.find((t) => t.ok) || tried[0];
  result.transports = tried.map(({ json, ...rest }) => rest);
  result.transport = main.transport;
  Object.assign(result, { httpStatus: main.httpStatus ?? null, ms: main.ms, contentType: main.contentType || '', bytes: main.bytes || 0 });
  if (main.ok) {
    const raw = Array.isArray(main.json.offers) ? main.json.offers : [];
    result.ok = true;
    result.topKeys = Object.keys(main.json);
    result.offersCount = main.json.offersCount ?? null;
    result.total = main.json.total ?? null;
    result.offerKeys = raw[0] && typeof raw[0] === 'object' ? Object.keys(raw[0]).sort() : [];
    result.offers = offersOf(main.json).slice(0, 10).map((offer) => ({
      merchantId: offer.merchantId, merchantName: offer.merchantName, price: offer.price, merchantSku: offer.merchantSku,
    }));
  } else {
    result.error = main.error;
    result.bodyStart = main.bodyStart;
  }
  console.log(`[DEMPING] probe code=${id} mode=${mode} ${tried.map((t) => `${t.transport}=${t.ok ? t.httpStatus : (t.httpStatus || 'ошибка')}`).join(' ')}`);
  return result;
}

module.exports = {
  CONCURRENCY,
  DEFAULT_CITY,
  KaspiOffersError,
  RelayError,
  TIMEOUT_MS,
  autoTransport,
  availableTransports,
  buildRequest,
  cleanCity,
  cleanCode,
  fetchMany,
  fetchOffers,
  mapLimit,
  normalizeOffer,
  normalizeProxy,
  parse,
  parseRelayItem,
  probe,
  proxyFromEnv,
  relayConfig,
  relayFetch,
  relayStatus,
  wbProxies,
};
