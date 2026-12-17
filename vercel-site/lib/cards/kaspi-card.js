'use strict';

// «Kaspi → Flip»: карточка товара с витрины Kaspi.
//
// Основной путь — закладка «→ Flip» в браузере пользователя (public/gb-cards.js): она берёт со страницы Kaspi
// BACKEND.components.item и JSON-LD и присылает их сайту, сервер только разбирает (parseHtml).
// Серверный путь (по ссылке): витрина Kaspi не отвечает серверам Vercel (POST → 405, GET → 429), поэтому страница берётся через
// ретранслятор Google Apps Script (kaspi-offers-relay/Code.gs, режим {action:"product"}) — тот же, что у «Демпинга»
// (KASPI_OFFERS_RELAY_URL, KASPI_RELAY_SECRET). Без ретранслятора — одна прямая попытка; не вышло → ошибка
// kaspi_unavailable, и UI предлагает заполнить карточку вручную.
//
// Первым идёт воркер на Railway (kaspi-cabinet-worker, POST /kaspi-product): он открывает страницу в настоящем
// Chromium — серверам Vercel и Google Kaspi отдаёт страницу без данных товара. Адрес — KASPI_WORKER_URL,
// секрет — как у «Приёмки заказов» (lib/kaspi-worker-secret.js).
// Разбор сверен с живой страницей (tests/fixtures/kaspi-product-166628759.html):
//   <script> BACKEND.components.item = {
//     card: { id, title, categoryId, price, promoConditions: { brand, categoryCodes: ['Fiction','Books',…] } },
//     galleryImages: [{ small, medium, large, location: 'p94/pfc/139913263.jpg' }],
//     breadcrumbs: [{ title, link, id }],            // первая — «Kaspi Магазин», последняя — категория товара
//     description: null | '…', descriptions: [],
//     specifications: [{ code, name, features: [{ code: 'books*isbn', name: 'ISBN', type, featureUnit,
//                                                 featureValues: [{ value, originalValue }] }] }],
//     masterCategoryCode: 'Master - Fiction' }
//   + JSON-LD Product (name, brand, image, category, description) — запасной источник.
// Фото: самый большой размер — ссылка CDN без ?format (= gallery-large, 900×1200).

const offers = require('../demping/offers');
const { kaspiWorkerSecret } = require('../kaspi-worker-secret');

const CDN = 'https://resources.cdn-kaspi.kz/img/m/p/';
const IMAGE_RE = /^https:\/\/resources\.cdn-kaspi\.kz\/[^\s"'<>]+$/i;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const RELAY_TIMEOUT_MS = 28_000; // один код: холодный старт Apps Script + ~2–3 с Kaspi
const DIRECT_TIMEOUT_MS = 8_000;
const WORKER_TIMEOUT_MS = 30_000; // открыть страницу в Chromium воркера: обычно 4–12 с
const IMAGE_TIMEOUT_MS = 10_000;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

class KaspiCardError extends Error {
  constructor(message, code = 'kaspi_unavailable', status = 0) {
    super(message);
    this.name = 'KaspiCardError';
    this.code = code;
    this.status = status;
  }
}

// ---------- код товара ----------

// «166628759», «https://kaspi.kz/shop/p/lermontov-…-166628759/?c=750000000», «kaspi.kz/shop/p/-166628759».
function parseCode(input) {
  const text = String(input == null ? '' : input).trim();
  if (/^\d{5,15}$/.test(text)) return text;
  if (!/kaspi\.kz/i.test(text)) return '';
  const path = text.split(/[?#]/)[0];
  const m = path.match(/\/p\/(?:[^/]*?-)?(\d{5,15})\/?$/i) || path.match(/\/p\/[^/]*?(\d{5,15})(?:\/|$)/i);
  return m ? m[1] : '';
}

function productUrl(code) {
  return `https://kaspi.kz/shop/p/-${code}/`;
}

// ---------- разбор HTML ----------

// JSON-объект присваивания `marker = {…}` (учёт строк и экранирования).
function jsonAfter(html, marker) {
  const re = new RegExp(`${marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*\\{`);
  const m = re.exec(html);
  if (!m) return null;
  const start = m.index + m[0].length - 1;
  let depth = 0;
  let inString = false;
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i];
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

function ldProduct(html) {
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const text = m[1].trim().replace(/,\s*$/, '');
    try {
      const value = JSON.parse(text);
      const list = Array.isArray(value) ? value : [value];
      const product = list.find((x) => x && x['@type'] === 'Product');
      if (product) return product;
    } catch { /* Kaspi ставит запятую после объекта — тогда пропускаем */ }
  }
  return null;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', mdash: '—', ndash: '–', hellip: '…' };

function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : all;
    }
    return ENTITIES[e.toLowerCase()] != null ? ENTITIES[e.toLowerCase()] : all;
  });
}

