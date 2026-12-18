'use strict';

// «🏷 NTIN»: тело заявки НКТ (POST /products/requests) из данных товара. Чистые функции, без сети.
//   oktru / tnved — у самого похожего товара того же типа из поиска НКТ; для книг по умолчанию
//                   ОКТРУ 1028-0001-0001-100008367 («Печатные книги»), ТН ВЭД 4901990000.
//   country      — ISO alpha-2 (KZ, RU, CN), не название страны.
//   measure      — ОКЕИ 796 (штука) или 839 (комплект — наборы и многотомники), quantity 1.
//   gtin         — только настоящий ISBN книги (сгенерированные 978-601 отсеивает codes.realIsbn до сюда).
//   Атрибуты с isGov не передаются. Код «Наименование производителя» берётся из схемы по nameRu.

const BOOK_OKTRU = '1028-0001-0001-100008367';
const BOOK_TNVED = '4901990000';
const UNIT_PIECE = '796';
const UNIT_SET = '839';

const COUNTRIES = [
  ['KZ', /казахстан|қазақстан|kazakhstan/i], ['RU', /росси|russia|рф\b/i], ['CN', /кита|china|қытай/i], ['BY', /беларус|белорус|belarus/i],
  ['UZ', /узбек|uzbek/i], ['KG', /кыргыз|киргиз|kyrgyz/i], ['UA', /украин|ukrain/i], ['TR', /турци|turkey|türkiye/i],
  ['US', /сша|соединенные штаты|united states|usa/i], ['GB', /великобритани|англи|united kingdom|\buk\b/i], ['DE', /германи|germany/i],
  ['FR', /франци|france/i], ['IT', /итали|italy/i], ['ES', /испани|spain/i], ['PL', /польш|poland/i], ['LV', /латви|latvia/i],
  ['LT', /литв|lithuania/i], ['EE', /эстони|estonia/i], ['IN', /инди[яи]|india/i], ['KR', /коре|korea/i], ['JP', /япони|japan/i],
  ['AM', /армени|armenia/i], ['AZ', /азербайджан|azerbaijan/i], ['GE', /грузи|georgia/i], ['TJ', /таджик|tajik/i], ['FI', /финлянд|finland/i],
  ['CZ', /чехи|czech/i], ['SG', /сингапур|singapore/i], ['VN', /вьетнам|vietnam/i], ['MY', /малайзи|malaysia/i], ['TH', /таиланд|тайланд|thailand/i],
];

function countryCode(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return '';
  if (/^[A-Z]{2}$/.test(s)) return s;
  if (/^[a-z]{2}$/.test(s)) return s.toUpperCase();
  for (const [code, re] of COUNTRIES) if (re.test(s)) return code;
  return '';
}

const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').replace(/^["«»\s]+|["«»\s]+$/g, '').trim();

// Название книги без автора: «Булгаков М.: Мастер и Маргарита» / «Мастер и Маргарита, Булгаков М. А.» → «Мастер и Маргарита».
function bookTitle(name, author) {
  let s = clean(name).replace(/^(?:книга|кітап)\s*[:.\-–—]\s*/i, '');
  const sn = clean(author).split(/[\s,.]+/).find((w) => w.length >= 3) || '';
  if (sn) {
    const low = sn.toLowerCase();
    const colon = s.match(/^([^:]{2,80}):\s*(.+)$/);
    if (colon && colon[1].toLowerCase().includes(low)) s = colon[2];
    const parts = s.split(/\s*[,|/]\s*/);
    if (parts.length > 1 && parts.slice(1).join(' ').toLowerCase().includes(low)) s = parts[0];
  }
  return clean(s);
}

// «Булгаков Михаил Афанасьевич» → «Булгаков М. А.»; уже короткий — как есть. Несколько авторов — первый.
function shortAuthor(author) {
  const first = clean(String(author || '').split(/[,;]/)[0]);
  const w = first.split(' ').filter(Boolean);
  if (w.length < 2) return first;
  if (w.slice(1).every((x) => /^[A-ZА-ЯЁӘҒҚҢӨҰҮҺІ]\.?$/i.test(x) || /^[A-ZА-ЯЁ]\.[A-ZА-ЯЁ]\.?$/i.test(x))) return first;
  return `${w[0]} ${w.slice(1, 3).map((x) => `${x[0].toUpperCase()}.`).join(' ')}`;
}

function isSet(name) {
  return /(^|[^а-яё])(комплект|набор)([^а-яё]|$)|в\s*\d+\s*(томах|книгах|частях)|(^|\s)\d+\s*(тома|томов|книги|книг)([^а-яё]|$)|многотомн/i.test(String(name || ''));
}

function isKazakh(language, title) {
  if (/казах|қазақ|kazakh|kk\b/i.test(String(language || ''))) return true;
  return /[әғқңөұүһі]/i.test(String(title || ''));
}

// Названия для заявки. nameKk — готовый перевод (ИИ) или шаблон «"…" кітабы».
function names(product, { nameKk = '' } = {}) {
  const book = product.isBook !== false;
  const author = shortAuthor(product.author);
  const title = book ? bookTitle(product.title || product.name, product.author) : clean(product.title || product.name);
  if (!book) {
    return { name_ru: title, name_kk: clean(nameKk) || title, short_name_ru: title.slice(0, 120), short_name_kk: (clean(nameKk) || title).slice(0, 120) };
  }
  const kk = isKazakh(product.language, title);
  const kkTitle = kk ? title : clean(nameKk) || title;
  return {
    name_ru: `Книга «${title}»${author ? `, ${author}` : ''}`,
    name_kk: `«${kkTitle}» кітабы${author ? `, ${author}` : ''}`,
    short_name_ru: title.slice(0, 120),
    short_name_kk: kkTitle.slice(0, 120),
  };
}

