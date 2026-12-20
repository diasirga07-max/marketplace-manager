'use strict';

// Национальный каталог товаров (nationalcatalog.kz).
//   Официальный Open API (ключ NKT_API_KEY, заголовок X-API-KEY):
//     GET  /gwp/portal/api/v2/products/{gtin}                 карточки по GTIN (массив PortalProductDto)
//     GET  /gwp/portal/api/v1/products/requests/attributes    схема базовых атрибутов (кэш на сутки)
//     POST /gwp/portal/api/v1/products/requests               создать заявку → { id }
//     PUT  /gwp/portal/api/v1/products/requests/{id}          полное тело заявки
//     POST /gwp/portal/api/v1/storage/{id}/upload?imageType=front   фото (multipart, поле file, ≤ 5 МБ)
//     PUT  /gwp/portal/api/v1/products/requests/{id}/moderation
//     PUT  /gwp/portal/api/v1/products/requests/{id}/publish
//     GET  /gwp/portal/api/v1/products/requests/{id}/status
//     GET  /gwp/portal/api/v1/products/requests/{id}/duplicates
//     POST /gwp/portal/api/v1/products/requests/{id}/duplicate-decision   { decision, ntin? }
//   Ошибки: { code, message } с HTTP 400 / 401 / 422 / 500.
//   Публичный поиск сайта (без ключа, НЕ Open API — может измениться): см. searchPublic() ниже, он один.
//
// Не чаще 2 запросов в секунду (на инстанс). 429 и 5xx — повтор через 1 с, 3 с, 10 с.
// Ключ не попадает ни в журнал, ни в ответы сайта.
// NTIN_NKT_VIA_WORKER=1 — все запросы идут через kaspi-cabinet-worker (POST /nkt), если с серверов Vercel НКТ недоступен.

const { kaspiWorkerSecret } = require('../kaspi-worker-secret');

const HOST = 'https://nationalcatalog.kz';
const V1 = '/gwp/portal/api/v1';
const V2 = '/gwp/portal/api/v2';
const SEARCH_PATH = '/gw/search/api/v1/search';
const MIN_INTERVAL_MS = 500; // ≤ 2 запросов в секунду
const RETRY_DELAYS = [1000, 3000, 10000];
const TIMEOUT_MS = 20_000;
const SCHEMA_TTL_MS = 24 * 3600_000;

const STATE = globalThis.__GB_NTIN_NKT || (globalThis.__GB_NTIN_NKT = { last: 0, queue: Promise.resolve(), schema: null, schemaAt: 0 });