// HTML описания → текст с абзацами.
function htmlToText(s) {
  return decodeEntities(String(s == null ? '' : s)
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|h[1-6])\s*>/gi, '\n\n')
    .replace(/<\s*\/\s*(li|tr)\s*>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ''))
    .replace(/\r/g, '')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// description: строка (возможно HTML) или null; descriptions: [] строк или объектов {title, text|value|description}.
// Kaspi часто кладёт один и тот же текст и в description, и в descriptions [{title:'Описание', text}] —
// повторы (в том числе текст, целиком входящий в другой блок) убираются, порядок блоков сохраняется.
function descriptionOf(item, ld) {
  const parts = [];
  const norm = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const add = (body, title = '') => {
    const n = norm(body);
    if (!n) return;
    if (parts.some((p) => norm(p.body).includes(n))) return;
    const shorter = parts.findIndex((p) => n.includes(norm(p.body)));
    const part = { body, text: title && !body.startsWith(title) ? `${title}\n${body}` : body };
    if (shorter >= 0) parts[shorter] = part;
    else parts.push(part);
  };
  if (typeof item.description === 'string') add(htmlToText(item.description));
  for (const d of Array.isArray(item.descriptions) ? item.descriptions : []) {
    if (typeof d === 'string') add(htmlToText(d));
    else if (d && typeof d === 'object') add(htmlToText(d.text || d.value || d.description || d.content || ''), htmlToText(d.title || d.name || ''));
  }
  const text = parts.map((p) => p.text).join('\n\n').trim();
  return text || htmlToText((ld && ld.description) || '');
}

function unitText(u) {
  if (!u) return '';
  if (typeof u === 'string') return u.trim();
  return String(u.name || u.title || u.shortName || u.code || '').trim();
}

function specsOf(item) {
  const out = [];
  for (const group of Array.isArray(item.specifications) ? item.specifications : []) {
    for (const f of Array.isArray(group && group.features) ? group.features : []) {
      const values = (Array.isArray(f.featureValues) ? f.featureValues : [])
        .map((v) => (v && typeof v === 'object' ? (v.value != null ? v.value : v.originalValue) : v))
        .map((v) => decodeEntities(String(v == null ? '' : v)).trim())
        .filter(Boolean);
      if (!values.length) continue;
      const unit = unitText(f.featureUnit);
      const value = values.join(', ') + (unit && !values.join(' ').toLowerCase().includes(unit.toLowerCase()) ? ` ${unit}` : '');
      out.push({ group: String(group.name || ''), code: String(f.code || ''), name: String(f.name || f.code || '').trim(), values, unit, value });
    }
  }
  return out;
}

// Известные поля для Flip: по коду характеристики Kaspi или по названию.
const FIELD_RULES = [
  ['isbn', /isbn/i, /isbn/i],
  ['barcode', /barcode|ean|gtin/i, /штрих|ean|gtin/i],
  ['author', /author/i, /автор/i],
  ['publisher', /publisher|izdatel/i, /издательств/i],
  ['year', /\byear/i, /год издания|год выпуска/i],
  ['pages', /number of pages|pages/i, /страниц/i],
  ['cover', /\bbind|cover/i, /переплет|переплёт|обложк/i],
  ['language', /language/i, /язык/i],
  ['age', /\bage\b/i, /^возраст/i],
  ['weight', /weight/i, /^вес/i],
  ['dimensions', /\bsize|dimension|length|width|height/i, /размер|длина|ширина|высота|габарит/i],
];

