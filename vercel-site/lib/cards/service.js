'use strict';

// «Копирование карточек с МП»: WB card → draft → Kaspi content import → price row.

const crypto = require('node:crypto');
const { timed } = require('./steps');
const mapping = require('./mapping');
const cr = require('./copyright');
const DEFAULT_TEMPLATE = require('./design-template');
// The earlier template with kz/ru captions — replaced by the book photo prompt (2026-12-11).
const LEGACY_TEMPLATE = /^\s*Ты\s*—\s*профессиональный дизайнер карточек товаров/;
const isbnDefault = require('./isbn');

const STATUSES = ['draft', 'review', 'published', 'error'];
const { updateList, updateValue } = require('./update');
const MAX_IMAGES = cr.MAX_PHOTOS; // Kaspi: 9 product photos + the copyright sheet = 10
const MAX_DRAFT_IMAGES = 60; // a draft keeps every WB photo; extra ones are deleted by hand before publishing
const DEFAULT_PRICE = 6000; // ₸, every new card starts with it — the real price is set later
const PAGE = 20;
const NO_CATEGORY = 'none';
const MOVE_MAX = 5; // cards per «move to category» request: AI fills the attributes of each one
const SKU_RE = /^[A-Za-z0-9_-]{1,40}$/;

function bad(message) {
  const err = new Error(message);
  err.code = 'bad_request';
  return err;
}