class NktError extends Error {
  constructor(message, { status = 0, code = '', body = null } = {}) {
    super(message);
    this.name = 'NktError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

function apiKey(env = process.env) {
  return String(env.NKT_API_KEY || '').trim();
}

function configured() {
  return Boolean(apiKey());
}

function viaWorker(env = process.env) {
  if (!/^(1|true|yes)$/i.test(String(env.NTIN_NKT_VIA_WORKER || '').trim())) return null;
  const url = String(env.KASPI_WORKER_URL || '').trim().replace(/\/+$/, '');
  const secret = kaspiWorkerSecret(env);
  return url && secret ? { url, secret } : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Очередь с паузой: каждый следующий запрос стартует не раньше, чем через 500 мс после предыдущего
// (≤ 2 запросов в секунду), но не ждёт, пока предыдущий ответит — иначе медленный ответ НКТ тормозил всё.
function throttled(fn) {
  const slot = STATE.queue.then(async () => {
    const wait = STATE.last + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    STATE.last = Date.now();
  });
  STATE.queue = slot.catch(() => {});
  return slot.then(fn);
}

function short(text, n = 300) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function redact(text) {
  const key = apiKey();
  let s = String(text || '');
  if (key) s = s.split(key).join('***');
  return s.replace(/X-API-KEY\s*[:=]\s*\S+/gi, 'X-API-KEY: ***');
}

function errorMessage(status, json, text) {
  const m = json && (json.message || json.error || json.detail || json.title);
  const code = json && json.code ? `${json.code}: ` : '';
  if (status === 401) return 'НКТ 401: ключ API не принят — проверьте NKT_API_KEY в Vercel';
  if (status === 403) return `НКТ 403: нет доступа${m ? ` — ${short(m, 200)}` : ''}`;
  return `НКТ ${status}: ${code}${short(m || text || 'ошибка', 300)}`;
}

// Один HTTP-запрос (через воркер или напрямую). → { status, json, text }
async function rawRequest({ method, path, headers, body, form, timeoutMs }) {
  const worker = viaWorker();
  if (worker) {
    const payload = { method, path, headers, json: body === undefined ? undefined : body };
    if (form) payload.file = { name: form.fileName, type: form.type, base64: Buffer.from(form.bytes).toString('base64') };
    const r = await fetch(`${worker.url}/nkt`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${worker.secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs + 5000),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.ok === false) throw new NktError(`Воркер НКТ: ${short((j && j.error) || `HTTP ${r.status}`, 200)}`, { status: 0 });
    let json = null;
    try { json = j.text ? JSON.parse(j.text) : null; } catch { json = null; }
    return { status: Number(j.status) || 0, json, text: String(j.text || '') };
  }
  const init = { method, headers: { ...headers }, cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) };
  if (form) {
    const fd = new FormData();
    fd.append('file', new Blob([form.bytes], { type: form.type || 'image/jpeg' }), form.fileName || 'front.jpg');
    init.body = fd;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const r = await fetch(HOST + path, init);
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: r.status, json, text };
}

// Запрос с очередью и повторами. auth=false — публичный поиск (ключ не отправляется).
async function request(method, path, { body, form, auth = true, timeoutMs = TIMEOUT_MS, retries = RETRY_DELAYS, okStatuses = [] } = {}) {
  if (auth && !configured()) throw new NktError('NKT_API_KEY не задан в Vercel', { code: 'not_configured' });
  const headers = { Accept: 'application/json' };
  if (auth) headers['X-API-KEY'] = apiKey();
  let last = null;
  for (let attempt = 0; attempt <= retries.length; attempt += 1) {
    let res;
    try {
      res = await throttled(() => rawRequest({ method, path, headers, body, form, timeoutMs }));
    } catch (error) {
      if (error instanceof NktError) throw error;
      const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      last = new NktError(timeout ? `НКТ не ответил за ${Math.round(timeoutMs / 1000)} с` : `НКТ недоступен: ${short(redact(error && error.message), 160)}`, { status: 0, code: 'network' });
      if (attempt < retries.length) { await sleep(retries[attempt]); continue; }
      throw last;
    }
    if ((res.status >= 200 && res.status < 300) || okStatuses.includes(res.status)) return res;
    last = new NktError(redact(errorMessage(res.status, res.json, res.text)), { status: res.status, code: (res.json && res.json.code) || '', body: res.json || short(res.text, 1000) });
    if ((res.status === 429 || res.status >= 500) && attempt < retries.length) { await sleep(retries[attempt]); continue; }
    throw last;
  }
  throw last || new NktError('НКТ: ошибка');
}

// ---------- карточки ----------

function list(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    for (const k of ['items', 'content', 'data', 'products']) if (Array.isArray(value[k])) return value[k];
    if (value.ntin || value.gtin) return [value];
  }
  return [];
}

function attr(item, code) {
  const a = (Array.isArray(item && item.attributes) ? item.attributes : []).find((x) => x && x.code === code);
  if (!a) return '';
  const v = a.value != null ? a.value : a.valueRu;
  return v == null ? '' : String(v);
}

function ts(value) {
  if (value == null || value === '') return 0;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  const n = Number(value);
  if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : 0;
}

// Карточка НКТ (официальный API или публичный поиск) → единый вид.
function normalizeCard(c) {
  const cat = Array.isArray(c.categoryAncestors) ? [...c.categoryAncestors].sort((a, b) => (a.level || 0) - (b.level || 0)) : [];
  const leaf = cat[cat.length - 1];
  return {
    id: c.id != null ? String(c.id) : '',
    ntin: String(c.ntin || ''),
    gtin: String(c.gtin || ''),
    nameRu: String(c.nameRu || '').replace(/\s+/g, ' ').trim(),
    nameKk: String(c.nameKk || '').replace(/\s+/g, ' ').trim(),
    shortNameRu: String(c.shortNameRu || '').replace(/\s+/g, ' ').trim(),
    category: String(c.categoryNameRuL4 || (leaf && leaf.nameRu) || ''),
    categoryCode: String(c.fullCategoryCode || c.categoryCodeL4 || (leaf && leaf.code) || ''),
    tnved: attr(c, 'tnved'),
    country: attr(c, 'country'),
    measureUnit: attr(c, 'measure_unit'),
    brand: attr(c, 'brand'),
    manufacturer: attr(c, 'a4282e5d'),
    baseNtin: c.baseNtin ? String(c.baseNtin) : '',
    status: c.status != null ? String(c.status) : c.productStatus != null ? String(c.productStatus) : '',
    active: c.isActive === false || c.active === false ? false : !/archiv|delet|block|inactive|cancel/i.test(String(c.status || c.productStatus || '')),
    updatedAt: ts(c.updatedDate || c.updatedAt || c.createdDate || c.createdAt),
    url: c.id != null ? `https://nationalcatalog.kz/product/${c.id}` : '',
  };
}

// Официальный API: карточки по GTIN (13 цифр). 404 → [].
async function byGtin(gtin) {
  const code = String(gtin || '');
  if (!/^\d{13}$/.test(code)) throw new NktError('GTIN должен быть ровно 13 цифр', { code: 'bad_gtin' });
  const res = await request('GET', `${V2}/products/${code}`, { okStatuses: [404] });
  if (res.status === 404) return [];
  return list(res.json).map(normalizeCard);
}

// Публичный поиск сайта nationalcatalog.kz. НЕ часть Open API: если формат поменяется — менять только здесь.
async function searchPublic(query, { size = 20, page = 0 } = {}) {
  const q = String(query || '').trim();
  if (!q) return { items: [], total: 0 };
  const res = await request('POST', SEARCH_PATH, {
    auth: false,
    body: { query: q, withAttributesFilter: false, withCategoriesFilter: false, attributes: {}, baseNtin: null, page, size, sort: 'relevance' },
  });
  const j = res.json || {};
  return { items: list(j.items || j).map(normalizeCard), total: Number(j.pageInfo && j.pageInfo.totalSize) || 0 };
}

// Из нескольких карточек по одному GTIN: активная с самой поздней датой изменения. Не выбрать однозначно → null.
function pickLatest(cards) {
  const active = cards.filter((c) => c.ntin && c.active);
  if (active.length === 1) return active[0];
  if (!active.length) return null;
  const sorted = [...active].sort((a, b) => b.updatedAt - a.updatedAt);
  if (!sorted[0].updatedAt || sorted[0].updatedAt === sorted[1].updatedAt) return null;
  return sorted[0];
}

// ---------- схема атрибутов ----------

function flattenSchema(items, out = []) {
  for (const a of list(items)) {
    if (!a || !a.code) continue;
    out.push({
      code: String(a.code),
      nameRu: String(a.nameRu || ''),
      dataType: String(a.dataType || ''),
      isRequired: a.isRequired === true,
      isGov: a.isGov === true,
      dictionaryCode: a.dictionaryCode || '',
      maxLength: Number(a.maxLength) || 0,
      pattern: a.pattern || '',
      parent: '',
    });
    if (Array.isArray(a.attributes) && a.attributes.length) {
      const start = out.length;
      flattenSchema(a.attributes, out);
      for (let i = start; i < out.length; i += 1) if (!out[i].parent) out[i].parent = String(a.code);
    }
  }
  return out;
}

async function schema({ force = false } = {}) {
  if (!force && STATE.schema && Date.now() - STATE.schemaAt < SCHEMA_TTL_MS) return STATE.schema;
  const res = await request('GET', `${V1}/products/requests/attributes`);
  STATE.schema = flattenSchema(res.json);
  STATE.schemaAt = Date.now();
  return STATE.schema;
}

function setSchema(value, at = Date.now()) {
  STATE.schema = value;
  STATE.schemaAt = at;
}

// ---------- заявки ----------

async function createRequest(body) {
  const res = await request('POST', `${V1}/products/requests`, { body });
  const id = res.json && (res.json.id != null ? res.json.id : res.json.requestId);
  if (id == null) throw new NktError('НКТ не вернул номер заявки', { body: res.json });
  return String(id);
}

async function updateRequest(id, body) {
  await request('PUT', `${V1}/products/requests/${encodeURIComponent(id)}`, { body });
}

async function uploadImage(id, { bytes, type = 'image/jpeg', fileName = 'front.jpg', imageType = 'front' }) {
  if (!bytes || !bytes.length) throw new NktError('Пустое фото');
  if (bytes.length > 5 * 1024 * 1024) throw new NktError('Фото больше 5 МБ');
  const res = await request('POST', `${V1}/storage/${encodeURIComponent(id)}/upload?imageType=${encodeURIComponent(imageType)}`, { form: { bytes, type, fileName }, timeoutMs: 40_000 });
  const j = res.json;
  const name = typeof j === 'string' ? j : j && (j.fileName || j.name || j.file || (j.data && j.data.fileName));
  return String(name || res.text || '').replace(/^"|"$/g, '').trim();
}

async function toModeration(id) {
  await request('PUT', `${V1}/products/requests/${encodeURIComponent(id)}/moderation`);
}

async function publish(id) {
  await request('PUT', `${V1}/products/requests/${encodeURIComponent(id)}/publish`);
}

async function status(id) {
  const res = await request('GET', `${V1}/products/requests/${encodeURIComponent(id)}/status`);
  const j = res.json || {};
  return {
    code: String(j.code || ''),
    value: String(j.value || ''),
    ntinCode: j.ntinCode ? String(j.ntinCode) : '',
    productUrl: String(j.productUrl || ''),
    comment: String(j.comment || ''),
    reason: String(j.reason || ''),
    nextAction: j.nextAction || null,
    revisionDetails: Array.isArray(j.revisionDetails) ? j.revisionDetails.map((d) => ({ attributeCode: String(d.attributeCode || ''), value: d.value == null ? '' : String(d.value), comment: String(d.comment || '') })) : [],
    photoModeration: j.photoModeration || null,
  };
}

async function duplicates(id) {
  const res = await request('GET', `${V1}/products/requests/${encodeURIComponent(id)}/duplicates`);
  return list(res.json).map((d) => ({
    orderNumber: d.orderNumber != null ? d.orderNumber : null,
    name: String(d.name || ''),
    brand: String(d.brand || ''),
    gtin: String(d.gtin || ''),
    ntin: String(d.ntin || ''),
    similarity: Number(d.similarity) || 0,
  }));
}

async function duplicateDecision(id, decision, ntin) {
  const body = decision === 'USE_EXISTING' ? { decision, ntin: String(ntin || '') } : { decision: 'CONTINUE' };
  await request('POST', `${V1}/products/requests/${encodeURIComponent(id)}/duplicate-decision`, { body });
}

module.exports = {
  HOST,
  NktError,
  byGtin,
  configured,
  createRequest,
  duplicateDecision,
  duplicates,
  normalizeCard,
  pickLatest,
  publish,
  request,
  schema,
  searchPublic,
  setSchema,
  status,
  toModeration,
  updateRequest,
  uploadImage,
  viaWorker,
  __test: { STATE, flattenSchema, redact, throttled, ts },
};