function fieldsOf(specs) {
  const out = {};
  for (const [key, codeRe, nameRe] of FIELD_RULES) {
    const hits = specs.filter((s) => codeRe.test(s.code.split('*').pop()) || nameRe.test(s.name));
    if (!hits.length) continue;
    out[key] = key === 'dimensions' && hits.length > 1 ? hits.map((s) => `${s.name}: ${s.value}`).join('; ') : hits[0].value;
  }
  if (out.isbn) out.isbn = out.isbn.split(/[,;]\s*/)[0].trim();
  return out;
}

// Самый большой размер: ссылка CDN без ?format.
function maxImageUrl(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s.replace(/^http:/i, 'https:').split('?')[0];
  return CDN + s.replace(/^\/+/, '').split('?')[0];
}

function imagesOf(item, ld) {
  const list = (Array.isArray(item.galleryImages) ? item.galleryImages : [])
    .map((g) => maxImageUrl(g && (g.location || g.large || g.medium || g.small)))
    .filter(Boolean);
  if (!list.length && ld && ld.image) list.push(...(Array.isArray(ld.image) ? ld.image : [ld.image]).map(maxImageUrl));
  return [...new Set(list.filter((u) => IMAGE_RE.test(u)))];
}

function categoryOf(item, ld) {
  const crumbs = (Array.isArray(item.breadcrumbs) ? item.breadcrumbs : []).filter((b) => b && b.title && b.id !== 'Categories');
  const last = crumbs[crumbs.length - 1];
  const codes = item.card && item.card.promoConditions && Array.isArray(item.card.promoConditions.categoryCodes) ? item.card.promoConditions.categoryCodes.map(String) : [];
  return {
    code: String((last && last.id) || codes[0] || ''),
    title: String((last && last.title) || (ld && ld.category) || ''),
    path: crumbs.map((b) => String(b.title)),
    codes,
    master: String(item.masterCategoryCode || ''),
  };
}

// HTML страницы товара → данные карточки. Без данных товара (капча, товар снят) — ошибка kaspi_parse.
function parseHtml(html, { code: expectedCode = '' } = {}) {
  const text = String(html || '');
  const item = jsonAfter(text, 'BACKEND.components.item') || null;
  const ld = ldProduct(text);
  if (!item && !ld) {
    if (/captcha|recaptcha.*challenge|доступ ограничен/i.test(text.slice(0, 20000)) && !/BACKEND\.components\.item/.test(text)) {
      throw new KaspiCardError('Kaspi показал проверку «я не робот» вместо страницы товара — попробуйте позже или заполните вручную', 'kaspi_unavailable');
    }
    throw new KaspiCardError('На странице Kaspi нет данных товара (товар снят или страница изменилась) — заполните карточку вручную', 'kaspi_parse');
  }
  const it = item || {};
  const card = it.card || {};
  const specs = specsOf(it);
  const fields = fieldsOf(specs);
  const code = String(card.id || (ld && (ld.productID || ld.sku)) || expectedCode || '');
  const brand = String((card.promoConditions && card.promoConditions.brand) || (ld && (typeof ld.brand === 'string' ? ld.brand : ld.brand && ld.brand.name)) || fields.publisher || '').trim();
  const offer = ld && Array.isArray(ld.offers) ? ld.offers.find((o) => o && o['@type'] === 'Offer') : null;
  return {
    code,
    url: card.shopLink ? `https://kaspi.kz/shop${String(card.shopLink).replace(/^\/shop/, '')}` : productUrl(code),
    title: decodeEntities(String(card.title || (ld && ld.name) || '')).trim(),
    brand,
    description: descriptionOf(it, ld),
    category: categoryOf(it, ld),
    specs,
    fields,
    images: imagesOf(it, ld),
    price: Number(card.price) || Number(offer && offer.price) || null,
  };
}

