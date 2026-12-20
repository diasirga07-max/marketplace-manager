'use strict';

// «🏷 NTIN»: сравнение названий товара и карточек НКТ. Чистые функции, без сети.
// Схожесть = 0.85 × доля общих слов (с допуском на окончания) + 0.15 × Jaro–Winkler всей строки, 0…1.

const AUTO_SCORE = 0.92; // автопривязка по названию: ровно один кандидат не ниже этого
const MIN_SCORE = 0.6; // ниже — «Нет в НКТ»
const MAX_CANDIDATES = 5;

const PREFIX_RE = /^(?:книга|кітап|кітабы|книжка|комикс|манга|набор книг|комплект книг)\s*[:.\-–—]?\s*/i;
const STOP = new Set(['и', 'в', 'на', 'с', 'по', 'для', 'из', 'от', 'к', 'о', 'об', 'the', 'a', 'of', 'and', 'книга', 'кітап', 'кітабы', 'том', 'тт']);

function normalize(value) {
  let s = String(value == null ? '' : value).toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i += 1) s = s.replace(PREFIX_RE, '');
  s = s
    .replace(/[«»"“”„'`’‘()[\]{}]/g, ' ')
    .replace(/[.,;:!?/\\|+*_#№–—-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

function tokens(value) {
  return normalize(value).split(' ').filter((t) => t && !STOP.has(t));
}

function jaroWinkler(a, b) {
  if (a === b) return a ? 1 : 0;
  if (!a || !b) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const am = new Array(a.length).fill(false);
  const bm = new Array(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i += 1) {
    const lo = Math.max(0, i - range);
    const hi = Math.min(i + range + 1, b.length);
    for (let j = lo; j < hi; j += 1) {
      if (bm[j] || a[i] !== b[j]) continue;
      am[i] = true; bm[j] = true; matches += 1; break;
    }
  }
  if (!matches) return 0;
  let t = 0;
  let k = 0;
  for (let i = 0; i < a.length; i += 1) {
    if (!am[i]) continue;
    while (!bm[k]) k += 1;
    if (a[i] !== b[k]) t += 1;
    k += 1;
  }
  const m = matches;
  const jaro = (m / a.length + m / b.length + (m - t / 2) / m) / 3;
  let prefix = 0;
  while (prefix < 4 && a[prefix] && a[prefix] === b[prefix]) prefix += 1;
  return jaro + prefix * 0.1 * (1 - jaro);
}

// Доля общих слов (Dice): 2·|A∩B| / (|A|+|B|). Слова совпадают точно или почти (Jaro–Winkler ≥ 0.92 для слов от 4 букв:
// окончания, опечатки), каждое слово — не больше одного раза.
function tokenScore(a, b) {
  const A = [...new Set(tokens(a))];
  const B = [...new Set(tokens(b))];
  if (!A.length || !B.length) return 0;
  const used = new Array(B.length).fill(false);
  let common = 0;
  for (const t of A) {
    let j = B.findIndex((u, k) => !used[k] && u === t);
    if (j < 0 && t.length >= 4) j = B.findIndex((u, k) => !used[k] && u.length >= 4 && jaroWinkler(t, u) >= 0.92);
    if (j >= 0) { used[j] = true; common += 1; }
  }
  return (2 * common) / (A.length + B.length);
}

// Схожесть 0…1: в основном по словам; посимвольный Jaro–Winkler — небольшой добавкой
// (сам по себе он завышает схожесть разных названий с общим началом: «Квантовая бухгалтерия» ~ «Квантовый волшебник»).
function similarity(a, b) {
  const na = normalize(a);
  const nb = normalize(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const score = 0.85 * tokenScore(na, nb) + 0.15 * jaroWinkler(na, nb);
  return Math.round(score * 1000) / 1000;
}

// Автор встречается в названии кандидата / в его атрибутах? Сравниваем по фамилии (первое длинное слово).
function surname(author) {
  const words = normalize(author).split(' ').filter((w) => w.length >= 3);
  return words[0] || '';
}

function authorMatches(author, candidate) {
  const s = surname(author);
  if (!s) return true; // автор неизвестен — не мешает
  const hay = normalize([candidate.nameRu, candidate.nameKk, candidate.shortNameRu, candidate.author, candidate.brand].filter(Boolean).join(' '));
  return hay.split(' ').some((w) => w === s || (s.length >= 5 && w.startsWith(s.slice(0, s.length - 1))));
}

// Название товара без автора, которого магазины дописывают после запятой («Мастер и Маргарита, Булгаков М. А.»).
function titleOnly(name, author) {
  let s = String(name || '');
  const sn = surname(author);
  if (sn) {
    const parts = s.split(/[,|/]/);
    if (parts.length > 1 && normalize(parts.slice(1).join(' ')).includes(sn)) s = parts[0];
  }
  return s;
}

function bestScore(product, candidate) {
  const raw = [candidate.nameRu, candidate.shortNameRu, candidate.nameKk].filter(Boolean);
  const names = [...raw, ...raw.map((n) => titleOnly(n, product.author))];
  // название магазина и очищенное (bookTitle / запрос от ИИ)
  const mine = [...new Set([product.name, titleOnly(product.name, product.author), product.title].filter(Boolean))];
  let best = 0;
  for (const a of mine) for (const b of names) best = Math.max(best, similarity(a, b));
  return best;
}

// Кандидаты поиска НКТ → решение по названию.
//   { decision: 'auto', pick } — ровно один ≥ 0.92 и автор совпал (если известен) и автопривязка включена;
//   { decision: 'choice', candidates } — есть ≥ 0.6;
//   { decision: 'none' } — нет ни одного ≥ 0.6.
function decide(product, items, { autoName = true } = {}) {
  const scored = (Array.isArray(items) ? items : [])
    .filter((c) => c && c.ntin)
    .map((c) => ({ ...c, score: bestScore(product, c), authorOk: authorMatches(product.author, c) }))
    .sort((a, b) => b.score - a.score);
  const strong = scored.filter((c) => c.score >= AUTO_SCORE);
  if (autoName && strong.length === 1 && strong[0].authorOk) return { decision: 'auto', pick: strong[0], scored };
  const good = scored.filter((c) => c.score >= MIN_SCORE).slice(0, MAX_CANDIDATES);
  if (good.length) return { decision: 'choice', candidates: good, scored };
  return { decision: 'none', scored };
}

module.exports = { AUTO_SCORE, MAX_CANDIDATES, MIN_SCORE, authorMatches, bestScore, decide, jaroWinkler, normalize, similarity, titleOnly, tokenScore, tokens };
