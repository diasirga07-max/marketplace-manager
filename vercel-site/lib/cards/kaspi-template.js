'use strict';

// Kaspi Excel template «Учебники и пособия» (lib/cards/template/schoolbooks.xlsm, скачан из кабинета 01.01.2027).
// Sheet «attributes»: row 1 — kind and whether the field is mandatory, row 2 — code, row 3 — title, data from row 4.
// Sheet «values»: allowed values; its column title = the title of the field.
// The file is filled by adding rows to the sheet XML, everything else (macros, lists, styles) stays byte for byte.

const fs = require('node:fs');
const path = require('node:path');
const zip = require('./zip');
const mapping = require('./mapping');

const FILE = path.join(__dirname, 'template', 'schoolbooks.xlsm');
const FILE_NAME = 'Schoolbooks-and-study-guides-import-template.xlsm';
const ATTR_SHEET = 'xl/worksheets/sheet2.xml';
const VALUES_SHEET = 'xl/worksheets/sheet3.xml';
const MAX_PHOTOS = 5; // the template takes up to 5 images per product
const MAX_TEXT = 255;
const MAX_DESCRIPTION = 7000;
const MIN_DESCRIPTION = 100;
const NO_BRAND = 'Noname';
const OWN = new Set(['merchant_sku', 'name', 'brand', 'image_code', 'youtube_id', 'image_urls', 'description', 'weight']);

const unescape = (s) => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
// eslint-disable-next-line no-control-regex
const escape = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function cells(xml) {
  const out = [];
  for (const m of xml.matchAll(/<c r="([A-Z]+)(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const inner = m[3] || '';
    const text = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unescape(t[1])).join('') || unescape((inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || '');
    out.push({ col: m[1], row: Number(m[2]), text });
  }
  return out;
}

let CACHE = null;
function load() {
  if (CACHE) return CACHE;
  const files = zip.read(fs.readFileSync(FILE));
  const text = (name) => files.find((f) => f.name === name).data.toString('utf8');
  const head = cells(text(ATTR_SHEET));
  const lists = new Map();
  const titles = new Map();
  for (const c of cells(text(VALUES_SHEET))) {
    if (c.row === 1) { titles.set(c.col, c.text); lists.set(c.text, []); } else if (c.text !== '') lists.get(titles.get(c.col)).push(c.text);
  }
  const columns = head.filter((c) => c.row === 2).map((c) => {
    const about = (head.find((x) => x.col === c.col && x.row === 1) || {}).text || '';
    const title = (head.find((x) => x.col === c.col && x.row === 3) || {}).text || c.text;
    return {
      col: c.col,
      code: c.text,
      title,
      mandatory: /(^|[^е])обязательное/.test(about.replace(/необязательное/g, '')),
      kind: /множество значений/.test(about) ? 'many' : /одно значение/.test(about) ? 'one' : 'text',
      values: OWN.has(c.text) ? [] : lists.get(title) || [],
    };
  });
  const brands = new Map();
  for (const b of lists.get('Бренд') || []) if (!brands.has(mapping.norm(b))) brands.set(mapping.norm(b), b);
  CACHE = { files, columns, attributes: columns.filter((c) => !OWN.has(c.code)), brands, category: (lists.get('category') || [])[0] || '' };
  return CACHE;
}

// Only a brand from the template list is accepted by Kaspi; anything else becomes «Noname».
function brand(name) {
  return load().brands.get(mapping.norm(name)) || NO_BRAND;
}

// The same field has different codes: API «Books*Author», template «Books*Harakteristiki.books*author».
const tailOf = (code) => String(code).split('*').pop().toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^genre.*/, 'genre');

// Kaspi API attribute of a template column: the same code, the same last part of the code, otherwise the same title.
function attrOf(col, attrs) {
  const code = col.code.toLowerCase();
  return attrs.find((a) => a.code.toLowerCase() === code)
    || attrs.find((a) => tailOf(a.code) && tailOf(a.code) === tailOf(col.code))
    || attrs.find((a) => mapping.norm(a.title) === mapping.norm(col.title) || mapping.norm(a.kaspiTitle) === mapping.norm(col.title))
    || null;
}

// Категория без Excel-шаблона: те же колонки, но из характеристик Kaspi API.
const columnsOf = (attrs) => attrs.map((a) => ({
  code: a.code, title: a.title || a.code, mandatory: Boolean(a.mandatory), kind: !a.dictionary ? 'text' : a.multiValued ? 'many' : 'one',
  values: a.dictionary ? a.values.map((v) => oneLine(v.kaspiName || v.name)) : [],
}));

const oneLine = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

function allowed(col, text) {
  const n = mapping.norm(text);
  return col.values.find((v) => mapping.norm(v) === n) || '';
}

// Card (with Kaspi value codes in attributes) → one template row.
// → { row: { <code>: text }, missing: [{ code, title }] } — missing: empty or not allowed mandatory fields.
function rowFor(card, attrs, { description = card.description, columns = load().attributes } = {}) {
  const row = {
    merchant_sku: oneLine(card.sku),
    name: oneLine(card.title).slice(0, MAX_TEXT),
    brand: brand(card.brand),
    image_code: oneLine(card.sku),
    description: oneLine(description).slice(0, MAX_DESCRIPTION),
  };
  const missing = [];
  for (const col of columns) {
    const a = attrOf(col, attrs);
    const raw = (card.attributes || {})[a ? a.code : col.code];
    const names = (Array.isArray(raw) ? raw : [raw]).filter((v) => v != null && v !== '').map((v) => {
      const d = a && a.dictionary ? (a.values || []).find((x) => x.code === String(v)) : null;
      return oneLine(d ? d.kaspiName || d.name : v);
    });
    const ok = col.kind === 'text' ? names : names.map((n) => allowed(col, n)).filter(Boolean);
    const value = col.kind === 'one' ? ok[0] || '' : ok.join(', '); // the template macro joins values with «, »
    if (value) row[col.code] = col.kind === 'text' ? value.slice(0, MAX_TEXT) : value;
    else if (col.mandatory) missing.push({ code: col.code, title: col.title });
  }
  if (row.description.length < MIN_DESCRIPTION) missing.push({ code: 'description', title: `Описание (минимум ${MIN_DESCRIPTION} символов)` });
  return { row, missing };
}

// rows → the template file with these products from row 4 on.
function fill(rows) {
  const t = load();
  if (!rows.length) throw new Error('Нет товаров для шаблона');
  if (rows.length > 998) throw new Error('В шаблон помещается до 998 товаров');
  const xml = rows.map((row, i) => {
    const n = i + 4;
    const body = t.columns.filter((c) => row[c.code]).map((c) => `<c r="${c.col}${n}" s="8" t="inlineStr"><is><t xml:space="preserve">${escape(row[c.code])}</t></is></c>`).join('');
    return `<row r="${n}">${body}</row>`;
  }).join('\n');
  const last = t.columns[t.columns.length - 1].col;
  return zip.write(t.files.map((f) => {
    if (f.name !== ATTR_SHEET) return f;
    const src = f.data.toString('utf8');
    return { name: f.name, data: Buffer.from(src.replace('</sheetData>', () => `${xml}\n</sheetData>`).replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:${last}${rows.length + 3}"/>`)) };
  }));
}

module.exports = { FILE_NAME, MAX_PHOTOS, NO_BRAND, attrOf, brand, columnsOf, fill, load, rowFor };
