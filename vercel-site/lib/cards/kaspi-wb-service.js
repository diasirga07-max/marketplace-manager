'use strict';

// «Kaspi → WB»: черновики карточек Wildberries из товаров Kaspi (вкладка внутри /cards, ops kwb-* в lib/cards/handler.js).
//
// Источник — ссылка или код товара Kaspi: страница через ретранслятор или закладку в браузере (lib/cards/kaspi-card.js),
// либо ручной ввод. Артикул продавца (vendorCode) — мой KITAPENT… из «Прайс KASPI»; цена = колонка N + наценка WB
// из настроек (вверх до 10 ₸), в валюте кабинета WB (₸ или пересчёт по курсу из настроек).
// Предмет WB: мой прошлый выбор для той же категории Kaspi → поиск предметов WB по названию категории Kaspi → AI.
// Характеристики — по списку характеристик предмета из API WB, заполняются из характеристик Kaspi (совпадение
// названий, затем AI). Габариты и вес с упаковкой — свои у каждой карточки: из характеристик Kaspi, иначе оценка AI
// по типу товара (dimsBy: kaspi | ai | manual). Общих габаритов в настройках нет.
//
// Отправка: POST /content/v2/cards/upload (lib/cards/wb-content.js) — только по кнопке после предпросмотра.
// WB создаёт карточку асинхронно (до 30 мин): статус «Отправлено на WB» проверяется по кнопке и кроном —
// карточка нашлась по артикулу → «Создана на WB» и загрузка фото (POST /content/v3/media/save);
// артикул попал в список несозданных → «Ошибка» с текстом WB.
// Карточку с уже существующим на WB артикулом раздел не создаёт и существующие карточки WB не меняет.
// Бренд: если WB ответил «Бренд «X» не найден», карточка сама уходит заново без бренда (поле brand необязательное),
// а бренд запоминается ('kwb-brand-missing') — следующие товары с ним сразу идут без бренда.
//
// Автодобавление (очередь 'kwb-queue'): вставили ссылки → каждая проходит шаги fetch → subject → fill → finish →
// dims → photos → send. Шаги выполняет op=kwb-auto-step (страница раздела вызывает его подряд, пока открыта) и
// op=kwb-auto-cron (Vercel Cron, когда страница закрыта). Один исполнитель за раз (аренда 'kwb-runner');
// внутри запроса — до 3 товаров параллельно, шаг за шагом, пока хватает времени (изменения хранилища — по очереди).
// Без ошибок предпросмотра и с «Отправлять автоматически» карточка уходит на WB сама; иначе — «Нужно поправить».

const crypto = require('node:crypto');
const cr = require('./copyright');
const { timed, withDeadline, remainingMs } = require('./steps');

const STATUSES = ['draft', 'sent', 'created', 'error'];
const STATUS_RU = { draft: 'Черновик', sent: 'Отправлено на WB', created: 'Создана на WB', error: 'Ошибка' };
const MAX_IMAGES = 30;
const TITLE_MAX = 60;
const DESC_MAX = 5000;
const DESC_SAFE = 1000; // в части категорий WB лимит описания 1000 символов
const PHOTOS_MAX = 30; // WB принимает до 30 фото
const PHOTO_CHUNK = 6; // скачиваем, конвертируем и кладём в Blob по 6 фото параллельно
const MAX_PAGE_CHARS = 3_000_000;
const SKU_RE = /^[A-Za-z0-9_-]{1,72}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const DIM_KEYS = ['length', 'width', 'height', 'weightBrutto'];
const DEFAULT_SETTINGS = Object.freeze({ markupPercent: 0, copyright: false, currency: '', rate: null, autoSend: true, dims: { length: null, width: null, height: null, weightBrutto: null } });
const CRON_BATCH = 5;
const MIN_W = 700;
const MIN_H = 900;

function bad(message, code = 'bad_request') {
  const err = new Error(message);
  err.code = code;
  return err;
}

const str = (v, n = 500) => String(v == null ? '' : v).replace(/\r/g, '').slice(0, n);
const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const isBlob = (u) => /^https:\/\/[^/]+\.blob\.vercel-storage\.com\//i.test(String(u || ''));
const upper = (s) => String(s || '').trim().toUpperCase();

// Штрихкод книги: ISBN-13 (978/979…) как есть; верный ISBN-10 → EAN-13 «978» + 9 цифр + контрольная.
function isbnBarcode(isbn) {
  const raw = String(isbn == null ? '' : isbn).toUpperCase().replace(/[^0-9X]/g, '');
  if (/^97[89]\d{10}$/.test(raw)) return raw;
  if (!/^\d{9}[\dX]$/.test(raw)) return '';
  const sum10 = raw.split('').reduce((s, ch, i) => s + (ch === 'X' ? 10 : Number(ch)) * (10 - i), 0);
  if (sum10 % 11 !== 0) return '';
  const body = `978${raw.slice(0, 9)}`;
  const sum = body.split('').reduce((s, ch, i) => s + Number(ch) * (i % 2 ? 3 : 1), 0);
  return body + ((10 - (sum % 10)) % 10);
}

// «Бренд «Clever» не найден» — ответ WB для бренда, которого нет в справочнике WB.
function brandMissing(text) {
  return /бренд[^;]{0,120}?не\s+найден|brand[^;]{0,120}?not\s+found/i.test(String(text || ''));
}

function priceWithMarkup(base, markupPercent) {
  const b = Number(base);
  if (!(b > 0)) return null;
  return Math.ceil((b * (1 + (Number(markupPercent) || 0) / 100)) / 10) * 10;
}

// Цена в валюте кабинета WB: ₸ как есть; другая валюта — по курсу «₸ за 1 единицу», вверх до целого.
function wbPrice(priceKzt, settings) {
  const p = Number(priceKzt);
  if (!(p > 0) || !settings || !settings.currency) return null;
  if (settings.currency === 'KZT') return Math.round(p);
  const rate = Number(settings.rate);
  return rate > 0 ? Math.ceil(p / rate) : null;
}

// Название WB — до 60 символов: по границе слова, без висящих знаков.
function fitTitle(title, max = TITLE_MAX) {
  const s = String(title || '').replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1);
  const at = cut.lastIndexOf(' ');
  return (at > max * 0.5 ? cut.slice(0, at) : s.slice(0, max)).replace(/[\s,.;:—–-]+$/, '').trim();
}

