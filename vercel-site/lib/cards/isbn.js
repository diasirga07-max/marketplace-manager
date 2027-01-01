'use strict';

// ISBN for book cards copied from Wildberries.
// Order: 1) ISBN from the WB characteristics → 2) search by title/author on an open book
// database (Google Books, hard limit 2 s) → 3) generated ISBN-13 of the Kazakhstan group:
//   978 (prefix) · 601 (Kazakhstan) · 4 digits publisher · 2 digits edition · check digit = 13 digits.
// Check digit: the first 12 digits are multiplied by 1 and 3 in turn, summed,
// (10 − sum mod 10), and 10 becomes 0.

const LOOKUP_TIMEOUT = 2000;
const KZ_PREFIX = '978601';

function check13(d12) {
  const s = String(d12);
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += Number(s[i]) * (i % 2 ? 3 : 1);
  const r = 10 - (sum % 10);
  return r === 10 ? 0 : r;
}

function valid13(d) {
  return /^97[89]\d{10}$/.test(d) && check13(d.slice(0, 12)) === Number(d[12]);
}

function valid10(d) {
  if (!/^\d{9}[\dX]$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i += 1) sum += (d[i] === 'X' ? 10 : Number(d[i])) * (10 - i);
  return sum % 11 === 0;
}

// One raw value → a valid ISBN-13 (digits only) or ''. ISBN-10 is converted to 978…
function normalize(raw) {
  const d = String(raw || '').toUpperCase().replace(/[^\dX]/g, '');
  if (d.length === 13 && valid13(d)) return d;
  if (d.length === 10 && valid10(d)) {
    const twelve = `978${d.slice(0, 9)}`;
    return `${twelve}${check13(twelve)}`;
  }
  return '';
}

// First valid ISBN inside a text that may hold several («978-5-…, 978-5-…»).
function extract(text) {
  const s = String(text || '');
  const candidates = s.match(/(?:97[89][\s-]?)?(?:\d[\s-]?){9}[\dXx]/g) || [];
  for (const c of candidates) {
    const n = normalize(c);
    if (n) return n;
  }
  return '';
}

function fromOptions(options) {
  for (const o of Array.isArray(options) ? options : []) {
    if (/isbn/i.test(String(o && o.name || ''))) {
      const n = extract(o.value);
      if (n) return n;
    }
  }
  return '';
}

function format(isbn) {
  const d = String(isbn || '');
  if (!/^\d{13}$/.test(d)) return d;
  if (d.startsWith(KZ_PREFIX)) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6, 10)}-${d.slice(10, 12)}-${d[12]}`;
  return d;
}

// Generated ISBN-13 of the Kazakhstan group that is not in `taken` (digits only).
function generate(taken = new Set(), random = Math.random) {
  for (let i = 0; i < 1000; i += 1) {
    const body = String(Math.floor(random() * 1e6)).padStart(6, '0');
    const twelve = `${KZ_PREFIX}${body}`;
    const isbn = `${twelve}${check13(twelve)}`;
    if (!taken.has(isbn)) return isbn;
  }
  throw new Error('Не удалось сгенерировать свободный ISBN');
}

// WB book: subject «Книги…» / «Книжная продукция», or the card already has an ISBN.
function isBookWb(wb) {
  const w = wb || {};
  return /книг|книж/i.test(`${w.subject || ''} ${w.subjectRoot || ''}`) || Boolean(fromOptions(w.options));
}

function words(s) {
  return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9әғқңөұүһі ]+/gi, ' ').split(/\s+/).filter((w) => w.length > 2);
}

// Share of the found title's words that are present in the WB title.
function titleMatch(found, wbTitle) {
  const a = words(found);
  const b = new Set(words(wbTitle));
  if (!a.length || !b.size) return 0;
  return a.filter((w) => b.has(w)).length / a.length;
}

function authorFrom(options) {
  const o = (Array.isArray(options) ? options : []).find((x) => /^автор/i.test(String(x && x.name || '')));
  return o ? String(o.value || '').split(/[;,]/)[0].trim() : '';
}

// Search by title (+ author) on Google Books. Never longer than 2 s, never throws: '' when not found.
async function lookup({ title, author }, { timeout = LOOKUP_TIMEOUT, fetchImpl = fetch } = {}) {
  const t = String(title || '').replace(/[«»"]/g, '').split(/[.!?|(]/)[0].trim().slice(0, 120);
  if (!t) return '';
  const q = `intitle:${t}${author ? ` inauthor:${author}` : ''}`;
  const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=5&printType=books&fields=items(volumeInfo(title,authors,industryIdentifiers))`;
  try {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(timeout), cache: 'no-store' });
    if (!r.ok) return '';
    const json = await r.json();
    for (const item of (json && json.items) || []) {
      const v = item && item.volumeInfo || {};
      if (titleMatch(v.title, title) < 0.6) continue;
      const ids = Array.isArray(v.industryIdentifiers) ? v.industryIdentifiers : [];
      const best = ids.find((x) => x.type === 'ISBN_13') || ids.find((x) => x.type === 'ISBN_10');
      const n = best ? normalize(best.identifier) : '';
      if (n) return n;
    }
  } catch {
    // timeout / network — fall through to generation
  }
  return '';
}

// What Google Books knows about exactly this edition (by ISBN). Never throws: {} when nothing is found.
async function details(isbn, { timeout = 4000, fetchImpl = fetch } = {}) {
  const code = normalize(isbn);
  if (!code) return {};
  try {
    const r = await fetchImpl(`https://www.googleapis.com/books/v1/volumes?q=isbn:${code}&maxResults=1&fields=items(volumeInfo(authors,publishedDate,pageCount,industryIdentifiers))`, { signal: AbortSignal.timeout(timeout), cache: 'no-store' });
    if (!r.ok) return {};
    const json = await r.json();
    const v = (json && json.items && json.items[0] && json.items[0].volumeInfo) || {};
    if (!(v.industryIdentifiers || []).some((x) => normalize(x.identifier) === code)) return {};
    return {
      author: (v.authors || []).slice(0, 3).join(', '),
      year: (String(v.publishedDate || '').match(/^\d{4}/) || [''])[0],
      pages: Number(v.pageCount) > 0 ? String(v.pageCount) : '',
    };
  } catch {
    return {};
  }
}

module.exports = { LOOKUP_TIMEOUT, authorFrom, check13, details, extract, format, fromOptions, generate, isBookWb, lookup, normalize, valid13, __test: { titleMatch, valid10 } };
