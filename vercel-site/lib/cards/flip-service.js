'use strict';

// «Kaspi → Flip»: черновики карточек для Flip (вкладка внутри /cards, ops flip-* в lib/cards/handler.js).
//
// Источники черновика:
//   • ссылка или код товара Kaspi → страница товара через ретранслятор (lib/cards/kaspi-card.js);
//   • мои карточки WB → Kaspi со статусом «Опубликован» — данные берутся с карточки, без запросов к Kaspi;
//   • ручной ввод (когда ретранслятор не настроен или Kaspi не ответил).
// Артикул и цена — из «Прайс KASPI» (lib/cards/price-book.js): цена Flip = колонка N + наценка Flip из настроек
// (по умолчанию 0 %), округление вверх до 10 ₸; меняется вручную.
// Категория Flip: мой прошлый выбор для той же категории Kaspi → похожий по названию → AI среди моих прошлых
// категорий Flip. Ручной выбор запоминается (ключ flip-learn).
// Фото: CDN Kaspi / WB / ссылка → JPG → Vercel Blob (op=flip-photos, по несколько фото за запрос, шаг ≤ 20 с).
// Лист «Авторское право» — своя настройка Flip (вкл/выкл), всегда последнее фото.
// Дубли: мои товары на Flip (заказы/продажи из API) и витрина flip.kz по ISBN/штрихкоду (lib/flip/duplicates.js).
//
// Отправка на Flip НЕ подключена: методы создания товаров в API Flip не подтверждены (публичной документации нет).
// op=flip-submit отвечает flip_api_unconfirmed, пока по op=flip-probe-catalog не станет известно, какие методы есть.
// Мои существующие карточки и остатки на Flip этот раздел не трогает.

const crypto = require('node:crypto');
const cr = require('./copyright');
const { timed } = require('./steps');

const STATUSES = ['draft', 'sent', 'moderation', 'published', 'error'];
const STATUS_RU = { draft: 'Черновик', sent: 'Отправлено на Flip', moderation: 'На модерации Flip', published: 'Опубликован', error: 'Ошибка' };
const MAX_IMAGES = 30;
const MAX_BATCH = 30;
const PHOTOS_PER_STEP = 4;
const MAX_PAGE_CHARS = 3_000_000; // данные страницы от закладки (лимит тела запроса Vercel — 4,5 МБ)
const SKU_RE = /^[A-Za-z0-9_-]{1,40}$/;
const DEFAULT_SETTINGS = Object.freeze({ markupPercent: 0, copyright: true });
const SUBMIT_BLOCKED = 'Отправка на Flip ещё не подключена: методы создания товаров в API Flip не подтверждены. '
  + 'Нажмите «Проверить методы каталога Flip» и пришлите результат — после этого добавим отправку. '
  + 'Ваши существующие карточки и остатки на Flip не затронуты.';

function bad(message, code = 'bad_request') {
  const err = new Error(message);
  err.code = code;
  return err;
}

const str = (v, n = 500) => String(v == null ? '' : v).replace(/\r/g, '').slice(0, n);
const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const empty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);
const isBlob = (u) => /^https:\/\/[^/]+\.blob\.vercel-storage\.com\//i.test(String(u || ''));

function priceWithMarkup(base, markupPercent) {
  const b = Number(base);
  if (!(b > 0)) return null;
  return Math.ceil((b * (1 + (Number(markupPercent) || 0) / 100)) / 10) * 10;
}

// [{name, value}] из объекта, массива или строк «Название: значение».
function normalizeCharacteristics(value) {
  let list = [];
  if (Array.isArray(value)) list = value;
  else if (value && typeof value === 'object') list = Object.entries(value).map(([name, v]) => ({ name, value: Array.isArray(v) ? v.join(', ') : v }));
  else if (typeof value === 'string') {
    list = value.split('\n').map((line) => {
      const i = line.indexOf(':');
      return i > 0 ? { name: line.slice(0, i), value: line.slice(i + 1) } : null;
    });
  }
  const out = [];
  const seen = new Set();
  for (const x of list) {
    if (!x) continue;
    const name = str(x.name, 120).trim();
    const v = str(Array.isArray(x.value) ? x.value.join(', ') : x.value, 1000).trim();
    if (!name || !v || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, value: v });
  }
  return out.slice(0, 80);
}

