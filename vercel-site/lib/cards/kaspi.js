'use strict';

// Kaspi Shop content API (product cards). The token never leaves the server.
//   GET  /shop/api/products/classification/categories
//   GET  /shop/api/products/classification/attributes?c={category}
//   GET  /shop/api/products/classification/attribute/values?c={category}&a={attribute}
//   GET  /shop/api/products/import/schema
//   POST /shop/api/products/import                  (Content-Type: text/plain, body: JSON array)
//   GET  /shop/api/products/import?i={code}         upload status
//   GET  /shop/api/products/import/result?i={code}  per-product result
// Responses are normalised defensively: Kaspi wraps some lists ({data: [...]}) and not others.

const { cached } = require('./cache');
const { russianTitle } = require('./mapping');

const HOST = 'https://kaspi.kz';
const DAY = 86400;

function token() {
  return String(process.env.KASPI_API_TOKEN || process.env.KASPI_API_KEY || '').trim();
}

function configured() {
  return Boolean(token());
}

class KaspiError extends Error {
  constructor(message, status = 0, body = null) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function call(path, { method = 'GET', body, contentType, timeout = 10000, signal } = {}) {
  const t = token();
  if (!t) {
    const err = new KaspiError('KASPI_API_TOKEN не настроен');
    err.code = 'not_configured';
    throw err;
  }
  const headers = { 'X-Auth-Token': t, Accept: 'application/json' };
  if (body != null) headers['Content-Type'] = contentType || 'application/json';
  const r = await fetch(HOST + path, {
    method,
    headers,
    body: body == null ? undefined : body,
    cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (!r.ok) {
    const msg = (json && (json.message || json.error || (json.errors && JSON.stringify(json.errors)))) || text.slice(0, 300) || r.statusText;
    throw new KaspiError(`Kaspi ${r.status}: ${msg}`, r.status, json || text.slice(0, 2000));
  }
  return json != null ? json : text;
}

function list(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    for (const k of ['data', 'items', 'content', 'values', 'attributes', 'categories']) {
      if (Array.isArray(value[k])) return value[k];
    }
  }
  return [];
}

function normCategory(c) {
  if (typeof c === 'string') return { code: c, title: c };
  return { code: String(c.code || c.id || ''), title: String(c.title || c.name || c.code || '') };
}

function bool(v) {
  return v === true || v === 'true' || v === 1;
}

function normAttribute(a) {
  const type = String(a.type || a.valueType || 'string').toLowerCase();
  return {
    code: String(a.code || a.id || ''),
    title: String(a.title || a.name || a.displayName || a.label || a.nameRu || a.titleRu || a.description || a.code || ''),
    type,
    multiValued: bool(a.multiValued),
    mandatory: bool(a.mandatory),
    restricted: a.restricted == null ? null : bool(a.restricted),
  };
}

function normValue(v) {
  if (typeof v === 'string' || typeof v === 'number') return { code: String(v), name: String(v) };
  return { code: String(v.code != null ? v.code : v.id != null ? v.id : v.name), name: String(v.name || v.title || v.value || v.code || '') };
}

async function categories({ signal } = {}) {
  return cached('kaspi:categories', DAY, async () =>
    list(await call('/shop/api/products/classification/categories', { signal, timeout: 15000 })).map(normCategory).filter((c) => c.code));
}

async function attributeValues(category, attribute, { signal, timeout = 6000 } = {}) {
  return cached(`kaspi:values:${category}:${attribute}`, DAY, async () => {
    const q = new URLSearchParams({ c: category, a: attribute });
    try {
      return list(await call(`/shop/api/products/classification/attribute/values?${q}`, { signal, timeout })).map(normValue).filter((v) => v.code);
    } catch (error) {
      if (error.status === 400 || error.status === 404) return []; // not a dictionary attribute
      throw error;
    }
  });
}

const DICT_TYPES = new Set(['enum', 'list', 'dictionary', 'select']);
const NON_DICT_TYPES = new Set(['number', 'boolean', 'integer', 'double', 'float']);
const FULL = globalThis.__GB_KASPI_ATTRS_FULL || (globalThis.__GB_KASPI_ATTRS_FULL = new Map());

// Attributes with their dictionary values. Values are fetched in parallel until `deadline`
// (ms from now); attributes whose values did not arrive in time are marked `pending` and the
// result is `partial` — a repeated call continues, because every value list is cached 24 h.
async function attributesInfo(category, { deadline = 15000, signal } = {}) {
  if (!category) return { attributes: [], partial: false, stats: {} };
  const hit = FULL.get(category);
  if (hit && hit.exp > Date.now()) return { attributes: hit.attributes, partial: false, stats: { cached: true } };
  const started = Date.now();
  const raw = await cached(`kaspi:attributes:${category}`, DAY, async () => {
    const q = new URLSearchParams({ c: category });
    const rawList = list(await call(`/shop/api/products/classification/attributes?${q}`, { signal }));
    console.log(`[cards] Kaspi атрибуты ${category}: ${rawList.length} шт., пример ${JSON.stringify(rawList[0] || null).slice(0, 400)}`);
    return rawList.map(normAttribute).filter((a) => a.code);
  });
  const attrs = raw.map((a) => ({ ...a, title: russianTitle(a), kaspiTitle: a.title }));
  const knowsRestricted = attrs.some((a) => a.restricted != null) || attrs.some((a) => DICT_TYPES.has(a.type));
  const probe = attrs.filter((a) => a.restricted === true || DICT_TYPES.has(a.type) || (!knowsRestricted && !NON_DICT_TYPES.has(a.type)));
  attrs.forEach((a) => { a.values = []; a.dictionary = false; });
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), Math.max(1000, deadline - (Date.now() - started)));
  const both = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  let failed = 0;
  let pending = 0;
  let i = 0;
  const worker = async () => {
    while (i < probe.length) {
      const a = probe[i++];
      if (both.aborted) { a.pending = true; pending += 1; continue; }
      try {
        a.values = await attributeValues(category, a.code, { signal: both });
        a.dictionary = a.values.length > 0;
      } catch (error) {
        if (both.aborted) { a.pending = true; pending += 1; } else { failed += 1; a.valuesError = error.message; }
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(12, probe.length) }, worker));
  } finally {
    clearTimeout(timer);
  }
  const partial = pending > 0;
  if (!partial && !failed) FULL.set(category, { attributes: attrs, exp: Date.now() + DAY * 1000 });
  return { attributes: attrs, partial, stats: { total: attrs.length, probed: probe.length, pending, failed, knowsRestricted } };
}

async function attributes(category, options) {
  return (await attributesInfo(category, options)).attributes;
}

async function schema() {
  return cached('kaspi:import-schema', DAY, () => call('/shop/api/products/import/schema'));
}

// Kaspi docs say text/plain; retry as application/json if Kaspi rejects the content type.
async function importProducts(products) {
  const body = JSON.stringify(products);
  try {
    return await call('/shop/api/products/import', { method: 'POST', body, contentType: 'text/plain', timeout: 20000 });
  } catch (error) {
    if (![400, 406, 415].includes(error.status)) throw error;
    return call('/shop/api/products/import', { method: 'POST', body, contentType: 'application/json', timeout: 15000 });
  }
}

async function importStatus(code) {
  return call(`/shop/api/products/import?i=${encodeURIComponent(code)}`);
}

async function importResult(code) {
  return call(`/shop/api/products/import/result?i=${encodeURIComponent(code)}`);
}

module.exports = {
  KaspiError,
  attributeValues,
  attributes,
  attributesInfo,
  categories,
  configured,
  importProducts,
  importResult,
  importStatus,
  schema,
  __test: { list, normAttribute, normCategory, normValue },
};
