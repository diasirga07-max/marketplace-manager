'use strict';

// Direct transfer of WB characteristics (card.json options) into Kaspi attributes — no AI.
// 1) Book rules (Books*, Kids books*): known WB names → known Kaspi codes/titles.
// 2) Every other attribute: WB option name ↔ Kaspi attribute title by word similarity.
// Dictionary attributes get the closest allowed Kaspi value (case, ё/е, «твёрдый переплёт» = «твердый»,
// «6+» = «от 6 лет»); numbers are extracted from text. Nothing outside the dictionary is ever returned.

// ---------- text helpers ----------

function norm(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/ё/g, 'е').replace(/[«»"'`()[\]{}]/g, ' ').replace(/[\s_]+/g, ' ').trim();
}

const STOP = new Set(['и', 'в', 'на', 'с', 'по', 'для', 'от', 'до', 'из', 'к', 'о', 'the', 'a', 'of', 'шт']);

function words(s) {
  return (norm(s).match(/[a-zа-яәіңғүұқөһ0-9]+/gi) || []).filter((w) => !STOP.has(w));
}

// Two words match when they share a stem: «жанр» = «жанры», «твердая» = «твердый», «тип» = «тип».
function sameWord(a, b) {
  if (a === b) return true;
  if (/^\d+$/.test(a) || /^\d+$/.test(b)) return false;
  const n = Math.min(a.length, b.length);
  if (n < 4) return false;
  return a.slice(0, 4) === b.slice(0, 4);
}

function similarity(a, b) {
  const wa = [...new Set(words(a))];
  const wb = [...new Set(words(b))];
  if (!wa.length || !wb.length) return 0;
  const hit = wa.filter((x) => wb.some((y) => sameWord(x, y))).length;
  return hit / Math.max(1, Math.min(wa.length, wb.length));
}

function firstNumber(s) {
  const m = String(s == null ? '' : s).replace(',', '.').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function parts(s) {
  return String(s == null ? '' : s).split(/\s*[;,/]\s*/).map((x) => x.trim()).filter(Boolean);
}

// ---------- Russian labels for Kaspi codes ----------

const LABELS = {
  author: 'Автор', publisher: 'Издательство', isbn: 'ISBN', 'number of pages': 'Количество страниц', pages: 'Количество страниц',
  age: 'Возраст', year: 'Год издания', bind: 'Переплет', binding: 'Переплет', cover: 'Обложка', language: 'Язык', name: 'Название',
  size: 'Формат', format: 'Формат', 'type of paper': 'Тип бумаги', paper: 'Тип бумаги', genre: 'Жанр', 'large print': 'Крупный шрифт',
  illustrations: 'Иллюстрации', illustrated: 'Иллюстрации', series: 'Серия', translator: 'Переводчик', illustrator: 'Иллюстратор',
  weight: 'Вес', color: 'Цвет', colour: 'Цвет', material: 'Материал', brand: 'Бренд', model: 'Модель', country: 'Страна производства',
  'country of origin': 'Страна производства', gender: 'Пол', height: 'Высота', width: 'Ширина', depth: 'Глубина', length: 'Длина',
  'number of volumes': 'Количество томов', volume: 'Том', edition: 'Тираж', circulation: 'Тираж', type: 'Тип', 'book type': 'Тип книги',
  subject: 'Тематика', theme: 'Тематика', 'age restrictions': 'Возрастные ограничения', 'publication year': 'Год издания',
  'year of publication': 'Год издания', 'cover type': 'Тип обложки', 'binding type': 'Тип переплета', 'paper type': 'Тип бумаги',
  'reading level': 'Уровень чтения', 'interactive elements': 'Интерактивные элементы', 'additional': 'Дополнительно',
  'large font': 'Крупный шрифт', 'big font': 'Крупный шрифт', font: 'Шрифт', 'with illustrations': 'С иллюстрациями',
  'number of illustrations': 'Количество иллюстраций', 'cover material': 'Материал обложки', 'paper density': 'Плотность бумаги',
  'original name': 'Оригинальное название', 'original language': 'Язык оригинала', 'book series': 'Серия', 'cycle': 'Цикл',
  'educational level': 'Уровень образования', grade: 'Класс', class: 'Класс', 'school subject': 'Предмет', 'subject area': 'Предмет',
  'target audience': 'Для кого', audience: 'Для кого', 'gender of the child': 'Пол ребенка', 'child gender': 'Пол ребенка',
  'age group': 'Возрастная группа', 'min age': 'Минимальный возраст', 'max age': 'Максимальный возраст', 'age from': 'Возраст от', 'age to': 'Возраст до',
  'country of manufacture': 'Страна производства', manufacturer: 'Производитель', warranty: 'Гарантия', 'warranty period': 'Гарантийный срок',
  'package contents': 'Комплектация', equipment: 'Комплектация', set: 'Комплект', 'quantity in package': 'Количество в упаковке', quantity: 'Количество',
  'number of items': 'Количество предметов', 'number of pieces': 'Количество предметов', dimensions: 'Размеры', 'package dimensions': 'Размеры упаковки',
  'package weight': 'Вес упаковки', 'net weight': 'Вес нетто', 'gross weight': 'Вес брутто', diameter: 'Диаметр', thickness: 'Толщина',
  'main color': 'Основной цвет', 'color of the cover': 'Цвет обложки', pattern: 'Рисунок', print: 'Принт', shape: 'Форма', style: 'Стиль',
  purpose: 'Назначение', application: 'Применение', features: 'Особенности', 'special features': 'Особенности', composition: 'Состав',
  'power source': 'Источник питания', 'battery type': 'Тип батареек', 'batteries included': 'Батарейки в комплекте', voltage: 'Напряжение', power: 'Мощность',
  capacity: 'Объем', 'volume, ml': 'Объем, мл', season: 'Сезон', 'sleeve length': 'Длина рукава', 'clothing size': 'Размер одежды', 'shoe size': 'Размер обуви',
  'number of players': 'Количество игроков', 'game time': 'Время игры', 'type of game': 'Тип игры', 'game type': 'Тип игры', 'puzzle pieces': 'Количество деталей',
  'paint type': 'Тип краски', 'number of colors': 'Количество цветов', 'number of colours': 'Количество цветов', 'drawing technique': 'Техника рисования',
  'with stickers': 'С наклейками', stickers: 'Наклейки', 'sound': 'Звук', 'light': 'Свет', 'educational': 'Развивающая', 'developing skills': 'Развиваемые навыки',
};

function hasCyrillic(s) {
  return /[а-яё]/i.test(String(s || ''));
}

function codeTail(attr) {
  return String(attr.code || '').split('*').pop().replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
}

// Russian name from the built-in dictionary by the code («Kids books*Large font» → «Крупный шрифт»), or ''.
function dictionaryTitle(attr) {
  const key = codeTail(attr).toLowerCase();
  if (LABELS[key]) return LABELS[key];
  const words = key.split(' ');
  for (let n = words.length - 1; n > 0; n -= 1) {
    const k = words.slice(words.length - n).join(' ');
    if (LABELS[k]) return LABELS[k];
  }
  return '';
}

// Kaspi sometimes returns only codes like «Books*Author». Prefer a Russian title from the response,
// then the dictionary, otherwise the readable English tail (AI translation happens in the service).
function russianTitle(attr) {
  if (hasCyrillic(attr.title)) return attr.title;
  const dict = dictionaryTitle(attr);
  if (dict) return dict;
  const tail = codeTail(attr);
  return tail ? tail.charAt(0).toUpperCase() + tail.slice(1) : attr.code;
}

// ---------- value fitting ----------

function isNumeric(attr) {
  return ['number', 'integer', 'double', 'float', 'long'].includes(attr.type);
}

function dictMatch(attr, raw) {
  const target = norm(raw);
  if (!target) return null;
  const vals = attr.values || [];
  // exact by name/code
  let hit = vals.find((v) => norm(v.name) === target || norm(v.code) === target);
  if (hit) return hit.code;
  // age-like «6+», «от 6 лет», «3-5 лет»
  const num = firstNumber(target);
  if (num != null && /^\d+\s*\+?$|лет|год|мес|\+/.test(target)) {
    const plus = /\+|от/.test(target);
    const cand = vals.filter((v) => firstNumber(norm(v.name)) === num);
    hit = cand.find((v) => plus && /\+|от/.test(norm(v.name))) || cand[0];
    if (hit) return hit.code;
  }
  // containment either way (on normalised text), then stem similarity
  hit = vals.find((v) => { const n = norm(v.name); return n && (n.includes(target) || target.includes(n)); });
  if (hit) return hit.code;
  let best = null;
  for (const v of vals) {
    const s = similarity(raw, v.name);
    if (s >= 0.5 && (!best || s > best.s)) best = { v, s };
  }
  return best ? best.v.code : null;
}

// Returns a value valid for the attribute, or null.
function fit(attr, raw) {
  if (raw == null || raw === '') return null;
  if (attr.dictionary) {
    const list = attr.multiValued ? parts(raw) : [String(raw)];
    let codes = list.map((p) => dictMatch(attr, p)).filter(Boolean);
    if (!codes.length && attr.multiValued) codes = [dictMatch(attr, raw)].filter(Boolean);
    if (!codes.length && !attr.multiValued) {
      const any = parts(raw).map((p) => dictMatch(attr, p)).find(Boolean);
      if (any) codes = [any];
    }
    if (!codes.length) return null;
    return attr.multiValued ? [...new Set(codes)] : codes[0];
  }
  if (isNumeric(attr)) return firstNumber(raw);
  if (attr.type === 'boolean') {
    const s = norm(raw);
    if (/^(да|есть|yes|true|1)/.test(s)) return true;
    if (/^(нет|no|false|0|отсутств)/.test(s)) return false;
    return null;
  }
  const s = String(raw).replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return attr.multiValued ? parts(s) : s;
}

// ---------- WB side ----------

function wbOption(options, re) {
  const o = (options || []).find((x) => re.test(norm(x.name)));
  return o ? String(o.value || '').trim() : '';
}

function wbSize(options) {
  const direct = wbOption(options, /^(формат|размер|размеры|размер книги|формат издания)/);
  if (direct) return direct;
  const w = firstNumber(wbOption(options, /^ширина/));
  const h = firstNumber(wbOption(options, /^высота/));
  return w && h ? `${w}x${h} см` : '';
}

// Book rules: Kaspi code tail / Russian title → how to get the value from WB.
const BOOK_RULES = [
  { key: 'author', code: /\*author$/i, title: /^автор/, wb: (c) => wbOption(c.wb.options, /^автор/) },
  { key: 'publisher', code: /\*publisher$/i, title: /издательств|издатель/, wb: (c) => wbOption(c.wb.options, /издательств|издатель/) || c.brand || c.wb.brand || '' },
  { key: 'isbn', code: /\*isbn$/i, title: /isbn/, wb: (c) => wbOption(c.wb.options, /isbn/) },
  { key: 'pages', code: /\*(number of pages|pages)$/i, title: /страниц/, wb: (c) => firstNumber(wbOption(c.wb.options, /страниц/)) },
  { key: 'age', code: /\*age$/i, title: /возраст/, wb: (c) => wbOption(c.wb.options, /^возрастные ограничения|^возраст/) },
  { key: 'year', code: /\*year$/i, title: /^год/, wb: (c) => firstNumber(wbOption(c.wb.options, /^год (выпуска|издания)|^год$/)) },
  { key: 'bind', code: /\*(bind|binding|cover)$/i, title: /переплет|обложк/, wb: (c) => wbOption(c.wb.options, /^обложка|^переплет|^тип обложки|^тип переплета/) },
  { key: 'language', code: /\*language$/i, title: /^язык/, wb: (c) => wbOption(c.wb.options, /^язык/) || 'русский' },
  { key: 'name', code: /\*name$/i, title: /^название/, wb: (c) => wbOption(c.wb.options, /^название книги|^название/) || c.title || c.wb.title || '' },
  { key: 'size', code: /\*(size|format)$/i, title: /^размер|^формат/, wb: (c) => wbSize(c.wb.options) },
  { key: 'paper', code: /\*(type of paper|paper)$/i, title: /бумаг/, wb: (c) => wbOption(c.wb.options, /бумаг/) },
];

function isBookCategory(category, attrs) {
  return /book|книг|литератур/i.test(String(category || '')) || (attrs || []).some((a) => /^(kids )?books\*/i.test(a.code));
}

// «Крупный шрифт» is always «Да», whatever WB or the AI say (user rule, 2026-12-28).
// Returns the value in the attribute's own format, or null for any other attribute.
function largePrintYes(attr) {
  if (!/large[ _-]?(print|font)|big[ _-]?font/i.test(codeTail(attr)) && !/^крупный шрифт/.test(norm(attr.title))) return null;
  let value = 'Да';
  if (attr.dictionary) {
    const hit = (attr.values || []).find((v) => /^(да|есть|yes|true)(?![a-zа-я])/.test(norm(v.name)) || /^(да|yes|true)$/.test(norm(v.code)));
    if (!hit) return null;
    value = hit.code;
  } else if (attr.type === 'boolean') value = true;
  else if (isNumeric(attr)) return null;
  return attr.multiValued ? [value] : value;
}

// No author on WB and the AI does not know it → «Автор не найден» (user rule, 2026-12-23).
// The stub counts as an empty field: a later WB / AI answer replaces it. Variants typed by hand
// («не найденно», «не найдено», «автор не найденн») are the same stub.
const NO_AUTHOR = 'Автор не найден';
function isNoAuthor(v) {
  return /^(автор )?не ?найден+[оаы]?$/.test(norm(Array.isArray(v) ? v[0] : v));
}
function isAuthorAttr(attr) {
  return /\*author$/i.test(String(attr.code || '')) || /^автор$/.test(norm(attr.title));
}
// Author fields of a saved card: any variant of the stub → the correct text.
function fixAuthorStub(attributes) {
  return Object.fromEntries(Object.entries(attributes || {}).map(([k, v]) => (
    isAuthorAttr({ code: k }) && isNoAuthor(v) ? [k, Array.isArray(v) ? [NO_AUTHOR] : NO_AUTHOR] : [k, v])));
}
function authorStub(attr) {
  if (!isAuthorAttr(attr)) return null;
  if (attr.dictionary || isNumeric(attr) || attr.type === 'boolean') return null;
  return attr.multiValued ? [NO_AUTHOR] : NO_AUTHOR;
}

// WB options that never describe the product itself.
const IGNORE_WB = /^(комплектация|страна производства|тип книги|гарантийный срок|тнвэд|икпу)$/;

// ---------- main ----------

// card: { title, brand, wb: {options, title, brand}, categoryCode }
// → { values: {code: value}, sources: {code: 'wb'}, matched: [{code, from}] }
function fromWb(attrs, card) {
  const values = {};
  const matched = [];
  const book = isBookCategory(card.categoryCode, attrs);
  const used = new Set();
  for (const a of attrs) {
    const title = norm(russianTitle(a));
    let raw = null;
    let from = '';
    if (book) {
      const rule = BOOK_RULES.find((r) => r.code.test(a.code) || r.title.test(title));
      if (rule) {
        raw = rule.wb(card);
        from = `rule:${rule.key}`;
      }
    }
    if ((raw == null || raw === '') && !from) {
      // generic: closest WB option by name
      let best = null;
      for (const o of card.wb.options || []) {
        if (IGNORE_WB.test(norm(o.name))) continue;
        const s = Math.max(similarity(title, o.name), similarity(o.name, title));
        if (s >= 0.5 && (!best || s > best.s)) best = { o, s };
      }
      if (best) {
        raw = best.o.value;
        from = `wb:${best.o.name}`;
      } else if (/бренд|brand|производител/.test(title) && (card.brand || card.wb.brand)) {
        raw = card.brand || card.wb.brand;
        from = 'brand';
      }
    }
    const v = fit(a, raw);
    if (v != null && !(Array.isArray(v) && !v.length)) {
      values[a.code] = v;
      matched.push({ code: a.code, from });
      used.add(a.code);
    }
  }
  const sources = Object.fromEntries(Object.keys(values).map((k) => [k, 'wb']));
  return { values, sources, matched };
}

module.exports = { dictMatch, dictionaryTitle, fit, fromWb, authorStub, fixAuthorStub, isAuthorAttr, isBookCategory, isNoAuthor, largePrintYes, norm, russianTitle, similarity, __test: { firstNumber, parts, wbSize, words, sameWord } };