function words(text) {
  return String(text || '').toLowerCase().replace(/ё/g, 'е').match(/[a-zа-яәіңғүұқөһ0-9]{3,}/gi) || [];
}

function stems(text) {
  return [...new Set(words(text).map((w) => w.slice(0, 5)))];
}

function overlap(a, b) {
  if (!a.length || !b.length) return 0;
  const sb = new Set(b);
  return a.filter((x) => sb.has(x)).length / Math.max(1, Math.min(a.length, b.length));
}

function createFlipService({ store, kaspiCard, priceBook, images, design, wb, ai, duplicates, flipClient, now = () => Date.now() }) {
  // ---------- хранилище ----------
  async function drafts(fresh = false) {
    const list = await store.getValue('flip-drafts', [], { fresh });
    return (Array.isArray(list) ? list : []).map(upgrade);
  }

  async function mutate(fn) {
    const list = await drafts(true);
    const result = await fn(list);
    const saved = await store.set('flip-drafts', list);
    if (saved && saved.persisted === false && store.durable && store.durable()) throw new Error(`Не удалось сохранить: ${saved.reason}`);
    return result;
  }

  async function find(id) {
    const d = (await drafts()).find((x) => x.id === String(id || ''));
    if (!d) throw bad('Черновик Flip не найден');
    return d;
  }

  async function patch(id, fn) {
    return mutate((list) => {
      const d = list.find((x) => x.id === String(id || ''));
      if (!d) throw bad('Черновик Flip не найден');
      fn(d, list);
      d.updatedAt = now();
      return d;
    });
  }

  async function getSettings() {
    const v = await store.getValue('flip-settings', {});
    const s = { ...DEFAULT_SETTINGS, ...(v && typeof v === 'object' ? v : {}) };
    return { markupPercent: Number(s.markupPercent) || 0, copyright: s.copyright !== false };
  }

  // Черновики из PR #26 (characteristics объектом, без source/notes) читаются как новые.
  function upgrade(d) {
    const x = { ...d };
    x.characteristics = normalizeCharacteristics(x.characteristics);
    x.source = x.source || (x.sourceCardId ? 'card' : x.kaspiCode ? 'kaspi' : 'manual');
    x.images = Array.isArray(x.images) ? x.images.filter(Boolean) : [];
    x.status = STATUSES.includes(x.status) ? x.status : 'draft';
    x.notes = x.notes && typeof x.notes === 'object' ? x.notes : {};
    x.kaspiCategory = x.kaspiCategory && typeof x.kaspiCategory === 'object' ? x.kaspiCategory : { code: '', title: '', path: [] };
    return x;
  }

  function baseDraft(fields, settings) {
    const t = now();
    return upgrade({
      id: crypto.randomUUID(),
      source: 'manual',
      sourceCardId: '',
      kaspiCode: '',
      sourceUrl: '',
      title: '',
      description: '',
      brand: '',
      kaspiCategory: { code: '', title: '', path: [] },
      category: '',
      categoryId: '',
      categoryBy: '',
      characteristics: [],
      images: [],
      article: '',
      isbn: '',
      barcode: '',
      basePrice: null,
      markupPercent: settings.markupPercent,
      price: null,
      priceBy: '',
      copyright: settings.copyright,
      status: 'draft',
      error: '',
      duplicates: null,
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
    if (hit && hit.error) {
      d.notes.price = `«Прайс KASPI» не прочитан: ${hit.error} — укажите артикул и цену вручную`;
      return;
    }
    if (!hit) {
      d.notes.price = d.article ? `Артикул ${d.article} не найден в «Прайс KASPI» — цену укажите вручную` : 'Товар не найден в «Прайс KASPI» по коду Kaspi — укажите свой артикул (KITAPENT…) и цену';
      return;
    }
    if (!keepArticle || !d.article) d.article = hit.sku;
    d.basePrice = hit.basePrice;
    d.markupPercent = settings.markupPercent;
    d.price = priceWithMarkup(hit.basePrice, settings.markupPercent);
    d.priceBy = d.price ? 'sheet' : '';
    delete d.notes.price;
    if (!d.price) d.notes.price = `В «Прайс KASPI» у ${hit.sku} нет цены (колонка N) — укажите цену вручную`;
  }

  // ---------- категория Flip ----------
  async function learned() {
    const v = await store.getValue('flip-learn', []).catch(() => []);
    return Array.isArray(v) ? v : [];
  }

  // Мой прошлый выбор для той же категории Kaspi → похожий по названию → AI среди моих категорий Flip.
  async function suggestCategory(d, req) {
    const list = await learned();
    if (!list.length) return null;
    const kc = d.kaspiCategory || {};
    const exact = list.find((l) => kc.code && l.kaspiCode === kc.code) || list.find((l) => kc.title && l.kaspiTitle && l.kaspiTitle.toLowerCase() === kc.title.toLowerCase());
    if (exact) return { category: exact.category, categoryId: exact.categoryId || '', by: 'learned' };
    const target = stems(`${kc.title} ${(kc.path || []).join(' ')} ${d.title}`);
    const options = [...new Map(list.map((l) => [l.category, l])).values()];
    const ranked = options.map((l) => ({ ...l, score: Math.max(overlap(stems(`${l.kaspiTitle} ${l.category}`), target), overlap(stems(l.category), target)) }))
      .sort((a, b) => b.score - a.score);
    if (ranked[0] && ranked[0].score >= 0.6) return { category: ranked[0].category, categoryId: ranked[0].categoryId || '', by: 'similar' };
    if (options.length < 2 || !ai || typeof ai.chat !== 'function') return null;
    try {
      const answer = await timed('AI категория Flip', () => ai.chat(req,
        'Ты подбираешь категорию маркетплейса Flip.kz для товара из Kaspi.kz. Выбери одну категорию строго из списка. Ответь только JSON {"category":"<как в списке>"} или {"category":""}, если ни одна не подходит.',
        [`Товар: ${d.title}`, `Категория Kaspi: ${[...(kc.path || []), kc.title].filter(Boolean).join(' / ')}`,
          `Категории Flip, которые я уже выбирал:\n${options.map((o) => o.category).join('\n')}`].join('\n\n'), { maxTokens: 200, json: true, dahl: true }), { budget: 20000 });
      const pick = String(ai.extractJson(answer).category || '');
      const hit = options.find((o) => o.category === pick);
      return hit ? { category: hit.category, categoryId: hit.categoryId || '', by: 'ai' } : null;
    } catch (error) {
      return null;
    }
  }

  async function rememberCategory(d) {
    const kc = d.kaspiCategory || {};
    if (!d.category || (!kc.code && !kc.title)) return;
    const list = await store.getValue('flip-learn', [], { fresh: true }).catch(() => []);
    const entry = { kaspiCode: kc.code || '', kaspiTitle: kc.title || '', category: d.category, categoryId: d.categoryId || '', at: now() };
    const next = [entry, ...(Array.isArray(list) ? list : []).filter((l) => !(l.kaspiCode === entry.kaspiCode && l.kaspiTitle === entry.kaspiTitle))].slice(0, 300);
    await store.set('flip-learn', next);
  }

  async function withCategory(d, req) {
    const pick = await suggestCategory(d, req).catch(() => null);
    if (pick) Object.assign(d, { category: pick.category, categoryId: pick.categoryId, categoryBy: pick.by });
    else d.notes.category = 'Категорию Flip выберите вручную — выбор запомнится для этой категории Kaspi';
    return d;
  }

  // ---------- список и настройки ----------
  function summary(d) {
    return {
      id: d.id, title: d.title, article: d.article, preview: d.images[0] || '', source: d.source, kaspiCode: d.kaspiCode,
      status: d.status, statusRu: STATUS_RU[d.status], error: d.error || '', price: d.price, updatedAt: d.updatedAt,
      duplicates: d.duplicates ? (d.duplicates.mine.length + d.duplicates.catalog.length) : null,
    };
  }

  async function data() {
    const [cards, list, settings] = await Promise.all([store.getValue('cards', []), drafts(), getSettings()]);
    const used = new Map(list.filter((d) => d.sourceCardId).map((d) => [d.sourceCardId, d.id]));
    const sources = (Array.isArray(cards) ? cards : [])
      .filter((c) => c.status === 'published')
      .map((c) => ({ id: c.id, title: c.title, sku: c.sku, preview: (c.images || [])[0] || '', isbn: c.isbn || '', updatedAt: c.updatedAt, draftId: used.get(c.id) || '' }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const counts = { all: list.length };
    STATUSES.forEach((s) => { counts[s] = list.filter((d) => d.status === s).length; });
    return {
      sources,
      drafts: list.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).map(summary),
      counts,
      settings,
      relay: kaspiCard.relayStatus(),
      flipApi: { configured: flipClient.configured(), submit: false, reason: SUBMIT_BLOCKED },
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
    const settings = { markupPercent, copyright: input.copyright == null ? prev.copyright : Boolean(input.copyright) };
    await store.set('flip-settings', settings);
    return { settings };
  }

  // ---------- создание ----------
  // Ссылка/код Kaspi → черновик. Тот же товар уже есть в черновиках — новый не создаётся.
  // html — данные страницы, которые прислала закладка «→ Flip» из браузера (Kaspi не отвечает серверам):
  // тогда к Kaspi сервер не обращается, страница только разбирается.
  async function fromKaspi(req, { url, html }) {
    const code = kaspiCard.parseCode(url);
    if (!code) throw bad('Нужна ссылка вида kaspi.kz/shop/p/…-123456789/ или код товара Kaspi');
    const existing = (await drafts()).find((d) => d.kaspiCode === code);
    if (existing) return { draft: existing, existing: true };
    if (html != null && (typeof html !== 'string' || html.length > MAX_PAGE_CHARS)) throw bad('Данные страницы Kaspi слишком большие или повреждены');
    const k = html
      ? { ...kaspiCard.parseHtml(html, { code }), via: 'browser' }
      : await timed('Kaspi: страница товара', () => kaspiCard.fetchProduct(code), { budget: 32000, detail: (r) => `${r.via} specs=${r.specs.length} фото=${r.images.length}` });
    if (html && k.code && k.code !== code) throw bad(`Данные страницы (товар ${k.code}) не совпадают со ссылкой (${code}) — откройте товар заново и нажмите «→ Flip»`);
    const settings = await getSettings();
    const d = baseDraft({
      source: 'kaspi',
      kaspiCode: k.code || code,
      sourceUrl: k.url,
      title: k.title,
      description: k.description,
      brand: k.brand,
      kaspiCategory: { code: k.category.code, title: k.category.title, path: k.category.path },
      characteristics: normalizeCharacteristics(k.specs.map((s) => ({ name: s.name, value: s.value }))),
      images: k.images.slice(0, MAX_IMAGES),
      isbn: digits(k.fields.isbn).length >= 10 ? String(k.fields.isbn) : '',
      barcode: k.fields.barcode || '',
      kaspi: { price: k.price, fields: k.fields, via: k.via },
    }, settings);
    if (!d.description) d.notes.description = 'На Kaspi у товара нет описания — напишите его перед отправкой';
    applyPrice(d, await lookupPrice({ kaspiCode: d.kaspiCode }), settings);
    await withCategory(d, req);
    await mutate((list) => { list.push(d); });
    return { draft: d, existing: false };
  }

  // Мои опубликованные карточки WB → Kaspi → черновики (данные с карточки, без запросов к Kaspi).
  async function fromCards(req, { sourceIds = [] } = {}) {
    const ids = [...new Set((Array.isArray(sourceIds) ? sourceIds : []).map(String).filter(Boolean))].slice(0, MAX_BATCH);
    if (!ids.length) throw bad('Отметьте карточки');
    const cards = await store.getValue('cards', [], { fresh: true });
    const settings = await getSettings();
    const sectionSettings = await store.getValue('settings', {}).catch(() => ({})) || {};
    const current = await drafts(true);
    const created = [];
    const skipped = [];
    for (const id of ids) {
      const c = (Array.isArray(cards) ? cards : []).find((x) => x.id === id);
      if (!c || c.status !== 'published') { skipped.push({ id, reason: 'карточка не найдена или не опубликована' }); continue; }
      const had = current.find((d) => d.sourceCardId === id);
      if (had) { skipped.push({ id, reason: 'черновик Flip уже есть', draftId: had.id }); continue; }
      const options = Array.isArray(c.wb && c.wb.options) ? c.wb.options : [];
      const isbn = c.isbn || (options.find((o) => /isbn/i.test(o.name)) || {}).value || '';
      const d = baseDraft({
        source: 'card',
        sourceCardId: c.id,
        sourceUrl: c.sourceUrl || '',
        title: c.title || '',
        description: c.description || '',
        brand: c.brand || '',
        kaspiCategory: { code: c.categoryCode || '', title: c.categoryTitle || '', path: [] },
        characteristics: normalizeCharacteristics([...(isbn ? [{ name: 'ISBN', value: isbn }] : []), ...options]),
        images: cr.productPhotos(c.images, sectionSettings).slice(0, MAX_IMAGES),
        article: String(c.sku || '').trim().toUpperCase(),
        isbn: String(isbn || ''),
      }, settings);
      applyPrice(d, await lookupPrice({ sku: d.article }), settings, { keepArticle: true });
      await withCategory(d, req);
      created.push(d);
      current.push(d);
    }
    if (created.length) await mutate((list) => { list.push(...created); });
    return { created, skipped };
  }

  // Ручной ввод: ретранслятор не настроен / Kaspi не ответил.
  async function manual(req, body = {}) {
    const settings = await getSettings();
    const code = kaspiCard.parseCode(body.sourceUrl);
    const d = baseDraft({
      source: 'manual',
      kaspiCode: code,
      sourceUrl: code ? kaspiCard.productUrl(code) : str(body.sourceUrl).trim(),
      title: str(body.title, 300).trim(),
      description: str(body.description, 20000).trim(),
      brand: str(body.brand, 200).trim(),
      kaspiCategory: { code: '', title: str(body.kaspiCategory, 200).trim(), path: [] },
      characteristics: normalizeCharacteristics(body.characteristics),
      images: (Array.isArray(body.images) ? body.images : String(body.images || '').split('\n')).map((u) => String(u).trim()).filter((u) => /^https:\/\//i.test(u)).slice(0, MAX_IMAGES),
      article: str(body.article, 40).trim().toUpperCase(),
      isbn: str(body.isbn, 20).trim(),
      barcode: str(body.barcode, 20).trim(),
    }, settings);
    if (!d.title) throw bad('Укажите название товара');
    if (d.article && !SKU_RE.test(d.article)) throw bad('Артикул: только латиница, цифры, «-» и «_»');
    applyPrice(d, await lookupPrice(d.article ? { sku: d.article } : { kaspiCode: code }), settings, { keepArticle: true });
    await withCategory(d, req);
    await mutate((list) => { list.push(d); });
    return { draft: d };
  }

  // ---------- редактирование ----------
  async function save({ id, patch: input = {} } = {}) {
    if (!input || typeof input !== 'object') throw bad('Некорректный черновик Flip');
    let categoryChanged = false;
    const d = await patch(id, (x, list) => {
      if (['sent', 'moderation'].includes(x.status)) throw bad('Черновик уже отправлен на Flip — дождитесь результата модерации');
      const prevCategory = x.category;
      for (const key of ['title', 'brand', 'category', 'categoryId', 'isbn', 'barcode']) {
        if (key in input) x[key] = str(input[key], key === 'title' ? 300 : 200).trim();
      }
      if ('description' in input) x.description = str(input.description, 20000).trim();
      if ('article' in input) {
        const a = str(input.article, 40).trim().toUpperCase();
        if (a && !SKU_RE.test(a)) throw bad('Артикул: только латиница, цифры, «-» и «_», до 40 символов');
        if (a && list.some((o) => o.id !== x.id && o.article === a)) throw bad(`Артикул ${a} уже в другом черновике Flip`);
        x.article = a;
      }
      if ('characteristics' in input) x.characteristics = normalizeCharacteristics(input.characteristics);
      if ('images' in input) x.images = (Array.isArray(input.images) ? input.images : []).map(String).filter((u) => /^https:\/\//i.test(u)).slice(0, MAX_IMAGES);
      if ('price' in input) {
        const p = input.price === '' || input.price == null ? null : Math.round(Number(input.price));
        if (p != null && !(p > 0)) throw bad('Цена должна быть больше 0');
        if (p !== x.price) x.priceBy = p == null ? '' : 'manual';
        x.price = p;
      }
      if ('copyright' in input) x.copyright = Boolean(input.copyright);
      if (x.category !== prevCategory) {
        categoryChanged = Boolean(x.category);
        x.categoryBy = x.category ? 'manual' : '';
        if (x.category) delete x.notes.category;
      }
      if (x.status === 'error') { x.status = 'draft'; x.error = ''; }
      if ('isbn' in input || 'barcode' in input || 'article' in input) x.duplicates = null; // проверить заново
    });
    if (categoryChanged) await rememberCategory(d).catch((e) => console.warn('[cards] flip learn', e.message));
    return { draft: d };
  }

  // «Цена из прайса»: артикул → колонка N + текущая наценка.
  async function priceFor({ id, article }) {
    const d0 = await find(id);
    const sku = str(article == null ? d0.article : article, 40).trim().toUpperCase();
    if (!sku) throw bad('Укажите артикул');
    const hit = await lookupPrice({ sku });
    if (hit && hit.error) throw new Error(`«Прайс KASPI» не прочитан: ${hit.error}`);
    if (!hit) throw bad(`Артикул ${sku} не найден в «Прайс KASPI»`);
    const settings = await getSettings();
    return { article: hit.sku, basePrice: hit.basePrice, markupPercent: settings.markupPercent, price: priceWithMarkup(hit.basePrice, settings.markupPercent) };
  }

  async function remove({ id }) {
    await mutate((list) => {
      const i = list.findIndex((x) => x.id === String(id || ''));
      if (i < 0) throw bad('Черновик Flip не найден');
      list.splice(i, 1);
    });
    return { deleted: String(id) };
  }

  // ---------- дубли ----------
  async function checkDuplicates({ id }) {
    const d = await find(id);
    const others = (await drafts()).filter((x) => x.id !== d.id && (
      (d.article && x.article === d.article)
      || (digits(d.isbn).length >= 10 && digits(x.isbn) === digits(d.isbn))
      || (digits(d.barcode).length >= 8 && digits(x.barcode) === digits(d.barcode))));
    const result = await timed('Flip: проверка дублей', () => duplicates.check(d), { budget: 25000, detail: (r) => `мои=${r.mine.length} каталог=${r.catalog.length}` });
    result.drafts = others.map((x) => ({ id: x.id, title: x.title, article: x.article, status: x.status }));
    const updated = await patch(id, (x) => { x.duplicates = result; });
    return { draft: updated };
  }

  // ---------- фото → JPG → Blob ----------
  async function photos({ id, origin }) {
    const d = await find(id);
    if (!images.blobConfigured()) throw bad('Vercel Blob не подключён (BLOB_READ_WRITE_TOKEN) — для Flip нужны публичные ссылки на фото', 'not_configured');
    const todo = d.images.filter((u) => !isBlob(u)).slice(0, PHOTOS_PER_STEP);
    if (!todo.length) return { draft: d, converted: 0, left: 0, errors: [] };
    const folder = `flip/${d.kaspiCode || d.article || d.id}`;
    const replaced = new Map();
    const errors = [];
    await timed('Flip: фото → JPG → Blob', async () => {
      const kaspiUrls = todo.filter((u) => kaspiCard.isKaspiImage(u));
      const got = kaspiUrls.length ? await kaspiCard.fetchImages(kaspiUrls) : new Map();
      for (const u of todo) {
        try {
          let buf;
          if (kaspiCard.isKaspiImage(u)) {
            buf = got.get(kaspiCard.maxImageUrl(u));
            if (!buf || buf instanceof Error) throw buf || new Error('фото не получено');
          } else if (wb.isWbImage(u)) {
            replaced.set(u, await images.publish(u, { origin, folder }));
            continue;
          } else {
            buf = await design.downloadImage(u);
          }
          const jpg = await images.toJpeg(buf);
          const name = crypto.createHash('sha1').update(u).digest('hex').slice(0, 12);
          replaced.set(u, await images.putJpeg(`cards/${folder}/${name}.jpg`, jpg));
        } catch (error) {
          errors.push({ url: u, error: error.message });
        }
      }
    }, { budget: 20000, detail: () => `${replaced.size} из ${todo.length}` });
    const updated = await patch(id, (x) => {
      x.images = x.images.map((u) => replaced.get(u) || u);
      if (errors.length) x.notes.photos = `Не удалось подготовить фото: ${errors.length}. ${errors[0].error}`;
      else delete x.notes.photos;
    });
    // left — сколько фото ещё не в Blob; UI повторяет шаг, пока left > 0 и прошлый шаг что-то сделал.
    return { draft: updated, converted: replaced.size, left: updated.images.filter((u) => !isBlob(u)).length, errors };
  }

  // ---------- предпросмотр ----------
  function finalImages(d, sectionSettings, origin) {
    const list = cr.productPhotos(d.images, sectionSettings);
    return d.copyright ? [...list, cr.sheetUrl(sectionSettings, origin)] : list;
  }

  async function preview({ id, origin }) {
    const d = await find(id);
    const sectionSettings = await store.getValue('settings', {}).catch(() => ({})) || {};
    const errors = [];
    const warnings = [];
    if (!d.title) errors.push({ field: 'title', message: 'Укажите название' });
    if (!d.description) errors.push({ field: 'description', message: 'Добавьте описание' });
    if (!d.category) errors.push({ field: 'category', message: 'Выберите категорию Flip' });
    if (!d.article) errors.push({ field: 'article', message: 'Укажите свой артикул (KITAPENT… из «Прайс KASPI»)' });
    if (!(Number(d.price) > 0)) errors.push({ field: 'price', message: 'Укажите цену' });
    if (!d.images.length) errors.push({ field: 'images', message: 'Нужно хотя бы одно фото' });
    const notReady = d.images.filter((u) => !isBlob(u)).length;
    if (notReady) errors.push({ field: 'images', message: `Фото ещё не подготовлены (JPG в Vercel Blob): ${notReady}` });
    if (!digits(d.isbn) && !digits(d.barcode)) warnings.push({ field: 'barcode', message: 'Нет штрихкода/ISBN — дубли в каталоге Flip не проверить' });
    if (!d.duplicates) warnings.push({ field: 'duplicates', message: 'Дубли на Flip ещё не проверены' });
    else if (d.duplicates.mine.length) warnings.push({ field: 'duplicates', message: `Товар уже есть у вас на Flip (${d.duplicates.mine.length}) — новую карточку не создавать` });
    else if (d.duplicates.catalog.length) warnings.push({ field: 'duplicates', message: `Похожий товар уже есть в каталоге Flip (${d.duplicates.catalog.length}) — проверьте ссылки` });
    const payload = {
      title: d.title,
      description: d.description,
      brand: d.brand,
      category: d.category,
      categoryId: d.categoryId || undefined,
      characteristics: d.characteristics,
      article: d.article,
      barcode: d.barcode || undefined,
      isbn: d.isbn || undefined,
      price: d.price,
      images: finalImages(d, sectionSettings, origin),
    };
    // previewHash — отпечаток ровно того, что показано в предпросмотре; submit примет только его.
    return { ready: !errors.length, errors, warnings, payload, previewHash: payloadHash(payload), submit: { available: false, reason: SUBMIT_BLOCKED } };
  }

  function payloadHash(payload) {
    return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32);
  }

  // Отправка — только по кнопке после предпросмотра; пока методы API Flip не подтверждены, ничего не отправляется.
  // Без подтверждения ({confirm: true} и previewHash текущего предпросмотра) — отказ confirm_required:
  // карточка уходит на Flip только такой, какой её видели в предпросмотре и после явного нажатия кнопки.
  async function submit({ id, confirm, previewHash, origin } = {}) {
    if (confirm !== true) throw bad('Отправка на Flip — только кнопкой «Отправить на Flip» после предпросмотра', 'confirm_required');
    const pv = await preview({ id, origin });
    if (!previewHash || previewHash !== pv.previewHash) throw bad('Карточка изменилась после предпросмотра — откройте предпросмотр заново и проверьте её', 'confirm_required');
    if (!pv.ready) throw bad(`Карточка не готова: ${pv.errors.map((e) => e.message).join('; ')}`);
    if (pv.warnings.some((w) => w.field === 'duplicates' && /уже есть у вас/.test(w.message))) throw bad('Товар уже есть у вас на Flip — новую карточку не создаём', 'flip_duplicate');
    throw bad(SUBMIT_BLOCKED, 'flip_api_unconfirmed');
  }

  // ---------- cron ----------
  // Статусы «Отправлено на Flip» / «На модерации Flip» появятся вместе с отправкой (метод статуса тоже ещё не подтверждён).
  async function cron() {
    const pending = (await drafts(true)).filter((d) => d.status === 'sent' || d.status === 'moderation');
    return { pending: pending.length, checked: 0, note: pending.length ? 'Проверка статусов Flip не подключена: метод API не подтверждён' : '' };
  }

  async function categories() {
    const list = await learned();
    return { categories: [...new Map(list.map((l) => [l.category, { title: l.category, id: l.categoryId || '' }])).values()], source: 'learned' };
  }

  return {
    categories, checkDuplicates, cron, data, fromCards, fromKaspi, get, manual, photos, preview, priceFor, remove, save, saveSettings, submit,
    __test: { normalizeCharacteristics, priceWithMarkup, suggestCategory },
  };
}

module.exports = { createFlipService, STATUSES, STATUS_RU, SUBMIT_BLOCKED, normalizeCharacteristics, priceWithMarkup };