// Описание WB: без ссылок и e-mail (WB их запрещает).
function cleanDescription(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeSpecs(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string'
    ? value.split('\n').map((line) => { const i = line.indexOf(':'); return i > 0 ? { name: line.slice(0, i), value: line.slice(i + 1) } : null; })
    : value && typeof value === 'object' ? Object.entries(value).map(([name, v]) => ({ name, value: Array.isArray(v) ? v.join(', ') : v })) : [];
  const out = [];
  const seen = new Set();
  for (const x of list) {
    if (!x) continue;
    const name = str(x.name, 120).trim();
    const v = str(Array.isArray(x.value) ? x.value.join(', ') : x.value, 1000).trim();
    if (!name || !v || seen.has(name.toLowerCase()) || /^код товара/i.test(name)) continue;
    seen.add(name.toLowerCase());
    out.push({ name, value: v });
  }
  return out.slice(0, 80);
}

// ---------- текст ----------
const STOP = new Set(['для', 'и', 'в', 'на', 'с', 'по', 'от', 'до', 'из', 'к', 'о', 'об', 'the', 'a', 'of']);
function words(text) {
  return String(text || '').toLowerCase().replace(/ё/g, 'е').match(/[a-zа-яәіңғүұқөһ0-9]{3,}/gi) || [];
}
function stems(text) {
  return [...new Set(words(text).filter((w) => !STOP.has(w)).map((w) => w.slice(0, 5)))];
}
function overlap(a, b) {
  if (!a.length || !b.length) return 0;
  const sb = new Set(b);
  return a.filter((x) => sb.has(x)).length / Math.max(1, Math.min(a.length, b.length));
}

// ---------- габариты из характеристик Kaspi ----------
function toNumber(s) {
  const m = String(s == null ? '' : s).replace(',', '.').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

// Единица как отдельное слово (\b в JS не работает с кириллицей).
const hasUnit = (text, unit) => new RegExp(`(?<![\\p{L}])${unit}(?![\\p{L}])`, 'iu').test(text);

function lengthCm(value, unit) {
  const n = toNumber(value);
  if (!(n > 0)) return null;
  const u = `${value} ${unit || ''}`;
  if (hasUnit(u, 'мм') || hasUnit(u, 'mm')) return n / 10;
  if (hasUnit(u, 'см') || hasUnit(u, 'cm')) return n;
  if (hasUnit(u, 'м') || hasUnit(u, 'm')) return n * 100;
  return n;
}

function weightKg(value, unit) {
  const n = toNumber(value);
  if (!(n > 0)) return null;
  const u = `${value} ${unit || ''}`;
  if (hasUnit(u, 'кг') || hasUnit(u, 'kg')) return n;
  if (hasUnit(u, 'г') || hasUnit(u, 'гр') || hasUnit(u, 'g')) return n / 1000;
  return n > 20 ? n / 1000 : n; // без единицы: 350 — граммы, 0.35 — килограммы
}

function dimsFromSpecs(specs) {
  const out = {};
  for (const s of Array.isArray(specs) ? specs : []) {
    const name = String(s.name || '').toLowerCase();
    const value = String(s.value || '');
    if (/^вес|weight/.test(name)) { const w = weightKg(value, s.unit); if (w) out.weightBrutto = w; continue; }
    if (/длина|length/.test(name)) { const v = lengthCm(value, s.unit); if (v) out.length = v; continue; }
    if (/ширина|width/.test(name)) { const v = lengthCm(value, s.unit); if (v) out.width = v; continue; }
    if (/высота|толщина|height/.test(name)) { const v = lengthCm(value, s.unit); if (v) out.height = v; continue; }
    if (/размер|габарит|формат/.test(name)) {
      const nums = value.replace(/,/g, '.').match(/\d+(?:\.\d+)?/g);
      if (nums && nums.length >= 2) {
        const k = hasUnit(value, 'мм') || hasUnit(value, 'mm') ? 0.1 : 1;
        const [a, b, c] = nums.map((x) => Number(x) * k).sort((x, y) => y - x);
        if (!out.length) out.length = a;
        if (!out.width) out.width = b;
        if (c && !out.height) out.height = c;
      }
    }
  }
  // WB: длина, ширина, высота — целые см; вес — кг, до 3 знаков.
  for (const k of ['length', 'width', 'height']) if (out[k]) out[k] = Math.max(1, Math.ceil(out[k]));
  if (out.weightBrutto) out.weightBrutto = Math.round(out.weightBrutto * 1000) / 1000;
  return out;
}

function normalizeDims(input, prev = {}) {
  const out = { ...DEFAULT_SETTINGS.dims, ...(prev || {}) };
  for (const k of DIM_KEYS) {
    if (!input || !(k in input)) continue;
    const raw = input[k];
    if (raw === '' || raw == null) { out[k] = null; continue; }
    const n = Number(String(raw).replace(',', '.'));
    if (!(n > 0) || n > (k === 'weightBrutto' ? 1000 : 1000)) throw bad(k === 'weightBrutto' ? 'Вес с упаковкой — число больше 0, кг' : 'Габариты — целые числа больше 0, см');
    out[k] = k === 'weightBrutto' ? Math.round(n * 1000) / 1000 : Math.ceil(n);
  }
  return out;
}

// ---------- характеристики WB ----------
// Значение в черновике — строка (для формы); в запрос: число или массив строк (через «;»).
function charValue(c) {
  const raw = String(c.value == null ? '' : c.value).trim();
  if (!raw) return null;
  if (c.type === 'number') {
    const n = toNumber(raw);
    return n == null ? undefined : n;
  }
  const list = raw.split(/\s*;\s*/).map((x) => x.trim()).filter(Boolean);
  return c.maxCount > 0 ? list.slice(0, c.maxCount) : list;
}

function asText(v) {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean).join('; ');
  return String(v).trim();
}

const ALIASES = [
  [/^isbn/i, /isbn/i],
  [/автор/i, /автор/i],
  [/издател|издательств/i, /издательств|издател/i],
  [/страниц/i, /страниц/i],
  [/^год (издания|выпуска)/i, /год (издания|выпуска)|^год/i],
  [/обложк|переплет|переплёт/i, /переплет|переплёт|обложк/i],
  [/^язык/i, /язык/i],
  [/возраст/i, /возраст/i],
  [/жанр|тематик/i, /жанр|тематик/i],
  [/бумаг/i, /бумаг/i],
  [/серия/i, /серия/i],
  [/иллюстр/i, /иллюстр/i],
];

// Совпадение названий характеристик WB и Kaspi → { id: 'значение' } (только для пустых).
function heuristicChars(chars, specs, d = {}) {
  const out = {};
  const src = (Array.isArray(specs) ? specs : []).map((s) => ({ ...s, s: stems(s.name) }));
  for (const c of chars) {
    if (String(c.value || '').trim()) continue;
    if (/^isbn/i.test(c.name) && d.isbn) { out[c.id] = String(d.isbn); continue; }
    let hit = null;
    for (const [wbRe, kaspiRe] of ALIASES) {
      if (wbRe.test(c.name)) { hit = src.find((s) => kaspiRe.test(s.name)); if (hit) break; }
    }
    if (!hit) {
      const cs = stems(c.name);
      let best = null;
      for (const s of src) {
        const sc = overlap(s.s, cs);
        if (sc > 0.5 && (!best || sc > best.sc)) best = { s, sc };
      }
      hit = best && best.s;
    }
    if (!hit) continue;
    if (c.type === 'number') {
      const n = toNumber(hit.value);
      if (n != null) out[c.id] = String(n);
    } else {
      out[c.id] = String(hit.value).split(/\s*,\s*/).slice(0, c.maxCount > 0 ? c.maxCount : 10).join('; ');
    }
  }
  return out;
}

function mergeChars(list, prev) {
  const old = new Map((Array.isArray(prev) ? prev : []).map((c) => [Number(c.id), c.value]));
  return list.filter((c) => c.type !== 'unused' && !c.named).map((c) => ({
    id: c.id, name: c.name, required: c.required, unit: c.unit, maxCount: c.maxCount, type: c.type, popular: c.popular,
    value: old.has(c.id) ? String(old.get(c.id) || '') : '',
  })).sort((a, b) => (Number(b.required) - Number(a.required)) || (Number(b.popular) - Number(a.popular)));
}

function createKaspiWbService({ store, kaspiCard, priceBook, images, design, ai, wbApi, sharp: sharpImpl, now = () => Date.now() }) {
  const getSharp = () => sharpImpl || require('sharp');

  // ---------- хранилище ----------
  // Очередь ведёт несколько товаров параллельно в одном запросе: изменения одного ключа хранилища
  // (прочитать → изменить → записать) выполняются строго по очереди, иначе одно перезапишет другое.
  const LOCKS = new Map();
  function serial(key, fn) {
    const prev = LOCKS.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    LOCKS.set(key, tail);
    tail.then(() => { if (LOCKS.get(key) === tail) LOCKS.delete(key); });
    return run;
  }

  async function drafts(fresh = false) {
    const list = await store.getValue('kwb-drafts', [], { fresh });
    return (Array.isArray(list) ? list : []).map(upgrade);
  }

  async function mutate(fn) {
    return serial('kwb-drafts', async () => {
      const list = await drafts(true);
      const result = await fn(list);
      const saved = await store.set('kwb-drafts', list);
      if (saved && saved.persisted === false && store.durable && store.durable()) throw new Error(`Не удалось сохранить: ${saved.reason}`);
      return result;
    });
  }

  async function find(id) {
    const d = (await drafts()).find((x) => x.id === String(id || ''));
    if (!d) throw bad('Черновик WB не найден');
    return d;
  }

  async function patch(id, fn) {
    return mutate(async (list) => {
      const d = list.find((x) => x.id === String(id || ''));
      if (!d) throw bad('Черновик WB не найден');
      await fn(d, list);
      d.updatedAt = now();
      return d;
    });
  }

  async function getSettings() {
    const v = await store.getValue('kwb-settings', {});
    const s = { ...DEFAULT_SETTINGS, ...(v && typeof v === 'object' ? v : {}) };
    return {
      markupPercent: Number(s.markupPercent) || 0,
      copyright: s.copyright === true,
      autoSend: s.autoSend !== false,
      currency: CURRENCY_RE.test(String(s.currency || '')) ? String(s.currency) : '',
      rate: Number(s.rate) > 0 ? Number(s.rate) : null,
    };
  }

  function upgrade(d) {
    const x = { ...d };
    x.kaspiSpecs = normalizeSpecs(x.kaspiSpecs);
    x.chars = Array.isArray(x.chars) ? x.chars.filter((c) => c && Number(c.id) > 0).map((c) => ({ ...c, id: Number(c.id), value: String(c.value == null ? '' : c.value) })) : [];
    x.images = Array.isArray(x.images) ? x.images.filter(Boolean) : [];
    x.status = STATUSES.includes(x.status) ? x.status : 'draft';
    x.notes = x.notes && typeof x.notes === 'object' ? x.notes : {};
    x.dims = { ...DEFAULT_SETTINGS.dims, ...(x.dims && typeof x.dims === 'object' ? x.dims : {}) };
    x.kaspiCategory = x.kaspiCategory && typeof x.kaspiCategory === 'object' ? x.kaspiCategory : { code: '', title: '', path: [] };
    return x;
  }

  function baseDraft(fields, settings) {
    const t = now();
    return upgrade({
      id: crypto.randomUUID(),
      source: 'manual',
      kaspiCode: '',
      sourceUrl: '',
      title: '',
      description: '',
      brand: '',
      kaspiCategory: { code: '', title: '', path: [] },
      kaspiSpecs: [],
      subjectId: 0,
      subjectName: '',
      parentName: '',
      subjectBy: '',
      chars: [],
      charsBy: '',
      dims: { ...DEFAULT_SETTINGS.dims },
      dimsBy: '',
      article: '',
      isbn: '',
      barcode: '',
      basePrice: null,
      markupPercent: settings.markupPercent,
      price: null,
      priceBy: '',
      images: [],
      copyright: settings.copyright,
      status: 'draft',
      error: '',
      nmId: 0,
      submittedAt: 0,
      photosAt: 0,
      notes: {},
      createdAt: t,
      updatedAt: t,
      ...fields,
    });
  }

  // ---------- артикул и цена из «Прайс KASPI» ----------
  async function lookupPrice({ sku, kaspiCode }) {
    try {
      return await timed('«Прайс KASPI» (артикул/цена)', () => priceBook.find({ sku, kaspiCode }), { budget: 12000, detail: (r) => (r ? `${r.sku} N=${r.basePrice}` : 'не найден') });
    } catch (error) {
      return { error: error.message };
    }
  }

  function applyPrice(d, hit, settings, { keepArticle = false } = {}) {
    if (hit && hit.error) { d.notes.price = `«Прайс KASPI» не прочитан: ${hit.error} — укажите артикул и цену вручную`; return; }
    if (!hit) {
      d.notes.price = d.article ? `Артикул ${d.article} не найден в «Прайс KASPI» — цену укажите вручную` : 'Товар не найден в «Прайс KASPI» по коду Kaspi — укажите свой артикул (KITAPENT…) и цену';
      return;
    }
    if (!keepArticle || !d.article) d.article = upper(hit.sku);
    d.basePrice = hit.basePrice;
    d.markupPercent = settings.markupPercent;
    d.price = priceWithMarkup(hit.basePrice, settings.markupPercent);
    d.priceBy = d.price ? 'sheet' : '';
    delete d.notes.price;
    if (!d.price) d.notes.price = `В «Прайс KASPI» у ${hit.sku} нет цены (колонка N) — укажите цену вручную`;
  }

  // ---------- предмет WB ----------
  async function learned() {
    const v = await store.getValue('kwb-learn', []).catch(() => []);
    return Array.isArray(v) ? v : [];
  }

  async function rememberSubject(d) {
    const kc = d.kaspiCategory || {};
    if (!d.subjectId || (!kc.code && !kc.title)) return;
    await serial('kwb-learn', async () => {
      const list = await store.getValue('kwb-learn', [], { fresh: true }).catch(() => []);
      const entry = { kaspiCode: kc.code || '', kaspiTitle: kc.title || '', subjectId: d.subjectId, subjectName: d.subjectName, parentName: d.parentName || '', at: now() };
      const next = [entry, ...(Array.isArray(list) ? list : []).filter((l) => !(l.kaspiCode === entry.kaspiCode && l.kaspiTitle === entry.kaspiTitle))].slice(0, 300);
      await store.set('kwb-learn', next);
    });
  }

  // Мой прошлый выбор → поиск предметов WB по категории Kaspi → AI среди найденных → похожий по названию.
  async function suggestSubject(d, req) {
    const kc = d.kaspiCategory || {};
    const list = await learned();
    const exact = list.find((l) => kc.code && l.kaspiCode === kc.code) || list.find((l) => kc.title && l.kaspiTitle && l.kaspiTitle.toLowerCase() === kc.title.toLowerCase());
    if (exact) return { id: exact.subjectId, name: exact.subjectName, parentName: exact.parentName || '', by: 'learned' };
    if (!wbApi.configured()) return null;
    const path = (kc.path || []).filter((p) => p && !/^(kaspi|досуг|категори)/i.test(p));
    const queries = [...new Set([kc.title, ...path.slice(-2).reverse(), ...stems(kc.title).slice(0, 1)].map((q) => String(q || '').trim()).filter((q) => q.length >= 3))].slice(0, 3);
    const found = new Map();
    // Поиск ограничен по времени: вместе с характеристиками и AI шаг укладывается в 60 с функции.
    await timed('WB: поиск предметов', async () => {
      for (const q of queries) {
        try {
          for (const s of await wbApi.subjects({ name: q, limit: 40, timeoutMs: 8000, retries: 0 })) found.set(s.id, s);
        } catch (error) {
          if (error.code === 'wb_auth' || error.code === 'not_configured') throw error;
        }
        if (found.size >= 40) break;
      }
    }, { budget: 20000, detail: () => `${found.size} шт.` }).catch((error) => {
      if (error.code === 'wb_auth' || error.code === 'not_configured') throw error;
    });
    const candidates = [...found.values()];
    if (!candidates.length) return null;
    const title = String(kc.title || '').toLowerCase();
    const same = candidates.find((s) => s.name.toLowerCase() === title);
    if (same) return { ...same, by: 'search' };
    if (candidates.length === 1) return { ...candidates[0], by: 'search' };
    if (ai && typeof ai.chat === 'function') {
      try {
        const answer = await timed('AI предмет WB', () => ai.chat(req,
          'Ты подбираешь предмет (категорию) Wildberries для товара из Kaspi.kz. Выбери один предмет строго из списка по его id. Ответь только JSON {"id": <число>} или {"id": 0}, если ни один не подходит.',
          [`Товар: ${d.title}`, `Категория Kaspi: ${[...(kc.path || []), kc.title].filter(Boolean).join(' / ')}`,
            `Характеристики:\n${d.kaspiSpecs.slice(0, 15).map((s) => `${s.name}: ${s.value}`).join('\n')}`,
            `Предметы WB:\n${candidates.slice(0, 60).map((s) => `${s.id}: ${s.parentName} / ${s.name}`).join('\n')}`].join('\n\n'), { maxTokens: 100, json: true }), { budget: 15000 });
        const pick = Number(ai.extractJson(answer).id);
        const hit = candidates.find((s) => s.id === pick);
        if (hit) return { ...hit, by: 'ai' };
      } catch { /* AI недоступен — ниже подбор по словам */ }
    }
    const target = stems(`${kc.title} ${(kc.path || []).join(' ')} ${d.title}`);
    const ranked = candidates.map((s) => ({ ...s, score: overlap(stems(`${s.name} ${s.parentName}`), target) })).sort((a, b) => b.score - a.score);
    return ranked[0] && ranked[0].score >= 0.5 ? { ...ranked[0], by: 'similar' } : null;
  }

  async function loadChars(d, subject) {
    const list = await timed('WB: характеристики предмета', () => wbApi.charcs(subject.id, { timeoutMs: 12000, retries: 1 }), { budget: 15000, detail: (r) => `${r.length} шт.` });
    const prevChars = Number(d.subjectId) === Number(subject.id) ? d.chars : [];
    d.subjectId = Number(subject.id);
    d.subjectName = String(subject.name || list[0] && list[0].subjectName || '');
    d.parentName = String(subject.parentName || '');
    d.chars = mergeChars(list, prevChars);
    const filled = heuristicChars(d.chars, d.kaspiSpecs, d);
    for (const c of d.chars) if (filled[c.id] != null && !c.value) c.value = filled[c.id];
    if (Object.keys(filled).length && !d.charsBy) d.charsBy = 'names';
    delete d.notes.subject;
    return d;
  }

  // ---------- бренды, которых нет на WB ----------
  const brandKey = (b) => String(b || '').trim().toLowerCase().replace(/ё/g, 'е');

  async function missingBrands() {
    const v = await store.getValue('kwb-brand-missing', []).catch(() => []);
    return new Set((Array.isArray(v) ? v : []).map(brandKey));
  }

  async function rememberMissingBrand(brand) {
    const key = brandKey(brand);
    if (!key) return;
    await serial('kwb-brand-missing', async () => {
      const list = await store.getValue('kwb-brand-missing', [], { fresh: true }).catch(() => []);
      const next = [key, ...(Array.isArray(list) ? list : []).map(brandKey).filter((b) => b && b !== key)].slice(0, 1000);
      await store.set('kwb-brand-missing', next);
    });
  }

  // Бренд уже известен как отсутствующий на WB → черновик сразу без бренда (бренд Kaspi остаётся в kaspiBrand).
  async function dropKnownMissingBrand(d) {
    if (!d.brand || !(await missingBrands()).has(brandKey(d.brand))) return;
    d.kaspiBrand = d.brand;
    d.brand = '';
    d.notes.brand = `Бренда «${d.kaspiBrand}» нет на WB — карточка пойдёт без бренда`;
  }

  // ---------- создание ----------
  function draftFromKaspi(k, code, settings) {
    const specs = normalizeSpecs(k.specs.map((s) => ({ name: s.name, value: s.value })));
    const isbn = String(k.fields.isbn || '').toUpperCase().replace(/[^0-9X]/g, '').length >= 10 ? String(k.fields.isbn) : '';
    const title = fitTitle(k.title);
    const d = baseDraft({
      source: 'kaspi',
      kaspiCode: k.code || code,
      sourceUrl: k.url,
      title,
      description: cleanDescription(k.description),
      brand: String(k.brand || '').trim(),
      kaspiCategory: { code: k.category.code, title: k.category.title, path: k.category.path },
      kaspiSpecs: specs,
      images: k.images.slice(0, MAX_IMAGES),
      isbn,
      barcode: isbnBarcode(isbn) || digits(k.fields.barcode).slice(0, 14),
      dims: { ...DEFAULT_SETTINGS.dims, ...dimsFromSpecs(k.specs) },
      kaspi: { price: k.price, title: k.title, via: k.via },
    }, settings);
    if (DIM_KEYS.some((k2) => Number(d.dims[k2]) > 0)) d.dimsBy = 'kaspi';
    if (title !== String(k.title || '').trim()) d.notes.title = `Название сокращено до ${TITLE_MAX} символов (лимит WB) — проверьте`;
    if (!d.description) d.notes.description = 'На Kaspi у товара нет описания — напишите его перед отправкой';
    return d;
  }

  // Ссылка/код Kaspi → черновик (данные Kaspi + артикул и цена). Предмет и характеристики — следующими шагами
  // (op kwb-auto-subject, kwb-autofill), чтобы каждый запрос укладывался во время функции.
  async function fromKaspi(req, { url, html }) {
    const code = kaspiCard.parseCode(url);
    if (!code) throw bad('Нужна ссылка вида kaspi.kz/shop/p/…-123456789/ или код товара Kaspi');
    const existing = (await drafts()).find((d) => d.kaspiCode === code);
    if (existing) return { draft: existing, existing: true };
    if (html != null && (typeof html !== 'string' || html.length > MAX_PAGE_CHARS)) throw bad('Данные страницы Kaspi слишком большие или повреждены');
    const k = html
      ? { ...kaspiCard.parseHtml(html, { code }), via: 'browser' }
      : await timed('Kaspi: страница товара', () => kaspiCard.fetchProduct(code, { budgetMs: 44000 }), { budget: 46000, detail: (r) => `${r.via} specs=${r.specs.length} фото=${r.images.length}` });
    if (html && k.code && k.code !== code) throw bad(`Данные страницы (товар ${k.code}) не совпадают со ссылкой (${code}) — откройте товар заново и нажмите «→ WB»`);
    const settings = await getSettings();
    const d = draftFromKaspi(k, code, settings);
    await dropKnownMissingBrand(d);
    applyPrice(d, await lookupPrice({ kaspiCode: d.kaspiCode }), settings);
    await mutate((list) => { list.push(d); });
    return { draft: d, existing: false };
  }

  async function manual(req, body = {}) {
    const settings = await getSettings();
    const code = kaspiCard.parseCode(body.sourceUrl);
    const isbn = str(body.isbn, 20).trim();
    const d = baseDraft({
      source: 'manual',
      kaspiCode: code,
      sourceUrl: code ? kaspiCard.productUrl(code) : str(body.sourceUrl).trim(),
      title: fitTitle(str(body.title, 300)),
      description: cleanDescription(str(body.description, 20000)),
      brand: str(body.brand, 200).trim(),
      kaspiCategory: { code: '', title: str(body.kaspiCategory, 200).trim(), path: [] },
      kaspiSpecs: normalizeSpecs(body.characteristics),
      images: (Array.isArray(body.images) ? body.images : String(body.images || '').split('\n')).map((u) => String(u).trim()).filter((u) => /^https:\/\//i.test(u)).slice(0, MAX_IMAGES),
      article: upper(str(body.article, 72)),
      isbn,
      barcode: isbnBarcode(isbn) || digits(body.barcode).slice(0, 14),
    }, settings);
    if (!d.title) throw bad('Укажите название товара');
    if (d.article && !SKU_RE.test(d.article)) throw bad('Артикул: только латиница, цифры, «-» и «_»');
    d.dims = { ...d.dims, ...dimsFromSpecs(d.kaspiSpecs) };
    if (DIM_KEYS.some((k) => Number(d.dims[k]) > 0)) d.dimsBy = 'kaspi';
    await dropKnownMissingBrand(d);
    applyPrice(d, await lookupPrice(d.article ? { sku: d.article } : { kaspiCode: code }), settings, { keepArticle: true });
    await mutate((list) => { list.push(d); });
    return { draft: d };
  }

  // Шаг 2: предмет WB (подбор) + его характеристики, заполненные по совпадению названий.
  async function autoSubject(req, { id }) {
    const d0 = await find(id);
    if (!wbApi.configured()) throw bad('Токен WB не задан (WB_CONTENT_TOKEN) — предмет и характеристики WB недоступны', 'not_configured');
    const pick = d0.subjectId ? null : await suggestSubject(d0, req);
    if (!d0.subjectId && !pick) {
      const d = await patch(id, (x) => { x.notes.subject = 'Предмет WB не подобран — выберите его вручную (поиск по названию)'; });
      return { draft: d, picked: false };
    }
    const subject = pick || { id: d0.subjectId, name: d0.subjectName, parentName: d0.parentName };
    const work = { ...d0, notes: { ...d0.notes } };
    await loadChars(work, subject);
    const d = await patch(id, (x) => {
      Object.assign(x, { subjectId: work.subjectId, subjectName: work.subjectName, parentName: work.parentName, chars: work.chars, charsBy: work.charsBy, notes: work.notes });
      if (pick) x.subjectBy = pick.by;
    });
    return { draft: d, picked: true };
  }

  // Выбор предмета вручную: характеристики нового предмета, совпадающие по id значения сохраняются.
  async function chooseSubject(req, { id, subjectId, subjectName = '', parentName = '' }) {
    const sid = Number(subjectId);
    if (!(sid > 0)) throw bad('Выберите предмет WB');
    const d0 = await find(id);
    if (['sent', 'created'].includes(d0.status)) throw bad('Карточка уже отправлена на WB — предмет здесь не меняется');
    const work = { ...d0, notes: { ...d0.notes }, chars: d0.subjectId === sid ? d0.chars : [] };
    await loadChars(work, { id: sid, name: str(subjectName, 200) || d0.subjectName, parentName: str(parentName, 200) });
    if (!work.subjectName) work.subjectName = String(sid);
    const d = await patch(id, (x) => {
      Object.assign(x, { subjectId: work.subjectId, subjectName: work.subjectName, parentName: work.parentName, chars: work.chars, charsBy: work.charsBy, notes: work.notes, subjectBy: 'manual' });
    });
    await rememberSubject(d).catch((e) => console.warn('[cards] kwb learn', e.message));
    return { draft: d };
  }

  // Шаг 3: AI заполняет пустые характеристики по данным Kaspi (значения, введённые вручную, не трогает).
  async function autofill(req, { id }) {
    const d0 = await find(id);
    if (!d0.subjectId || !d0.chars.length) throw bad('Сначала выберите предмет WB');
    const empty = d0.chars.filter((c) => !String(c.value || '').trim());
    if (!empty.length) return { draft: d0, filled: 0 };
    const spec = empty.slice(0, 80).map((c) => ({ id: c.id, name: c.name, unit: c.unit || undefined, type: c.type, maxCount: c.maxCount || undefined, required: c.required || undefined }));
    let raw = {};
    let aiError = '';
    try {
      const answer = await timed('AI характеристики WB', () => ai.chat(req,
        'Ты заполняешь характеристики карточки Wildberries по данным товара с Kaspi.kz. Верни только JSON-объект {"<id характеристики>": значение}. '
        + 'type "number" — число без единиц измерения (в единице unit). type "strings" — массив строк, не больше maxCount. '
        + 'Пиши по-русски, коротко, как в каталоге. Если данных нет — не включай характеристику. Не выдумывай факты (кроме очевидных: книга → тип товара и т. п.).',
        [`Товар: ${d0.title}`, `Бренд: ${d0.brand || '—'}`, `Предмет WB: ${d0.parentName ? `${d0.parentName} / ` : ''}${d0.subjectName}`,
          `ISBN: ${d0.isbn || '—'}`,
          `Характеристики Kaspi:\n${d0.kaspiSpecs.map((s) => `${s.name}: ${s.value}`).join('\n').slice(0, 3000)}`,
          `Описание: ${String(d0.description || '').slice(0, 1500)}`,
          `Характеристики WB для заполнения:\n${JSON.stringify(spec)}`].join('\n\n'), { maxTokens: 3000, json: true }), { budget: 20000 });
      raw = ai.extractJson(answer) || {};
    } catch (error) {
      aiError = error.message;
    }
    let filled = 0;
    const d = await patch(id, (x) => {
      for (const c of x.chars) {
        if (String(c.value || '').trim()) continue;
        const v = asText(raw[c.id] != null ? raw[c.id] : raw[String(c.id)]);
        if (!v) continue;
        if (c.type === 'number' && toNumber(v) == null) continue;
        c.value = c.type === 'number' ? String(toNumber(v)) : v.split(/\s*;\s*/).slice(0, c.maxCount > 0 ? c.maxCount : 20).join('; ');
        filled += 1;
      }
      if (filled) x.charsBy = 'ai';
      if (aiError) x.notes.chars = `${aiError}. Характеристики заполнены только по совпадению названий — проверьте`;
      else delete x.notes.chars;
    });
    return { draft: d, filled, aiError };
  }

  async function aiTitle(req, { id }) {
    const d = await find(id);
    let out;
    try {
      out = await timed('AI название WB', () => ai.chat(req,
        `Ты пишешь названия товаров для Wildberries. Не длиннее ${TITLE_MAX} символов, по-русски, без бренда в начале, без эмодзи, без капслока, `
        + 'без слов «хит», «скидка», «акция», без кавычек вокруг всего названия. Для книги — «<Название книги> <Автор>» или тип товара и название. Ответь только названием.',
        `Текущее название: ${d.title}\nНазвание на Kaspi: ${(d.kaspi && d.kaspi.title) || '—'}\nПредмет WB: ${d.subjectName || '—'}\nБренд: ${d.brand || '—'}\n`
        + `Характеристики:\n${d.kaspiSpecs.slice(0, 12).map((s) => `${s.name}: ${s.value}`).join('\n')}`, { maxTokens: 120 }), { budget: 15000 });
    } catch (error) {
      const err = new Error(error.message.startsWith('AI') ? error.message : `AI недоступен: ${error.message}`);
      err.code = 'ai_unavailable';
      throw err;
    }
    return { title: fitTitle(String(out || '').replace(/^["«]|["»]$/g, '')) || d.title };
  }


  // ---------- AI: описание, когда на Kaspi его нет ----------
  async function aiWriteDescription(req, d) {
    const out = await timed('AI описание WB', () => ai.chat(req,
      'Ты пишешь описание товара для карточки Wildberries. По-русски, 600–1500 символов, 2–4 абзаца, только по данным ниже — '
      + 'без выдуманных фактов, без ссылок, цен, e-mail и эмодзи, без слов «хит», «скидка». Ответь только текстом описания.',
      [`Товар: ${d.title}`, `Название на Kaspi: ${(d.kaspi && d.kaspi.title) || '—'}`, `Бренд: ${d.brand || '—'}`,
        `Характеристики:\n${d.kaspiSpecs.map((x) => `${x.name}: ${x.value}`).join('\n').slice(0, 2500)}`].join('\n'), { maxTokens: 1500 }), { budget: 20000 });
    const text = cleanDescription(out).slice(0, DESC_MAX);
    if (text.length < 100) throw new Error('AI вернул слишком короткое описание');
    return text;
  }

  // Шаг автодобавления: название до 60 символов через AI (если Kaspi-название пришлось обрезать) и описание через AI
  // (если на Kaspi его нет). Без AI — обрезанное название остаётся, пустое описание — «Нужно поправить».
  async function autoFinish(req, { id }) {
    const d0 = await find(id);
    const fixes = {};
    const problems = [];
    if (d0.notes.title || d0.title.length > TITLE_MAX) {
      try {
        const r = await aiTitle(req, { id });
        if (r.title && r.title.length <= TITLE_MAX) fixes.title = r.title;
      } catch (error) { problems.push(error.message); }
    }
    if (!d0.description) {
      try { fixes.description = await aiWriteDescription(req, d0); } catch (error) { problems.push(error.message); }
    }
    const d = await patch(id, (x) => {
      if (fixes.title) { x.title = fixes.title; x.notes.title = 'Название сокращено AI до 60 символов — проверьте'; }
      if (fixes.description) { x.description = fixes.description; x.notes.description = 'На Kaspi не было описания — его написал AI, проверьте'; }
    });
    return { draft: d, fixed: Object.keys(fixes), problems };
  }

  // ---------- габариты и вес: свои у каждой карточки ----------
  // Оценка AI по типу товара и характеристикам Kaspi (страницы, переплёт, формат…). Значения проверяются на разумность.
  function saneDims(raw) {
    const n = (v) => Number(String(v == null ? '' : v).replace(',', '.'));
    const sides = ['length', 'width', 'height'].map((k) => Math.ceil(n(raw && raw[k]))).sort((a, b) => b - a);
    const w = Math.round(n(raw && raw.weightBrutto) * 1000) / 1000;
    if (sides.some((x) => !(x >= 1 && x <= 200)) || !(w >= 0.005 && w <= 60)) return null;
    return { length: sides[0], width: sides[1], height: sides[2], weightBrutto: w };
  }

  async function estimateDims(req, d) {
    const answer = await timed('AI габариты WB', () => ai.chat(req,
      'Оцени габариты и вес товара В УПАКОВКЕ для карточки Wildberries. Ответь только JSON '
      + '{"length": см, "width": см, "height": см, "weightBrutto": кг}. Сантиметры — целые (минимум 1), вес — в килограммах. '
      + 'Опирайся на тип товара и характеристики: для книги — формат и толщина по числу страниц и переплёту, для мелких товаров — '
      + 'размер индивидуальной упаковки. Не завышай: это одна единица товара, не коробка.',
      [`Товар: ${d.title}`, `Название на Kaspi: ${(d.kaspi && d.kaspi.title) || '—'}`,
        `Категория: ${[...((d.kaspiCategory && d.kaspiCategory.path) || []), d.kaspiCategory && d.kaspiCategory.title, d.subjectName].filter(Boolean).join(' / ')}`,
        `Характеристики:\n${d.kaspiSpecs.map((x) => `${x.name}: ${x.value}`).join('\n').slice(0, 2000)}`].join('\n'), { maxTokens: 200, json: true }), { budget: 15000 });
    const dims = saneDims(ai.extractJson(answer));
    if (!dims) throw new Error('AI вернул неправдоподобные габариты');
    return dims;
  }

  // fillOnly: только пустые значения (габариты с Kaspi или введённые вручную остаются) — так работает очередь;
  // кнопка «✨ Оценить AI» в черновике заменяет все четыре значения.
  async function aiDims(req, { id, fillOnly = false }) {
    const d0 = await find(id);
    if (['sent', 'created'].includes(d0.status)) throw bad('Карточка уже отправлена на WB');
    let dims;
    try {
      dims = await estimateDims(req, d0);
    } catch (error) {
      const err = new Error(error.message.startsWith('AI') ? error.message : `AI не оценил габариты: ${error.message}`);
      err.code = 'ai_unavailable';
      throw err;
    }
    const d = await patch(id, (x) => {
      const keep = fillOnly && ['kaspi', 'manual'].includes(x.dimsBy);
      x.dims = Object.fromEntries(DIM_KEYS.map((k) => [k, keep && Number(x.dims[k]) > 0 ? Number(x.dims[k]) : dims[k]]));
      x.dimsBy = 'ai';
      x.notes.dims = 'Габариты и вес оценены AI по типу товара — проверьте';
    });
    return { draft: d };
  }

  // ---------- очередь автодобавления ----------
  const AUTO_STAGES = ['fetch', 'subject', 'fill', 'finish', 'dims', 'photos', 'send'];
  const FINAL_STAGES = ['sent', 'ready', 'attention', 'failed', 'skipped'];
  // Сколько времени нужно шагу на деле (с запасом). Новый шаг начинается, только если столько ещё осталось;
  // все ожидания внутри шага (Kaspi, WB, AI, фото) урезаются до конца запроса — шаг не переживёт 60 с.
  const STAGE_NEED_MS = { fetch: 14_000, subject: 14_000, fill: 12_000, finish: 14_000, dims: 10_000, photos: 12_000, send: 14_000 };
  const CONCURRENCY = 3; // столько товаров ведём одновременно — пока один ждёт AI или WB, другие работают
  const STAGE_RU = {
    fetch: 'В очереди: страница Kaspi', subject: 'Предмет WB', fill: 'Характеристики (AI)', finish: 'Название и описание', dims: 'Габариты и вес',
    photos: 'Фото', send: 'Проверка и отправка на WB', sent: 'Отправлено на WB', ready: 'Готово к отправке',
    attention: 'Нужно поправить', failed: 'Ошибка', skipped: 'Пропущено',
  };
  const MAX_ENQUEUE = 100;
  const MAX_QUEUE = 400;
  const MAX_TRIES = 3;
  const LEASE_MS = 75_000;

  async function queue(fresh = false) {
    const v = await store.getValue('kwb-queue', [], { fresh });
    return Array.isArray(v) ? v : [];
  }

  async function mutateQueue(fn) {
    return serial('kwb-queue', async () => {
      const list = await queue(true);
      const result = await fn(list);
      await store.set('kwb-queue', list.slice(-MAX_QUEUE));
      return result;
    });
  }

  async function updateJob(jobId, fields) {
    return mutateQueue((list) => {
      const j = list.find((x) => x.id === jobId);
      if (j) Object.assign(j, fields, { updatedAt: now() });
      return j;
    });
  }

  function queueView(list) {
    const counts = { all: list.length, active: 0 };
    FINAL_STAGES.forEach((k) => { counts[k] = 0; });
    for (const j of list) {
      if (AUTO_STAGES.includes(j.stage)) counts.active += 1;
      else counts[j.stage] = (counts[j.stage] || 0) + 1;
    }
    return {
      jobs: list.slice().reverse().slice(0, 200).map((j) => ({ ...j, stageRu: STAGE_RU[j.stage] || j.stage, active: AUTO_STAGES.includes(j.stage) })),
      counts,
      stages: STAGE_RU,
    };
  }

  async function queueData() {
    return queueView(await queue());
  }

  async function enqueue({ urls } = {}) {
    const lines = (Array.isArray(urls) ? urls : String(urls || '').split('\n')).map((u) => String(u).trim()).filter(Boolean);
    if (!lines.length) throw bad('Вставьте ссылки или коды товаров Kaspi');
    if (lines.length > MAX_ENQUEUE) throw bad(`За раз — до ${MAX_ENQUEUE} ссылок`);
    const settings = await getSettings();
    if (settings.autoSend && !settings.currency) {
      throw bad('Сначала выберите в «Настройках WB» валюту цен кабинета — без неё карточки не отправятся');
    }
    if (!wbApi.configured()) throw bad('Токен WB не задан (WB_CONTENT_TOKEN в Vercel)', 'not_configured');
    const list0 = await drafts();
    const invalid = [];
    const skipped = [];
    const added = await mutateQueue((list) => {
      const out = [];
      const activeCodes = new Set(list.filter((j) => AUTO_STAGES.includes(j.stage)).map((j) => j.code));
      for (const url of lines) {
        const code = kaspiCard.parseCode(url);
        if (!code) { invalid.push(url); continue; }
        if (activeCodes.has(code)) { skipped.push({ url, reason: 'уже в очереди' }); continue; }
        const sentDraft = list0.find((x) => x.kaspiCode === code && ['sent', 'created'].includes(x.status));
        if (sentDraft) { skipped.push({ url, reason: sentDraft.status === 'created' ? 'уже создан на WB' : 'уже отправлен на WB', draftId: sentDraft.id }); continue; }
        activeCodes.add(code);
        const t = now();
        const job = { id: crypto.randomUUID(), url, code, stage: 'fetch', draftId: '', title: '', message: STAGE_RU.fetch, tries: 0, lockUntil: 0, addedAt: t, updatedAt: t };
        list.push(job);
        out.push(job);
      }
      return out;
    });
    return { added: added.length, skipped, invalid, ...queueView(await queue()) };
  }

  async function queueRetry({ id }) {
    const job = await mutateQueue((list) => {
      const j = list.find((x) => x.id === String(id || ''));
      if (!j) throw bad('Задание не найдено');
      if (!['attention', 'failed', 'ready'].includes(j.stage)) throw bad('Задание ещё выполняется');
      Object.assign(j, { stage: j.draftId ? 'subject' : 'fetch', tries: 0, lockUntil: 0, message: 'Повтор', updatedAt: now() });
      return j;
    });
    return { job, ...queueView(await queue()) };
  }

  async function queueClear() {
    await mutateQueue((list) => {
      const keep = list.filter((j) => AUTO_STAGES.includes(j.stage));
      list.splice(0, list.length, ...keep);
    });
    return queueView(await queue());
  }

  // Один шаг одного задания → { stage, message, draftId?, title? }
  async function runStage(req, job, origin) {
    const id = job.draftId;
    switch (job.stage) {
      case 'fetch': {
        const r = await fromKaspi(req, { url: job.code });
        const d = r.draft;
        if (['sent', 'created'].includes(d.status)) return { stage: 'skipped', message: 'Этот товар уже отправлен на WB', draftId: d.id, title: d.title };
        return { stage: 'subject', message: `Скопировано с Kaspi: фото ${d.images.length}, характеристик ${d.kaspiSpecs.length}`, draftId: d.id, title: d.title };
      }
      case 'subject': {
        const d0 = await find(id);
        if (d0.subjectId && d0.chars.length) return { stage: 'fill', message: `Предмет: ${d0.subjectName}` };
        const r = await autoSubject(req, { id });
        if (!r.picked) return { stage: 'attention', message: 'Предмет WB не подобран — откройте черновик и выберите предмет, затем «Повторить»' };
        return { stage: 'fill', message: `Предмет: ${r.draft.subjectName}` };
      }
      case 'fill': {
        const r = await autofill(req, { id });
        return { stage: 'finish', message: `Характеристик заполнено: ${r.draft.chars.filter((c) => String(c.value || '').trim()).length} из ${r.draft.chars.length}` };
      }
      case 'finish': {
        const r = await autoFinish(req, { id });
        return { stage: 'dims', message: r.fixed.length ? `AI: ${r.fixed.map((f) => (f === 'title' ? 'название' : 'описание')).join(' и ')}` : 'Название и описание в порядке', title: r.draft.title };
      }
      case 'dims': {
        const d0 = await find(id);
        const complete = DIM_KEYS.every((k) => Number(d0.dims[k]) > 0);
        // Габариты с Kaspi или введённые вручную не трогаем; пустые (или оставшиеся от старых общих настроек) — оценка AI.
        if (complete && ['kaspi', 'manual', 'ai'].includes(d0.dimsBy)) return { stage: 'photos', message: `Габариты: ${d0.dims.length}×${d0.dims.width}×${d0.dims.height} см, ${d0.dims.weightBrutto} кг` };
        try {
          const r = await aiDims(req, { id, fillOnly: true });
          const x = r.draft.dims;
          return { stage: 'photos', message: `Габариты (AI): ${x.length}×${x.width}×${x.height} см, ${x.weightBrutto} кг` };
        } catch (error) {
          return { stage: 'attention', message: `${error.message} — откройте черновик и укажите габариты и вес, затем «Повторить»` };
        }
      }
      case 'photos': {
        const r = await photos({ id });
        if (r.left > 0 && !r.converted) throw Object.assign(new Error(r.errors[0] ? `Фото не подготовлены: ${r.errors[0].error}` : 'Фото не подготовлены'), { code: 'photos' });
        return r.left > 0 ? { stage: 'photos', message: `Фото: осталось ${r.left}` } : { stage: 'send', message: 'Фото готовы' };
      }
      case 'send': {
        const p = await preview({ id, origin });
        if (!p.ready) return { stage: 'attention', message: p.errors.map((e) => e.message).join('; ') };
        const settings = await getSettings();
        if (!settings.autoSend) return { stage: 'ready', message: 'проверьте черновик и нажмите «На WB»' };
        try {
          await submit({ id, origin });
        } catch (error) {
          if (['wb_exists', 'wb_rejected', 'bad_request'].includes(error.code) || error.status === 400) return { stage: 'attention', message: error.message };
          throw error;
        }
        return { stage: 'sent', message: 'карточка появится на WB в течение 30 минут' };
      }
      default:
        return { stage: job.stage, message: job.message };
    }
  }

  // Выполняет шаги очереди, пока укладывается в budgetMs: до CONCURRENCY товаров параллельно, каждый — шаг за шагом.
  // Один исполнитель за раз (аренда 'kwb-runner'): страница и крон не мешают друг другу.
  async function autoStep(req, { origin, budgetMs = 55_000 } = {}) {
    const started = now();
    const deadline = Date.now() + budgetMs;
    const runner = crypto.randomUUID();
    const first = await queue(true);
    if (!first.some((j) => AUTO_STAGES.includes(j.stage))) return { busy: false, idle: true, steps: 0, ...queueView(first) };
    const lease = await store.getValue('kwb-runner', {}, { fresh: true }).catch(() => ({}));
    if (lease && Number(lease.until) > now()) return { busy: true, steps: 0, ...queueView(first) };
    await store.set('kwb-runner', { until: now() + LEASE_MS, by: runner });
    let steps = 0;
    let latest = first;
    const taken = new Set();
    const left = () => Math.min(budgetMs - (now() - started), deadline - Date.now());
    const pick = (list) => list.find((j) => AUTO_STAGES.includes(j.stage) && !taken.has(j.id) && !(Number(j.lockUntil) > now()));

    // Ведёт одно задание по шагам; закончив его, берёт следующее из очереди.
    async function worker(job) {
      while (job) {
        if (steps && left() < (STAGE_NEED_MS[job.stage] || 14_000)) break;
        let next;
        try {
          next = await withDeadline(deadline - 2_000, () => runStage(req, job, origin));
          next.tries = next.stage === job.stage ? job.tries : 0;
        } catch (error) {
          const tries = (Number(job.tries) || 0) + 1;
          const hint = error.code === 'kaspi_unavailable' ? ' Можно открыть товар на Kaspi и нажать закладку «→ WB».' : '';
          next = tries >= MAX_TRIES
            ? { stage: job.draftId ? 'attention' : 'failed', message: `${error.message}${hint}`, tries }
            : { stage: job.stage, message: `Повтор ${tries} из ${MAX_TRIES - 1}: ${error.message}`, tries };
        }
        steps += 1;
        const failedNow = next.stage === job.stage && next.tries > (Number(job.tries) || 0);
        // одна запись очереди: итог шага + (если задание закончено) выбор следующего
        job = await mutateQueue((list) => {
          latest = list;
          const j = list.find((x) => x.id === job.id);
          if (j) Object.assign(j, next, { lockUntil: 0, updatedAt: now() });
          if (j && AUTO_STAGES.includes(j.stage) && !failedNow) return { ...j };
          const n = pick(list);
          if (n) taken.add(n.id);
          return n ? { ...n } : null;
        });
      }
    }

    try {
      const jobs = [];
      for (let i = 0; i < CONCURRENCY; i += 1) {
        const j = pick(first);
        if (!j) break;
        taken.add(j.id);
        jobs.push({ ...j });
      }
      await Promise.all(jobs.map((j) => worker(j)));
    } finally {
      await store.set('kwb-runner', { until: 0, by: runner }).catch(() => {});
    }
    return { busy: false, steps, ...queueView(latest) };
  }

  // ---------- список и настройки ----------
  function summary(d) {
    return {
      id: d.id, title: d.title, article: d.article, preview: d.images[0] || '', source: d.source, kaspiCode: d.kaspiCode,
      subjectName: d.subjectName, status: d.status, statusRu: STATUS_RU[d.status], error: d.error || '', price: d.price, nmId: d.nmId || 0,
      photos: d.status === 'created' ? Boolean(d.photosAt) : null, updatedAt: d.updatedAt,
    };
  }

  async function data() {
    const [list, settings] = await Promise.all([drafts(), getSettings()]);
    const counts = { all: list.length };
    STATUSES.forEach((s) => { counts[s] = list.filter((d) => d.status === s).length; });
    return {
      drafts: list.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).map(summary),
      counts,
      settings,
      relay: kaspiCard.relayStatus(),
      kaspiWorker: typeof kaspiCard.workerConfigured === 'function' && kaspiCard.workerConfigured(),
      wbApi: { configured: wbApi.configured(), status: wbApi.status() },
      blob: images.blobConfigured(),
      statuses: STATUS_RU,
    };
  }

  async function get({ id }) {
    return { draft: await find(id), settings: await getSettings() };
  }

  async function saveSettings(input = {}) {
    const prev = await getSettings();
    const markupPercent = input.markupPercent == null || input.markupPercent === '' ? prev.markupPercent : Number(input.markupPercent);
    if (!Number.isFinite(markupPercent) || markupPercent < 0 || markupPercent > 500) throw bad('Наценка должна быть от 0 до 500 %');
    const currency = 'currency' in input ? upper(input.currency) : prev.currency;
    if (currency && !CURRENCY_RE.test(currency)) throw bad('Валюта — три латинские буквы, например KZT или RUB');
    let rate = 'rate' in input ? (input.rate === '' || input.rate == null ? null : Number(String(input.rate).replace(',', '.'))) : prev.rate;
    if (rate != null && !(rate > 0)) throw bad('Курс должен быть больше 0');
    if (currency === 'KZT') rate = null;
    if (currency && currency !== 'KZT' && !rate) throw bad(`Укажите курс: сколько ₸ за 1 ${currency}`);
    const settings = {
      markupPercent,
      copyright: input.copyright == null ? prev.copyright : Boolean(input.copyright),
      autoSend: input.autoSend == null ? prev.autoSend : Boolean(input.autoSend),
      currency,
      rate,
    };
    await store.set('kwb-settings', settings);
    return { settings };
  }

  async function detectCurrency() {
    if (!wbApi.configured()) throw bad('Токен WB не задан (WB_CONTENT_TOKEN)', 'not_configured');
    let code = '';
    try {
      code = await timed('WB: валюта цен', () => wbApi.currency(), { budget: 15000, detail: (r) => r || 'нет товаров' });
    } catch (error) {
      if (error.code === 'wb_auth') throw bad('Токену WB не хватает категории «Цены и скидки» — выберите валюту вручную', 'wb_auth');
      throw error;
    }
    if (!code) return { currency: '', note: 'В кабинете WB ещё нет товаров с ценами — выберите валюту вручную' };
    return { currency: code };
  }

  async function subjectsSearch({ q }) {
    const name = str(q, 100).trim();
    if (name.length < 2) return { subjects: [] };
    if (!wbApi.configured()) throw bad('Токен WB не задан (WB_CONTENT_TOKEN)', 'not_configured');
    return { subjects: await timed('WB: поиск предмета', () => wbApi.subjects({ name, limit: 50 }), { budget: 15000, detail: (r) => `${r.length} шт.` }) };
  }

  // ---------- редактирование ----------
  async function save({ id, patch: input = {} } = {}) {
    if (!input || typeof input !== 'object') throw bad('Некорректный черновик WB');
    const d = await patch(id, (x, list) => {
      if (['sent', 'created'].includes(x.status)) throw bad('Карточка уже отправлена на WB — правьте её в кабинете WB');
      if ('title' in input) {
        const t = str(input.title, 300).replace(/\s+/g, ' ').trim();
        if (t.length > TITLE_MAX) throw bad(`Название WB — не больше ${TITLE_MAX} символов (сейчас ${t.length})`);
        x.title = t;
        delete x.notes.title;
      }
      if ('description' in input) x.description = str(input.description, DESC_MAX + 2000).trim();
      if ('brand' in input) x.brand = str(input.brand, 200).trim();
      if ('isbn' in input) x.isbn = str(input.isbn, 20).trim();
      if ('barcode' in input) {
        const b = digits(input.barcode);
        if (b && (b.length < 8 || b.length > 14)) throw bad('Штрихкод — от 8 до 14 цифр');
        x.barcode = b;
      }
      if ('article' in input) {
        const a = upper(str(input.article, 80));
        if (a && !SKU_RE.test(a)) throw bad('Артикул: только латиница, цифры, «-» и «_», до 72 символов');
        if (a && a !== x.article && list.some((o) => o.id !== x.id && o.article === a)) throw bad(`Артикул ${a} уже в другом черновике WB`);
        x.article = a;
      }
      if ('chars' in input && Array.isArray(input.chars)) {
        const values = new Map(input.chars.map((c) => [Number(c && c.id), str(c && c.value, 1000).trim()]));
        for (const c of x.chars) if (values.has(c.id)) c.value = values.get(c.id);
      }
      if ('dims' in input) {
        const next = normalizeDims(input.dims || {}, x.dims);
        if (DIM_KEYS.some((k) => next[k] !== x.dims[k])) { x.dimsBy = 'manual'; delete x.notes.dims; }
        x.dims = next;
      }
      if ('images' in input) x.images = (Array.isArray(input.images) ? input.images : []).map(String).filter((u) => /^https:\/\//i.test(u)).slice(0, MAX_IMAGES);
      if ('price' in input) {
        const p = input.price === '' || input.price == null ? null : Math.round(Number(input.price));
        if (p != null && !(p > 0)) throw bad('Цена должна быть больше 0');
        if (p !== x.price) x.priceBy = p == null ? '' : 'manual';
        x.price = p;
      }
      if ('copyright' in input) x.copyright = Boolean(input.copyright);
      if (x.status === 'error') { x.status = 'draft'; x.error = ''; }
    });
    return { draft: d };
  }

  async function priceFor({ id, article }) {
    const d0 = await find(id);
    const sku = upper(str(article == null ? d0.article : article, 80));
    if (!sku) throw bad('Укажите артикул');
    const hit = await lookupPrice({ sku });
    if (hit && hit.error) throw new Error(`«Прайс KASPI» не прочитан: ${hit.error}`);
    if (!hit) throw bad(`Артикул ${sku} не найден в «Прайс KASPI»`);
    const settings = await getSettings();
    return { article: upper(hit.sku), basePrice: hit.basePrice, markupPercent: settings.markupPercent, price: priceWithMarkup(hit.basePrice, settings.markupPercent) };
  }

  async function remove({ id }) {
    await mutate((list) => {
      const i = list.findIndex((x) => x.id === String(id || ''));
      if (i < 0) throw bad('Черновик WB не найден');
      list.splice(i, 1);
    });
    return { deleted: String(id) };
  }

  // ---------- фото → JPG (не меньше 700×900) → Blob ----------
  async function wbJpeg(buf) {
    const sharp = getSharp();
    const meta = await sharp(buf, { failOn: 'none' }).rotate().metadata();
    let input = buf;
    const w = Number(meta.autoOrient ? meta.autoOrient.width : meta.width) || 0;
    const h = Number(meta.autoOrient ? meta.autoOrient.height : meta.height) || 0;
    if (w && h && (w < MIN_W || h < MIN_H)) {
      input = await sharp(buf, { failOn: 'none' }).rotate()
        .resize({ width: 900, height: 1200, fit: 'contain', background: '#ffffff' })
        .flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer();
    }
    return images.toJpeg(input);
  }

  async function photos({ id }) {
    const d = await find(id);
    if (!images.blobConfigured()) throw bad('Vercel Blob не подключён (BLOB_READ_WRITE_TOKEN) — для WB нужны публичные ссылки на фото', 'not_configured');
    const todo = d.images.filter((u) => !isBlob(u)).slice(0, PHOTOS_MAX);
    if (!todo.length) return { draft: d, converted: 0, left: 0, errors: [] };
    const folder = `wb/${d.kaspiCode || d.article || d.id}`;
    const replaced = new Map();
    const errors = [];
    const until = Date.now() + 30_000; // одно нажатие «Фото» укладывается в запрос; в очереди — ещё и в её срок
    const left = () => Math.min(until - Date.now(), remainingMs());
    const one = async (u, got) => {
      try {
        let buf;
        if (kaspiCard.isKaspiImage(u)) {
          buf = got.get(kaspiCard.maxImageUrl(u));
          if (!buf || buf instanceof Error) throw buf || new Error('фото не получено');
        } else {
          buf = await design.downloadImage(u);
        }
        const jpg = await wbJpeg(buf);
        const name = crypto.createHash('sha1').update(u).digest('hex').slice(0, 12);
        replaced.set(u, await images.putJpeg(`cards/${folder}/${name}.jpg`, jpg));
      } catch (error) {
        errors.push({ url: u, error: error.message });
      }
    };
    for (let i = 0; i < todo.length; i += PHOTO_CHUNK) {
      if (i && left() < 10_000) break; // остальные фото — следующим шагом
      const part = todo.slice(i, i + PHOTO_CHUNK);
      const before = replaced.size;
      try {
        await timed('WB: фото → JPG → Blob', async () => {
          const kaspiUrls = part.filter((u) => kaspiCard.isKaspiImage(u));
          const got = kaspiUrls.length ? await kaspiCard.fetchImages(kaspiUrls) : new Map();
          await Promise.all(part.map((u) => one(u, got)));
        }, { budget: 25_000, detail: () => `${replaced.size - before} из ${part.length}` });
      } catch (error) {
        if (!replaced.size) throw error;
        break;
      }
    }
    const updated = await patch(id, (x) => {
      x.images = x.images.map((u) => replaced.get(u) || u);
      if (errors.length) x.notes.photos = `Не удалось подготовить фото: ${errors.length}. ${errors[0].error}`;
      else delete x.notes.photos;
    });
    return { draft: updated, converted: replaced.size, left: updated.images.filter((u) => !isBlob(u)).length, errors };
  }

  // ---------- предпросмотр и отправка ----------
  async function sectionSettings() {
    return (await store.getValue('settings', {}).catch(() => ({}))) || {};
  }

  function finalImages(d, sec, origin) {
    const list = cr.productPhotos(d.images, sec);
    const all = d.copyright && origin ? [...list, cr.sheetUrl(sec, origin)] : list;
    return all.slice(0, MAX_IMAGES);
  }

  function payloadOf(d, settings) {
    const characteristics = [];
    for (const c of d.chars) {
      const v = charValue(c);
      if (v == null || v === undefined || (Array.isArray(v) && !v.length)) continue;
      characteristics.push({ id: c.id, value: v });
    }
    const size = {};
    const price = wbPrice(d.price, settings);
    if (price) size.price = price;
    if (d.barcode) size.skus = [d.barcode];
    const variant = {
      vendorCode: d.article,
      title: d.title,
      description: d.description,
      dimensions: { length: Number(d.dims.length) || 0, width: Number(d.dims.width) || 0, height: Number(d.dims.height) || 0, weightBrutto: Number(d.dims.weightBrutto) || 0 },
      characteristics,
      sizes: [size],
    };
    if (d.brand) variant.brand = d.brand;
    return [{ subjectID: d.subjectId, variants: [variant] }];
  }

  function checks(d, settings, others = []) {
    const errors = [];
    const warnings = [];
    const twin = d.article && others.find((o) => o.id !== d.id && o.article === d.article);
    if (twin) errors.push({ field: 'article', message: `Артикул ${d.article} уже в другом черновике WB «${twin.title || twin.id}» — у карточек WB артикулы не повторяются` });
    if (!d.title) errors.push({ field: 'title', message: 'Укажите название' });
    else if (d.title.length > TITLE_MAX) errors.push({ field: 'title', message: `Название длиннее ${TITLE_MAX} символов (${d.title.length})` });
    if (!d.description) errors.push({ field: 'description', message: 'Добавьте описание' });
    else if (d.description.length > DESC_MAX) errors.push({ field: 'description', message: `Описание длиннее ${DESC_MAX} символов (${d.description.length})` });
    else if (d.description.length > DESC_SAFE) warnings.push({ field: 'description', message: `Описание ${d.description.length} символов: в части предметов WB лимит 1000–2000 — если WB вернёт ошибку, сократите` });
    if (!d.brand) warnings.push({ field: 'brand', message: 'Бренд не указан — карточка будет «без бренда»' });
    if (!d.subjectId) errors.push({ field: 'subject', message: 'Выберите предмет WB' });
    for (const c of d.chars) {
      const v = charValue(c);
      if (v === undefined) errors.push({ field: `char:${c.id}`, message: `«${c.name}» — нужно число${c.unit ? ` (${c.unit})` : ''}` });
      else if (c.required && (v == null || (Array.isArray(v) && !v.length))) errors.push({ field: `char:${c.id}`, message: `Заполните обязательную характеристику «${c.name}»` });
    }
    if (d.subjectId && !d.chars.length) warnings.push({ field: 'chars', message: 'Характеристики предмета не загружены — выберите предмет заново' });
    const missingDims = DIM_KEYS.filter((k) => !(Number(d.dims[k]) > 0));
    if (missingDims.length) errors.push({ field: 'dims', message: 'Укажите габариты (см) и вес с упаковкой (кг) этого товара — или нажмите «✨ Оценить AI»' });
    if (!d.article) errors.push({ field: 'article', message: 'Укажите свой артикул (KITAPENT… из «Прайс KASPI»)' });
    if (!(Number(d.price) > 0)) errors.push({ field: 'price', message: 'Укажите цену' });
    else if (!settings.currency) errors.push({ field: 'currency', message: 'Выберите валюту цен вашего кабинета WB в настройках раздела' });
    else if (!wbPrice(d.price, settings)) errors.push({ field: 'currency', message: `Укажите курс ₸ за 1 ${settings.currency} в настройках` });
    if (!d.images.length) errors.push({ field: 'images', message: 'Нужно хотя бы одно фото' });
    const notReady = d.images.filter((u) => !isBlob(u)).length;
    if (notReady) errors.push({ field: 'images', message: `Фото ещё не подготовлены (JPG в Vercel Blob): ${notReady}` });
    if (!d.barcode) warnings.push({ field: 'barcode', message: 'Нет штрихкода/ISBN — WB сгенерирует баркод сам' });
    if (!wbApi.configured()) errors.push({ field: 'token', message: 'Токен WB не задан (WB_CONTENT_TOKEN в Vercel)' });
    return { errors, warnings };
  }

  async function preview({ id, origin }) {
    const all = await drafts();
    const d = all.find((x) => x.id === String(id || ''));
    if (!d) throw bad('Черновик WB не найден');
    const settings = await getSettings();
    const { errors, warnings } = checks(d, settings, all);
    const sec = await sectionSettings();
    return {
      ready: !errors.length,
      errors,
      warnings,
      payload: payloadOf(d, settings),
      photos: finalImages(d, sec, origin),
      price: { kzt: d.price, wb: wbPrice(d.price, settings), currency: settings.currency },
    };
  }

  // Только по кнопке «Отправить на WB» после предпросмотра. Артикул уже есть на WB → карточка не создаётся.
  async function submit({ id, origin }) {
    const d = await find(id);
    if (['sent', 'created'].includes(d.status)) throw bad(d.status === 'sent' ? 'Карточка уже отправлена — дождитесь проверки статуса' : 'Карточка уже создана на WB');
    const settings = await getSettings();
    const { errors } = checks(d, settings, await drafts());
    if (errors.length) throw bad(`Карточка не готова: ${errors.map((e) => e.message).join('; ')}`);
    const same = (await timed('WB: есть ли артикул', () => wbApi.findCards(d.article), { budget: 15000, detail: (r) => `${r.length} шт.` }))
      .find((c) => upper(c.vendorCode) === upper(d.article));
    if (same) throw bad(`На WB уже есть карточка с артикулом ${d.article} (nmID ${same.nmId}) — новая не создана. Измените артикул или удалите черновик`, 'wb_exists');
    const payload = payloadOf(d, settings);
    try {
      await timed('WB: создание карточки', () => wbApi.upload(payload), { budget: 35000 });
    } catch (error) {
      if (error.code === 'wb_rejected' || error.status === 400) {
        await patch(id, (x) => { x.status = 'error'; x.error = error.message; });
      }
      throw error;
    }
    const sec = await sectionSettings();
    const updated = await patch(id, (x) => {
      x.status = 'sent';
      x.error = '';
      x.submittedAt = now();
      x.sentPayload = payload;
      x.sentPhotos = finalImages(x, sec, origin);
      x.photosAt = 0;
      delete x.notes.photos;
    });
    return { draft: updated };
  }

  // Статус: карточка нашлась по артикулу → «Создана на WB» + фото; артикул в списке несозданных → «Ошибка».
  // WB не знает бренд → запомнить бренд, убрать его из карточки и (при автоотправке) сразу отправить заново.
  async function resendWithoutBrand(d, message, origin, batch = null) {
    const brand = d.brand;
    await rememberMissingBrand(brand).catch((e) => console.warn('[cards] kwb brand', e.message));
    const settings = await getSettings();
    await patch(d.id, (x) => {
      if (batch && batch.batchUUID) x.seenBatches = [...(x.seenBatches || []), batch.batchUUID].slice(-20);
      x.kaspiBrand = x.kaspiBrand || brand;
      x.brand = '';
      x.status = settings.autoSend ? 'draft' : 'error';
      x.error = settings.autoSend ? '' : `${message}. Бренд убран — нажмите «На WB», чтобы отправить без бренда`;
      x.notes.brand = `Бренда «${brand}» нет на WB — ${settings.autoSend ? 'карточка отправлена заново без бренда' : 'бренд убран, карточка пойдёт без бренда'}`;
    });
    if (!settings.autoSend) return { draft: await find(d.id), found: false, resent: false };
    try {
      const r = await submit({ id: d.id, origin });
      return { draft: r.draft, found: false, resent: true };
    } catch (error) {
      const updated = await patch(d.id, (x) => { x.status = 'error'; x.error = `Без бренда тоже не отправилось: ${error.message}`; });
      return { draft: updated, found: false, resent: false };
    }
  }

  async function check({ id, origin }) {
    const d = await find(id);
    if (!['sent', 'created', 'error'].includes(d.status) || !d.submittedAt) throw bad('Карточка ещё не отправлена на WB');
    // Уже «Ошибка» из-за бренда (например, до этой доработки) — WB не спрашиваем, сразу отправляем без бренда.
    if (d.status === 'error' && d.brand && brandMissing(d.error)) return resendWithoutBrand(d, d.error, origin);
    const found = (await timed('WB: поиск карточки', () => wbApi.findCards(d.article), { budget: 15000 }))
      .find((c) => upper(c.vendorCode) === upper(d.article));
    if (found) {
      let photoError = '';
      let photosAt = d.photosAt || 0;
      const urls = Array.isArray(d.sentPhotos) && d.sentPhotos.length ? d.sentPhotos : finalImages(d, await sectionSettings(), origin);
      if (!photosAt && urls.length) {
        try {
          await timed('WB: загрузка фото', () => wbApi.mediaSave(found.nmId, urls), { budget: 20000 });
          photosAt = now();
        } catch (error) {
          photoError = error.message;
        }
      }
      const updated = await patch(id, (x) => {
        x.status = 'created';
        x.error = '';
        x.nmId = found.nmId;
        x.wbTitle = found.title;
        x.photosAt = photosAt;
        if (photoError) x.notes.photos = `Карточка создана, но фото не загрузились: ${photoError}. Нажмите «Проверить статус» ещё раз`;
        else delete x.notes.photos;
      });
      return { draft: updated, found: true };
    }
    if (d.status === 'sent' || d.status === 'error') {
      const batches = await timed('WB: несозданные карточки', () => wbApi.errorList({ limit: 100 }), { budget: 15000, detail: (r) => `${r.length} пакетов` });
      const want = upper(d.article);
      for (const b of batches) {
        const key = Object.keys(b.errors || {}).find((k) => upper(k) === want);
        if (!key) continue;
        const at = Date.parse(b.updatedAt);
        if (Number.isFinite(at) && at < d.submittedAt - 120_000) continue; // ошибка от прошлой отправки
        if (b.batchUUID && (d.seenBatches || []).includes(b.batchUUID)) continue; // уже обработана (например, бренд)
        const message = (b.errors[key] || []).join('; ') || 'WB не создал карточку (без описания ошибки)';
        if (!d.brand && d.kaspiBrand && brandMissing(message)) continue; // про бренд, которого в карточке уже нет
        if (d.brand && brandMissing(message)) return resendWithoutBrand(d, message, origin, b);
        const updated = await patch(id, (x) => { x.status = 'error'; x.error = message; });
        return { draft: updated, found: false };
      }
    }
    const waited = Math.round((now() - d.submittedAt) / 60000);
    const updated = await patch(id, (x) => {
      x.notes.wait = waited >= 60 ? `Карточки нет на WB уже ${waited} мин. и ошибок нет — проверьте раздел «Черновики» в кабинете WB` : 'WB создаёт карточку до 30 минут — статус проверяется автоматически каждые 15 минут';
    });
    return { draft: updated, found: false };
  }

  // ---------- cron ----------
  async function cron({ origin } = {}) {
    const list = await drafts(true);
    const pending = list.filter((d) => (d.status === 'sent' && now() - d.submittedAt < 3 * 86400_000)
      || (d.status === 'created' && !d.photosAt && now() - d.submittedAt < 3 * 86400_000)
      || (d.status === 'error' && d.brand && d.submittedAt && brandMissing(d.error)));
    if (!pending.length || !wbApi.configured()) return { pending: pending.length, checked: 0 };
    const results = [];
    for (const d of pending.slice(0, CRON_BATCH)) {
      try {
        const r = await check({ id: d.id, origin });
        results.push({ id: d.id, status: r.draft.status });
      } catch (error) {
        results.push({ id: d.id, error: error.message });
      }
    }
    return { pending: pending.length, checked: results.length, results };
  }

  return {
    aiDims, aiTitle, autoFinish, autoStep, autofill, autoSubject, check, chooseSubject, cron, data, detectCurrency, enqueue, fromKaspi, get, manual,
    photos, preview, priceFor, queueClear, queueData, queueRetry, remove, save, saveSettings, submit, subjectsSearch,
    __test: { payloadOf, checks, wbJpeg },
  };
}

module.exports = {
  createKaspiWbService, STATUSES, STATUS_RU, TITLE_MAX, brandMissing,
  priceWithMarkup, wbPrice, fitTitle, isbnBarcode, cleanDescription, dimsFromSpecs, heuristicChars, charValue, mergeChars, normalizeDims,
};