// ---------- загрузка ----------

function relayStatus() {
  return offers.relayStatus();
}

function shortText(s, n = 160) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

// POST в ретранслятор; секрет не попадает ни в ошибки, ни в журнал.
async function relayCall(body, { config, fetchImpl = fetch, timeoutMs = RELAY_TIMEOUT_MS } = {}) {
  if (!config) throw new offers.RelayError('Ретранслятор не настроен');
  let response;
  let text;
  try {
    response = await fetchImpl(config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: config.secret, ...body, budgetMs: Math.max(1000, timeoutMs - 4000) }),
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await response.text();
  } catch (error) {
    const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new offers.RelayError(timeout ? `Ретранслятор не ответил за ${Math.round(timeoutMs / 1000)} с` : `Ретранслятор: сеть — ${shortText(error && error.message)}`, { kind: timeout ? 'timeout' : 'relay' });
  }
  if (!response.ok) throw new offers.RelayError(`Ретранслятор: HTTP ${response.status}`, { status: response.status });
  let json;
  try { json = JSON.parse(text); } catch {
    throw new offers.RelayError(String(text).trimStart().startsWith('<')
      ? 'Ретранслятор вернул страницу Google вместо JSON — проверьте, что веб-приложение развёрнуто с доступом «Все» и URL оканчивается на /exec'
      : 'Ретранслятор вернул не JSON');
  }
  if (!json || json.ok !== true || !Array.isArray(json.results)) {
    const error = json && json.error ? String(json.error).slice(0, 200) : 'неверный ответ';
    if (error === 'forbidden') throw new offers.RelayError('Ретранслятор отклонил секрет: KASPI_RELAY_SECRET не совпадает с ключом в скрипте');
    if (error === 'unknown action' || error === 'no codes') {
      throw new offers.RelayError('Ретранслятор работает на старой версии Code.gs без режима карточек — обновите код скрипта и разверните новую версию (kaspi-offers-relay/README.md)');
    }
    throw new offers.RelayError(`Ретранслятор: ${error}`);
  }
  return json.results;
}

