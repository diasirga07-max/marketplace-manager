'use strict';

// Клиент API продавца Wildberries для раздела «Kaspi → WB» (lib/cards/kaspi-wb-service.js).
// Хосты и форматы — по официальной спецификации WB (dev.wildberries.ru, «Работа с товарами»):
//   Контент:        https://content-api.wildberries.ru
//     GET  /content/v2/object/all?name=&limit=          предметы (поиск по подстроке)
//     GET  /content/v2/object/charcs/{subjectId}        характеристики предмета
//                                                       charcType: 1 — массив строк, 4 — число, 0 — не используется;
//                                                       existNamedField: true — передаётся отдельным полем, не в characteristics
//     POST /content/v2/cards/upload                     создание карточек (асинхронно, до 30 мин)
//     POST /content/v2/cards/error/list                 несозданные карточки: items[].vendorCodes + errors{vendorCode: [текст]}
//     POST /content/v2/get/cards/list                   мои карточки (filter.textSearch — артикул продавца / WB / баркод)
//     POST /content/v3/media/save {nmId, data:[ссылки]} фото по ссылкам (новый набор заменяет старый)
//     GET  /content/v2/cards/limits                     лимиты на создание карточек
//   Цены и скидки:  https://discounts-prices-api.wildberries.ru
//     GET  /api/v2/list/goods/filter?limit=1            валюта цен кабинета (currencyIsoCode4217)
// Токен — WB_CONTENT_TOKEN (или WB_API_TOKEN), заголовок `Authorization: <токен>`. Нужна категория «Контент»;
// для определения валюты — ещё «Цены и скидки» (необязательно). Токен не логируется и не уходит в браузер.
// Лимит «Контента» — 100 запросов в минуту с интервалом 600 мс: запросы идут по одному, с паузой 650 мс.

const CONTENT = 'https://content-api.wildberries.ru';
const PRICES = 'https://discounts-prices-api.wildberries.ru';
const TIMEOUT_MS = 20_000;
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

class WbApiError extends Error {
  constructor(message, { status = 0, code = 'wb_api' } = {}) {
    super(message);
    this.name = 'WbApiError';
    this.status = status;
    this.code = code;
  }
}

function token() {
  return String(process.env.WB_CONTENT_TOKEN || process.env.WB_API_TOKEN || '').trim();
}

function configured() {
  return Boolean(token());
}