function manufacturerCode(schema) {
  const hit = (Array.isArray(schema) ? schema : []).find((a) => /наименование производителя|производитель/i.test(a.nameRu) && !a.isGov);
  return hit ? hit.code : '';
}

const LABELS = {
  oktru: 'Категория ОКТРУ', name_ru: 'Название (рус)', name_kk: 'Название (каз)', short_name_ru: 'Краткое название (рус)', short_name_kk: 'Краткое название (каз)',
  country: 'Страна (ISO, напр. RU)', tnved: 'ТН ВЭД', measure_unit: 'Единица измерения (ОКЕИ)', brand: 'Бренд / издательство', manufacturer: 'Производитель',
};

// → { body, missing:[{code,label}], needCategory, fields }
// product: { sku, name, title, author, publisher, brand, language, country, isbn, isBook }
// similar: { categoryCode, tnved, country, measureUnit } — похожий товар из НКТ (может быть null)
// overrides: поля, введённые вручную (имеют приоритет)
function buildRequest(product, { similar = null, overrides = {}, schema = null, nameKk = '' } = {}) {
  const o = overrides || {};
  const book = product.isBook !== false;
  const n = names(product, { nameKk: o.name_kk || nameKk });
  const fields = {
    oktru: clean(o.oktru) || (similar && similar.categoryCode) || (book ? BOOK_OKTRU : ''),
    tnved: clean(o.tnved).replace(/\D/g, '') || (similar && similar.tnved) || (book ? BOOK_TNVED : ''),
    country: countryCode(o.country) || countryCode(product.country) || countryCode(similar && similar.country),
    measure_unit: clean(o.measure_unit) || (isSet(product.title || product.name) ? UNIT_SET : UNIT_PIECE),
    name_ru: clean(o.name_ru) || n.name_ru,
    name_kk: clean(o.name_kk) || n.name_kk,
    short_name_ru: clean(o.short_name_ru) || n.short_name_ru,
    short_name_kk: clean(o.short_name_kk) || n.short_name_kk,
    brand: clean(o.brand) || clean(product.publisher) || clean(product.brand),
    manufacturer: clean(o.manufacturer) || clean(product.publisher) || clean(product.brand),
    article: clean(product.sku),
    gtin: /^\d{13}$/.test(String(o.gtin || '')) ? String(o.gtin) : /^\d{13}$/.test(String(product.isbn || '')) ? String(product.isbn) : '',
  };
  const mfr = manufacturerCode(schema);
  const attributes = [
    { code: 'name_ru', value: fields.name_ru },
    { code: 'name_kk', value: fields.name_kk },
    { code: 'short_name_ru', value: fields.short_name_ru },
    { code: 'short_name_kk', value: fields.short_name_kk },
    fields.country && { code: 'country', value: fields.country },
    fields.tnved && { code: 'tnved', value: fields.tnved },
    { code: 'measure', attributes: [{ code: 'measure_unit', value: fields.measure_unit }, { code: 'quantity', value: '1' }] },
    fields.brand && { code: 'brand', value: fields.brand },
    fields.manufacturer && mfr && { code: mfr, value: fields.manufacturer },
    fields.article && { code: 'article', value: fields.article },
    fields.gtin && { code: 'gtin', value: fields.gtin },
  ].filter(Boolean);
  const gov = new Set((Array.isArray(schema) ? schema : []).filter((a) => a.isGov).map((a) => a.code));
  const safe = attributes.filter((a) => !gov.has(a.code));
  const missing = [];
  for (const code of ['name_ru', 'name_kk', 'short_name_ru', 'short_name_kk', 'country', 'tnved']) if (!fields[code]) missing.push({ code, label: LABELS[code] });
  // Обязательные по схеме, которые мы не заполнили.
  const filled = new Set(['measure', 'measure_unit', 'quantity', ...safe.map((a) => a.code)]);
  for (const a of Array.isArray(schema) ? schema : []) {
    if (!a.isRequired || a.isGov || a.parent || filled.has(a.code)) continue;
    if (a.code === mfr && !fields.manufacturer) { missing.push({ code: 'manufacturer', label: LABELS.manufacturer }); continue; }
    if (a.code === 'brand' && !fields.brand) { missing.push({ code: 'brand', label: LABELS.brand }); continue; }
    if (a.code === 'gtin' || a.code === 'article') continue;
    missing.push({ code: a.code, label: a.nameRu || a.code });
  }
  const body = { oktru: fields.oktru, autoPublication: true, isGov: false, attributes: safe };
  return { body, fields, missing, needCategory: !fields.oktru };
}

// Тело заявки + фото (после загрузки) для PUT /products/requests/{id}.
function withImages(body, fileNames) {
  const files = (fileNames || []).filter(Boolean).map((fileName) => ({ fileName, imageType: 'front' }));
  return files.length ? { ...body, imageFiles: files } : body;
}

module.exports = { BOOK_OKTRU, BOOK_TNVED, LABELS, UNIT_PIECE, UNIT_SET, bookTitle, buildRequest, countryCode, isKazakh, isSet, manufacturerCode, names, shortAuthor, withImages };