function createService({ store, wb, kaspi, ai, images, price, design, isbn: isbnLib = isbnDefault, now = () => Date.now() }) {
  // ---------- storage ----------
  async function all(fresh = false) {
    const list = await store.getValue('cards', [], { fresh });
    return Array.isArray(list) ? list : [];
  }

  async function mutate(fn) {
    return updateList(store, 'cards', fn); // fn may run again: see lib/cards/update.js
  }

  async function find(id) {
    const card = (await all()).find((c) => c.id === id);
    if (!card) throw bad('Карточка не найдена');
    return card;
  }

  function summary(c) {
    return {
      id: c.id,
      title: c.title,
      sku: c.sku,
      preview: (c.images && c.images[0]) || '',
      source: c.source,
      sourceUrl: c.sourceUrl,
      sourceId: c.sourceId,
      status: c.status,
      categoryCode: c.categoryCode || '',
      categoryTitle: c.categoryTitle || c.categoryCode || '',
      kaspiError: c.kaspiError || '',
      updatedAt: c.updatedAt,
      priceRowAddedAt: (c.priceRow && c.priceRow.addedAt) || 0,
    };
  }

  // Cards of the filter in the list order. category: '' — any, NO_CATEGORY — not chosen yet, else a Kaspi code.
  // sort 'category': by category name (cards without one first), newest first inside a category.
  function pickCards(cards, { status = 'all', q = '', category = '', sort = '' }) {
    const needle = String(q || '').trim().toLowerCase();
    const found = cards.filter((c) => (status === 'all' || c.status === status)
      && (!needle || `${c.title} ${c.sku} ${c.sourceId}`.toLowerCase().includes(needle)));
    const groups = new Map();
    for (const c of found) {
      const code = c.categoryCode || NO_CATEGORY;
      const g = groups.get(code) || { code, title: c.categoryCode ? c.categoryTitle || c.categoryCode : 'Без категории', count: 0 };
      g.count += 1;
      groups.set(code, g);
    }
    const categories = [...groups.values()].sort((a, b) => (b.code === NO_CATEGORY) - (a.code === NO_CATEGORY) || a.title.localeCompare(b.title, 'ru') || (a.code < b.code ? -1 : 1));
    const order = new Map(categories.map((g, i) => [g.code, i]));
    const rank = (c) => (sort === 'category' ? order.get(c.categoryCode || NO_CATEGORY) : 0);
    const items = found.filter((c) => !category || (c.categoryCode || NO_CATEGORY) === category)
      .sort((a, b) => rank(a) - rank(b) || (b.updatedAt || 0) - (a.updatedAt || 0));
    return { items, categories };
  }

  async function list({ page = 1, ...filter } = {}) {
    const cards = await all();
    const counts = { all: cards.length };
    STATUSES.forEach((s) => { counts[s] = cards.filter((c) => c.status === s).length; });
    const { items, categories } = pickCards(cards, filter);
    const pages = Math.max(1, Math.ceil(items.length / PAGE));
    const p = Math.min(Math.max(1, Number(page) || 1), pages);
    return { items: items.slice((p - 1) * PAGE, p * PAGE).map(summary), counts, categories, page: p, pages, total: items.length };
  }

  // Every card of the filter, in the list order — for «‹ / ›» between cards and bulk actions.
  async function ids(filter = {}) {
    const items = pickCards(await all(), filter).items.map((c) => ({ id: c.id, sku: c.sku, title: c.title, status: c.status }));
    return { items, total: items.length };
  }

  // ---------- creation ----------
  // Every article already used on the site (cards + Flip drafts) — «Прайс KASPI» is read by price.js.
  async function usedSkus() {
    const drafts = await store.getValue('flip-drafts', []).catch(() => []);
    return [...(await all()).map((c) => c.sku), ...(Array.isArray(drafts) ? drafts.map((d) => d.article) : [])].filter(Boolean);
  }

  // WB copies: WB00001 for goods, WBBOOK00001 for books (shared counter, never repeats).
  async function nextSku({ book = false } = {}) {
    return price.nextWbSku({ book, extra: await usedSkus() });
  }

  // ISBN of a WB book: WB characteristics → search (≤ 2 s) → generated 978-601-… (not used by another card).
  async function resolveIsbn(data) {
    const fromWb = isbnLib.fromOptions(data.options);
    if (fromWb) return { isbn: fromWb, isbnSource: 'wb' };
    if (!isbnLib.isBookWb(data)) return { isbn: '', isbnSource: '' };
    const found = await timed('ISBN поиск', () => isbnLib.lookup({ title: data.title, author: isbnLib.authorFrom(data.options) }), { budget: isbnLib.LOOKUP_TIMEOUT + 500, detail: (r) => r || 'не найден' })
      .catch(() => '');
    if (found) return { isbn: found, isbnSource: 'search' };
    const taken = new Set((await all()).map((c) => c.isbn).filter(Boolean));
    return { isbn: isbnLib.generate(taken), isbnSource: 'generated' };
  }

  // ---------- automatic category & attributes (separate requests, each ≤ 20 s per step) ----------
  async function patchCard(id, fn) {
    return mutate((list) => {
      const c = list.find((x) => x.id === id);
      if (!c) throw bad('Карточка не найдена');
      fn(c);
      c.updatedAt = now();
      return c;
    });
  }

  function note(card, key, text) {
    card.auto = card.auto || {};
    card.auto.notes = { ...(card.auto.notes || {}), [key]: text || undefined };
    if (!text) delete card.auto.notes[key];
  }

  async function autoCategory(req, { id }) {
    const card = await find(id);
    if (!kaspi.configured()) {
      return { card: await patchCard(id, (c) => note(c, 'category', 'KASPI_API_TOKEN не настроен — выберите категорию вручную')) };
    }
    const cats = await timed('Kaspi категории', (signal) => kaspi.categories({ signal }), { detail: (r) => `${r.length} шт.` });
    const learned = await store.getValue('learn', []);
    let pick;
    let aiError = '';
    try {
      pick = await timed('AI категория', () => ai.pickCategory(req, { categories: cats, wb: card.wb, learned }), { budget: 30_000, detail: (r) => `${r.code} (${r.by})` });
    } catch (error) {
      aiError = error.message;
      const top = ai.__test.rankCategories(cats, card.wb);
      pick = { code: top[0] ? top[0].code : '', by: 'keywords' };
    }
    const updated = await patchCard(id, (c) => {
      c.auto = c.auto || {};
      c.auto.categoryBy = pick.by;
      c.auto.suggestedCategory = pick.code;
      if (pick.code) {
        c.categoryCode = pick.code;
        c.categoryTitle = (cats.find((x) => x.code === pick.code) || {}).title || pick.code;
      }
      if (pick.aiError || aiError) c.auto.aiError = shortError(pick.aiError || aiError);
      note(c, 'category', pick.code ? (pick.aiError || aiError ? 'Категория подобрана по ключевым словам — проверьте' : '') : 'Категорию подобрать не удалось — выберите вручную');
    });
    return { card: updated };
  }

  // WB first (direct transfer, no AI), then AI only for what is still empty.
  // existing: values already on the card (user input wins and is never overwritten).
  function withoutStubs(values) {
    return Object.fromEntries(Object.entries(values || {}).filter(([, v]) => !mapping.isNoAuthor(v)));
  }

  async function fillPipeline(req, attrs, card, current = {}) {
    const existing = withoutStubs(current);
    const wbPart = mapping.fromWb(attrs, card);
    const values = {};
    const sources = {};
    // The card's ISBN (WB / found / generated) always goes into the Kaspi ISBN field.
    const isbnAttr = card.isbn ? attrs.find((a) => /isbn/i.test(a.code) || /isbn/i.test(a.title || '')) : null;
    if (isbnAttr && empty(existing[isbnAttr.code])) {
      values[isbnAttr.code] = isbnAttr.multiValued ? [card.isbn] : card.isbn;
      sources[isbnAttr.code] = 'isbn';
    }
    for (const [k, v] of Object.entries(wbPart.values)) {
      if (empty(existing[k]) && empty(values[k])) { values[k] = v; sources[k] = 'wb'; }
    }
    console.log(`[cards] WB → Kaspi напрямую: ${Object.keys(values).length} из ${attrs.length} (${wbPart.matched.map((m) => `${m.code}←${m.from}`).join(', ').slice(0, 600)})`);
    const fromWbCount = Object.keys(values).length;
    for (const a of attrs) {
      const yes = empty(existing[a.code]) && empty(values[a.code]) ? mapping.largePrintYes(a) : null;
      if (yes != null) { values[a.code] = yes; sources[a.code] = 'default'; }
    }
    const remaining = attrs.filter((a) => empty(values[a.code]) && empty(existing[a.code]));
    let aiError = '';
    let aiCount = 0;
    if (remaining.length) {
      try {
        const filled = await timed('AI атрибуты (только пустые)', () => ai.fillAttributes(req, { attrs: remaining, wb: card.wb, heuristic: false }),
          { budget: 30_000, detail: (r) => `${Object.keys(r.values).length} из ${remaining.length}` });
        if (filled.error) aiError = filled.error;
        for (const a of remaining) {
          const v = filled.values[a.code];
          if (!empty(v)) { values[a.code] = v; sources[a.code] = 'ai'; aiCount += 1; }
        }
      } catch (error) {
        aiError = error.message;
      }
    }
    for (const a of attrs) {
      const stub = empty(existing[a.code]) && empty(values[a.code]) ? mapping.authorStub(a) : null;
      if (stub != null) { values[a.code] = stub; sources[a.code] = 'default'; }
    }
    const missing = attrs.filter((a) => a.mandatory && empty(values[a.code]) && empty(existing[a.code])).map((a) => a.title);
    return { values, sources, aiError, wbCount: fromWbCount, aiCount, missing };
  }

  function shortError(text) {
    const s = String(text || '');
    if (/credit card|AI Gateway/i.test(s)) return 'AI недоступен';
    return s.length > 160 ? `${s.slice(0, 157)}…` : s;
  }

  async function autoAttributes(req, { id }) {
    const card = await find(id);
    if (!card.categoryCode) throw bad('Сначала выберите категорию');
    const info = await attributesRu(req, card.categoryCode);
    const r = await fillPipeline(req, info.attributes, card, card.attributes || {});
    const updated = await patchCard(id, (c) => {
      const kept = withoutStubs(c.attributes);
      c.attributes = { ...r.values, ...kept };
      c.attrSource = { ...(c.attrSource || {}), ...Object.fromEntries(Object.entries(r.sources).filter(([k]) => !(k in kept))) };
      c.auto = c.auto || {};
      delete c.auto.error;
      c.auto.attributesBy = r.aiCount ? 'wb+ai' : 'wb';
      c.auto.fill = { wb: r.wbCount, ai: r.aiCount, missing: r.missing };
      if (r.aiError) c.auto.aiError = shortError(r.aiError); else if (r.aiCount) delete c.auto.aiError;
      note(c, 'attributes', [
        info.partial ? 'Часть справочников Kaspi ещё не загрузилась — нажмите «Подобрать атрибуты» ещё раз через минуту' : '',
      ].filter(Boolean).join('. '));
    });
    return { card: updated, partial: info.partial };
  }

  // ---------- section settings (copyright text & sheet) ----------
  // Reads wait for the Google Sheet at most 5 s (the last known settings / defaults are used
  // meanwhile); saving settings reads without that limit, so it never overwrites them with defaults.
  async function getSettings({ strict = false } = {}) {
    return parseSettings(await store.getValue('settings', {}, strict ? undefined : { deadline: 5000 }));
  }

  // change(current) → new settings; two saves at once do not cancel each other.
  async function updateSettings(change) {
    return updateValue(store, 'settings', {}, (v) => change(parseSettings(v)));
  }

  function parseSettings(v) {
    return {
      copyrightText: String((v && v.copyrightText) || cr.DEFAULT_TEXT),
      copyrightImage: String((v && v.copyrightImage) || ''),
      previousTexts: Array.isArray(v && v.previousTexts) ? v.previousTexts : [],
      designTemplate: (v && v.designTemplate && !LEGACY_TEMPLATE.test(v.designTemplate)) ? String(v.designTemplate) : DEFAULT_TEMPLATE,
      autoCover: !(v && v.autoCover === false), // AI cover for every draft without a click
      chatgptTemplate: String((v && v.chatgptTemplate) || ''), // '' → the text of designTemplate
    };
  }

  function settingsView(settings, origin) {
    return {
      copyrightText: settings.copyrightText, copyrightImage: cr.sheetUrl(settings, origin), customImage: Boolean(settings.copyrightImage), defaultText: cr.DEFAULT_TEXT,
      designTemplate: settings.designTemplate, defaultTemplate: DEFAULT_TEMPLATE, chatgptTemplate: settings.chatgptTemplate, autoCover: settings.autoCover,
      imageAi: design ? (design.imageAiName ? design.imageAiName() : (design.cfConfigured() ? 'Cloudflare Workers AI' : '')) : '',
    };
  }

  async function settings({ origin }) {
    return { settings: settingsView(await getSettings(), origin) };
  }

  async function saveSettings({ autoCover, copyrightText, resetImage, designTemplate, resetTemplate, origin }) {
    const next = await updateSettings((cur) => {
      const text = String(copyrightText == null ? cur.copyrightText : copyrightText).replace(/\r/g, '').trim() || cr.DEFAULT_TEXT;
      return {
        copyrightText: text,
        copyrightImage: resetImage ? '' : cur.copyrightImage,
        previousTexts: text !== cur.copyrightText ? [cur.copyrightText, ...cur.previousTexts].filter((t, i, a) => t && a.indexOf(t) === i).slice(0, 10) : cur.previousTexts,
        designTemplate: resetTemplate ? DEFAULT_TEMPLATE : (String(designTemplate == null ? cur.designTemplate : designTemplate).replace(/\r/g, '').trim() || DEFAULT_TEMPLATE),
        chatgptTemplate: cur.chatgptTemplate,
        autoCover: autoCover == null ? cur.autoCover : Boolean(autoCover),
      };
    });
    return { settings: settingsView(next, origin) };
  }

  // Prompt of «Открыть в ChatGPT», with {название} and {автор}. Kept apart from designTemplate, so
  // editing it never changes what Agnes AI gets.
  async function saveChatgptTemplate({ template, origin }) {
    const next = await updateSettings((cur) => ({ ...cur, chatgptTemplate: String(template == null ? '' : template).replace(/\r/g, '').trim().slice(0, 20000) }));
    return { settings: settingsView(next, origin) };
  }

  async function settingsImage({ data, origin }) {
    const buf = Buffer.from(String(data || '').replace(/^data:[^,]+,/, ''), 'base64');
    if (!buf.length) throw bad('Пустой файл');
    if (buf.length > 4 * 1024 * 1024) throw bad('Файл больше 4 МБ');
    const url = await timed('Лист «Авторское право» → Blob', () => images.upload(buf, { folder: 'settings' }));
    const next = await updateSettings((cur) => ({ ...cur, copyrightImage: url }));
    return { settings: settingsView(next, origin) };
  }

  // ---------- Russian names for attributes and values ----------
  const LABELS_MEM = globalThis.__GB_CARDS_LABELS || (globalThis.__GB_CARDS_LABELS = { map: null, at: 0 });
  const hasRu = (s) => /[а-яё]/i.test(String(s || ''));
  const needsRu = (s) => /[a-z]{3,}/i.test(String(s || '')) && !hasRu(s);

  async function labelsMap() {
    if (LABELS_MEM.map && Date.now() - LABELS_MEM.at < 60_000) return LABELS_MEM.map;
    LABELS_MEM.map = await store.getValue('labels', {}).catch(() => ({})) || {};
    LABELS_MEM.at = Date.now();
    return LABELS_MEM.map;
  }

  // Order: Russian title from Kaspi → dictionary → cached AI translation → AI now (then cached).
  // Codes and value codes sent to Kaspi are never changed — only the visible names.
  async function localize(req, attrs) {
    const labels = await labelsMap();
    const out = attrs.map((a) => ({ ...a, values: (a.values || []).map((v) => ({ ...v })) }));
    const missing = new Set();
    for (const a of out) {
      const fromKaspi = hasRu(a.kaspiTitle) ? a.kaspiTitle : '';
      const fromDict = mapping.dictionaryTitle(a);
      a.title = fromKaspi || fromDict || labels[a.code] || a.title;
      if (!fromKaspi && !fromDict && !labels[a.code]) missing.add(a.code);
      for (const v of a.values) {
        v.kaspiName = v.kaspiName || v.name;
        if (needsRu(v.name)) {
          if (labels[`v:${v.name}`]) v.name = labels[`v:${v.name}`];
          else missing.add(`v:${v.name}`);
        }
      }
    }
    if (missing.size) {
      try {
        const keys = [...missing];
        const texts = keys.map((k) => (k.startsWith('v:') ? k.slice(2) : k));
        const tr = await timed('AI перевод названий', () => ai.translateLabels(req, texts), { budget: 15000, detail: (r) => `${Object.keys(r).length} из ${texts.length}` });
        const add = {};
        keys.forEach((k, i) => { const ru = tr[texts[i]]; if (ru) add[k] = ru; });
        if (Object.keys(add).length) {
          const fresh = { ...(await store.getValue('labels', {}, { fresh: true }) || {}), ...add };
          await store.set('labels', fresh);
          LABELS_MEM.map = fresh; LABELS_MEM.at = Date.now();
          for (const a of out) {
            if (add[a.code]) a.title = add[a.code];
            for (const v of a.values) if (add[`v:${v.kaspiName}`]) v.name = add[`v:${v.kaspiName}`];
          }
        }
      } catch (error) {
        console.warn('[cards] перевод названий:', error.message);
      }
    }
    return out;
  }

  async function attributesRu(req, code, label = 'Kaspi атрибуты') {
    const info = await timed(label, (signal) => kaspi.attributesInfo(code, { signal, deadline: 15000 }), { detail: (r) => JSON.stringify(r.stats) });
    return { attributes: await localize(req, info.attributes), partial: info.partial };
  }

  // The same field in another category: same code, same Russian name, or very similar name.
  function carryOver(oldAttrs, newAttrs, values, sources) {
    const out = {};
    const src = {};
    for (const n of newAttrs) {
      const o = oldAttrs.find((x) => x.code === n.code)
        || oldAttrs.find((x) => mapping.norm(x.title) === mapping.norm(n.title))
        || oldAttrs.find((x) => mapping.similarity(x.title, n.title) >= 0.8 && mapping.similarity(n.title, x.title) >= 0.8);
      if (!o || empty(values[o.code])) continue;
      const raw = values[o.code];
      const asText = (x) => {
        if (!o.dictionary) return x;
        const d = (o.values || []).find((v) => v.code === String(x));
        return d ? (d.kaspiName || d.name) : x;
      };
      const text = Array.isArray(raw) ? raw.map(asText).join('; ') : asText(raw);
      let v = n.dictionary ? (mapping.fit(n, text) || mapping.fit({ ...n, values: n.values.map((x) => ({ ...x, name: x.kaspiName || x.name })) }, text)) : mapping.fit(n, text);
      if (v == null && n.code === o.code) v = raw;
      if (!empty(v)) { out[n.code] = v; src[n.code] = sources[o.code] || 'manual'; }
    }
    return { values: out, sources: src };
  }

  function baseCard(fields) {
    const t = now();
    return {
      id: crypto.randomUUID(),
      source: 'WB',
      sourceUrl: '',
      sourceId: '',
      sku: '',
      title: '',
      brand: '',
      price: DEFAULT_PRICE,
      isbn: '',
      isbnSource: '',
      description: '',
      images: [],
      categoryCode: '',
      categoryTitle: '',
      attributes: {},
      status: 'draft',
      kaspiImportCode: '',
      kaspiError: '',
      kaspiStatus: '',
      wb: { subject: '', subjectRoot: '', options: [], title: '', description: '' },
      auto: {},
      createdAt: t,
      updatedAt: t,
      ...fields,
    };
  }

  async function safeNextSku(book = false) {
    try {
      return await timed('Артикул WB/WBBOOK', () => nextSku({ book }), { budget: 12000, detail: (r) => r });
    } catch {
      return ''; // repaired on the next open / list load (repairSkus)
    }
  }

  // A draft without an article, or with a broken one (WBBOOK234534576 from an nmId-style price row).
  function needsSku(c) {
    if (c.status === 'published' || c.status === 'review') return false;
    return !String(c.sku || '').trim() || /^WB(?:BOOK)?\d{6,}$/i.test(c.sku);
  }
  function isBookCard(c) {
    return /^WBBOOK/i.test(c.sku || '') || Boolean(c.isbn) || isbnLib.isBookWb(c.wb);
  }

  // Gives every such draft a new WB / WBBOOK article. Safe to call often: does nothing when all are fine.
  async function repairSkus({ id } = {}) {
    const list = await all();
    const broken = list.filter((c) => needsSku(c) && (!id || c.id === id));
    if (!broken.length) return { fixed: [] };
    const drafts = await store.getValue('flip-drafts', []).catch(() => []);
    const used = [...list.filter((c) => !needsSku(c)).map((c) => c.sku), ...(Array.isArray(drafts) ? drafts.map((d) => d.article) : [])].filter(Boolean);
    const skus = await price.nextWbSkus(broken.map(isBookCard), used);
    const byId = new Map(broken.map((c, i) => [c.id, skus[i]]));
    const fixed = [];
    await mutate((cards) => {
      fixed.length = 0;
      for (const c of cards) {
        const sku = byId.get(c.id);
        if (sku && needsSku(c)) { fixed.push({ id: c.id, from: c.sku || '', sku }); c.sku = sku; c.updatedAt = now(); if (c.notes) delete c.notes.sku; }
      }
    });
    if (fixed.length) console.log('[cards] артикулы восстановлены:', fixed.map((f) => `${f.from || '—'}→${f.sku}`).join(', '));
    return { fixed };
  }

  async function createFromWb(req, { url }) {
    const data = await timed('WB card.json', () => wb.parse(url), { budget: 15000, detail: (r) => `nm=${r.sourceId} ${r.basket} опций=${r.options.length}` });
    // Photos are NOT downloaded here: the card keeps WB links and the browser shows WB previews.
    // JPG conversion + Blob upload happen only on publish.
    const photoUrls = await timed('Фото', async () => data.images.slice(0, MAX_DRAFT_IMAGES), { budget: 1000, detail: (r) => `${r.length} ссылок WB (все фото, + лист «Авторское право»), без загрузки` });
    const book = isbnLib.isBookWb(data);
    const isbnInfo = await resolveIsbn(data).catch((e) => { console.warn('[cards] ISBN', e.message); return { isbn: '', isbnSource: '' }; });
    const sectionSettings = await getSettings();
    const existing = await timed('Проверка дубликатов', async () => (await all()).find((c) => c.source === 'WB' && c.sourceId === data.sourceId), { budget: 8000 })
      .catch(() => null);
    const card = baseCard({
      sourceUrl: data.sourceUrl,
      sourceId: data.sourceId,
      sku: await safeNextSku(book),
      ...isbnInfo,
      title: ai.cleanTitle(data.title),
      brand: data.brand,
      description: cr.applyBlock(ai.cleanDescription(data.description), sectionSettings),
      images: photoUrls,
      wb: {
        title: data.title,
        description: data.description,
        subject: data.subject,
        subjectRoot: data.subjectRoot,
        options: data.options,
        brand: data.brand,
        photoTotal: data.photoTotal,
        priceRub: data.wbPriceRub,
      },
    });
    card.auto = { ...(card.auto || {}), descPending: true };
    if (!card.sku) note(card, 'sku', 'Не удалось прочитать «Прайс KASPI» — укажите артикул вручную');
    if (card.isbnSource === 'generated') note(card, 'isbn', `ISBN не найден на WB и в поиске — сгенерирован ${isbnLib.format(card.isbn)}. Проверьте перед публикацией`);
    await timed('Сохранение черновика', () => mutate((list) => { list.push(card); }), { budget: 10000 });
    return { card, duplicateOf: existing ? existing.id : '' };
  }

  // Manual entry when WB blocks the server.
  async function createManual(req, body) {
    const manualWb = { subject: String(body.subject || ''), options: Array.isArray(body.options) ? body.options : [], title: String(body.title || '') };
    const book = isbnLib.isBookWb(manualWb) || /книг|энциклопед|учебник|словар|сказк|раскраск/i.test(manualWb.title);
    const card = baseCard({
      sourceUrl: String(body.sourceUrl || '').trim(),
      sourceId: String((wb.parseNmId(body.sourceUrl) || body.sourceId || '')).trim(),
      sku: await safeNextSku(book),
      ...(book ? await resolveIsbn({ ...manualWb, subject: manualWb.subject || 'Книги' }).catch(() => ({})) : {}),
      title: ai.cleanTitle(body.title),
      brand: String(body.brand || '').trim(),
      description: cr.applyBlock(ai.cleanDescription(body.description), await getSettings()),
      images: (Array.isArray(body.images) ? body.images : []).map(String).filter(Boolean).slice(0, MAX_DRAFT_IMAGES),
      wb: {
        title: String(body.title || ''),
        description: String(body.description || ''),
        subject: String(body.subject || ''),
        subjectRoot: '',
        options: Array.isArray(body.options) ? body.options : [],
      },
    });
    if (!card.title) throw bad('Укажите название товара');
    card.auto = { ...(card.auto || {}), descPending: true };
    if (!card.sku) note(card, 'sku', 'Не удалось прочитать «Прайс KASPI» — укажите артикул вручную');
    await mutate((list) => { list.push(card); });
    return { card };
  }

  // ---------- editing ----------
  const EDITABLE = ['sku', 'title', 'brand', 'price', 'isbn', 'description', 'images', 'categoryCode', 'categoryTitle', 'attributes', 'attrSource'];

  function sanitize(patch) {
    const out = {};
    for (const k of EDITABLE) if (k in patch) out[k] = patch[k];
    if ('sku' in out) out.sku = String(out.sku || '').trim().toUpperCase();
    if ('title' in out) out.title = String(out.title || '').slice(0, 300);
    if ('brand' in out) out.brand = String(out.brand || '').trim();
    if ('price' in out) out.price = out.price === '' || out.price == null ? null : Math.round(Number(out.price)) || null;
    // the 250-word limit is applied in save() by cr.applyBlock — per language, after the copyright block is removed
    if ('description' in out) out.description = String(out.description || '').slice(0, 20000);
    if ('images' in out) out.images = (Array.isArray(out.images) ? out.images : []).map(String).filter(Boolean).slice(0, MAX_DRAFT_IMAGES);
    if ('isbn' in out) out.isbn = String(out.isbn || '').toUpperCase().replace(/[^\dX]/g, '').slice(0, 13);
    if ('attributes' in out) out.attributes = out.attributes && typeof out.attributes === 'object' ? out.attributes : {};
    if ('attrSource' in out) out.attrSource = out.attrSource && typeof out.attrSource === 'object' ? out.attrSource : {};
    return out;
  }

  async function rememberCategory(...cards) {
    const entries = cards.filter((c) => c.categoryCode && c.auto && c.wb && c.categoryCode !== c.auto.suggestedCategory)
      .map((c) => ({ stems: ai.stems(`${c.wb.title || c.title} ${c.wb.subject}`), subject: c.wb.subject || '', category: c.categoryCode, at: now() }));
    if (!entries.length) return;
    const same = (a, b) => a.category === b.category && a.subject === b.subject && JSON.stringify(a.stems) === JSON.stringify(b.stems);
    await updateValue(store, 'learn', [], (learned) => [...entries, ...(Array.isArray(learned) ? learned : []).filter((l) => !entries.some((e) => same(l, e)))].slice(0, 300));
  }

  // coverSeen: the AI cover the browser knows about. A page opened before the cover was drawn sends the
  // old photo list — the cover is put back; a cover the user has seen and deleted stays deleted.
  async function save({ id, patch, coverSeen }) {
    const fields = sanitize(patch || {});
    const st = await getSettings();
    if ('description' in fields) fields.description = cr.applyBlock(fields.description, st);
    if ('images' in fields) fields.images = cr.productPhotos(fields.images, st);
    if (fields.sku && !SKU_RE.test(fields.sku)) throw bad('Артикул: только латиница, цифры, «-» и «_», до 40 символов');
    const card = await mutate((list) => {
      const c = list.find((x) => x.id === id);
      if (!c) throw bad('Карточка не найдена');
      if (fields.sku && list.some((x) => x.id !== id && x.sku === fields.sku)) throw bad(`Артикул ${fields.sku} уже используется в другой карточке`);
      if ('isbn' in fields && fields.isbn !== (c.isbn || '')) c.isbnSource = fields.isbn ? 'manual' : '';
      // a Russian text typed by hand is never replaced automatically (only by the «AI: KZ + RU» button)
      if ('description' in fields && fields.description !== cr.applyBlock(c.description, st) && !cr.splitLangs(plainDescription(fields.description, st)).kk) {
        c.auto = { ...(c.auto || {}), descManual: true };
      }
      const cover = c.auto && c.auto.cover && c.auto.cover.url;
      if (cover && fields.images && coverSeen !== undefined && coverSeen !== cover && c.images.includes(cover) && !fields.images.includes(cover)) {
        fields.images = [cover, ...fields.images].slice(0, MAX_DRAFT_IMAGES);
      }
      Object.assign(c, fields, { updatedAt: now() });
      if (c.status === 'error') c.status = 'draft';
      return c;
    });
    await rememberCategory(card).catch((e) => console.warn('cards learn', e.message));
    return { card };
  }

  async function duplicate({ id }) {
    const src = await find(id);
    const copy = baseCard({
      ...JSON.parse(JSON.stringify(src)),
      id: crypto.randomUUID(),
      sku: await nextSku({ book: /^WBBOOK/i.test(src.sku || '') || isbnLib.isBookWb(src.wb) }),
      status: 'draft',
      kaspiImportCode: '',
      kaspiError: '',
      kaspiStatus: '',
      kaspiResult: null,
      priceRow: null,
      createdAt: now(),
      updatedAt: now(),
    });
    await mutate((list) => { list.push(copy); });
    return { card: copy };
  }

  async function remove({ id }) {
    await mutate((list) => {
      const i = list.findIndex((c) => c.id === id);
      if (i < 0) throw bad('Карточка не найдена');
      list.splice(i, 1);
    });
    return { deleted: id };
  }

  async function autofill(req, { id, categoryCode, attributes }) {
    const card = await find(id);
    const code = String(categoryCode || card.categoryCode || '');
    if (!code) throw bad('Выберите категорию');
    const info = await attributesRu(req, code);
    const existing = attributes && typeof attributes === 'object' ? attributes : {};
    const r = await fillPipeline(req, info.attributes, { ...card, categoryCode: code }, existing);
    return { attributes: r.values, sources: r.sources, error: r.aiError ? shortError(r.aiError) : '', partial: info.partial, wb: r.wbCount, ai: r.aiCount, missing: r.missing };
  }

  // Category change on step 2: new attributes, values carried over by meaning, then WB, then AI.
  async function changeCategory(req, { id, categoryCode, oldCategoryCode, attributes, attrSource }) {
    const card = await find(id);
    const r = await planCategory(req, card, { categoryCode, oldCategoryCode, attributes, attrSource });
    // remember the manual choice for similar products
    await rememberCategory({ ...card, categoryCode: r.categoryCode }).catch((e) => console.warn('cards learn', e.message));
    return r;
  }

  // The new attributes only; nothing is saved here.
  async function planCategory(req, card, { categoryCode, oldCategoryCode, attributes, attrSource }) {
    const code = String(categoryCode || '');
    if (!code) throw bad('Выберите категорию');
    const cats = await timed('Kaspi категории', (signal) => kaspi.categories({ signal }));
    const cat = cats.find((c) => c.code === code);
    if (!cat) throw bad('Такой категории нет в Kaspi');
    const oldCode = String(oldCategoryCode || card.categoryCode || '');
    const values = attributes && typeof attributes === 'object' ? attributes : (card.attributes || {});
    const sources = attrSource && typeof attrSource === 'object' ? attrSource : (card.attrSource || {});
    const [newInfo, oldInfo] = await Promise.all([
      attributesRu(req, code),
      oldCode && oldCode !== code ? attributesRu(req, oldCode, 'Kaspi атрибуты (старая категория)').catch(() => ({ attributes: [] })) : Promise.resolve({ attributes: [] }),
    ]);
    const carried = oldCode === code ? { values: { ...values }, sources: { ...sources } } : carryOver(oldInfo.attributes, newInfo.attributes, values, sources);
    console.log(`[cards] смена категории ${oldCode || '—'} → ${code}: перенесено ${Object.keys(carried.values).length}`);
    const r = await fillPipeline(req, newInfo.attributes, { ...card, categoryCode: code }, carried.values);
    const kept = withoutStubs(carried.values);
    const finalValues = { ...r.values, ...kept };
    const finalSources = { ...r.sources, ...Object.fromEntries(Object.entries(carried.sources).filter(([k]) => k in kept)) };
    return {
      categoryCode: code, categoryTitle: cat.title, attributes: finalValues, attrSource: finalSources,
      carried: Object.keys(carried.values).length, wb: r.wbCount, ai: r.aiCount, missing: r.missing,
      error: r.aiError ? shortError(r.aiError) : '', partial: newInfo.partial,
    };
  }

  // Drafts picked in the list → another Kaspi category, saved at once (one write for the whole portion).
  async function moveToCategory(req, { ids: wanted, categoryCode }) {
    const code = String(categoryCode || '');
    const uniq = [...new Set((Array.isArray(wanted) ? wanted : []).map(String))];
    if (!uniq.length) throw bad('Выберите карточки');
    if (uniq.length > MOVE_MAX) throw bad(`За один запрос — до ${MOVE_MAX} карточек`);
    const cats = await timed('Kaspi категории', (signal) => kaspi.categories({ signal }));
    if (!cats.some((c) => c.code === code)) throw bad('Такой категории нет в Kaspi');
    await attributesRu(req, code); // names are translated once, not by every card in parallel
    const cards = await all(true);
    const results = new Map();
    const plans = new Map();
    const fail = (id, error) => results.set(id, { id, ok: false, error });
    const reject = (c) => (!c ? 'Карточка не найдена' : c.status !== 'draft' ? 'Это уже не черновик' : '');
    await Promise.all(uniq.map(async (id) => {
      const card = cards.find((c) => c.id === id);
      const why = reject(card);
      if (why) return fail(id, why);
      if (card.categoryCode === code) return results.set(id, { id, ok: true, same: true });
      try {
        return plans.set(id, { card, before: categoryState(card), next: await planCategory(req, card, { categoryCode: code }) });
      } catch (error) {
        return fail(id, shortError(error.message));
      }
    }));
    if (plans.size) {
      await mutate((list) => {
        for (const [id, { before, next }] of plans) {
          const c = list.find((x) => x.id === id);
          const why = reject(c) || (categoryState(c) !== before ? 'Карточку изменили во время переноса — повторите' : '');
          if (why) { fail(id, why); continue; }
          c.categoryCode = next.categoryCode;
          c.categoryTitle = next.categoryTitle;
          c.attributes = next.attributes;
          c.attrSource = next.attrSource;
          note(c, 'category', '');
          note(c, 'attributes', next.partial ? 'Часть справочников Kaspi ещё не загрузилась — нажмите «Подобрать атрибуты» ещё раз через минуту' : '');
          c.auto.categoryBy = 'manual';
          c.auto.fill = { wb: next.wb, ai: next.ai, missing: next.missing };
          if (next.error) c.auto.aiError = next.error; else delete c.auto.aiError;
          c.updatedAt = now();
          results.set(id, { id, ok: true, missing: (next.missing || []).length, aiError: next.error });
        }
      });
      const moved = [...plans].filter(([id]) => results.get(id).ok).map(([, p]) => ({ ...p.card, categoryCode: code }));
      await rememberCategory(...moved).catch((e) => console.warn('cards learn', e.message));
    }
    return { results: uniq.map((id) => results.get(id)) };
  }

  function categoryState(c) {
    return JSON.stringify([c.categoryCode || '', c.attributes || {}, c.attrSource || {}]);
  }

  async function view(id, origin) {
    let card = await find(id);
    if (needsSku(card)) {
      await repairSkus({ id }).catch((e) => console.warn('[cards] артикул', e.message));
      card = await find(id);
    }
    const st = await getSettings();
    return {
      card: { ...card, description: cr.applyBlock(card.description, st), images: cr.productPhotos(card.images, st) },
      settings: settingsView(st, origin),
      needsKk: needsKk(card, st),
    };
  }

  async function aiTitle(req, { title, brand, id }) {
    const card = id ? await find(id).catch(() => null) : null;
    return { title: await timed('AI название', () => ai.rewriteTitle(req, { title: title || (card && card.title), brand: brand || (card && card.brand), wb: card && card.wb })) };
  }

  async function aiDescription(req, { title, description, id }) {
    const card = id ? await find(id).catch(() => null) : null;
    const st = await getSettings();
    const stripped = cr.stripBlock(description || (card && card.description), [st.copyrightText, cr.DEFAULT_TEXT, ...st.previousTexts]);
    // the old Kazakh translation is not sent back: the AI writes Russian and translates it again
    const source = cr.splitLangs(stripped).ru || stripped;
    const text = await timed('AI описание KZ/RU', () => ai.rewriteDescription(req, { title: title || (card && card.title), description: source, wb: card && card.wb }), { budget: 45000 });
    return { description: cr.applyBlock(text, st) };
  }

  // Bulk «Обновить описания ИИ»: rewrites the description of one card from its WB description
  // (or the current one) and saves it. Called card by card from the browser.
  async function aiDescriptionSave(req, { id }) {
    const card = await find(id);
    const source = (card.wb && card.wb.description) || card.description;
    if (!String(source || '').trim() && !card.title) throw bad('Нет исходного описания');
    const { description } = await aiDescription(req, { id, description: source });
    const st = await getSettings();
    if (!cr.stripBlock(description, [st.copyrightText, cr.DEFAULT_TEXT, ...st.previousTexts]).trim()) throw bad('ИИ вернул пустое описание');
    const saved = await save({ id, patch: { description } });
    return { card: summary(saved.card), status: card.status };
  }

  // ---------- automatic Kazakh + Russian description ----------
  function plainDescription(description, st) {
    return cr.stripBlock(description, [st.copyrightText, cr.DEFAULT_TEXT, ...st.previousTexts]);
  }

  // Not sent to Kaspi yet, has a text, no Kazakh part and was not typed by hand.
  function needsKk(card, st) {
    if (!['draft', 'error'].includes(card.status) || (card.auto && card.auto.descManual)) return false;
    const text = plainDescription(card.description, st);
    return Boolean(text) && !cr.splitLangs(text).kk;
  }

  // Runs without a button: when a draft is opened and from the cron. Saves only if nobody
  // changed the description while the AI was working.
  async function autoDescription(req, { id }) {
    const card = await find(id);
    const st = await getSettings();
    if (!needsKk(card, st)) return { skipped: true, description: cr.applyBlock(card.description, st) };
    const { description } = await aiDescription(req, { id, description: card.description });
    if (!cr.splitLangs(plainDescription(description, st)).kk) throw bad('ИИ не вернул описание на казахском');
    let saved = false;
    const updated = await patchCard(id, (c) => {
      saved = false;
      if (c.description !== card.description) return;
      c.description = description;
      if (c.auto) { delete c.auto.descPending; delete c.auto.descTries; }
      saved = true;
    });
    return { skipped: !saved, description: cr.applyBlock(updated.description, st) };
  }

  // Cron: new cards whose description step failed (AI limit, closed tab). Old cards are not
  // rewritten in bulk — they are translated when opened.
  const DESC_WAIT_MS = 10 * 60_000; // the browser does it first
  const DESC_TRIES = 5;
  async function descriptionsCron(req, { budgetMs = 12_000 } = {}) {
    const started = Date.now();
    const st = await getSettings();
    const queue = (await all(true))
      .filter((c) => c.auto && c.auto.descPending && (c.auto.descTries || 0) < DESC_TRIES && now() - (c.createdAt || 0) >= DESC_WAIT_MS && needsKk(c, st))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    let done = 0;
    let error = '';
    for (const c of queue) {
      if (Date.now() - started > budgetMs) break; // one description takes up to 45 s, the function lives 60 s
      try {
        const r = await autoDescription(req, { id: c.id });
        if (!r.skipped) done += 1;
      } catch (e) {
        error = e.message;
        if (/^AI недоступен/.test(e.message)) break; // limit: the next run tries again
        await patchCard(c.id, (x) => { x.auto = { ...(x.auto || {}), descTries: ((x.auto && x.auto.descTries) || 0) + 1 }; });
      }
    }
    return { queue: queue.length, done, error };
  }

  // The limit is checked against the photo list the user SEES (count from the browser, unsaved
  // deletions included), not against the saved card: deleting a photo frees a place at once.
  function checkRoom(count) {
    const n = Number(count);
    if (Number.isFinite(n) && n >= MAX_IMAGES) throw bad('Добавлено 10 из 10 (вместе с листом «Авторское право»). Удалите фото, чтобы загрузить новое');
  }

  async function upload({ id, data, count }) {
    const card = await find(id);
    checkRoom(count);
    const b64 = String(data || '').replace(/^data:[^,]+,/, '');
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length) throw bad('Пустой файл');
    if (buf.length > 4 * 1024 * 1024) throw bad('Файл больше 4 МБ');
    const url = await timed('Загрузка своего фото', () => images.upload(buf, { folder: card.sourceId || card.id }));
    return { url };
  }

  // Picture link from the clipboard: downloaded on the server (a browser would hit CORS).
  async function uploadUrl({ id, url, count }) {
    const card = await find(id);
    checkRoom(count);
    const buf = await timed('Фото по ссылке', () => design.downloadImage(url), { budget: 20000 });
    const out = await timed('Загрузка своего фото', () => images.upload(buf, { folder: card.sourceId || card.id }));
    return { url: out };
  }

  // ---------- AI photo design (Cloudflare Workers AI + text drawn by code) ----------
  async function sourceImage(url, settings) {
    const u = String(url || '');
    if (!u) throw bad('Нет фото');
    if (u.includes('/cards-copyright.jpg') || (settings.copyrightImage && u === settings.copyrightImage)) throw bad('Лист «Авторское право» не обрабатывается');
    if (wb.isWbImage(u)) return wb.image(u);
    return design.downloadImage(u);
  }

  async function saveDesign(id, record, { setStyle } = {}) {
    await mutate((list) => {
      const c = list.find((x) => x.id === id);
      if (!c) throw bad('Карточка не найдена');
      const designs = Array.isArray(c.designs) ? c.designs.filter((d) => d.id !== record.id) : [];
      c.designs = [record, ...designs].slice(0, 60);
      if (setStyle && record.style && !c.designStyle) c.designStyle = record.style;
    });
  }

  // One photo per request (the browser queues several). Nothing on the card changes until
  // the user presses «Принять» — the result is stored separately in card.designs.
  async function designPhoto(req, { id, imageUrl, index = 1, total = 1, action = 'template', prompt = '', style = null }) {
    const started = Date.now(); // the function has 60 s: the picture gets what is left
    const card = await find(id);
    const st = await getSettings();
    const folder = card.sourceId || card.id;
    const kind = ['template', 'white', 'custom'].includes(action) ? action : 'template';
    if (kind === 'custom' && !String(prompt || '').trim()) throw bad('Напишите свой запрос');
    const src = await timed('Дизайн: исходное фото', () => sourceImage(imageUrl, st), { budget: 15000 });
    let plan = null;
    let imagePrompt;
    if (kind === 'template') {
      // Book photo without captions: the AI only writes the background idea for this book.
      const bgPlan = await timed('Дизайн: фон под книгу (Agnes AI)', () => design.planBackground(ai, req, { template: st.designTemplate, card }), { budget: 28000 });
      imagePrompt = design.bookPrompt(bgPlan);
    } else {
      imagePrompt = kind === 'white' ? design.whitePrompt() : design.customPrompt(prompt);
    }
    const left = 54000 - (Date.now() - started);
    if (left < 12000) throw bad('Подготовка заняла слишком долго (медленно ответила Google Таблица) — нажмите «Повторить»');
    const generated = await timed('Дизайн: картинка (ИИ)', () => design.generateImage({ prompt: imagePrompt, image: src, timeout: left - 4000 }), { budget: left });
    const rid = crypto.randomUUID();
    const bgJpeg = await design.toSquareJpeg(generated);
    const bgUrl = await images.putJpeg(`cards/${folder}/design-${rid}-bg.jpg`, bgJpeg);
    let finalUrl = bgUrl;
    if (plan) {
      const final = await timed('Дизайн: надписи', () => design.compose(bgJpeg, plan.texts, plan.style), { budget: 10000 });
      finalUrl = await images.putJpeg(`cards/${folder}/design-${rid}-1.jpg`, final);
    }
    const record = {
      id: rid, action: kind, sourceUrl: String(imageUrl), bgUrl, finalUrl, prompt: kind === 'custom' ? String(prompt).slice(0, 1000) : '',
      texts: plan ? plan.texts : null, style: plan ? plan.style : null, rev: 1, createdAt: now(),
    };
    await saveDesign(id, record, { setStyle: Boolean(plan) });
    return { design: record };
  }

  // ---------- automatic cover (Vercel Cron, one draft per run) ----------
  // The first WB photo of every draft → «Дизайн по шаблону» → becomes the first photo; the original moves
  // to the second place. A cover chosen or already processed by hand is not touched.
  const COVER_TRIES = 3;
  const COVER_WAIT_MS = 60_000; // the browser is still saving the category and the attributes
  const COVER_STALE_MS = 5 * 60_000; // the run was cut off
  const COVER_PAUSE_MS = 30 * 60_000;
  const COVER_PAUSE = new Set(['ai_quota', 'agnes_auth', 'cf_auth', 'not_configured', 'network']); // not the photo's fault

  function needsCover(c) {
    const src = (c.images || [])[0];
    const cover = c.auto && c.auto.cover;
    if (c.status !== 'draft' || !src || !wb.isWbImage(src) || now() - (c.createdAt || 0) < COVER_WAIT_MS) return false;
    if (!cover) return !(c.designs || []).some((d) => d.sourceUrl === src);
    if (cover.url || cover.state === 'done' || (cover.tries || 0) >= COVER_TRIES) return false;
    return cover.state !== 'working' || now() - cover.at >= COVER_STALE_MS;
  }

  async function coversCron(req) {
    if (!(await getSettings()).autoCover) return { off: true };
    const list = await all(true);
    const covers = list.map((c) => c.auto && c.auto.cover).filter(Boolean);
    if (covers.some((x) => x.state === 'pause' && now() - x.at < COVER_PAUSE_MS)) return { paused: true };
    if (covers.some((x) => x.state === 'working' && now() - x.at < COVER_STALE_MS)) return { busy: true };
    const queue = list.filter(needsCover).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (!queue.length) return { queue: 0 };
    const { id } = queue[0];
    const src = queue[0].images[0];
    const setCover = (fn) => patchCard(id, (c) => { c.auto = { ...(c.auto || {}), cover: fn((c.auto && c.auto.cover) || {}, c) }; });
    let claimed = false;
    await setCover((x, c) => {
      claimed = needsCover(c) && c.images[0] === src;
      return claimed ? { tries: (x.tries || 0) + 1, state: 'working', at: now() } : c.auto && c.auto.cover;
    });
    if (!claimed) return { busy: true }; // another run or the user was faster
    try {
      const { design: d } = await designPhoto(req, { id, imageUrl: src, total: queue[0].images.length, action: 'template' });
      await setCover((x, c) => {
        // deleted or sent to Kaspi meanwhile → the result only stays in card.designs
        if (c.status !== 'draft' || !c.images.includes(src)) return { tries: x.tries, state: 'done', at: now() };
        c.images = [d.finalUrl, ...c.images.filter((u) => u !== d.finalUrl)].slice(0, MAX_DRAFT_IMAGES);
        return { tries: x.tries, state: 'done', at: now(), url: d.finalUrl };
      });
      return { queue: queue.length - 1, done: id };
    } catch (error) {
      const pause = COVER_PAUSE.has(error.code);
      await setCover((x) => ({ tries: (x.tries || 1) - (pause ? 1 : 0), state: pause ? 'pause' : 'error', at: now(), error: String(error.message || error).slice(0, 300) }));
      return { queue: queue.length, error: error.message };
    }
  }

  // «Изменить текст»: only the captions are redrawn over the stored AI background — no AI call.
  async function designText({ id, designId, texts }) {
    const card = await find(id);
    const rec = (card.designs || []).find((d) => d.id === designId);
    if (!rec) throw bad('Результат дизайна не найден');
    if (!rec.texts) throw bad('У этого результата нет надписей');
    const clean = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
    const pts = (v) => (Array.isArray(v) ? v : String(v || '').split('\n')).map((x) => clean(x, 48)).filter(Boolean).slice(0, 3);
    const next = { kz_title: clean(texts && texts.kz_title, 70), kz_points: pts(texts && texts.kz_points), ru_title: clean(texts && texts.ru_title, 70), ru_points: pts(texts && texts.ru_points) };
    const bg = await timed('Дизайн: фон из хранилища', async () => {
      const r = await fetch(rec.bgUrl, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`фон недоступен (HTTP ${r.status})`);
      return Buffer.from(await r.arrayBuffer());
    });
    const final = await timed('Дизайн: надписи', () => design.compose(bg, next, rec.style || {}), { budget: 10000 });
    const rev = (rec.rev || 1) + 1;
    const finalUrl = await images.putJpeg(`cards/${card.sourceId || card.id}/design-${rec.id}-${rev}.jpg`, final);
    const updated = { ...rec, texts: next, finalUrl, rev, editedAt: now() };
    await saveDesign(id, updated);
    return { design: updated };
  }

  // ---------- validation & payload ----------
  // sheet: URL of the copyright sheet — always the last image.
  // Values in the form Kaspi accepts: right type (number / boolean / string / list), one value for a
  // single-valued field, every text at most 255 characters («превышает допустимую длину 256 символов»).
  const MAX_ATTR_LEN = 255;
  function cutText(v) {
    const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    if (t.length <= MAX_ATTR_LEN) return t;
    const cut = t.slice(0, MAX_ATTR_LEN - 1);
    const sp = cut.lastIndexOf(' ');
    return `${(sp > 180 ? cut.slice(0, sp) : cut).replace(/[,;:—–-]+$/, '').trim()}…`;
  }
  function fitAttribute(value, meta) {
    const type = String((meta && meta.type) || 'string').toLowerCase();
    const list = (Array.isArray(value) ? value : [value]).filter((x) => x != null && String(x).trim() !== '');
    if (!list.length) return undefined;
    if (['number', 'integer', 'double', 'float', 'long'].includes(type)) {
      const nums = list.map((x) => (typeof x === 'number' ? x : Number(String(x).replace(',', '.').match(/-?\d+(?:\.\d+)?/)?.[0]))).filter((x) => Number.isFinite(x))
        .map((x) => (type === 'integer' || type === 'long' ? Math.round(x) : x));
      if (!nums.length) return undefined;
      return meta && meta.multiValued ? nums : nums[0];
    }
    if (type === 'boolean') {
      const b = list[0];
      if (typeof b === 'boolean') return b;
      return /^(true|да|yes|1|есть|иә)$/i.test(String(b).trim());
    }
    const texts = list.map(cutText).filter(Boolean);
    if (!texts.length) return undefined;
    if (meta && meta.multiValued) return texts;
    if (meta && meta.dictionary) return texts[0];
    return texts.length > 1 ? cutText(texts.join(', ')) : texts[0];
  }

  function payload(card, imageUrls, sheet, settingsValue, attrMeta = []) {
    const meta = new Map((attrMeta || []).map((a) => [a.code, a]));
    const attrs = Object.entries(card.attributes || {})
      .filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length))
      .map(([code, value]) => ({ code, value: fitAttribute(value, meta.get(code)) }))
      .filter((a) => a.value !== undefined);
    return [{
      sku: card.sku,
      title: card.title,
      brand: card.brand || 'NoName',
      category: card.categoryCode,
      description: cr.applyBlock(card.description, settingsValue),
      attributes: attrs,
      images: [...(imageUrls || cr.productPhotos(card.images, settingsValue)), ...(sheet ? [sheet] : [])].map((url) => ({ url })),
    }];
  }

  function empty(v) {
    return v == null || v === '' || (Array.isArray(v) && !v.length);
  }

  async function validate(req, { id, card: given, origin = '' }) {
    const card = given || await find(id);
    const st = await getSettings();
    const sheet = cr.sheetUrl(st, origin);
    const errors = [];
    if (!card.sku || !SKU_RE.test(card.sku)) errors.push({ field: 'sku', message: 'Укажите артикул (латиница/цифры)' });
    if (!card.title) errors.push({ field: 'title', message: 'Укажите название' });
    if (card.title && card.title.length > 200) errors.push({ field: 'title', message: 'Название длиннее 200 символов' });
    if (!(Number(card.price) > 0)) errors.push({ field: 'price', message: 'Укажите базовую цену' });
    if (!card.description) errors.push({ field: 'description', message: 'Добавьте описание' });
    if (!card.images.length) errors.push({ field: 'images', message: 'Нужно хотя бы одно фото' });
    const photoN = cr.productPhotos(card.images, st).length;
    if (photoN > MAX_IMAGES) errors.push({ field: 'images', message: `Kaspi принимает до ${MAX_IMAGES + 1} фото вместе с листом «Авторское право». Сейчас ${photoN + 1} — удалите лишние: ${photoN - MAX_IMAGES}` });
    if (card.isbn && !isbnLib.normalize(card.isbn)) errors.push({ field: 'isbn', message: `ISBN ${card.isbn} неверный (нужно 13 цифр с правильной контрольной цифрой)` });
    if (!card.categoryCode) errors.push({ field: 'categoryCode', message: 'Выберите категорию Kaspi' });
    let attrs = [];
    if (card.categoryCode && kaspi.configured()) {
      attrs = (await attributesRu(req, card.categoryCode, 'Kaspi атрибуты (проверка)')).attributes;
      for (const a of attrs) {
        const v = (card.attributes || {})[a.code];
        if (a.mandatory && empty(v)) errors.push({ field: `attr:${a.code}`, message: `Обязательная характеристика «${a.title}»` });
        if (!empty(v) && a.dictionary) {
          const vals = Array.isArray(v) ? v : [v];
          const bad2 = vals.filter((x) => !a.values.some((d) => d.code === String(x)));
          if (bad2.length) errors.push({ field: `attr:${a.code}`, message: `«${a.title}»: значение не из справочника Kaspi (${bad2.join(', ')})` });
        }
      }
    }
    // JSON-schema check against Kaspi's own import schema, when it is a JSON Schema.
    if (kaspi.configured() && !errors.length) {
      try {
        const schema = await timed('Kaspi схема', () => kaspi.schema(), { budget: 10000 });
        if (schema && typeof schema === 'object' && (schema.$schema || schema.type || schema.properties || schema.items)) {
          const Ajv = require('ajv');
          const ajvi = new Ajv({ allErrors: true, strict: false, validateFormats: false });
          const check = ajvi.compile(schema);
          if (!check(payload(card, null, sheet, st, attrs))) {
            (check.errors || []).forEach((e) => errors.push({ field: `schema:${e.instancePath || e.schemaPath}`, message: `Схема Kaspi: ${e.instancePath || '/'} ${e.message}` }));
          }
        }
      } catch (error) {
        console.warn('cards schema', error.message);
      }
    }
    return { ok: !errors.length, errors, payload: payload(card, null, sheet, st, attrs), attrs };
  }

  // ---------- publish & status ----------
  async function publish(req, { id, origin }) {
    const card = await find(id);
    if (card.status === 'review') throw bad('Карточка уже на проверке Kaspi');
    const v = await validate(req, { card, origin });
    if (!v.ok) return { ok: false, errors: v.errors };
    const folder = card.sourceId || card.id;
    const st = await getSettings();
    const photos = cr.productPhotos(card.images, st);
    const urls = await timed('Фото → JPG → Blob', async () => {
      const out = new Array(photos.length);
      let i = 0;
      await Promise.all(Array.from({ length: Math.min(5, photos.length) }, async () => {
        while (i < photos.length) {
          const idx = i++;
          out[idx] = await timed(`Фото ${idx + 1}/${photos.length}`, () => images.publish(photos[idx], { origin, folder }), { budget: 15000 });
        }
      }));
      return out;
    }, { budget: 25000, detail: (r) => `${r.length} шт., по 5 параллельно` });
    const body = payload(card, urls, cr.sheetUrl(st, origin), st, v.attrs || []);
    let res;
    try {
      res = await timed('Kaspi импорт', () => kaspi.importProducts(body), { budget: 25000, detail: (r) => JSON.stringify(r).slice(0, 200) });
    } catch (error) {
      await mutate((list) => {
        const c = list.find((x) => x.id === id);
        if (c) Object.assign(c, { status: 'error', kaspiError: error.message, kaspiResult: error.body || null, updatedAt: now() });
      });
      throw error;
    }
    const code = String((res && (res.code || res.id || res.importCode)) || '');
    const updated = await mutate((list) => {
      const c = list.find((x) => x.id === id);
      Object.assign(c, {
        status: code ? 'review' : 'error',
        kaspiImportCode: code,
        kaspiStatus: String((res && res.status) || ''),
        kaspiError: code ? '' : `Kaspi не вернул код загрузки: ${JSON.stringify(res).slice(0, 300)}`,
        kaspiPayload: body,
        publishedAt: now(),
        updatedAt: now(),
      });
      return c;
    });
    return { ok: true, card: updated, kaspi: res };
  }

  function messages(value, out = []) {
    if (value == null) return out;
    if (typeof value === 'string') { if (value.trim()) out.push(value.trim()); return out; }
    if (Array.isArray(value)) { value.forEach((v) => messages(v, out)); return out; }
    if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (/error|errors|message|messages|reason|warnings/i.test(k)) messages(v, out);
        else if (typeof v === 'object') messages(v, out);
      }
    }
    return out;
  }

  // Maps Kaspi import status/result onto our statuses.
  function interpret(statusRes, resultRes, sku) {
    const raw = String((statusRes && (statusRes.status || statusRes.state)) || '').toUpperCase();
    if (['UPLOADED', 'PROCESSING', 'IN_PROGRESS', 'PENDING', 'NEW', 'QUEUED'].includes(raw)) return { status: 'review', raw };
    if (['ABORTED', 'FAILED', 'ERROR', 'REJECTED', 'CANCELLED'].includes(raw)) {
      return { status: 'error', raw, error: [...new Set(messages(resultRes).concat(messages(statusRes)))].join('; ') || `Kaspi: ${raw}` };
    }
    if (raw === 'FINISHED' || raw === 'DONE' || raw === 'COMPLETED' || raw === 'SUCCESS') {
      const items = Array.isArray(resultRes) ? resultRes : (resultRes && (resultRes.data || resultRes.items || resultRes.results || resultRes.result)) || [];
      const list2 = Array.isArray(items) ? items : [items];
      const mine = list2.filter((x) => x && typeof x === 'object' && (!x.sku || x.sku === sku));
      const errs = [...new Set(messages(mine.length ? mine : resultRes))];
      const failed = mine.some((x) => /error|fail|reject/i.test(String(x.status || x.state || ''))) || (statusRes && Number(statusRes.errors || statusRes.errorCount || 0) > 0);
      if (failed || (errs.length && !mine.some((x) => /success|ok|created|updated|done/i.test(String(x.status || x.state || ''))))) {
        return { status: 'error', raw, error: errs.join('; ') || 'Kaspi отклонил карточку' };
      }
      return { status: 'published', raw };
    }
    return { status: 'review', raw: raw || 'UNKNOWN' };
  }

  async function check({ id }) {
    const card = await find(id);
    if (!card.kaspiImportCode) throw bad('Карточка ещё не отправлялась в Kaspi');
    const statusRes = await timed('Kaspi статус', () => kaspi.importStatus(card.kaspiImportCode), { detail: (r) => JSON.stringify(r).slice(0, 200) });
    let resultRes = null;
    const raw = String((statusRes && statusRes.status) || '').toUpperCase();
    if (raw && !['UPLOADED', 'PROCESSING', 'IN_PROGRESS'].includes(raw)) {
      resultRes = await timed('Kaspi результат', () => kaspi.importResult(card.kaspiImportCode), { detail: (r) => JSON.stringify(r).slice(0, 300) }).catch((e) => ({ error: e.message }));
    }
    const verdict = interpret(statusRes, resultRes, card.sku);
    const updated = await mutate((list) => {
      const c = list.find((x) => x.id === id);
      Object.assign(c, {
        status: verdict.status,
        kaspiStatus: verdict.raw,
        kaspiError: verdict.error || '',
        kaspiResult: { status: statusRes, result: resultRes },
        checkedAt: now(),
        updatedAt: c.status !== verdict.status ? now() : c.updatedAt,
      });
      return c;
    });
    return { card: updated, kaspi: { status: statusRes, result: resultRes } };
  }

  async function cron() {
    const pending = (await all(true)).filter((c) => c.status === 'review' && c.kaspiImportCode);
    const results = [];
    for (const c of pending) {
      try {
        const r = await check({ id: c.id });
        results.push({ id: c.id, status: r.card.status });
      } catch (error) {
        results.push({ id: c.id, error: error.message });
      }
    }
    return { checked: pending.length, results };
  }

  // ---------- price row ----------
  async function pricePreview({ id, wholesale }) {
    const card = await find(id);
    return { preview: price.preview(card, wholesale), exists: await price.skuExists(card.sku) };
  }

  async function priceAdd({ id, wholesale }) {
    const card = await find(id);
    if (card.status !== 'published') throw bad('Добавлять в прайс можно после статуса «Опубликован»');
    if (!(Number(card.price) > 0)) throw bad('Не указана базовая цена');
    const row = await price.appendRow(card, wholesale);
    let xml = null;
    try { xml = await price.xmlHasSku(card.sku); } catch (error) { xml = { found: false, error: error.message }; }
    const updated = await mutate((list) => {
      const c = list.find((x) => x.id === id);
      c.priceRow = { addedAt: now(), row: row.row, wholesale: row.wholesale, kaspiPrice: row.kaspiPrice, xmlFound: Boolean(xml && xml.found), xmlCheckedAt: now() };
      c.updatedAt = now();
      return c;
    });
    return { card: updated, row, xml };
  }

  async function xmlCheck({ id }) {
    const card = await find(id);
    const xml = await price.xmlHasSku(card.sku);
    if (card.priceRow) {
      await mutate((list) => {
        const c = list.find((x) => x.id === id);
        if (c && c.priceRow) Object.assign(c.priceRow, { xmlFound: xml.found, xmlCheckedAt: now() });
      });
    }
    return { xml };
  }

  return {
    aiDescription, aiDescriptionSave, autoDescription, coversCron, descriptionsCron, ids, repairSkus, aiTitle, attributesRu, designPhoto, designText, uploadUrl, autoAttributes, autoCategory, autofill, changeCategory, moveToCategory, check, saveChatgptTemplate, saveSettings, settings, settingsImage, view, createFromWb, createManual, cron, duplicate, find, list,
    nextSku, priceAdd, pricePreview, publish, remove, save, upload, validate, xmlCheck,
    __test: { interpret, payload },
  };
}

module.exports = { createService, STATUSES };
