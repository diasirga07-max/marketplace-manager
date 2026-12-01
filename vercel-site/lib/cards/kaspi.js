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

async function call(path, { method = 'GET', body, contentType, timeout = 20000 } = {}) {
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
    signal: AbortSignal.timeout(timeout),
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
    title: String(a.title || a.name || a.displayName || a.code || ''),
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

async function categories() {
  return cached('kaspi:categories', DAY, async () =>
    list(await call('/shop/api/products/classification/categories')).map(normCategory).filter((c) => c.code));
}

async function attributeValues(category, attribute) {
  return cached(`kaspi:values:${category}:${attribute}`, DAY, async () => {
    const q = new URLSearchParams({ c: category, a: attribute });
    try {
      return list(await call(`/shop/api/products/classification/attribute/values?${q}`)).map(normValue).filter((v) => v.code);
    } catch (error) {
      if (error.status === 400 || error.status === 404) return []; // not a dictionary attribute
      throw error;
    }
  });
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

const DICT_TYPES = new Set(['enum', 'list', 'dictionary', 'select']);

// Attributes with their dictionary values (if any). When Kaspi says nothing about which
// attributes are dictionaries, every non-numeric/boolean attribute is probed for values.
async function attributes(category) {
  return cached(`kaspi:attributes-full:${category}`, DAY, async () => {
    const q = new URLSearchParams({ c: category });
    const attrs = list(await call(`/shop/api/products/classification/attributes?${q}`)).map(normAttribute).filter((a) => a.code);
    const knowsRestricted = attrs.some((a) => a.restricted != null) || attrs.some((a) => DICT_TYPES.has(a.type));
    await mapLimit(attrs, 6, async (a) => {
      const isDict = a.restricted === true || DICT_TYPES.has(a.type);
      const maybe = !knowsRestricted && !['number', 'boolean', 'integer', 'double', 'float'].includes(a.type);
      a.values = isDict || maybe ? await attributeValues(category, a.code) : [];
      a.dictionary = a.values.length > 0;
    });
    return attrs;
  });
}

async function schema() {
  return cached('kaspi:import-schema', DAY, () => call('/shop/api/products/import/schema'));
}

// Kaspi docs say text/plain; retry as application/json if Kaspi rejects the content type.
async function importProducts(products) {
  const body = JSON.stringify(products);
  try {
    return await call('/shop/api/products/import', { method: 'POST', body, contentType: 'text/plain', timeout: 60000 });
  } catch (error) {
    if (![400, 406, 415].includes(error.status)) throw error;
    return call('/shop/api/products/import', { method: 'POST', body, contentType: 'application/json', timeout: 60000 });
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
  categories,
  configured,
  importProducts,
  importResult,
  importStatus,
  schema,
  __test: { list, normAttribute, normCategory, normValue },
};
