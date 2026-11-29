'use strict';

// «Отзывы»: текст сообщения покупателю после выдачи заказа.
// Pure functions — no I/O; covered by tests/reviews.test.js.
//
// Placeholders: {Имя} {Товар} {ссылка} {Заказ}
//   {Имя}    — customer.firstName. If empty, a line that starts with "{Имя}," starts with
//              the greeting instead: «Сәлеметсіз бе» for a Kazakh line, «Здравствуйте» otherwise.
//   {Товар}  — product names, joined as «A», «B» (the template already has the outer quotes).
//   {ссылка} — review link; several products → one line per product: «Name»: link.
//              A product without a known Kaspi code gets productCode=0 (PENDING_CODE): the robot
//              replaces it with the code from the order page (/shop/p/…-<code>) or does not send.
//   {Заказ}  — order code.

const REVIEW_URL = 'https://kaspi.kz/shop/review/productreview';

const DEFAULT_TEMPLATE = [
  '{Имя}, сіздің «{Товар}» тапсырысыңыз жеткізілді 📚',
  'Бәрі ұнады деп үміттенеміз. Сұрақ туындаса — жазыңыз, міндетті түрде көмектесеміз.',
  'Пікіріңізді қалдырсаңыз, қуанышты боламыз:',
  '{ссылка}',
  '',
  '{Имя}, ваш заказ «{Товар}» доставлен 📚',
  'Надеемся, вам всё понравилось. Если возникли вопросы — напишите нам, мы обязательно поможем.',
  'Будем благодарны за ваш отзыв:',
  '{ссылка}',
  '',
  'С уважением, GRANTS BOOK',
].join('\n');

const DEFAULT_GREETING_KZ = 'Сәлеметсіз бе';
const DEFAULT_GREETING_RU = 'Здравствуйте';

// Placeholder product code, filled in by the robot from the order page.
const PENDING_CODE = '0';

// Marker the extension looks for in a chat: our message is already there.
const REVIEW_LINK_MARKER = 'productreview';

const KAZAKH_LETTERS = /[әіңғүұқөһӘІҢҒҮҰҚӨҺ]/;

function reviewUrl(orderCode, productCode) {
  const q = new URLSearchParams({ orderCode: String(orderCode), productCode: String(productCode), rating: '5' });
  return `${REVIEW_URL}?${q.toString()}`;
}

// "АЙГЕРИМ" / "айгерим" → "Айгерим"; "анна-мария" → "Анна-Мария". Mixed case is kept as is.
function normalizeName(raw) {
  const name = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!name || !/\p{L}/u.test(name)) return '';
  const lower = name.toLocaleLowerCase('ru-RU');
  const upper = name.toLocaleUpperCase('ru-RU');
  if (name !== lower && name !== upper) return name;
  return lower.replace(/(^|[\s-])(\p{L})/gu, (m, sep, ch) => sep + ch.toLocaleUpperCase('ru-RU'));
}

// One entry per product (by productCode, else by name).
function uniqueProducts(items) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    const name = String(item && item.name || '').replace(/\s+/g, ' ').trim();
    const productCode = String(item && item.productCode || '').trim();
    const key = productCode || name.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ name: name || `Товар ${productCode}`, productCode });
  }
  return out;
}

function validateTemplate(template) {
  const t = String(template || '');
  if (!t.trim()) return 'Шаблон пустой';
  if (!t.includes('{ссылка}')) return 'В шаблоне нет {ссылка} — покупатель не получит ссылку на отзыв';
  if (t.length > 4000) return 'Шаблон длиннее 4000 символов';
  return '';
}

// → { ok, text, links:[{name, productCode, url}], error }
function renderMessage({ template, firstName, items, orderCode, greetingKz, greetingRu } = {}) {
  const tpl = String(template || DEFAULT_TEMPLATE);
  const bad = validateTemplate(tpl);
  if (bad) return { ok: false, error: bad, text: '', links: [] };
  const code = String(orderCode || '').trim();
  if (!code) return { ok: false, error: 'Нет номера заказа', text: '', links: [] };

  const products = uniqueProducts(items);
  if (!products.length) return { ok: false, error: 'В заказе нет товаров — ссылку на отзыв не собрать', text: '', links: [] };

  const links = products.map((p) => {
    const known = /^\d{5,}$/.test(p.productCode);
    const productCode = known ? p.productCode : PENDING_CODE;
    return { name: p.name, productCode, pending: !known, url: reviewUrl(code, productCode) };
  });
  const linkBlock = links.length === 1 ? links[0].url : links.map((l) => `«${l.name}»: ${l.url}`).join('\n');
  const goods = products.map((p) => p.name).join('», «');
  const name = normalizeName(firstName);
  const gKz = String(greetingKz || DEFAULT_GREETING_KZ).trim() || DEFAULT_GREETING_KZ;
  const gRu = String(greetingRu || DEFAULT_GREETING_RU).trim() || DEFAULT_GREETING_RU;

  const lines = tpl.replace(/\r\n?/g, '\n').split('\n').map((line) => {
    let out = line;
    if (name) {
      out = out.split('{Имя}').join(name);
    } else {
      const kazakh = KAZAKH_LETTERS.test(out);
      out = out.replace(/^(\s*)\{Имя\}\s*,?\s*/, (m, lead) => `${lead}${kazakh ? gKz : gRu}, `);
      out = out.split('{Имя}').join('').replace(/\s{2,}/g, ' ');
    }
    return out.split('{Товар}').join(goods).split('{Заказ}').join(code);
  });
  const text = lines.join('\n').split('{ссылка}').join(linkBlock).trim();
  return { ok: true, text, links, pending: links.some((l) => l.pending), error: '' };
}

module.exports = {
  DEFAULT_GREETING_KZ,
  DEFAULT_GREETING_RU,
  DEFAULT_TEMPLATE,
  PENDING_CODE,
  REVIEW_LINK_MARKER,
  normalizeName,
  renderMessage,
  reviewUrl,
  uniqueProducts,
  validateTemplate,
};
