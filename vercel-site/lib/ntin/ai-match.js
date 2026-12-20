'use strict';

// ИИ раздела NTIN: тот же Gemini Flash-Lite, что у «Копирования карточек» (lib/cards/ai.js, ключ GEMINI_API_KEY).
// Два помощника:
//   pick(product, candidates) — какая из карточек, которые ВЕРНУЛ НКТ, та же книга (или ни одна);
//   cleanQuery(product)       — «название + автор» из грязного названия товара для поиска в НКТ.
// ИИ никогда не придумывает NTIN: ответ — номер кандидата, NTIN берётся из ответа НКТ.
// Нет ключа / ИИ не ответил — null, раздел работает как без ИИ.

const CONFIDENT = 0.8;

function ai() {
  return require('../cards/ai');
}

function configured(env = process.env) {
  return Boolean(String(env.GEMINI_API_KEY || '').trim());
}

function parseJson(text) {
  const s = String(text || '').trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : s;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try { return JSON.parse(body.slice(start, end + 1)); } catch { return null; }
}

const PICK_SYSTEM = [
  'Ты сверяешь товар интернет-магазина книг с карточками Национального каталога товаров Казахстана.',
  'Тебе дают наш товар и пронумерованный список карточек каталога. Определи, какая карточка — ТА ЖЕ САМАЯ книга:',
  'то же произведение (или тот же сборник/учебник), тот же автор; для учебников — тот же класс, предмет и язык;',
  'другая часть/том, другой класс, рабочая тетрадь вместо учебника, комментарии к книге, другой язык — это НЕ та же книга.',
  'Если ISBN/GTIN совпадает — это та же книга. Если подходящей нет или сомневаешься — index = -1.',
  'Ответь только JSON: {"index": номер или -1, "confidence": число от 0 до 1, "reason": "коротко по-русски, до 120 символов"}.',
].join('\n');

// product: { name, title, author, isbn, publisher, year, language }
// candidates: [{ name, gtin, category, score }] → { index, confidence, reason } | null
async function pick(product, candidates, { timeout = 15_000 } = {}) {
  if (!configured() || !Array.isArray(candidates) || !candidates.length) return null;
  const ours = [
    `Название: ${product.title || product.name || ''}`,
    product.name && product.title && product.name !== product.title ? `Полное название в магазине: ${product.name}` : '',
    product.author ? `Автор: ${product.author}` : '',
    product.isbn ? `ISBN: ${product.isbn}` : '',
    product.publisher ? `Издательство: ${product.publisher}` : '',
    product.year ? `Год: ${product.year}` : '',
    product.language ? `Язык: ${product.language}` : '',
  ].filter(Boolean).join('\n');
  const list = candidates.map((c, i) => `${i}. ${c.name || ''}${c.gtin ? ` | GTIN ${c.gtin}` : ''}${c.category ? ` | ${c.category}` : ''}`).join('\n');
  const text = await ai().chat(null, PICK_SYSTEM, `Наш товар:\n${ours}\n\nКарточки каталога:\n${list}`, { maxTokens: 300, timeout, json: true });
  const j = parseJson(text);
  if (!j) return null;
  const index = Number.isInteger(Number(j.index)) ? Number(j.index) : -1;
  const confidence = Math.max(0, Math.min(1, Number(j.confidence) || 0));
  return {
    index: index >= 0 && index < candidates.length ? index : -1,
    confidence,
    reason: String(j.reason || '').replace(/\s+/g, ' ').trim().slice(0, 160),
  };
}

const QUERY_SYSTEM = [
  'Из названия товара книжного магазина выдели название книги и автора для поиска в каталоге.',
  'Убери слова «Книга», «Учебник» только если они не часть названия, тип переплёта, год, издательство, серию, возраст, артикулы.',
  'Автора верни фамилией (и инициалами, если есть). Нет автора — пустая строка.',
  'Ответь только JSON: {"title": "...", "author": "..."}.',
].join('\n');

// → { title, author } | null
async function cleanQuery(product, { timeout = 12_000 } = {}) {
  if (!configured()) return null;
  const text = await ai().chat(null, QUERY_SYSTEM, String(product.name || product.title || '').slice(0, 300), { maxTokens: 150, timeout, json: true });
  const j = parseJson(text);
  if (!j || !String(j.title || '').trim()) return null;
  return { title: String(j.title).trim().slice(0, 160), author: String(j.author || '').trim().slice(0, 80) };
}

module.exports = { CONFIDENT, cleanQuery, configured, parseJson, pick };