function status() {
  return configured() ? 'токен WB задан' : 'нет WB_CONTENT_TOKEN';
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function short(s, n = 300) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

// {error, errorText, additionalErrors} → текст; additionalErrors бывает строкой, объектом или массивом.
function bodyError(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return '';
  const text = (v) => {
    if (v == null || v === '' || v === false) return '';
    if (typeof v === 'string' || typeof v === 'number') return String(v);
    if (Array.isArray(v)) return v.map(text).filter(Boolean).join('; ');
    if (typeof v === 'object') return Object.entries(v).map(([k, x]) => { const t = text(x); return t ? (k === 'error' || k === 'string' ? t : `${k}: ${t}`) : ''; }).filter(Boolean).join('; ');
    return '';
  };
  const parts = [text(body.errorText || body.title || body.message || body.detail), text(body.additionalErrors)].filter(Boolean);
  return [...new Set(parts)].join(' — ');
}

function statusMessage(s) {
  if (s === 401) return 'WB: токен неверный, просрочен или без категории «Контент» (401)';
  if (s === 403) return 'WB: нет доступа (403) — проверьте категории токена';
  if (s === 404) return 'WB: метод не найден (404)';
  if (s === 413) return 'WB: запрос слишком большой (413)';
  if (s === 429) return 'WB: слишком много запросов (429) — подождите минуту';
  return `WB: HTTP ${s}`;
}

function retryDelay(response, attempt) {
  const h = (name) => Number(response && response.headers && typeof response.headers.get === 'function' ? response.headers.get(name) : NaN);
  const sec = [h('x-ratelimit-retry'), h('retry-after'), h('x-ratelimit-reset')].find((x) => Number.isFinite(x) && x >= 0);
  return Math.min(6000, sec != null ? sec * 1000 + 200 : 1500 * (attempt + 1));
}

async function request(base, path, { method = 'GET', params, body, fetchImpl = fetch, timeoutMs = TIMEOUT_MS, retries = 2 } = {}) {
  const key = token();
  if (!key) throw new WbApiError('Токен WB не задан: добавьте WB_CONTENT_TOKEN в переменные окружения Vercel', { code: 'not_configured' });
  const url = new URL(base + path);
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let response;
    let raw = '';
    try {
      const headers = { Authorization: key, Accept: 'application/json' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      response = await fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
      raw = await response.text();
    } catch (error) {
      const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      last = new WbApiError(timeout ? `WB не ответил за ${Math.round(timeoutMs / 1000)} с` : `WB недоступен: ${short(error && error.message, 120)}`, { code: 'wb_unavailable' });
      if (attempt < retries) { await sleep(1500 * (attempt + 1)); continue; }
      throw last;
    }
    let json = null;
    if (raw && /^\s*[[{]/.test(raw)) { try { json = JSON.parse(raw); } catch { json = null; } }
    if (!response.ok) {
      const detail = json ? bodyError(json) : '';
      last = new WbApiError(detail ? `${statusMessage(response.status)}: ${short(detail)}` : statusMessage(response.status), { status: response.status, code: response.status === 401 || response.status === 403 ? 'wb_auth' : 'wb_api' });
      if (RETRYABLE.has(response.status) && attempt < retries) { await sleep(retryDelay(response, attempt)); continue; }
      throw last;
    }
    if (!raw) return {};
    if (!json) throw new WbApiError(`WB вернул не JSON (HTTP ${response.status})`, { status: response.status });
    if (json.error === true) throw new WbApiError(`WB: ${short(bodyError(json) || 'ошибка без описания')}`, { status: response.status, code: 'wb_rejected' });
    return json;
  }
  throw last || new WbApiError('WB: неизвестная ошибка');
}

// Один запрос за раз на инстанс, пауза между запросами (лимит «Контента»: интервал 600 мс).
const QUEUE = globalThis.__GB_WB_CONTENT_QUEUE || (globalThis.__GB_WB_CONTENT_QUEUE = { tail: Promise.resolve(), lastAt: 0 });

function serial(base, path, options = {}, pauseMs = 650) {
  const run = async () => {
    const wait = QUEUE.lastAt + pauseMs - Date.now();
    if (QUEUE.lastAt && wait > 0) await sleep(wait);
    try { return await request(base, path, options); } finally { QUEUE.lastAt = Date.now(); }
  };
  const result = QUEUE.tail.then(run, run);
  QUEUE.tail = result.catch(() => {});
  return result;
}

const content = (path, options) => serial(CONTENT, path, options, options && options.pauseMs != null ? options.pauseMs : 650);

// ---------- справочники ----------

// → [{ id, name, parentId, parentName }]
async function subjects({ name = '', limit = 60, ...options } = {}) {
  const q = String(name || '').trim().slice(0, 100);
  const body = await content('/content/v2/object/all', { params: { name: q, limit: Math.min(1000, Math.max(1, Number(limit) || 60)), locale: 'ru' }, ...options });
  return (Array.isArray(body.data) ? body.data : []).map((s) => ({
    id: Number(s.subjectID) || 0,
    name: String(s.subjectName || ''),
    parentId: Number(s.parentID) || 0,
    parentName: String(s.parentName || ''),
  })).filter((s) => s.id && s.name);
}

// → [{ id, name, required, unit, maxCount, type: 'strings'|'number'|'unused', popular, named }]
async function charcs(subjectId, options = {}) {
  const id = Number(subjectId);
  if (!(id > 0)) throw new WbApiError('Не выбран предмет WB', { code: 'bad_request' });
  const body = await content(`/content/v2/object/charcs/${id}`, { params: { locale: 'ru' }, ...options });
  return (Array.isArray(body.data) ? body.data : []).map((c) => ({
    id: Number(c.charcID) || 0,
    name: String(c.name || '').trim(),
    subjectName: String(c.subjectName || ''),
    required: Boolean(c.required),
    unit: String(c.unitName || '').trim(),
    maxCount: Number(c.maxCount) || 0,
    type: Number(c.charcType) === 4 ? 'number' : Number(c.charcType) === 0 ? 'unused' : 'strings',
    popular: Boolean(c.popular),
    named: Boolean(c.existNamedField),
  })).filter((c) => c.id && c.name);
}

// ---------- карточки ----------

async function upload(cards, options = {}) {
  if (!Array.isArray(cards) || !cards.length) throw new WbApiError('Нет карточек для отправки', { code: 'bad_request' });
  return content('/content/v2/cards/upload', { method: 'POST', body: cards, retries: 0, timeoutMs: 30_000, ...options });
}

// Мои карточки по тексту (артикул продавца / артикул WB / баркод) → [{ nmId, vendorCode, title, subjectId, subjectName, photos, skus, updatedAt }]
async function findCards(text, options = {}) {
  const body = await content('/content/v2/get/cards/list', {
    method: 'POST',
    params: { locale: 'ru' },
    body: { settings: { cursor: { limit: 100 }, filter: { textSearch: String(text || '').trim(), withPhoto: -1 } } },
    ...options,
  });
  return (Array.isArray(body.cards) ? body.cards : []).map((c) => ({
    nmId: Number(c.nmID) || 0,
    vendorCode: String(c.vendorCode || ''),
    title: String(c.title || ''),
    brand: String(c.brand || ''),
    subjectId: Number(c.subjectID) || 0,
    subjectName: String(c.subjectName || ''),
    photos: (Array.isArray(c.photos) ? c.photos : []).map((p) => p && (p.big || p.c516x688 || p.square)).filter(Boolean),
    skus: (Array.isArray(c.sizes) ? c.sizes : []).flatMap((s) => (Array.isArray(s && s.skus) ? s.skus : [])).map(String),
    updatedAt: String(c.updatedAt || ''),
  })).filter((c) => c.nmId);
}

// Несозданные карточки с ошибками (свежие пакеты первыми) → [{ batchUUID, vendorCodes, errors: {vendorCode: [текст]}, updatedAt }]
async function errorList({ limit = 100, ...options } = {}) {
  const body = await content('/content/v2/cards/error/list', {
    method: 'POST',
    params: { locale: 'ru' },
    body: { cursor: { limit: Math.min(100, Math.max(1, Number(limit) || 100)) }, order: { ascending: false } },
    ...options,
  });
  const items = body && body.data && Array.isArray(body.data.items) ? body.data.items : Array.isArray(body.data) ? body.data : [];
  return items.map((x) => {
    // старый формат: { vendorCode, errors: [..], updatedAt }
    if (x && x.vendorCode && Array.isArray(x.errors)) return { batchUUID: '', vendorCodes: [String(x.vendorCode)], errors: { [x.vendorCode]: x.errors.map(String) }, updatedAt: String(x.updatedAt || '') };
    const errors = {};
    for (const [vc, list] of Object.entries((x && x.errors) || {})) errors[vc] = (Array.isArray(list) ? list : [list]).map(String);
    return { batchUUID: String((x && x.batchUUID) || ''), vendorCodes: (Array.isArray(x && x.vendorCodes) ? x.vendorCodes : Object.keys(errors)).map(String), errors, updatedAt: String((x && x.updatedAt) || '') };
  });
}

async function mediaSave(nmId, urls, options = {}) {
  const id = Number(nmId);
  if (!(id > 0)) throw new WbApiError('Нет артикула WB (nmID) для загрузки фото', { code: 'bad_request' });
  const data = (Array.isArray(urls) ? urls : []).map(String).filter((u) => /^https:\/\//i.test(u)).slice(0, 30);
  if (!data.length) throw new WbApiError('Нет ссылок на фото', { code: 'bad_request' });
  return content('/content/v3/media/save', { method: 'POST', body: { nmId: id, data }, retries: 1, ...options });
}

async function limits(options = {}) {
  const body = await content('/content/v2/cards/limits', options);
  const d = (body && body.data) || {};
  return { free: Number(d.freeLimits) || 0, paid: Number(d.paidLimits) || 0 };
}

// Валюта цен кабинета (по любому моему товару). Нужна категория «Цены и скидки»; товаров нет → ''.
async function currency(options = {}) {
  const body = await serial(PRICES, '/api/v2/list/goods/filter', { params: { limit: 1 }, ...options }, 650);
  const list = body && body.data && Array.isArray(body.data.listGoods) ? body.data.listGoods : [];
  return list.length ? String(list[0].currencyIsoCode4217 || '').toUpperCase() : '';
}

module.exports = {
  WbApiError, configured, status, subjects, charcs, upload, findCards, errorList, mediaSave, limits, currency,
  __test: { bodyError, request, QUEUE },
};
