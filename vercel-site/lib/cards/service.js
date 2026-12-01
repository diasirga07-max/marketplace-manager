'use strict';

// «Копирование карточек с МП»: WB card → draft → Kaspi content import → price row.

const crypto = require('node:crypto');

const STATUSES = ['draft', 'review', 'published', 'error'];
const MAX_IMAGES = 10;
const PAGE = 20;
const SKU_RE = /^[A-Za-z0-9_-]{1,40}$/;

function bad(message) {
  const err = new Error(message);
  err.code = 'bad_request';
  return err;
}

function createService({ store, wb, kaspi, ai, images, price, now = () => Date.now() }) {
  // ---------- storage ----------
  async function all(fresh = false) {
    const list = await store.getValue('cards', [], { fresh });
    return Array.isArray(list) ? list : [];
  }

  async function mutate(fn) {
    const list = await all(true);
    const result = await fn(list);
    const saved = await store.set('cards', list);
    if (saved && saved.persisted === false && store.durable()) throw new Error(`Не удалось сохранить: ${saved.reason}`);
    return result;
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
      kaspiError: c.kaspiError || '',
      updatedAt: c.updatedAt,
      priceRowAddedAt: (c.priceRow && c.priceRow.addedAt) || 0,
    };
  }

  async function list({ status = 'all', page = 1, q = '' } = {}) {
    const cards = (await all()).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const counts = { all: cards.length };
    STATUSES.forEach((s) => { counts[s] = cards.filter((c) => c.status === s).length; });
    const needle = String(q || '').trim().toLowerCase();
    const filtered = cards.filter((c) => (status === 'all' || c.status === status)
      && (!needle || `${c.title} ${c.sku} ${c.sourceId}`.toLowerCase().includes(needle)));
    const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
    const p = Math.min(Math.max(1, Number(page) || 1), pages);
    return { items: filtered.slice((p - 1) * PAGE, p * PAGE).map(summary), counts, page: p, pages, total: filtered.length };
  }

  // ---------- creation ----------
  async function nextSku() {
    return price.nextSku((await all()).map((c) => c.sku));
  }

  async function autoCategory(req, card) {
    const out = { categoryCode: '', categoryTitle: '', attributes: {}, auto: {} };
    if (!kaspi.configured()) {
      out.auto.error = 'KASPI_API_TOKEN не настроен — категорию выберите вручную';
      return out;
    }
    try {
      const cats = await kaspi.categories();
      const learned = await store.getValue('learn', []);
      const pick = await ai.pickCategory(req, { categories: cats, wb: card.wb, learned });
      out.auto.categoryBy = pick.by;
      if (!pick.code) return out;
      out.categoryCode = pick.code;
      out.categoryTitle = (cats.find((c) => c.code === pick.code) || {}).title || pick.code;
      out.auto.suggestedCategory = pick.code;
      const attrs = await kaspi.attributes(pick.code);
      const filled = await ai.fillAttributes(req, { attrs, wb: card.wb });
      out.attributes = filled.values;
      out.auto.attributesBy = filled.by;
      if (filled.error) out.auto.error = `AI: ${filled.error}`;
    } catch (error) {
      out.auto.error = error.message;
    }
    return out;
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
      price: null,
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

  async function createFromWb(req, { url }) {
    const data = await wb.parse(url);
    const existing = (await all()).find((c) => c.source === 'WB' && c.sourceId === data.sourceId);
    const card = baseCard({
      sourceUrl: data.sourceUrl,
      sourceId: data.sourceId,
      sku: await nextSku(),
      title: ai.cleanTitle(data.title),
      brand: data.brand,
      description: ai.cleanDescription(data.description),
      images: data.images.slice(0, MAX_IMAGES),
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
    Object.assign(card, await autoCategory(req, card));
    await mutate((list) => { list.push(card); });
    return { card, duplicateOf: existing ? existing.id : '' };
  }

  // Manual entry when WB blocks the server.
  async function createManual(req, body) {
    const card = baseCard({
      sourceUrl: String(body.sourceUrl || '').trim(),
      sourceId: String((wb.parseNmId(body.sourceUrl) || body.sourceId || '')).trim(),
      sku: await nextSku(),
      title: ai.cleanTitle(body.title),
      brand: String(body.brand || '').trim(),
      description: ai.cleanDescription(body.description),
      images: (Array.isArray(body.images) ? body.images : []).map(String).filter(Boolean).slice(0, MAX_IMAGES),
      wb: {
        title: String(body.title || ''),
        description: String(body.description || ''),
        subject: String(body.subject || ''),
        subjectRoot: '',
        options: Array.isArray(body.options) ? body.options : [],
      },
    });
    if (!card.title) throw bad('Укажите название товара');
    Object.assign(card, await autoCategory(req, card));
    await mutate((list) => { list.push(card); });
    return { card };
  }

  // ---------- editing ----------
  const EDITABLE = ['sku', 'title', 'brand', 'price', 'description', 'images', 'categoryCode', 'categoryTitle', 'attributes'];

  function sanitize(patch) {
    const out = {};
    for (const k of EDITABLE) if (k in patch) out[k] = patch[k];
    if ('sku' in out) out.sku = String(out.sku || '').trim().toUpperCase();
    if ('title' in out) out.title = String(out.title || '').slice(0, 300);
    if ('brand' in out) out.brand = String(out.brand || '').trim();
    if ('price' in out) out.price = out.price === '' || out.price == null ? null : Math.round(Number(out.price)) || null;
    if ('description' in out) out.description = String(out.description || '');
    if ('images' in out) out.images = (Array.isArray(out.images) ? out.images : []).map(String).filter(Boolean).slice(0, MAX_IMAGES);
    if ('attributes' in out) out.attributes = out.attributes && typeof out.attributes === 'object' ? out.attributes : {};
    return out;
  }

  async function rememberCategory(card) {
    if (!card.categoryCode || !card.auto || card.categoryCode === card.auto.suggestedCategory) return;
    const learned = await store.getValue('learn', [], { fresh: true });
    const entry = { stems: ai.stems(`${card.wb.title || card.title} ${card.wb.subject}`), subject: card.wb.subject || '', category: card.categoryCode, at: now() };
    const next = [entry, ...learned.filter((l) => !(l.category === entry.category && l.subject === entry.subject && JSON.stringify(l.stems) === JSON.stringify(entry.stems)))].slice(0, 300);
    await store.set('learn', next);
  }

  async function save({ id, patch }) {
    const fields = sanitize(patch || {});
    if (fields.sku && !SKU_RE.test(fields.sku)) throw bad('Артикул: только латиница, цифры, «-» и «_», до 40 символов');
    const card = await mutate((list) => {
      const c = list.find((x) => x.id === id);
      if (!c) throw bad('Карточка не найдена');
      if (fields.sku && list.some((x) => x.id !== id && x.sku === fields.sku)) throw bad(`Артикул ${fields.sku} уже используется в другой карточке`);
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
      sku: await nextSku(),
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

  async function autofill(req, { id, categoryCode }) {
    const card = await find(id);
    const code = String(categoryCode || card.categoryCode || '');
    if (!code) throw bad('Выберите категорию');
    const attrs = await kaspi.attributes(code);
    const filled = await ai.fillAttributes(req, { attrs, wb: card.wb });
    return { attributes: filled.values, by: filled.by, error: filled.error || '' };
  }

  async function aiTitle(req, { title, brand, id }) {
    const card = id ? await find(id).catch(() => null) : null;
    return { title: await ai.rewriteTitle(req, { title: title || (card && card.title), brand: brand || (card && card.brand), wb: card && card.wb }) };
  }

  async function aiDescription(req, { title, description, id }) {
    const card = id ? await find(id).catch(() => null) : null;
    return { description: await ai.rewriteDescription(req, { title: title || (card && card.title), description: description || (card && card.description), wb: card && card.wb }) };
  }

  async function upload({ id, data }) {
    const card = await find(id);
    if (card.images.length >= MAX_IMAGES) throw bad('Добавлено 10 из 10, удалите фото, чтобы загрузить новое');
    const b64 = String(data || '').replace(/^data:[^,]+,/, '');
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length) throw bad('Пустой файл');
    if (buf.length > 4 * 1024 * 1024) throw bad('Файл больше 4 МБ');
    const url = await images.upload(buf, { folder: card.sourceId || card.id });
    return { url };
  }

  // ---------- validation & payload ----------
  function payload(card, imageUrls) {
    const attrs = Object.entries(card.attributes || {})
      .filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length))
      .map(([code, value]) => ({ code, value }));
    return [{
      sku: card.sku,
      title: card.title,
      brand: card.brand || 'NoName',
      category: card.categoryCode,
      description: card.description,
      attributes: attrs,
      images: (imageUrls || card.images).map((url) => ({ url })),
    }];
  }

  function empty(v) {
    return v == null || v === '' || (Array.isArray(v) && !v.length);
  }

  async function validate({ id, card: given }) {
    const card = given || await find(id);
    const errors = [];
    if (!card.sku || !SKU_RE.test(card.sku)) errors.push({ field: 'sku', message: 'Укажите артикул (латиница/цифры)' });
    if (!card.title) errors.push({ field: 'title', message: 'Укажите название' });
    if (card.title && card.title.length > 200) errors.push({ field: 'title', message: 'Название длиннее 200 символов' });
    if (!(Number(card.price) > 0)) errors.push({ field: 'price', message: 'Укажите базовую цену' });
    if (!card.description) errors.push({ field: 'description', message: 'Добавьте описание' });
    if (!card.images.length) errors.push({ field: 'images', message: 'Нужно хотя бы одно фото' });
    if (!card.categoryCode) errors.push({ field: 'categoryCode', message: 'Выберите категорию Kaspi' });
    let attrs = [];
    if (card.categoryCode && kaspi.configured()) {
      attrs = await kaspi.attributes(card.categoryCode);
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
        const schema = await kaspi.schema();
        if (schema && typeof schema === 'object' && (schema.$schema || schema.type || schema.properties || schema.items)) {
          const Ajv = require('ajv');
          const ajvi = new Ajv({ allErrors: true, strict: false, validateFormats: false });
          const check = ajvi.compile(schema);
          if (!check(payload(card))) {
            (check.errors || []).forEach((e) => errors.push({ field: `schema:${e.instancePath || e.schemaPath}`, message: `Схема Kaspi: ${e.instancePath || '/'} ${e.message}` }));
          }
        }
      } catch (error) {
        console.warn('cards schema', error.message);
      }
    }
    return { ok: !errors.length, errors, payload: payload(card) };
  }

  // ---------- publish & status ----------
  async function publish(req, { id, origin }) {
    const card = await find(id);
    if (card.status === 'review') throw bad('Карточка уже на проверке Kaspi');
    const v = await validate({ card });
    if (!v.ok) return { ok: false, errors: v.errors };
    const folder = card.sourceId || card.id;
    const urls = [];
    for (const src of card.images) urls.push(await images.publish(src, { origin, folder }));
    const body = payload(card, urls);
    let res;
    try {
      res = await kaspi.importProducts(body);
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
    const statusRes = await kaspi.importStatus(card.kaspiImportCode);
    let resultRes = null;
    const raw = String((statusRes && statusRes.status) || '').toUpperCase();
    if (raw && !['UPLOADED', 'PROCESSING', 'IN_PROGRESS'].includes(raw)) {
      resultRes = await kaspi.importResult(card.kaspiImportCode).catch((e) => ({ error: e.message }));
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
    aiDescription, aiTitle, autofill, check, createFromWb, createManual, cron, duplicate, find, list,
    nextSku, priceAdd, pricePreview, publish, remove, save, upload, validate, xmlCheck,
    __test: { interpret, payload },
  };
}

module.exports = { createService, STATUSES };
