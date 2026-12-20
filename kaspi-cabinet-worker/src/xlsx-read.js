'use strict';

// Минимальное чтение .xlsx без зависимостей: zip (central directory, stored / deflate) →
// xl/sharedStrings.xml + первый лист xl/worksheets/sheet*.xml → строки как массивы значений.
// Нужен для файла «Скачать файл с артикулами моих товаров» (кабинет Kaspi, #/barcodes/upload):
// колонки «Артикул» и «Штрихкод (от 8 до 14 цифр)».

const zlib = require('node:zlib');

function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('xlsx: не zip-файл');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n += 1) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('xlsx: битый каталог zip');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    files.set(name, { method, data: buf.subarray(start, start + size) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return (name) => {
    const f = files.get(name);
    if (!f) return null;
    if (f.method === 0) return f.data.toString('utf8');
    if (f.method === 8) return zlib.inflateRawSync(f.data).toString('utf8');
    throw new Error(`xlsx: сжатие ${f.method} не поддерживается`);
  };
}

const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&amp;/g, '&');

const texts = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unxml(m[1])).join('');

function colIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref || '');
  if (!letters) return -1;
  let n = 0;
  for (const ch of letters[0]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// buffer → [[...ячейки строки 1], [...строки 2], …] первого листа.
function readXlsx(buffer) {
  const read = unzip(Buffer.from(buffer));
  const shared = [];
  const ss = read('xl/sharedStrings.xml');
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(texts(m[1]));
  let sheetName = 'xl/worksheets/sheet1.xml';
  const wb = read('xl/workbook.xml');
  const rels = read('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    const first = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(wb);
    const rel = first && new RegExp(`<Relationship\\b[^>]*Id="${first[1]}"[^>]*Target="([^"]+)"`).exec(rels);
    if (rel) sheetName = rel[1].startsWith('/') ? rel[1].slice(1) : `xl/${rel[1].replace(/^\.\//, '')}`;
  }
  const sheet = read(sheetName);
  if (!sheet) throw new Error('xlsx: нет листа');
  const rows = [];
  for (const rm of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
    const row = [];
    for (const cm of (rm[1] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const body = cm[2] || '';
      const ref = (/\br="([A-Z]+\d+)"/.exec(attrs) || [])[1];
      const type = (/\bt="([^"]+)"/.exec(attrs) || [])[1] || '';
      const v = (/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1];
      let value = '';
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = texts(body);
      else if (v != null) value = unxml(v);
      const i = ref ? colIndex(ref) : row.length;
      while (row.length < i) row.push('');
      row[i] = value;
    }
    rows.push(row);
  }
  return rows;
}

// Строки файла «артикулы моих товаров» → [{ sku, barcode|null }].
function barcodeRows(rows) {
  const header = (rows[0] || []).map((x) => String(x || '').toLowerCase());
  const skuCol = header.findIndex((h) => /артикул|sku/.test(h));
  const codeCol = header.findIndex((h) => /штрих|barcode|ntin|gtin/.test(h));
  if (skuCol < 0 || codeCol < 0) throw new Error(`xlsx: нет колонок «Артикул» и «Штрихкод» (${header.join(' | ').slice(0, 160)})`);
  const out = [];
  for (const row of rows.slice(1)) {
    const sku = String(row[skuCol] ?? '').trim();
    if (!sku) continue;
    const raw = String(row[codeCol] ?? '').replace(/\s+/g, '');
    out.push({ sku, barcode: /^\d{8,14}$/.test(raw) ? raw : null });
  }
  return out;
}

module.exports = { barcodeRows, readXlsx };
