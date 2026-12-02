// Подмена цен из раздела «Демпинг» (grants-book-kaspi-assistant) в готовый Kaspi XML.
//
// Главное правило: демпинг никогда не ломает прайс. Любая проблема с фидом
// (нет секрета, таймаут, 401, 5xx, битый JSON, mode !== "live") или с результатом
// подмены → возвращается исходный XML байт в байт.
//
// Ожидаемый ответ фида:
//   { "mode": "live", "prices": { "SKU1": 1990, "SKU2": 2450 } }
// или  { "mode": "live", "prices": [ { "sku": "SKU1", "price": 1990 }, ... ] }

export const DEFAULT_DEMPING_FEED_URL = 'https://grants-book-kaspi-assistant.vercel.app/api/demping?op=feed';
export const DEMPING_FEED_TIMEOUT_MS = 3000;
const MAX_LOGGED_ITEMS = 100;

// <offer ...>…</offer> (самозакрывающиеся <offer …/> не трогаем)
const OFFER_RE = /<offer\b([^>]*)(?<!\/)>([\s\S]*?)<\/offer>/g;
const SKU_ATTR_RE = /\bsku\s*=\s*"([^"]*)"/;
const PRICE_RE = /(<price>)([^<]*)(<\/price>)/g;
const CITYPRICES_RE = /<cityprices\b[^>]*>[\s\S]*?<\/cityprices>/g;
const CITYPRICE_RE = /(<cityprice\b[^>]*>)([^<]*)(<\/cityprice>)/g;

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeXmlAttr = (s) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => XML_ENTITIES[e]);

// Тот же способ подсчёта, что и в api/kaspi.js.
export const countOffers = (xml) => (xml.match(/<offer /g) || []).length;

// Цена из фида: только целое > 0 (число или строка из цифр).
export function parseFeedPrice(v) {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v > 0 ? v : null;
  if (typeof v === 'string' && /^[1-9]\d{0,14}$/.test(v.trim())) return Number(v.trim());
  return null;
}

// prices → Map<sku, сырое значение>. null, если формат не распознан.
export function normalizeFeedPrices(prices) {
  const map = new Map();
  if (Array.isArray(prices)) {
    for (const item of prices) {
      if (!item || typeof item !== 'object') continue;
      const sku = String(item.sku ?? '').trim();
      if (sku) map.set(sku, item.price);
    }
    return map;
  }
  if (prices && typeof prices === 'object') {
    for (const [key, value] of Object.entries(prices)) {
      const sku = key.trim();
      if (sku) map.set(sku, value);
    }
    return map;
  }
  return null;
}

// Подмена цен в офферах из priceMap. Остальной XML не трогается.
// Возвращает { xml, applied: [{sku, from, to}], skipped: [{sku, reason}], notFound: [sku] }.
export function applyDempingPrices(xml, priceMap) {
  const applied = [];
  const skipped = [];
  const found = new Set();

  const out = xml.replace(OFFER_RE, (block, attrs, body) => {
    const m = SKU_ATTR_RE.exec(attrs);
    if (!m) return block;
    const sku = decodeXmlAttr(m[1]).trim();
    if (!priceMap.has(sku)) return block;
    found.add(sku);

    const raw = priceMap.get(sku);
    const next = parseFeedPrice(raw);
    if (next === null) {
      skipped.push({ sku, reason: `invalid price ${JSON.stringify(raw)}` });
      return block;
    }

    // Все текущие цены оффера: <price> и каждая <cityprice> внутри <cityprices>.
    const current = [];
    for (const pm of body.matchAll(PRICE_RE)) current.push(pm[2]);
    for (const cps of body.matchAll(CITYPRICES_RE)) {
      for (const cm of cps[0].matchAll(CITYPRICE_RE)) current.push(cm[2]);
    }
    if (!current.length) {
      skipped.push({ sku, reason: 'offer has no <price>/<cityprices>' });
      return block;
    }
    for (const value of current) {
      const t = value.trim();
      if (!/^[1-9]\d*$/.test(t)) {
        skipped.push({ sku, reason: `original price ${JSON.stringify(value)} is not a positive integer` });
        return block;
      }
      const orig = Number(t);
      // 50% ≤ next/orig ≤ 150%, без дробной арифметики
      if (next * 2 < orig || next * 2 > orig * 3) {
        skipped.push({ sku, reason: `new price ${next} outside 50-150% of ${orig}` });
        return block;
      }
    }

    const newBody = body
      .replace(PRICE_RE, (_, open, __, close) => open + next + close)
      .replace(CITYPRICES_RE, (cps) => cps.replace(CITYPRICE_RE, (_, open, __, close) => open + next + close));
    applied.push({ sku, from: Number(current[0].trim()), to: next });
    return '<offer' + attrs + '>' + newBody + '</offer>';
  });

  const notFound = [...priceMap.keys()].filter((sku) => !found.has(sku));
  return { xml: out, applied, skipped, notFound };
}

