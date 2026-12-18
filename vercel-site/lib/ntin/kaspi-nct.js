'use strict';

// Запись штрихкода НКТ в Kaspi:
//   POST https://kaspi.kz/shop/api/v2/nct
//   Content-Type: application/vnd.api+json, X-Auth-Token: <KASPI_API_TOKEN>
//   {"items":[{"masterSku":"<SKU>","barcode":"<NTIN>"}]}  → { merchantUid, items:[{ masterSku, barcode, status }] }
// Не больше 50 товаров за запрос. Токен — та же переменная, что у заказов (KASPI_API_TOKEN, запасные KASPI_TOKEN / KASPI_API_KEY).

const BASE = String(process.env.KASPI_API_BASE_URL || 'https://kaspi.kz/shop/api/v2').replace(/\/$/, '');
const BATCH = 50;
const TIMEOUT_MS = 30_000;

const STATUS = Object.freeze({
  OK: 'OK',
  ALREADY_ADDED: 'ALREADY_ADDED',
  NOT_FOUND: 'NOT_FOUND',
  FOUND_MULTIPLE: 'FOUND_MULTIPLE',
  INCORRECT_BARCODE: 'INCORRECT_BARCODE',
  MASTER_SKU_NOT_FOUND: 'MASTER_SKU_NOT_FOUND',
  EMPTY_MASTER_SKU: 'EMPTY_MASTER_SKU',
  NON_UNIQUE_MASTER_SKU: 'NON_UNIQUE_MASTER_SKU',
});

const ACCESS_TEXT = 'Kaspi отказал в доступе к записи штрихкодов. Kaspi разрешает указывать штрихкоды только партнёрам с подключённой Kaspi Кассой — проверьте подключение Kaspi Кассы в кабинете продавца и права токена Kaspi API.';

function token(env = process.env) {
  return String(env.KASPI_API_TOKEN || env.KASPI_TOKEN || env.KASPI_API_KEY || '').trim();
}

function configured() {
  return Boolean(token());
}

function redact(text) {
  const t = token();
  let s = String(text || '');
  if (t) s = s.split(t).join('***');
  return s.replace(/X-Auth-Token\s*[:=]\s*\S+/gi, 'X-Auth-Token: ***');
}

function body(items) {
  return { items: items.map((x) => ({ masterSku: String(x.masterSku), barcode: String(x.barcode) })) };
}

class KaspiNctError extends Error {
  constructor(message, status = 0, code = '') {
    super(message);
    this.name = 'KaspiNctError';
    this.status = status;
    this.code = code;
  }
}

// Одна пачка (≤ 50) → [{ masterSku, barcode, status }]
async function sendBatch(items, { fetchImpl = fetch } = {}) {
  const t = token();
  if (!t) throw new KaspiNctError('KASPI_API_TOKEN не задан в Vercel', 0, 'not_configured');
  if (items.length > BATCH) throw new KaspiNctError(`Не больше ${BATCH} товаров за запрос`);
  let r;
  try {
    r = await fetchImpl(`${BASE}/nct`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/vnd.api+json', Accept: 'application/vnd.api+json, application/json', 'X-Auth-Token': t },
      body: JSON.stringify(body(items)),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new KaspiNctError(timeout ? 'Kaspi не ответил за 30 с' : `Kaspi недоступен: ${redact(error && error.message).slice(0, 160)}`, 0, 'network');
  }
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (r.status === 401 || r.status === 403) throw new KaspiNctError(ACCESS_TEXT, r.status, 'access');
  if (!r.ok) {
    const msg = json && (json.message || json.error || (json.errors && JSON.stringify(json.errors).slice(0, 300)));
    if (/касс|kassa|cashbox|not allowed|forbidden|доступ/i.test(String(msg || text))) throw new KaspiNctError(ACCESS_TEXT, r.status, 'access');
    throw new KaspiNctError(redact(`Kaspi ${r.status}: ${String(msg || text || r.statusText).slice(0, 300)}`), r.status);
  }
  const out = (json && Array.isArray(json.items) ? json.items : (json && json.data && Array.isArray(json.data.items) ? json.data.items : []))
    .map((x) => ({ masterSku: String(x.masterSku || ''), barcode: String(x.barcode || ''), status: String(x.status || '') }));
  return { merchantUid: json && json.merchantUid ? String(json.merchantUid) : '', items: out };
}

function chunks(items, size = BATCH) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// Что делать с ответом Kaspi по одному товару.
function interpret(status) {
  switch (status) {
    case STATUS.OK:
    case STATUS.ALREADY_ADDED:
      return { state: 'done', text: 'Готово ✅' };
    case STATUS.NOT_FOUND:
      return { state: 'retry', text: 'Kaspi ещё не видит этот код в НКТ — повторю (до 3 суток)' };
    case STATUS.FOUND_MULTIPLE:
      return { state: 'error', text: 'Несколько карточек на код — нужен NTIN, а не GTIN' };
    case STATUS.INCORRECT_BARCODE:
      return { state: 'error', text: 'Kaspi: код не 8–14 символов — ошибка в данных' };
    case STATUS.MASTER_SKU_NOT_FOUND:
    case STATUS.EMPTY_MASTER_SKU:
    case STATUS.NON_UNIQUE_MASTER_SKU:
      return { state: 'sku', text: `Проверь артикул (${status})` };
    default:
      return { state: 'error', text: `Kaspi: неизвестный ответ ${status || '(пусто)'}` };
  }
}

module.exports = { ACCESS_TEXT, BATCH, KaspiNctError, STATUS, body, chunks, configured, interpret, redact, sendBatch };