async function directPage(code, { fetchImpl = fetch, timeoutMs = DIRECT_TIMEOUT_MS } = {}) {
  let response;
  try {
    response = await fetchImpl(productUrl(code), {
      headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'ru-RU,ru;q=0.9', 'User-Agent': USER_AGENT },
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return { status: 0, error: timeout ? `не ответил за ${Math.round(timeoutMs / 1000)} с` : shortText(error && error.message) };
  }
  return { status: response.status, body: await response.text().catch(() => '') };
}

// «Заголовок», N символов — чтобы по журналу было видно, что отдал Kaspi (капча, выбор города, пустая страница).
function pageSummary(html) {
  const text = String(html || '');
  const title = shortText(decodeEntities((text.match(/<title[^>]*>([^<]*)/i) || [])[1] || ''), 80);
  return `${title ? `«${title}», ` : 'без заголовка, '}${text.length} симв.`;
}

function pageError(status, how) {
  if (status === 404) return new KaspiCardError(`Товар не найден на Kaspi (404, ${how})`, 'kaspi_not_found', 404);
  return new KaspiCardError(`Kaspi ответил HTTP ${status} (${how})`, 'kaspi_unavailable', status);
}

function workerConfig(env = process.env) {
  const url = String(env.KASPI_WORKER_URL || '').trim().replace(/\/+$/, '');
  const secret = kaspiWorkerSecret(env);
  return url && secret && /^https?:\/\//i.test(url) ? { url, secret } : null;
}

function workerConfigured() {
  return Boolean(workerConfig());
}

// Страница товара через воркер → { status, found, body, error }. Секрет не попадает в ошибки и журнал.
async function workerPage(code, { config, fetchImpl = fetch, timeoutMs = WORKER_TIMEOUT_MS } = {}) {
  let response;
  let json = null;
  try {
    response = await fetchImpl(`${config.url}/kaspi-product`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    json = await response.json().catch(() => null);
  } catch (error) {
    const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return { status: 0, found: false, body: '', error: timeout ? `не ответил за ${Math.round(timeoutMs / 1000)} с` : `недоступен — ${shortText(error && error.message, 100)}` };
  }
  if (response.status === 401) return { status: 0, found: false, body: '', error: 'не принял секрет сайта — проверьте GB_ACCESS_CODE на воркере и на Vercel' };
  if (response.status === 404 && (!json || json.error === 'Not found')) return { status: 0, found: false, body: '', error: 'старая версия без /kaspi-product — обновите воркер на Railway (Redeploy)' };
  if (!response.ok || !json || json.ok === false) return { status: 0, found: false, body: '', error: shortText((json && json.error) || `HTTP ${response.status}`, 160) };
  const status = Number(json.status) || 0;
  const found = Boolean(json.found);
  return { status, found, body: String(json.html || ''), error: found ? '' : String(json.error || `страница без данных товара (${json.captcha ? 'проверка «я не робот»' : `«${shortText(json.title, 60)}»`})`) };
}

// Код → разобранная карточка. Воркер (настоящий браузер) → ретранслятор → одна прямая попытка,
// всё вместе — не дольше budgetMs (запрос сайта ограничен 60 с).
async function fetchProduct(input, { worker = workerConfig(), relay = offers.relayConfig(), fetchImpl = fetch, relayFetchImpl, workerFetchImpl, timeoutMs, budgetMs = 30_000 } = {}) {
  const code = parseCode(input);
  if (!code) throw new KaspiCardError('Нужна ссылка вида kaspi.kz/shop/p/…-123456789/ или код товара Kaspi', 'bad_request');
  const started = Date.now();
  const left = () => budgetMs - (Date.now() - started);
  const problems = [];
  if (worker) {
    const w = await workerPage(code, { config: worker, fetchImpl: workerFetchImpl || fetchImpl, timeoutMs: Math.max(5_000, Math.min(WORKER_TIMEOUT_MS, left() - 8_000)) });
    if (w.found) {
      try {
        return { ...parseHtml(w.body, { code }), via: 'worker' };
      } catch (error) {
        if (!(error instanceof KaspiCardError) || error.code !== 'kaspi_parse') throw error;
        problems.push(`воркер: страница без данных товара (${pageSummary(w.body)})`);
      }
    } else if (w.status === 404) throw pageError(404, 'через воркер');
    else problems.push(`воркер ${w.error}`);
  }
  if (relay && left() < 8_000) problems.push('ретранслятор пропущен — не хватило времени');
  else if (relay) {
    try {
      const [item] = await relayCall({ action: 'product', codes: [code] }, { config: relay, fetchImpl: relayFetchImpl || fetchImpl, timeoutMs: Math.min(timeoutMs || RELAY_TIMEOUT_MS, left() - 3_000) });
      if (!item || item.skipped) problems.push('ретранслятор не успел запросить Kaspi');
      else if (Number(item.status) === 200) {
        // Kaspi может отдать серверу (Google) служебную страницу без данных товара с HTTP 200, хотя браузеру отдаёт
        // обычную. Тогда — прямая попытка ниже, а в журнал — что именно пришло (заголовок и длина, без тела).
        try {
          return { ...parseHtml(item.body, { code }), via: 'relay' };
        } catch (error) {
          if (!(error instanceof KaspiCardError) || error.code !== 'kaspi_parse') throw error;
          const page = pageSummary(item.body);
          console.warn(`[cards] Kaspi ${code}: ретранслятор получил HTTP 200 без данных товара — ${page}`);
          problems.push(`Kaspi отдал ретранслятору страницу без данных товара (${page})`);
        }
      } else if (Number(item.status) === 404) throw pageError(404, 'через ретранслятор');
      else problems.push(`Kaspi ответил ретранслятору HTTP ${Number(item.status) || 0}${item.error ? ` (${shortText(item.error, 80)})` : ''}`);
    } catch (error) {
      if (error instanceof KaspiCardError) throw error;
      problems.push(error.message);
    }
  } else if (!worker) {
    problems.push(`ретранслятор ${relayStatus()} (KASPI_OFFERS_RELAY_URL, KASPI_RELAY_SECRET)`);
  }
  const direct = left() > 2_000 ? await directPage(code, { fetchImpl, timeoutMs: Math.min(DIRECT_TIMEOUT_MS, left() - 1_000) }) : { status: 0, error: 'пропущено — не хватило времени' };
  if (direct.status === 200 && /BACKEND\.components\.item|application\/ld\+json/.test(direct.body || '')) {
    try {
      return { ...parseHtml(direct.body, { code }), via: 'direct' };
    } catch (error) {
      if (!(error instanceof KaspiCardError) || error.code !== 'kaspi_parse') throw error;
      problems.push(`напрямую — страница без данных товара (${pageSummary(direct.body)})`);
    }
  } else if (direct.status === 404) throw pageError(404, 'напрямую');
  else problems.push(`напрямую Kaspi ${direct.status ? `ответил HTTP ${direct.status}` : direct.error || 'не ответил'}`);
  throw new KaspiCardError(`Kaspi не отдал серверу страницу товара: ${problems.join('; ')}. Откройте товар на kaspi.kz и нажмите закладку сайта — она возьмёт данные из вашего браузера; или заполните вручную`, 'kaspi_unavailable');
}

// ---------- фото ----------

function isKaspiImage(url) {
  return IMAGE_RE.test(String(url || ''));
}

async function directImage(url, { fetchImpl = fetch } = {}) {
  const r = await fetchImpl(url, { headers: { Accept: 'image/*', 'User-Agent': USER_AGENT }, cache: 'no-store', signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
  if (!r.ok) throw new Error(`CDN Kaspi HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length) throw new Error('CDN Kaspi: пустой файл');
  if (buf.length > MAX_IMAGE_BYTES) throw new Error('CDN Kaspi: файл больше 12 МБ');
  return buf;
}

// Фото с CDN Kaspi: напрямую, а если CDN не пускает сервер — пачкой через ретранслятор (режим image).
// → Map(url → Buffer | Error)
async function fetchImages(urls, { relay = offers.relayConfig(), fetchImpl = fetch, relayFetchImpl } = {}) {
  const list = [...new Set((urls || []).map(maxImageUrl).filter(isKaspiImage))];
  const out = new Map();
  const failed = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(3, list.length) }, async () => {
    while (next < list.length) {
      const url = list[next++];
      try { out.set(url, await directImage(url, { fetchImpl })); } catch (error) { failed.push({ url, error }); }
    }
  }));
  if (failed.length && relay) {
    for (let i = 0; i < failed.length; i += 10) {
      const part = failed.slice(i, i + 10);
      try {
        const items = await relayCall({ action: 'image', urls: part.map((f) => f.url) }, { config: relay, fetchImpl: relayFetchImpl || fetchImpl, timeoutMs: RELAY_TIMEOUT_MS });
        for (const f of part) {
          const it = items.find((x) => x && x.url === f.url);
          if (it && Number(it.status) === 200 && it.base64) out.set(f.url, Buffer.from(String(it.base64), 'base64'));
          else out.set(f.url, new Error(`фото не получено ни напрямую (${f.error.message}), ни через ретранслятор (${it ? `HTTP ${it.status}${it.error ? `, ${it.error}` : ''}` : 'нет ответа'})`));
        }
      } catch (error) {
        for (const f of part) out.set(f.url, new Error(`фото не получено: ${f.error.message}; ретранслятор: ${error.message}`));
      }
    }
  } else {
    for (const f of failed) out.set(f.url, f.error);
  }
  return out;
}

module.exports = {
  KaspiCardError,
  fetchImages,
  fetchProduct,
  htmlToText,
  isKaspiImage,
  maxImageUrl,
  parseCode,
  parseHtml,
  productUrl,
  relayStatus,
  workerConfigured,
  __test: { jsonAfter, ldProduct, fieldsOf, relayCall },
};