// Итоговая проверка: число офферов и закрывающий тег должны совпасть с исходным XML.
export function verifyIntegrity(original, modified) {
  if (typeof modified !== 'string') return 'result is not a string';
  if (!modified.includes('</kaspi_catalog>')) return 'missing </kaspi_catalog>';
  const a = countOffers(original);
  const b = countOffers(modified);
  if (a !== b) return `offer count changed: ${a} -> ${b}`;
  const ca = (original.match(/<\/offer>/g) || []).length;
  const cb = (modified.match(/<\/offer>/g) || []).length;
  if (ca !== cb) return `</offer> count changed: ${ca} -> ${cb}`;
  return null;
}

// Применить уже полученный ответ фида к XML. Не бросает исключений.
// status: ok | skipped | error
export function applyDempingFeed(xml, feed) {
  const unchanged = (status, error) => ({ xml, status, applied: 0, skipped: [], notFound: [], error });
  try {
    if (!feed || typeof feed !== 'object' || Array.isArray(feed)) return unchanged('error', 'feed is not a JSON object');
    if (feed.mode !== 'live') return unchanged('skipped', `mode=${JSON.stringify(feed.mode)}`);
    const priceMap = normalizeFeedPrices(feed.prices);
    if (!priceMap) return unchanged('error', 'feed.prices is missing or invalid');

    const result = applyDempingPrices(xml, priceMap);
    const integrityError = verifyIntegrity(xml, result.xml);
    if (integrityError) return unchanged('error', 'integrity check failed: ' + integrityError);

    return {
      xml: result.xml,
      status: 'ok',
      applied: result.applied.length,
      skipped: result.skipped,
      notFound: result.notFound,
      error: null,
    };
  } catch (e) {
    return unchanged('error', e instanceof Error ? e.message : String(e));
  }
}

export async function fetchDempingFeed({ url, secret, timeoutMs = DEMPING_FEED_TIMEOUT_MS, fetchImpl = fetch }) {
  const r = await fetchImpl(url, {
    cache: 'no-store',
    headers: { Authorization: 'Bearer ' + secret, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error('feed HTTP ' + r.status);
  const text = await r.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('feed returned invalid JSON');
  }
}

// Секрет без пробелов по краям; внутри — только видимые ASCII-символы (без пробелов и переносов).
const SECRET_RE = /^[\x21-\x7E]+$/;

// Убирает секрет из любого текста, который может попасть в лог.
function redact(text, secrets) {
  let out = String(text);
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.split(s).join('***');
  }
  return out;
}

// Полный цикл: запрос фида → подмена → проверка → лог. Никогда не бросает исключений
// и при любой проблеме возвращает исходный XML.
export async function runDemping(xml, { env = process.env, fetchImpl = fetch, logger = console } = {}) {
  let outcome;
  const rawSecret = String(env.DEMPING_FEED_SECRET ?? '');
  const secret = rawSecret.trim();
  try {
    const url = env.DEMPING_FEED_URL || DEFAULT_DEMPING_FEED_URL;
    if (!secret) {
      outcome = { xml, status: 'error', applied: 0, skipped: [], notFound: [], error: 'DEMPING_FEED_SECRET is not set' };
    } else if (!SECRET_RE.test(secret)) {
      outcome = {
        xml, status: 'error', applied: 0, skipped: [], notFound: [],
        error: 'DEMPING_FEED_SECRET contains spaces, line breaks or non-ASCII characters',
      };
    } else {
      const feed = await fetchDempingFeed({ url, secret, fetchImpl });
      outcome = applyDempingFeed(xml, feed);
    }
  } catch (e) {
    const msg = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'feed timeout' : (e?.message || String(e));
    outcome = { xml, status: 'error', applied: 0, skipped: [], notFound: [], error: msg };
  }
  if (outcome.error) outcome.error = redact(outcome.error, [rawSecret, secret, ...rawSecret.split(/\s+/)]);

  try {
    for (const s of outcome.skipped.slice(0, MAX_LOGGED_ITEMS)) {
      logger.warn(`[DEMPING] skip ${s.sku}: ${s.reason}`);
    }
    if (outcome.skipped.length > MAX_LOGGED_ITEMS) {
      logger.warn(`[DEMPING] …and ${outcome.skipped.length - MAX_LOGGED_ITEMS} more skipped`);
    }
    if (outcome.notFound.length) {
      logger.warn(`[DEMPING] ${outcome.notFound.length} SKU not in XML: ${outcome.notFound.slice(0, 20).join(', ')}`);
    }
    const line = `[DEMPING] status=${outcome.status} applied=${outcome.applied} skipped=${outcome.skipped.length}` +
      (outcome.error ? ` reason=${outcome.error}` : '');
    if (outcome.status === 'error') logger.error(line);
    else logger.log(line);
  } catch {
    // логирование не должно влиять на ответ
  }
  return outcome;
}
