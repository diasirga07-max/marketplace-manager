'use strict';

// «🏷 NTIN / Штрихкоды»: логика раздела.
//
// Товар без штрихкода проходит:
//   поиск в НКТ (ISBN/GTIN → официальный API; иначе название → публичный поиск)
//     найден            → status found → запись NTIN в Kaspi (POST /shop/api/v2/nct) → done
//     несколько похожих → need_choice (кандидаты, «Это мой товар» / «Нет в списке — создать NTIN»)
//     нет               → not_in_nkt → заявка НКТ → nkt_moderation → … → NTIN → Kaspi → done
// Cron (каждые 30 минут) доводит заявки НКТ и повторы Kaspi, а при включённом «Запустить автоматически»
// продолжает поиск по следующей пачке товаров.
//
// NTIN_DRY_RUN (по умолчанию true): поиск и чтение НКТ работают, но ничего не отправляется ни в НКТ, ни в Kaspi;
// у товара сохраняется preview — какое тело ушло бы.

const nkt = require('./nkt');
const kaspi = require('./kaspi-nct');
const match = require('./match');
const builder = require('./builder');
const codes = require('./codes');
const products = require('./products');
const aiMatch = require('./ai-match');
const store = require('./store');
const { createCardsLink, toRecord } = require('./cards-link');

const DEADLINE = new Date('2027-01-01T00:00:00+05:00');
const RUN_BUDGET_MS = 235_000; // функция живёт 300 с; запас на сохранение
const DEFAULT_LIMIT = 40;
// Товары пачки обрабатываются по CONCURRENCY одновременно: основное время — ожидание карточек Kaspi/WB и НКТ;
// общий лимит НКТ (≤ 2 запросов в секунду) держит очередь в nkt.js.
const CONCURRENCY = 4;
// ИИ (Gemini Flash-Lite, как в «Копировании карточек») выбирает среди кандидатов НКТ. Сам привязывает только
// при уверенности ≥ 0.8, схожести названия ≥ 60% и совпавшем авторе; иначе — подсказка «ИИ советует».
const AI_MIN_SCORE = 0.6;
const AI_BATCH = 80;
const DUPLICATE_LIMIT = 80; // similarity лучшего дубля НКТ выше — USE_EXISTING; от порога автопривязки не зависит
const AUTO_THRESHOLD_MIN = Math.round(match.MIN_SCORE * 100);
const KASPI_RETRY_MS = 3 * 86_400_000;
const CABINET_MAX_AGE_MS = 12 * 3600_000;
// После загрузки штрихкодов через кабинет итог видно только в следующем файле артикулов:
// пока есть ждущие подтверждения, снимок кабинета обновляется раз в час; без подтверждения
// файл загружается повторно через 6 часов, не больше 3 раз.
const CABINET_PENDING_AGE_MS = 3600_000;
const WORKER_RESEND_MS = 6 * 3600_000;
const WORKER_MAX_TRIES = 3;
const WORKER_UPLOAD_CHUNK = 500;
const KASPI_LIMIT_BACKOFF_MS = 60 * 60_000;
const KASPI_RESERVE_MS = 60_000; // время на загрузку файла в кабинет после пачки поиска
// Kaspi: HTTP 429 / «Limit exceeded» — ограничение частоты, а не отказ по товарам.
const limited = (res) => Boolean(res) && (Number(res.status) === 429 || /limit exceeded|too many requests/i.test(`${res.result || ''} ${res.message || ''}`));
const SAVE_EVERY_MS = 60_000;
// Новый товар из «Копирования карточек»: столько ждём его в кабинете с проверкой раз в час, дальше — раз в 12 часов.
const WAIT_PRODUCT_MS = 3 * 86_400_000;
const FAST_WAIT_MS = 2 * 3600_000; // первые 2 часа — быстрый cron, раз в 3 минуты
const FAST_CABINET_MS = 5 * 60_000;

const STATUS = Object.freeze({
  no_barcode: 'Без штрихкода',
  found: 'Найдено в НКТ',
  need_choice: 'Нужен выбор',
  not_in_nkt: 'Нет в НКТ',
  need_data: 'Нужны данные',
  need_category: 'Нужна категория',
  nkt_draft: 'Заявка создана',
  nkt_moderation: 'На модерации НКТ',
  nkt_revision: 'На доработке НКТ',
  nkt_duplicates: 'НКТ нашёл похожие',
  nkt_rejected: 'Отклонено НКТ',
  nkt_cancelled: 'Отозвано',
  kaspi_pending: 'Ждём Kaspi',
  kaspi_error: 'Ошибка Kaspi',
  sku_error: 'Проверь артикул',
  error: 'Ошибка',
  done: 'Готово ✅',
});

const IN_NKT_WORK = new Set(['nkt_draft', 'nkt_moderation', 'nkt_revision', 'nkt_duplicates']);
const TO_KASPI = new Set(['found', 'kaspi_pending']);
// Эти статусы закрываются сами, если в полном файле кабинета у товара уже есть штрихкод (поставили вручную
// или раньше). Заявки НКТ в работе не трогаем — их ведёт cron.
const ALREADY_DONE_FROM = new Set(['no_barcode', 'found', 'need_choice', 'not_in_nkt', 'need_data', 'need_category', 'error', 'kaspi_error', 'sku_error']);

function dryRun(env = process.env) {
  const v = String(env.NTIN_DRY_RUN == null ? '' : env.NTIN_DRY_RUN).trim().toLowerCase();
  return !(v === 'false' || v === '0' || v === 'no' || v === 'off');
}

function bad(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

const short = (s, n = 300) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const errText = (e) => short(e && e.message ? e.message : String(e || 'ошибка'), 300);

// ---------- контекст одного запуска ----------

function createContext({ dry = dryRun(), source = 'user' } = {}) {
  const ctx = {
    dry,
    source,
    started: Date.now(),
    changed: {},
    logs: [],
    savedAt: Date.now(),
    left(budget = RUN_BUDGET_MS) { return budget - (Date.now() - ctx.started); },
    touch(rec) { rec.updatedAt = Date.now(); ctx.changed[rec.sku] = rec; return rec; },
    log(entry) { ctx.logs.push({ at: Date.now(), dry: ctx.dry, source: ctx.source, ...entry }); },
  };
  return ctx;
}

async function flush(ctx) {
  const changed = ctx.changed;
  const logs = ctx.logs;
  ctx.changed = {};
  ctx.logs = [];
  ctx.savedAt = Date.now();
  let res = { persisted: true };
  if (Object.keys(changed).length) res = await store.saveRecords(changed);
  if (logs.length) await store.appendLog(logs).catch((e) => console.warn('[NTIN] log', e && e.message));
  return res;
}

async function maybeFlush(ctx) {
  if (ctx.flushing || Date.now() - ctx.savedAt <= SAVE_EVERY_MS) return;
  ctx.flushing = true;
  try { await flush(ctx); } finally { ctx.flushing = false; }
}

// ---------- товары ----------

async function loadProducts() {
  const [catalogList, cab] = await Promise.all([
    products.fromCatalog().catch((e) => { console.warn('[NTIN] catalog', e && e.message); return []; }),
    store.cabinet().catch(() => null),
  ]);
  const cabinetItems = cab && Array.isArray(cab.items) ? cab.items : [];
  const complete = Boolean(cab && cab.complete);
  return { list: products.merge(catalogList, cabinetItems, { complete }), cabinet: cab ? { at: cab.at, field: cab.field, total: cabinetItems.length, complete, withoutBarcode: cabinetItems.filter((x) => !x.barcode).length } : null, catalogTotal: catalogList.length };
}

function newRecord(p) {
  return { sku: p.sku, name: p.name || '', photo: p.photo || '', kaspiUrl: p.kaspiUrl || '', kaspiCode: p.kaspiCode || '', category: p.category || '', status: 'no_barcode', createdAt: Date.now(), updatedAt: Date.now() };
}

function hasBarcode(p, rec) {
  return Boolean((p && p.barcode) || (rec && rec.status === 'done'));
}

// ---------- поиск в НКТ ----------

function candidateView(c) {
  return { id: c.id, ntin: c.ntin, gtin: c.gtin, name: c.nameRu || c.shortNameRu || c.nameKk, category: c.category, categoryCode: c.categoryCode, url: c.url, score: c.score != null ? c.score : null, authorOk: c.authorOk };
}

function similarFrom(rec, scored) {
  const book = rec.isBook !== false;
  const pool = (scored || []).filter((c) => c.categoryCode);
  const sameType = book ? pool.filter((c) => /книг|кітап/i.test(c.category)) : pool.filter((c) => (c.score || 0) >= 0.5);
  const best = sameType[0];
  return best ? { categoryCode: best.categoryCode, tnved: best.tnved, country: best.country, measureUnit: best.measureUnit, ntin: best.ntin, name: best.nameRu || best.shortNameRu, category: best.category } : null;
}

function setFound(rec, card, source, ctx, note = '') {
  rec.status = 'found';
  rec.ntin = card.ntin;
  rec.ntinUrl = card.url || '';
  rec.ntinName = card.nameRu || card.name || '';
  rec.matchSource = source;
  rec.candidates = [];
  rec.aiPick = null;
  rec.matchScore = null;
  rec.autoCandidates = null;
  rec.lastError = '';
  rec.note = note;
  ctx.touch(rec);
}

// Автопривязка: схожесть и другие кандидаты (для вкладки «Привязано автоматически» → «Исправить»).
function rememberAuto(rec, pick, scored) {
  rec.matchScore = Math.round((Number(pick.score) || 0) * 1000) / 1000;
  rec.autoCandidates = (scored || [])
    .filter((c) => c && c.ntin && (c.score == null || c.score >= 0.45))
    .slice(0, match.MAX_CANDIDATES + 1)
    .map(candidateView);
  rec.autoFixed = false;
  rec.prevNtin = '';
}

// В кабинете ещё старый штрихкод (до «Исправить»): товар ждёт новый NTIN, а не «Готово».
function staleBarcode(rec, barcode) {
  return Boolean(rec.prevNtin) && rec.prevNtin !== rec.ntin && String(barcode || '') === rec.prevNtin;
}

// ISBN/GTIN: официальный API, а если он недоступен — публичный поиск по коду. → карточки | null (не удалось)
async function cardsByGtin(gtin, ctx, rec) {
  try {
    const cards = await nkt.byGtin(gtin);
    ctx.log({ sku: rec.sku, action: 'Поиск НКТ по GTIN', target: 'nkt', request: `GET /v2/products/${gtin}`, response: `${cards.length} карт.`, ok: true });
    return cards;
  } catch (error) {
    ctx.log({ sku: rec.sku, action: 'Поиск НКТ по GTIN', target: 'nkt', request: `GET /v2/products/${gtin}`, response: errText(error), ok: false });
    try {
      const res = await nkt.searchPublic(gtin, { size: 10 });
      const cards = res.items.filter((c) => c.gtin === gtin);
      ctx.log({ sku: rec.sku, action: 'Публичный поиск по GTIN', target: 'nkt', request: `search "${gtin}"`, response: `${cards.length} совпад.`, ok: true });
      return cards;
    } catch (e2) {
      ctx.log({ sku: rec.sku, action: 'Публичный поиск по GTIN', target: 'nkt', request: `search "${gtin}"`, response: errText(e2), ok: false });
      return null;
    }
  }
}

function aiOn(settings) {
  return Boolean(settings) && settings.ai !== false && aiMatch.configured();
}

// Поиск НКТ по названию + решение по схожести. Ошибка поиска — исключение (в журнал уже записана).
async function nameSearch(rec, query, product, ctx, settings, action = 'Поиск НКТ по названию') {
  let res;
  try {
    res = await nkt.searchPublic(query, { size: 20 });
    ctx.log({ sku: rec.sku, action, target: 'nkt', request: `search "${short(query, 120)}"`, response: `${res.items.length} из ${res.total}`, ok: true });
  } catch (error) {
    ctx.log({ sku: rec.sku, action, target: 'nkt', request: `search "${short(query, 120)}"`, response: errText(error), ok: false });
    throw error;
  }
  return match.decide(product, res.items, { autoName: settings.autoName !== false, threshold: settings.autoThreshold });
}

// ИИ выбирает среди кандидатов НКТ. Уверен (и схожесть/автор в порядке) → «Найдено» с источником «ИИ»;
// иначе — подсказка rec.aiPick для «Нужен выбор». true — товар привязан.
async function aiDecide(rec, candidates, ctx, settings) {
  if (!aiOn(settings) || !Array.isArray(candidates) || !candidates.length) return false;
  const list = candidates.slice(0, match.MAX_CANDIDATES);
  const nameOf = (c) => c.nameRu || c.shortNameRu || c.name || c.nameKk || '';
  let answer;
  try {
    answer = await aiMatch.pick(
      { name: rec.name, title: rec.title, author: rec.author, isbn: rec.isbn, publisher: rec.publisher, year: rec.year, language: rec.language },
      list.map((c) => ({ name: nameOf(c), gtin: c.gtin, category: c.category, score: c.score })),
    );
  } catch (error) {
    ctx.log({ sku: rec.sku, action: 'ИИ: выбор карточки НКТ', target: 'ai', response: errText(error), ok: false });
    return false;
  }
  rec.aiCheckedAt = Date.now();
  if (!answer) { ctx.touch(rec); return false; }
  const c = answer.index >= 0 ? list[answer.index] : null;
  rec.aiPick = c
    ? { ntin: c.ntin, name: nameOf(c), confidence: answer.confidence, reason: answer.reason }
    : { ntin: '', confidence: answer.confidence, reason: answer.reason || 'подходящей карточки нет' };
  ctx.log({ sku: rec.sku, action: 'ИИ: выбор карточки НКТ', target: 'ai', response: c ? `${c.ntin} · ${Math.round(answer.confidence * 100)}% · ${answer.reason}` : `нет подходящей · ${answer.reason}`, ok: true });
  const safe = c && c.ntin && answer.confidence >= aiMatch.CONFIDENT && Number(c.score) >= AI_MIN_SCORE && (c.authorOk || !rec.author);
  if (safe && settings.autoName !== false) {
    setFound(rec, c, 'ai', ctx, `ИИ: ${answer.reason || 'та же книга'} (уверенность ${Math.round(answer.confidence * 100)}%)`);
    rememberAuto(rec, c, list);
    return true;
  }
  ctx.touch(rec);
  return false;
}

// «Нужен выбор», которые ИИ ещё не смотрел: до AI_BATCH за раз, по 4 одновременно.
async function aiResolve(ctx, { records, settings, limit = AI_BATCH, budgetMs = RUN_BUDGET_MS } = {}) {
  if (!aiOn(settings)) return { checked: 0, found: 0, left: 0 };
  const queue = Object.values(records).filter((r) => r.status === 'need_choice' && Array.isArray(r.candidates) && r.candidates.length && !r.aiCheckedAt);
  const take = queue.slice(0, limit);
  let next = 0;
  let found = 0;
  let checked = 0;
  const worker = async () => {
    while (next < take.length && ctx.left(budgetMs) > 30_000) {
      const rec = { ...take[next++] };
      records[rec.sku] = rec;
      if (await aiDecide(rec, rec.candidates, ctx, settings)) found += 1;
      if (!rec.aiCheckedAt) { rec.aiCheckedAt = Date.now(); ctx.touch(rec); }
      checked += 1;
      await maybeFlush(ctx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, take.length) }, worker));
  return { checked, found, left: queue.length - checked };
}

async function searchOne(rec, ctx, { settings, generated, budgetMs = 45_000 } = {}) {
  const started = Date.now();
  rec.searchTries = (rec.searchTries || 0) + 1;
  if (!rec.enrichedAt) {
    Object.assign(rec, await products.enrich(rec, { generated, budgetMs: Math.min(32_000, budgetMs - 10_000) }));
    ctx.touch(rec);
  }
  const product = { name: rec.name, title: rec.title, author: rec.author, publisher: rec.publisher, language: rec.language };
  const gtin = codes.validEan13(rec.isbn) ? rec.isbn : '';
  if (gtin) {
    const cards = await cardsByGtin(gtin, ctx, rec);
    if (cards && cards.length === 1 && cards[0].ntin) { setFound(rec, cards[0], 'isbn', ctx); return rec; }
    if (cards && cards.length > 1) {
      const pick = nkt.pickLatest(cards);
      if (pick) { setFound(rec, pick, 'isbn', ctx, `По ISBN ${cards.length} карточек — выбрана активная с самой поздней датой изменения`); return rec; }
      rec.status = 'need_choice';
      rec.candidates = cards.slice(0, match.MAX_CANDIDATES).map(candidateView);
      rec.note = `По ISBN ${cards.length} карточек — выберите свою`;
      ctx.touch(rec);
      return rec;
    }
  }
  const title = builder.bookTitle(rec.title || rec.name, rec.author) || rec.name;
  const surname = String(rec.author || '').split(/[\s,.]+/).find((w) => w.length >= 3) || '';
  const query = `${title}${surname && !match.normalize(title).includes(match.normalize(surname)) ? ` ${surname}` : ''}`.slice(0, 200);
  let verdict;
  try {
    verdict = await nameSearch(rec, query, { ...product, title }, ctx, settings);
  } catch (error) {
    rec.status = 'error';
    rec.lastError = `Поиск НКТ: ${errText(error)}`;
    ctx.touch(rec);
    return rec;
  }
  // Ничего похожего — ИИ чистит название («Книга … твёрдый переплёт 2023» → название + автор), ищем ещё раз.
  if (verdict.decision === 'none' && aiOn(settings)) {
    const q = await aiMatch.cleanQuery({ name: rec.name, title: rec.title }).catch(() => null);
    const qSurname = q && q.author ? q.author.split(/[\s,.]+/).find((w) => w.length >= 3) || '' : '';
    const query2 = q ? `${q.title}${qSurname ? ` ${qSurname}` : ''}`.trim().slice(0, 200) : '';
    if (query2 && match.normalize(query2) !== match.normalize(query)) {
      const again = await nameSearch(rec, query2, { ...product, title: q.title, author: rec.author || q.author }, ctx, settings, 'Поиск НКТ (запрос от ИИ)').catch(() => null);
      if (again && again.decision !== 'none') verdict = again;
    }
  }
  rec.similar = similarFrom(rec, verdict.scored);
  rec.searchedAt = Date.now();
  rec.searchMs = Date.now() - started;
  if (verdict.decision === 'auto') {
    setFound(rec, verdict.pick, 'name', ctx, `Автопривязка: ${verdict.reason}`);
    rememberAuto(rec, verdict.pick, verdict.scored);
    return rec;
  }
  if (verdict.decision === 'choice') {
    if (await aiDecide(rec, verdict.candidates, ctx, settings)) return rec;
    rec.status = 'need_choice';
    rec.candidates = verdict.candidates.map(candidateView);
    rec.note = settings.autoName === false ? 'Автопривязка по названию выключена' : 'Похожие карточки — выберите свою или создайте NTIN';
    ctx.touch(rec);
    return rec;
  }
  rec.status = 'not_in_nkt';
  rec.candidates = [];
  rec.note = `В НКТ нет похожих карточек (схожесть < ${AUTO_THRESHOLD_MIN}%)`;
  ctx.touch(rec);
  return rec;
}

// ---------- заявка НКТ ----------

async function kazakhName(rec, ctx) {
  if (rec.overrides && rec.overrides.name_kk) return rec.overrides.name_kk;
  const title = builder.bookTitle(rec.title || rec.name, rec.author);
  if (!title || builder.isKazakh(rec.language, title)) return '';
  try {
    const ai = require('../cards/ai');
    const text = await ai.chat(null, 'Ты переводчик названий книг на казахский язык. Верни только перевод названия, без кавычек и пояснений. Имена собственные и названия произведений, которые обычно не переводят, оставь как есть. Без грамматических ошибок.', title, { maxTokens: 200, timeout: 12_000 });
    const clean = String(text || '').split('\n')[0].replace(/^["«»\s]+|["«»\s]+$/g, '').trim();
    return clean.length > 0 && clean.length < 300 ? clean : '';
  } catch (error) {
    ctx.log({ sku: rec.sku, action: 'Перевод названия (ИИ)', target: 'ai', response: errText(error), ok: false });
    return '';
  }
}

async function loadSchema(ctx) {
  try { return await nkt.schema(); } catch (error) {
    ctx.log({ action: 'Схема атрибутов НКТ', target: 'nkt', request: 'GET /products/requests/attributes', response: errText(error), ok: false });
    return null;
  }
}

function productForBuilder(rec) {
  return { sku: rec.sku, name: rec.name, title: rec.title, author: rec.author, publisher: rec.publisher, brand: rec.brand, language: rec.language, country: rec.country, isbn: rec.isbn, isBook: rec.isBook };
}

// not_in_nkt / need_data / need_category → заявка → фото → модерация.
async function createOne(rec, ctx, { schema, generated } = {}) {
  if (!rec.enrichedAt) Object.assign(rec, await products.enrich(rec, { generated, budgetMs: 30_000 }));
  if (!rec.similar && rec.isBook === false) {
    // Не книга и похожих нет — попробуем найти похожий товар для категории.
    try {
      const res = await nkt.searchPublic(rec.name, { size: 10 });
      const verdict = match.decide({ name: rec.name }, res.items, { autoName: false });
      rec.similar = similarFrom(rec, verdict.scored);
    } catch { /* категория — вручную */ }
  }
  const nameKk = await kazakhName(rec, ctx);
  const built = builder.buildRequest(productForBuilder(rec), { similar: rec.similar, overrides: rec.overrides || {}, schema, nameKk });
  rec.nktBody = built.body;
  rec.nktFields = built.fields;
  if (built.needCategory) {
    rec.status = 'need_category';
    rec.missing = [{ code: 'oktru', label: builder.LABELS.oktru }, ...built.missing];
    rec.lastError = 'Не удалось определить категорию ОКТРУ — введите вручную';
    ctx.touch(rec);
    return rec;
  }
  if (built.missing.length) {
    rec.status = 'need_data';
    rec.missing = built.missing;
    rec.lastError = `Не хватает: ${built.missing.map((m) => m.label).join(', ')}`;
    ctx.touch(rec);
    return rec;
  }
  rec.missing = [];
  if (ctx.dry) {
    rec.preview = { ...(rec.preview || {}), nkt: { method: 'POST', path: '/gwp/portal/api/v1/products/requests', body: built.body, photo: (rec.images || [])[0] || '' } };
    rec.status = 'not_in_nkt';
    rec.note = 'Пробный режим: заявка в НКТ не отправлена';
    ctx.log({ sku: rec.sku, action: 'Создать заявку НКТ (пробно)', target: 'nkt', request: short(JSON.stringify(built.body), 900), response: 'не отправлено (NTIN_DRY_RUN)', ok: true });
    ctx.touch(rec);
    return rec;
  }
  try {
    const id = await nkt.createRequest(built.body);
    rec.nktRequestId = id;
    rec.status = 'nkt_draft';
    rec.nktStatus = 'new';
    rec.matchSource = 'created';
    rec.nktCreatedAt = Date.now();
    ctx.log({ sku: rec.sku, action: 'Создана заявка НКТ', target: 'nkt', request: short(JSON.stringify(built.body), 900), response: `id ${id}`, ok: true });
    ctx.touch(rec);
  } catch (error) {
    rec.status = 'error';
    rec.lastError = `Заявка НКТ: ${errText(error)}`;
    ctx.log({ sku: rec.sku, action: 'Создать заявку НКТ', target: 'nkt', request: short(JSON.stringify(built.body), 900), response: errText(error), ok: false });
    ctx.touch(rec);
    return rec;
  }
  await attachPhoto(rec, ctx);
  await sendToModeration(rec, ctx);
  return rec;
}

async function attachPhoto(rec, ctx) {
  const url = (rec.images || [])[0] || rec.photo;
  if (!url || !rec.nktRequestId) return;
  try {
    const bytes = await products.photoBytes(url);
    if (!bytes) return;
    const fileName = await nkt.uploadImage(rec.nktRequestId, { bytes, type: 'image/jpeg', fileName: `${rec.sku}.jpg`, imageType: 'front' });
    if (!fileName) throw new Error('НКТ не вернул имя файла');
    rec.nktImage = fileName;
    rec.nktBody = builder.withImages(rec.nktBody, [fileName]);
    await nkt.updateRequest(rec.nktRequestId, rec.nktBody);
    ctx.log({ sku: rec.sku, action: 'Фото в заявку НКТ', target: 'nkt', request: `upload ${short(url, 120)}`, response: fileName, ok: true });
  } catch (error) {
    rec.note = `Фото не загружено: ${errText(error)}`;
    ctx.log({ sku: rec.sku, action: 'Фото в заявку НКТ', target: 'nkt', request: `upload ${short(url, 120)}`, response: errText(error), ok: false });
  }
  ctx.touch(rec);
}

async function sendToModeration(rec, ctx) {
  if (ctx.dry) { ctx.log({ sku: rec.sku, action: 'На модерацию (пробно)', target: 'nkt', response: 'не отправлено (NTIN_DRY_RUN)', ok: true }); return; }
  try {
    await nkt.toModeration(rec.nktRequestId);
    rec.status = 'nkt_moderation';
    rec.nktStatus = 'onModeration';
    rec.lastError = '';
    ctx.log({ sku: rec.sku, action: 'Заявка отправлена на модерацию', target: 'nkt', request: `PUT /requests/${rec.nktRequestId}/moderation`, response: 'OK', ok: true });
  } catch (error) {
    rec.lastError = `Модерация: ${errText(error)}`;
    ctx.log({ sku: rec.sku, action: 'На модерацию', target: 'nkt', request: `PUT /requests/${rec.nktRequestId}/moderation`, response: errText(error), ok: false });
  }
  ctx.touch(rec);
}

// Ответ /status заявки → действие (таблица из задачи, раздел 3.5).
async function pollOne(rec, ctx) {
  let st;
  try {
    st = await nkt.status(rec.nktRequestId);
  } catch (error) {
    rec.lastError = `Статус заявки: ${errText(error)}`;
    ctx.touch(rec);
    return rec;
  }
  rec.nktStatus = st.code;
  rec.nktStatusText = st.value;
  rec.nktComment = [st.comment, st.reason].filter(Boolean).join(' · ');
  rec.revision = st.revisionDetails;
  rec.photoModeration = st.photoModeration;
  rec.nktProductUrl = st.productUrl;
  rec.nktCheckedAt = Date.now();
  const takeNtin = (note) => {
    rec.ntin = st.ntinCode;
    rec.ntinUrl = st.productUrl || rec.ntinUrl || '';
    rec.status = 'found';
    rec.note = note;
    rec.lastError = '';
  };
  switch (st.code) {
    case 'new':
      await sendToModeration(rec, ctx);
      break;
    case 'onModeration':
    case 'accepted':
      rec.status = 'nkt_moderation';
      break;
    case 'readyToPublish':
      rec.status = 'nkt_moderation';
      if (ctx.dry) ctx.log({ sku: rec.sku, action: 'Опубликовать (пробно)', target: 'nkt', response: 'не отправлено (NTIN_DRY_RUN)', ok: true });
      else {
        try {
          await nkt.publish(rec.nktRequestId);
          ctx.log({ sku: rec.sku, action: 'Заявка опубликована', target: 'nkt', request: `PUT /requests/${rec.nktRequestId}/publish`, response: 'OK', ok: true });
        } catch (error) {
          rec.lastError = `Публикация: ${errText(error)}`;
          ctx.log({ sku: rec.sku, action: 'Опубликовать', target: 'nkt', request: `PUT /requests/${rec.nktRequestId}/publish`, response: errText(error), ok: false });
        }
      }
      break;
    case 'completed':
      if (st.ntinCode) takeNtin('НКТ выдал NTIN');
      break;
    case 'existingProductSelected':
      if (st.ntinCode) takeNtin('Выбран существующий товар НКТ');
      break;
    case 'rejected':
      if (st.ntinCode) takeNtin('НКТ: карточка уже существует — взят её NTIN');
      else { rec.status = 'nkt_rejected'; rec.lastError = rec.nktComment || 'Отклонено НКТ'; }
      break;
    case 'underRevision':
      if (st.nextAction) await handleDuplicates(rec, ctx);
      else { rec.status = 'nkt_revision'; rec.lastError = rec.nktComment || 'Модератор вернул заявку на доработку'; }
      break;
    case 'cancelled':
      rec.status = 'nkt_cancelled';
      break;
    default:
      rec.note = `Статус НКТ: ${st.code || '—'} ${st.value || ''}`.trim();
  }
  ctx.touch(rec);
  return rec;
}

async function handleDuplicates(rec, ctx) {
  let list = [];
  try { list = await nkt.duplicates(rec.nktRequestId); } catch (error) {
    rec.status = 'nkt_duplicates';
    rec.lastError = `Дубли НКТ: ${errText(error)}`;
    return;
  }
  rec.duplicates = list.slice(0, 10);
  // Лучший дубль (наибольшая similarity) выше 80 → USE_EXISTING с его NTIN.
  const best = list.filter((d) => d.ntin && codes.validNtin(d.ntin)).sort((a, b) => b.similarity - a.similarity)[0];
  const sure = best && best.similarity > DUPLICATE_LIMIT ? best : null;
  if (sure) {
    if (ctx.dry) {
      rec.status = 'nkt_duplicates';
      rec.note = `Пробный режим: выбрал бы существующий ${sure.ntin}`;
      ctx.log({ sku: rec.sku, action: 'Решение по дублю (пробно)', target: 'nkt', request: JSON.stringify({ decision: 'USE_EXISTING', ntin: sure.ntin }), response: 'не отправлено (NTIN_DRY_RUN)', ok: true });
      return;
    }
    try {
      await nkt.duplicateDecision(rec.nktRequestId, 'USE_EXISTING', sure.ntin);
      rec.status = 'nkt_moderation';
      rec.note = `НКТ нашёл дубль ${sure.ntin} (${sure.similarity}% > ${DUPLICATE_LIMIT}%) — выбран существующий`;
      ctx.log({ sku: rec.sku, action: 'Дубль: использовать существующий', target: 'nkt', request: JSON.stringify({ decision: 'USE_EXISTING', ntin: sure.ntin }), response: 'OK', ok: true });
    } catch (error) {
      rec.status = 'nkt_duplicates';
      rec.lastError = `Решение по дублю: ${errText(error)}`;
    }
    return;
  }
  rec.status = 'nkt_duplicates';
  rec.note = 'НКТ нашёл похожие карточки — выберите: это мой товар или создать новый';
}

// ---------- Kaspi ----------

// Артикул для Kaspi: наш SKU из прайса; если Kaspi его не знает — код товара Kaspi (запоминается после удачного ответа).
const masterSku = (r) => r.kaspiMasterSku || r.sku;

// Куда писать штрихкоды: через кабинет (воркер, «Штрихкоды» → Excel) — если воркер подключён;
// NTIN_KASPI_VIA=api — через API Kaspi (/shop/api/v2/nct).
function kaspiVia(env = process.env) {
  const v = String(env.NTIN_KASPI_VIA || '').trim().toLowerCase();
  if (v === 'api') return 'api';
  return products.workerConfig(env) ? 'worker' : 'api';
}

function waitingCabinet(rec) {
  return rec.status === 'kaspi_pending' && rec.kaspiVia === 'worker';
}

function kaspiDue(rec, now = Date.now()) {
  if (rec.waitProduct) return false; // карточка опубликована, но товара в кабинете ещё нет
  if (!TO_KASPI.has(rec.status) || !codes.kaspiBarcodeOk(rec.ntin)) return false;
  if (rec.kaspiRetryAt && now < rec.kaspiRetryAt) return false; // Kaspi ответил «Limit exceeded» — ждём
  if (waitingCabinet(rec)) return !rec.kaspiSentAt || now - rec.kaspiSentAt > WORKER_RESEND_MS;
  if (rec.status === 'kaspi_pending' && rec.kaspiSentAt && now - rec.kaspiSentAt < 25 * 60_000) return false; // не чаще раза за запуск cron
  return true;
}

async function sendKaspiWorker(list, ctx) {
  const row = (r) => ({ sku: r.sku, barcode: r.ntin });
  if (ctx.dry) {
    for (const r of list) {
      r.preview = { ...(r.preview || {}), kaspi: { method: 'POST', path: 'воркер /barcodes-upload (кабинет → Штрихкоды → Загрузить)', body: { items: [row(r)] } } };
      r.note = 'Пробный режим: в Kaspi не отправлено';
      ctx.touch(r);
    }
    ctx.log({ action: `Загрузить штрихкоды в кабинет Kaspi (пробно, ${list.length})`, target: 'kaspi', request: short(JSON.stringify(list.slice(0, 20).map(row)), 900), response: 'не отправлено (NTIN_DRY_RUN)', ok: true });
    return { sent: 0, dry: list.length };
  }
  let sent = 0;
  for (let i = 0; i < list.length; i += WORKER_UPLOAD_CHUNK) {
    const part = list.slice(i, i + WORKER_UPLOAD_CHUNK);
    const now = Date.now();
    let res;
    try {
      res = await products.uploadViaWorker(part.map(row));
    } catch (error) {
      for (const r of part) { r.lastError = `Кабинет Kaspi: ${errText(error)}`; ctx.touch(r); }
      ctx.log({ action: `Загрузить штрихкоды в кабинет Kaspi (${part.length})`, target: 'kaspi', request: short(JSON.stringify(part.slice(0, 20).map(row)), 900), response: errText(error), ok: false });
      return { sent, error: errText(error) };
    }
    const answer = [res.status ? `HTTP ${res.status}` : 'нет ответа', res.message, res.result].filter(Boolean).join(' · ');
    if (limited(res)) {
      // Kaspi ограничил частоту загрузок — это не ошибка товара: попытку не считаем, повтор через час (cron).
      for (const r of list.slice(i)) {
        r.status = r.status === 'kaspi_error' ? 'found' : r.status;
        r.kaspiRetryAt = now + KASPI_LIMIT_BACKOFF_MS;
        r.lastError = '';
        r.note = 'Kaspi временно ограничил загрузку файлов (лимит запросов) — раздел повторит сам через час';
        ctx.touch(r);
      }
      ctx.log({ action: `Загрузить штрихкоды в кабинет Kaspi (${list.length - i})`, target: 'kaspi', request: short(JSON.stringify(part.slice(0, 20).map(row)), 900), response: `лимит Kaspi: ${short(answer, 400)}`, ok: false });
      return { sent, limited: true, error: 'Kaspi временно ограничил загрузку файлов (лимит запросов). Раздел повторит сам через час — нажимать ещё раз не нужно.' };
    }
    for (const r of part) {
      r.kaspiRetryAt = 0;
      r.kaspiVia = 'worker';
      r.kaspiSentAt = now;
      r.kaspiTries = (r.kaspiTries || 0) + 1;
      r.kaspiStatus = res.accepted ? 'загружено в кабинет' : 'кабинет не принял файл';
      if (res.accepted) {
        r.status = 'kaspi_pending';
        r.lastError = '';
        r.note = 'Загружено в кабинет Kaspi — ждём, когда штрихкод появится у товара (проверка раз в час)';
        sent += 1;
      } else if (r.kaspiTries >= WORKER_MAX_TRIES) {
        r.status = 'kaspi_error';
        r.lastError = `Кабинет Kaspi не принял файл: ${short(answer || (res.responses || []).join('; '), 400)}`;
      } else {
        r.status = 'found';
        r.lastError = `Кабинет Kaspi не принял файл (попытка ${r.kaspiTries}): ${short(answer || (res.responses || []).join('; '), 400)}`;
      }
      ctx.touch(r);
    }
    ctx.log({ action: `Загрузить штрихкоды в кабинет Kaspi (${part.length})`, target: 'kaspi', request: short(JSON.stringify(part.slice(0, 20).map(row)), 900), response: short(answer || (res.responses || []).join('; '), 900), ok: Boolean(res.accepted) });
  }
  return { sent };
}

// Подтверждение загрузок через кабинет: в полном файле артикулов у товара появился штрихкод.
function confirmFromCabinet(list, records, ctx) {
  const bySku = new Map(list.map((p) => [p.sku, p]));
  let done = 0;
  let already = 0;
  for (const r of Object.values(records)) {
    if (!waitingCabinet(r)) {
      const q = bySku.get(r.sku);
      if (q && q.barcode && ALREADY_DONE_FROM.has(r.status) && !r.nktRequestId && !staleBarcode(r, q.barcode)) {
        r.status = 'done';
        r.doneAt = r.doneAt || Date.now();
        r.lastError = '';
        r.note = `В кабинете Kaspi у товара уже есть штрихкод ${q.barcode}`;
        ctx.touch(r);
        already += 1;
      }
      continue;
    }
    const p = bySku.get(r.sku);
    if (p && p.barcode && !staleBarcode(r, p.barcode)) {
      r.status = 'done';
      r.doneAt = Date.now();
      r.lastError = '';
      r.kaspiStatus = p.barcode === r.ntin ? 'штрихкод появился в кабинете' : `в кабинете другой штрихкод: ${p.barcode}`;
      r.note = p.barcode === r.ntin ? '' : `У товара в Kaspi штрихкод ${p.barcode}, а не ${r.ntin}`;
      ctx.touch(r);
      done += 1;
    } else if (r.kaspiTries >= WORKER_MAX_TRIES && r.kaspiSentAt && Date.now() - r.kaspiSentAt > WORKER_RESEND_MS) {
      r.status = 'kaspi_error';
      r.lastError = `Загружено в кабинет ${r.kaspiTries} раза, но штрихкод у товара не появился`;
      ctx.touch(r);
    }
  }
  if (done) ctx.log({ action: `Kaspi подтвердил штрихкоды (${done})`, target: 'kaspi', ok: true });
  if (already) ctx.log({ action: `Уже со штрихкодом в кабинете — «Готово» (${already})`, target: 'kaspi', ok: true });
  return done + already;
}

async function sendKaspi(recs, ctx) {
  const list = recs.filter((r) => codes.kaspiBarcodeOk(r.ntin));
  if (!list.length) return { sent: 0 };
  if (kaspiVia() === 'worker') return sendKaspiWorker(list, ctx);
  if (ctx.dry) {
    for (const part of kaspi.chunks(list)) {
      const body = kaspi.body(part.map((r) => ({ masterSku: masterSku(r), barcode: r.ntin })));
      for (const r of part) {
        r.preview = { ...(r.preview || {}), kaspi: { method: 'POST', path: '/shop/api/v2/nct', body: { items: [{ masterSku: masterSku(r), barcode: r.ntin }] } } };
        r.note = 'Пробный режим: в Kaspi не отправлено';
        ctx.touch(r);
      }
      ctx.log({ action: `Записать штрихкоды в Kaspi (пробно, ${part.length})`, target: 'kaspi', request: short(JSON.stringify(body), 900), response: 'не отправлено (NTIN_DRY_RUN)', ok: true });
    }
    return { sent: 0, dry: list.length };
  }
  let sent = 0;
  const retrySku = [];
  for (const part of kaspi.chunks(list)) {
    const body = kaspi.body(part.map((r) => ({ masterSku: masterSku(r), barcode: r.ntin })));
    let res;
    try {
      res = await kaspi.sendBatch(part.map((r) => ({ masterSku: masterSku(r), barcode: r.ntin })));
    } catch (error) {
      for (const r of part) {
        r.lastError = errText(error);
        if (error.code === 'access') r.status = 'kaspi_error';
        ctx.touch(r);
      }
      ctx.log({ action: `Записать штрихкоды в Kaspi (${part.length})`, target: 'kaspi', request: short(JSON.stringify(body), 900), response: errText(error), ok: false });
      if (error.code === 'access' || error.code === 'not_configured') return { sent, error: errText(error) };
      continue;
    }
    const bySku = new Map(res.items.map((x) => [x.masterSku, x]));
    for (const r of part) {
      const got = bySku.get(masterSku(r));
      const status = got ? got.status : '';
      const verdict = kaspi.interpret(status);
      r.kaspiStatus = status || 'нет ответа';
      r.kaspiSentAt = Date.now();
      r.kaspiTries = (r.kaspiTries || 0) + 1;
      if (verdict.state === 'done') { r.status = 'done'; r.doneAt = Date.now(); r.lastError = ''; sent += 1; }
      else if (verdict.state === 'retry') {
        r.kaspiFirstNotFoundAt = r.kaspiFirstNotFoundAt || Date.now();
        if (Date.now() - r.kaspiFirstNotFoundAt > KASPI_RETRY_MS) { r.status = 'kaspi_error'; r.lastError = 'Kaspi 3 суток не видит код в НКТ (NOT_FOUND)'; }
        else { r.status = 'kaspi_pending'; r.lastError = verdict.text; }
      } else if (verdict.state === 'sku') {
        r.status = 'sku_error';
        r.lastError = verdict.text;
        if (status === kaspi.STATUS.MASTER_SKU_NOT_FOUND && !r.kaspiMasterSku && r.kaspiCode && r.kaspiCode !== r.sku && !r.kaspiCodeTried) retrySku.push(r);
      }
      else { r.status = 'kaspi_error'; r.lastError = verdict.text; }
      ctx.touch(r);
    }
    ctx.log({ action: `Записать штрихкоды в Kaspi (${part.length})`, target: 'kaspi', request: short(JSON.stringify(body), 900), response: short(res.items.map((x) => `${x.masterSku}:${x.status}`).join(', '), 900), ok: true });
  }
  // MASTER_SKU_NOT_FOUND по нашему артикулу → одна попытка с кодом товара Kaspi.
  if (retrySku.length) {
    for (const r of retrySku) { r.kaspiCodeTried = true; r.kaspiMasterSku = r.kaspiCode; r.status = 'found'; }
    const again = await sendKaspi(retrySku, ctx);
    for (const r of retrySku) if (r.status !== 'done') { delete r.kaspiMasterSku; if (r.status === 'sku_error') r.lastError = `Проверь артикул: Kaspi не знает ни ${r.sku}, ни код ${r.kaspiCode}`; }
    sent += again.sent || 0;
  }
  return { sent };
}

// ---------- запуск ----------

// Без ожидания: блокировка занята — null (cron просто пропускает шаг).
async function tryLock(name, fn, ttlMs = 290_000) {
  if (await store.hasLock(name)) return null;
  await store.setLock(name, ttlMs);
  try { return await fn(); } finally { await store.releaseLock(name).catch(() => {}); }
}

async function withLock(name, fn, ttlMs = 290_000, busy = 'Уже выполняется другой запуск — подождите пару минут') {
  if (await store.hasLock(name)) throw bad(busy, 409);
  await store.setLock(name, ttlMs);
  try { return await fn(); } finally { await store.releaseLock(name).catch(() => {}); }
}

// Очередь «без штрихкода»: ещё не искали (или ошибка поиска), без штрихкода в кабинете.
function pendingSearch(list, records) {
  return list.filter((p) => {
    if (p.barcode) return false;
    const r = records[p.sku];
    if (!r) return true;
    if (r.nktRequestId) return false;
    // остались с пробного режима: заявка НКТ «не отправлена» — в боевом режиме проходим ещё раз
    if (r.status === 'not_in_nkt' && /^Пробный режим/.test(r.note || '') && !dryRun()) return true;
    return r.status === 'no_barcode' || (r.status === 'error' && (r.searchTries || 0) < 3);
  });
}

// Пачка: поиск → создание заявок для «Нет в НКТ» → Kaspi для найденных.
async function processBatch(skus, ctx, { records, list, settings, budgetMs = RUN_BUDGET_MS, create = true, concurrency = CONCURRENCY } = {}) {
  const bySku = new Map(list.map((p) => [p.sku, p]));
  const generated = await products.generatedIsbns();
  const done = [];
  let schemaPromise = null;
  const schema = () => (schemaPromise = schemaPromise || loadSchema(ctx));
  let next = 0;
  const reserve = kaspiVia() === 'worker' ? KASPI_RESERVE_MS : 0;
  const worker = async () => {
    while (next < skus.length) {
      if (ctx.left(budgetMs) < 50_000 + reserve) return;
      const sku = skus[next++];
      const p = bySku.get(sku) || { sku };
      const rec = records[sku] ? { ...records[sku] } : newRecord(p);
      if (!records[sku]) Object.assign(rec, { name: p.name || rec.name, photo: p.photo || rec.photo, kaspiUrl: p.kaspiUrl || rec.kaspiUrl, kaspiCode: p.kaspiCode || rec.kaspiCode });
      records[sku] = rec;
      try {
        await searchOne(rec, ctx, { settings, generated, budgetMs: Math.min(60_000, ctx.left(budgetMs) - 20_000) });
        if (create && rec.status === 'not_in_nkt' && ctx.left(budgetMs) > 40_000) await createOne(rec, ctx, { schema: await schema(), generated });
      } catch (error) {
        rec.status = 'error';
        rec.lastError = errText(error);
        ctx.touch(rec);
      }
      done.push(sku);
      await maybeFlush(ctx);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, skus.length)) }, worker));
  // Через кабинет (воркер) найденные уходят одним файлом в cron (раз в 30 мин), а не после каждой пачки:
  // загрузка файла занимает до минуты. Через API — сразу.
  // Найденные (в т.ч. автопривязка выше порога) — сразу в Kaspi; через кабинет — одним файлом на пачку.
  // Кнопка «Отправить в Kaspi» сейчас грузит файл — эти уйдут с cron.
  const toKaspi = done.map((s) => records[s]).filter((r) => r && kaspiDue(r));
  if (toKaspi.length) {
    if (kaspiVia() !== 'worker') await sendKaspi(toKaspi, ctx);
    else if (ctx.left(budgetMs) > 40_000) await tryLock('kaspi', () => sendKaspi(toKaspi, ctx), 200_000);
  }
  return done;
}

// op=run: «Запустить автоматически» (весь магазин) или по выбранным артикулам.
async function run({ skus, limit, all = false } = {}) {
  const ctx = createContext({ source: 'user' });
  return withLock('work', async () => {
    const [{ list }, records, settings] = await Promise.all([loadProducts(), store.records(), store.settings()]);
    let queue;
    if (Array.isArray(skus) && skus.length) queue = [...new Set(skus.map((s) => String(s).trim()).filter(Boolean))].slice(0, 200);
    else queue = pendingSearch(list, records).map((p) => p.sku);
    const max = Math.max(1, Math.min(60, Number(limit) || DEFAULT_LIMIT));
    const batch = queue.slice(0, max);
    if (all && !settings.autoAll) await store.saveSettings({ autoAll: true });
    const done = await processBatch(batch, ctx, { records, list, settings });
    await flush(ctx);
    const remaining = Array.isArray(skus) && skus.length ? queue.length - done.length : pendingSearch(list, records).length;
    return { ok: true, dryRun: ctx.dry, processed: done.length, remaining, ms: Date.now() - ctx.started, results: done.map((s) => compact(records[s])) };
  });
}

// ---------- «Копирование карточек WB → Kaspi» ----------

// Поиск НКТ для карточки, которой ещё нет в Kaspi: записи раздела не меняются, только журнал.
async function searchCard(rec, { budgetMs = 45_000 } = {}) {
  const ctx = createContext({ source: 'cards' });
  await searchOne(rec, ctx, { settings: await store.settings(), budgetMs });
  ctx.changed = {};
  await flush(ctx).catch((e) => console.warn('[NTIN] log', e && e.message));
  return rec;
}

let link = null;
function cardsLink() {
  link = link || createCardsLink({ store: require('../cards/blob-store'), search: searchCard });
  return link;
}

// Карточка опубликована, NTIN найден → запись раздела. Уже найденное или заявку НКТ не трогаем,
// кроме NTIN, который пользователь выбрал в карточке вручную.
function adoptCard(card, records, ctx) {
  const old = records[card.sku];
  const manual = card.nkt.source === 'manual';
  if (old) {
    if (old.nktRequestId && IN_NKT_WORK.has(old.status)) return false;
    if (old.ntin === card.nkt.ntin) return false;
    if ((old.ntin || old.status === 'done') && !manual) return false;
  }
  const rec = { ...toRecord(card), ...newRecord({ sku: card.sku, name: card.title, photo: (card.images || [])[0] }), ...(old || {}) };
  const prev = (old && old.ntin) || '';
  setFound(rec, { ntin: card.nkt.ntin, url: card.nkt.url, nameRu: card.nkt.name }, card.nkt.source || 'name', ctx, 'Из «Копирования карточек WB → Kaspi»');
  Object.assign(rec, { matchScore: card.nkt.score, autoCandidates: card.nkt.candidates || [], prevNtin: prev, kaspiTries: 0, kaspiRetryAt: 0, waitProduct: true, waitSince: Date.now() });
  records[card.sku] = rec;
  ctx.log({ sku: card.sku, action: 'Карточка WB опубликована: NTIN взят в работу', target: 'kaspi', response: card.nkt.ntin, ok: true });
  return true;
}

// Товар появился в кабинете (или полного списка кабинета нет — тогда верим публикации) → можно писать штрихкод.
function releaseWaiting(list, records, ctx, { complete }) {
  const known = new Set(list.map((p) => p.sku));
  let n = 0;
  for (const r of Object.values(records)) {
    if (!r.waitProduct || (complete && !known.has(r.sku))) continue;
    r.waitProduct = false;
    ctx.touch(r);
    n += 1;
  }
  return n;
}

async function adoptCards(list, records, ctx, { complete, cards = cardsLink() }) {
  const has = new Map(list.map((p) => [p.sku, p.barcode]));
  const busy = (sku) => Boolean(has.get(sku) || (records[sku] && (records[sku].ntin || records[sku].nktRequestId || records[sku].status === 'done')));
  const searched = await cards.searchMissing({ hasTime: () => ctx.left() > 150_000, skip: busy });
  const ready = await cards.ready();
  const adopted = ready.filter((c) => adoptCard(c, records, ctx)).length;
  const released = releaseWaiting(list, records, ctx, { complete });
  // шаг Kaspi перечитывает записи из хранилища; карточка отмечается только после сохранения записи
  await flush(ctx);
  await cards.markAdopted(ready);
  return { searched, adopted, released };
}

// Только что опубликованные товары: сначала API Kaspi — он сразу отвечает по каждому артикулу (OK / MASTER_SKU_NOT_FOUND).
// OK → «Готово». Любой другой ответ ничего не портит: товар ждёт обычную запись через кабинет.
async function sendNewViaApi(recs, ctx) {
  const list = recs.filter((r) => r.waitProduct && codes.kaspiBarcodeOk(r.ntin)).slice(0, kaspi.BATCH);
  if (!list.length || ctx.dry || !kaspi.configured()) return 0;
  const items = list.map((r) => ({ masterSku: r.sku, barcode: r.ntin }));
  let done = 0;
  try {
    const res = await kaspi.sendBatch(items);
    const bySku = new Map(res.items.map((x) => [x.masterSku, x.status]));
    for (const r of list) {
      const status = bySku.get(r.sku) || '';
      r.kaspiStatus = status || 'нет ответа';
      if (kaspi.interpret(status).state === 'done') {
        Object.assign(r, { status: 'done', doneAt: Date.now(), waitProduct: false, lastError: '', note: 'Записан сразу после публикации карточки' });
        done += 1;
      }
      ctx.touch(r);
    }
    const text = res.items.map((x) => `${x.masterSku}:${x.status}`).join(', ');
    console.log('[NTIN] новые карточки, API Kaspi:', text);
    ctx.log({ action: `Новые карточки: штрихкод через API Kaspi (${list.length})`, target: 'kaspi', request: short(JSON.stringify(items), 900), response: short(text, 900), ok: done > 0 });
  } catch (error) {
    console.warn('[NTIN] новые карточки, API Kaspi:', errText(error));
    ctx.log({ action: `Новые карточки: штрихкод через API Kaspi (${list.length})`, target: 'kaspi', response: errText(error), ok: false });
  }
  return done;
}

// Быстрый cron (раз в 3 минуты): карточка опубликована → штрихкод в Kaspi за минуты, а не за час.
// Нечего ждать — одно чтение хранилища и выход.
async function cardsCron({ checkCards = async () => {}, cards = cardsLink() } = {}) {
  await checkCards(); // статусы «На проверке Kaspi»
  const fast = (r) => r.waitProduct && Date.now() - (r.waitSince || 0) < FAST_WAIT_MS;
  const [ready, known] = await Promise.all([cards.ready(), store.records()]);
  if (!ready.length && !Object.values(known).some(fast)) return { ok: true, idle: true };
  const ctx = createContext({ source: 'cards' });
  const res = await tryLock('work', async () => {
    const records = await store.records({ fresh: true });
    const adopted = ready.filter((c) => adoptCard(c, records, ctx)).length;
    await flush(ctx);
    await cards.markAdopted(ready);
    const waiting = () => Object.values(records).filter(fast);
    const viaApi = await sendNewViaApi(waiting(), ctx);
    let released = 0;
    let sent = 0;
    if (waiting().length && products.workerConfig()) {
      const cab = await store.cabinet().catch(() => null);
      if (!cab || Date.now() - (cab.at || 0) > FAST_CABINET_MS) {
        const r = await refreshCabinet({ timeoutMs: 120_000 }).catch((e) => ({ ok: false, error: errText(e) }));
        if (!r.ok) console.warn('[NTIN] кабинет:', r.error);
      }
      const { list, cabinet } = await loadProducts();
      const names = waiting().map((r) => r.sku);
      if (cabinet && cabinet.complete) released = releaseWaiting(list, records, ctx, { complete: true });
      const due = names.map((s) => records[s]).filter((r) => kaspiDue(r));
      if (due.length && ctx.left() > 40_000) {
        const k = await tryLock('kaspi', () => sendKaspi(due, ctx), 200_000);
        sent = k ? k.sent || 0 : 0;
      }
    }
    await flush(ctx);
    return { adopted, viaApi, released, sent, waiting: waiting().length };
  });
  const out = { ok: true, dryRun: ctx.dry, ...(res || { busy: true }), ms: Date.now() - ctx.started };
  console.log('[NTIN] новые карточки', JSON.stringify(out));
  return out;
}

// Vercel Cron каждые 30 минут.
async function cron() {
  const ctx = createContext({ source: 'cron' });
  return withLock('work', async () => {
    const summary = { dryRun: ctx.dry, polled: 0, kaspi: 0, searched: 0, cabinet: '' };
    const cab = await store.cabinet().catch(() => null);
    const before = await store.records({ fresh: true });
    const maxAge = Object.values(before).some((r) => waitingCabinet(r) || (r.waitProduct && Date.now() - (r.waitSince || 0) < WAIT_PRODUCT_MS)) ? CABINET_PENDING_AGE_MS : CABINET_MAX_AGE_MS;
    if (products.workerConfig() && (!cab || Date.now() - (cab.at || 0) > maxAge)) {
      const r = await refreshCabinet({ timeoutMs: 120_000 }).catch((e) => ({ ok: false, error: errText(e) }));
      summary.cabinet = r.ok ? `обновлён: ${r.total}` : r.error;
    }
    const [{ list, cabinet }, records, settings] = await Promise.all([loadProducts(), store.records({ fresh: true }), store.settings()]);
    // 00) опубликованные карточки «WB → Kaspi» с найденным NTIN
    summary.cards = await adoptCards(list, records, ctx, { complete: Boolean(cabinet && cabinet.complete) }).catch((e) => { console.warn('[NTIN] cards', e && e.message); return { error: errText(e) }; });
    // 0) загрузки через кабинет: штрихкод появился у товара → «Готово»
    if (cabinet && cabinet.complete) summary.confirmed = confirmFromCabinet(list, records, ctx);
    // 1) заявки НКТ в работе (самые давно проверенные — первыми)
    const work = Object.values(records).filter((r) => r.nktRequestId && IN_NKT_WORK.has(r.status)).sort((a, b) => (a.nktCheckedAt || 0) - (b.nktCheckedAt || 0));
    for (const r of work) {
      if (ctx.left() < 90_000) break;
      if (r.status === 'nkt_revision' && r.nktCheckedAt && Date.now() - r.nktCheckedAt < 6 * 3600_000) continue; // ждёт исправлений
      await pollOne(r, ctx);
      summary.polled += 1;
      await maybeFlush(ctx);
    }
    // 2) Kaspi: найденные и ждущие (NOT_FOUND до 3 суток)
    if (Object.values(records).some((r) => kaspiDue(r)) && ctx.left() > 40_000) {
      const k = await tryLock('kaspi', async () => {
        // свежие записи: кнопка «Отправить все» могла только что их отправить
        const fresh = await store.records({ fresh: true });
        const due = Object.values(fresh).filter((r) => kaspiDue(r)).map((r) => ({ ...r }));
        for (const r of due) records[r.sku] = r;
        return due.length ? sendKaspi(due, ctx) : { sent: 0 };
      }, 200_000);
      summary.kaspi = k ? k.sent || k.dry || 0 : 'занято кнопкой';
    }
    // 3) «Запустить автоматически» — следующая пачка поиска
    if (settings.autoAll && ctx.left() > 90_000) {
      const queue = pendingSearch(list, records).map((p) => p.sku).slice(0, DEFAULT_LIMIT);
      const done = await processBatch(queue, ctx, { records, list, settings });
      summary.searched = done.length;
      if (!pendingSearch(list, records).length) await store.saveSettings({ autoAll: false });
    }
    // 4) ИИ разбирает «Нужен выбор», которые ещё не смотрел
    if (ctx.left() > 70_000) {
      const a = await tryLock('ai', () => aiResolve(ctx, { records, settings, budgetMs: RUN_BUDGET_MS }));
      summary.ai = a ? a.checked : 'занято кнопкой';
      summary.aiFound = a ? a.found : 0;
    }
    await flush(ctx);
    return { ok: true, ...summary, ms: Date.now() - ctx.started };
  });
}

// Кандидаты для «Отправить все в Kaspi»: найденный NTIN, у товара в кабинете штрихкода ещё нет,
// и он не ждёт подтверждения после недавней загрузки.
function kaspiAllQueue(list, records) {
  const has = new Map(list.map((p) => [p.sku, p.barcode]));
  return Object.values(records).filter((r) => !r.waitProduct && (r.status === 'found' || r.status === 'kaspi_error' || (r.status === 'kaspi_pending' && !waitingCabinet(r)))
    && codes.kaspiBarcodeOk(r.ntin) && (!has.get(r.sku) || staleBarcode(r, has.get(r.sku))));
}

// «Отправить все найденные в Kaspi» — одним заходом (через кабинет: одним Excel-файлом).
async function sendAllKaspi({ skus } = {}) {
  const ctx = createContext({ source: 'user' });
  return withLock('kaspi', async () => {
    const [{ list }, records] = await Promise.all([loadProducts(), store.records({ fresh: true })]);
    let queue = kaspiAllQueue(list, records);
    if (Array.isArray(skus) && skus.length) { const want = new Set(skus.map(String)); queue = queue.filter((r) => want.has(r.sku)); }
    const todo = queue.map((r) => ({ ...r, status: r.status === 'kaspi_error' ? 'found' : r.status, kaspiTries: 0 }));
    if (!todo.length) return { ok: true, dryRun: ctx.dry, total: 0, sent: 0, message: 'Нет найденных товаров для отправки в Kaspi' };
    const res = await sendKaspi(todo, ctx);
    await flush(ctx);
    return { ok: !res.error, dryRun: ctx.dry, total: todo.length, sent: res.sent || 0, dry: res.dry || 0, limited: Boolean(res.limited), error: res.error || '' };
  }, 290_000, 'Штрихкоды уже загружаются в Kaspi — подождите пару минут');
}

// «Нужен выбор» → кандидат с наибольшей схожестью (целые %); при равной — совпал автор, затем порядок списка:
// match.decide уже поставил лучших первыми (издательство → язык → GTIN → свежая).
function bestCandidate(candidates) {
  const list = (Array.isArray(candidates) ? candidates : []).filter((c) => c && codes.validNtin(c.ntin));
  if (!list.length) return null;
  const score = (c) => (c.score == null ? -1 : Math.round((Number(c.score) || 0) * 100));
  return list.map((c, i) => ({ c, i })).sort((a, b) => score(b.c) - score(a.c) || (b.c.authorOk === true) - (a.c.authorOk === true) || a.i - b.i)[0].c;
}

function applyBest(rec, ctx) {
  if (!rec || rec.status !== 'need_choice') return false;
  const best = bestCandidate(rec.candidates);
  if (!best) return false;
  const all = rec.candidates.slice();
  const pctText = best.score == null ? '' : ` ${Math.round(best.score * 100)}%`;
  setFound(rec, { ntin: best.ntin, url: best.url, nameRu: best.name }, 'best', ctx, `Самый похожий из ${all.length} кандидатов${pctText} — выбран кнопкой`);
  rec.matchScore = best.score == null ? null : Math.round(Number(best.score) * 1000) / 1000;
  rec.autoCandidates = all;
  rec.autoFixed = false;
  rec.prevNtin = '';
  rec.kaspiTries = 0;
  rec.kaspiRetryAt = 0;
  return true;
}

// «⭐ Привязать самого похожего»: все «Нужен выбор» (или выбранные) → лучший кандидат → штрихкод в Kaspi.
async function chooseBest({ skus } = {}) {
  const ctx = createContext({ source: 'user' });
  return withLock('work', async () => {
    const records = await store.records({ fresh: true });
    let queue = Object.values(records).filter((r) => r.status === 'need_choice');
    if (Array.isArray(skus) && skus.length) { const want = new Set(skus.map(String)); queue = queue.filter((r) => want.has(r.sku)); }
    const chosen = [];
    let skipped = 0;
    for (const rec of queue) {
      if (applyBest(rec, ctx)) chosen.push(rec);
      else skipped += 1;
    }
    if (chosen.length) ctx.log({ sku: '', action: 'Самый похожий кандидат', target: 'nkt', request: `${chosen.length} товаров`, response: 'OK', ok: true });
    let kaspiRes = null;
    const due = chosen.filter((r) => kaspiDue(r));
    if (due.length) {
      if (kaspiVia() !== 'worker') kaspiRes = await sendKaspi(due, ctx);
      else kaspiRes = await tryLock('kaspi', () => sendKaspi(due, ctx), 200_000);
    }
    await flush(ctx);
    return {
      ok: true, dryRun: ctx.dry, total: queue.length, chosen: chosen.length, skipped,
      kaspi: kaspiRes ? { sent: kaspiRes.sent || 0, dry: kaspiRes.dry || 0, error: kaspiRes.error || '', limited: Boolean(kaspiRes.limited) } : (due.length ? { later: true } : null),
    };
  });
}

// «🤖 ИИ: разобрать «Нужен выбор»» по кнопке.
async function aiChoice() {
  const ctx = createContext({ source: 'user' });
  return withLock('ai', async () => {
    const [records, settings] = await Promise.all([store.records({ fresh: true }), store.settings()]);
    if (!aiMatch.configured()) throw bad('Нет GEMINI_API_KEY в Vercel — ИИ недоступен', 400);
    if (settings.ai === false) throw bad('ИИ выключен — включите галочку «ИИ-выбор»', 400);
    const r = await aiResolve(ctx, { records, settings });
    await flush(ctx);
    return { ok: true, dryRun: ctx.dry, ...r };
  }, 290_000, 'ИИ уже разбирает «Нужен выбор» — подождите пару минут');
}

async function refreshCabinet(options = {}) {
  const r = await products.fromCabinet(options);
  if (!r.ok) return { ok: false, error: r.error, sample: r.sample };
  await store.saveCabinet({ at: Date.now(), field: r.field, items: r.items, complete: Boolean(r.complete) });
  return { ok: true, total: r.items.length, withBarcode: r.items.filter((x) => x.barcode).length, withoutBarcode: r.items.filter((x) => !x.barcode).length, field: r.field, complete: Boolean(r.complete), fileError: r.fileError || '' };
}

// ---------- действия по строке ----------

async function withRecord(sku, fn) {
  const key = String(sku || '').trim();
  if (!key) throw bad('Нужен артикул');
  const ctx = createContext({ source: 'user' });
  const records = await store.records({ fresh: true }).catch(() => store.records());
  let rec = records[key] ? { ...records[key] } : null;
  if (!rec) {
    const { list } = await loadProducts();
    const p = list.find((x) => x.sku === key);
    if (!p) throw bad(`Артикул ${key} не найден в «Прайс KASPI» и кабинете`, 404);
    rec = newRecord(p);
  }
  const out = await fn(rec, ctx);
  ctx.touch(rec);
  await flush(ctx);
  return { ok: true, dryRun: ctx.dry, record: compact(rec), ...(out || {}) };
}

async function action(op, b = {}) {
  const sku = b.sku;
  switch (op) {
    case 'search':
      return withRecord(sku, async (rec, ctx) => {
        const settings = await store.settings();
        if (rec.nktRequestId && IN_NKT_WORK.has(rec.status)) throw bad(`Заявка НКТ ${rec.nktRequestId} в работе — сначала дождитесь ответа НКТ`, 409);
        for (const k of ['ntin', 'ntinUrl', 'ntinName', 'matchSource', 'candidates', 'note', 'lastError', 'searchTries']) delete rec[k];
        if (b.reload) delete rec.enrichedAt;
        rec.status = 'no_barcode';
        await searchOne(rec, ctx, { settings, generated: await products.generatedIsbns(), budgetMs: 70_000 });
        // Привязался сам — сразу в Kaspi. Если файл уже грузит другая кнопка, уйдёт с ближайшим cron.
        if (rec.status === 'found' && kaspiDue(rec)) {
          if (kaspiVia() !== 'worker') await sendKaspi([rec], ctx);
          else await tryLock('kaspi', () => sendKaspi([rec], ctx), 200_000);
        }
      });
    case 'choose':
    case 'manual':
      return withRecord(sku, async (rec, ctx) => {
        const ntin = String(b.ntin || '').trim();
        if (!codes.validNtin(ntin)) throw bad('NTIN — 13 цифр с правильной контрольной цифрой');
        const cand = [...(rec.candidates || []), ...(rec.autoCandidates || [])].find((c) => c.ntin === ntin);
        // «Исправить» автопривязку: старый NTIN мог уже уйти в Kaspi — новый грузим поверх.
        const wasAuto = rec.matchSource === 'name' || rec.matchSource === 'ai' || rec.matchSource === 'best' || rec.autoFixed;
        const prev = rec.ntin && rec.ntin !== ntin ? rec.ntin : rec.prevNtin || '';
        const keep = { autoCandidates: rec.autoCandidates, matchScore: rec.matchScore, autoName: rec.ntinName };
        setFound(rec, { ntin, url: cand ? cand.url : '', nameRu: cand ? cand.name : '' }, 'manual', ctx, op === 'manual' ? 'NTIN введён вручную' : 'Кандидат выбран вручную');
        if (wasAuto) {
          Object.assign(rec, { autoCandidates: keep.autoCandidates, matchScore: cand && cand.score != null ? cand.score : null, autoFixed: true, prevNtin: prev });
          rec.note = `Исправлено вручную${prev ? ` (было ${prev}${keep.autoName ? ` — ${short(keep.autoName, 60)}` : ''})` : ''}`;
          ctx.log({ sku: rec.sku, action: 'Исправлена автопривязка', target: 'nkt', request: JSON.stringify({ from: prev, to: ntin }), response: 'OK', ok: true });
        }
        rec.kaspiTries = 0;
        rec.kaspiRetryAt = 0;
        await sendKaspi([rec], ctx);
      });
    case 'create':
      return withRecord(sku, async (rec, ctx) => {
        if (rec.nktRequestId && IN_NKT_WORK.has(rec.status)) throw bad(`Заявка НКТ ${rec.nktRequestId} уже в работе`, 409);
        if (b.overrides) rec.overrides = { ...(rec.overrides || {}), ...cleanOverrides(b.overrides) };
        rec.candidates = [];
        await createOne(rec, ctx, { schema: await loadSchema(ctx), generated: await products.generatedIsbns() });
      });
    case 'fix':
      return withRecord(sku, async (rec, ctx) => {
        rec.overrides = { ...(rec.overrides || {}), ...cleanOverrides(b.overrides || {}) };
        const schema = await loadSchema(ctx);
        if (rec.nktRequestId && ['nkt_revision', 'nkt_draft', 'nkt_rejected', 'nkt_cancelled'].includes(rec.status)) {
          const built = builder.buildRequest(productForBuilder(rec), { similar: rec.similar, overrides: rec.overrides, schema, nameKk: rec.overrides.name_kk || '' });
          const body = builder.withImages(built.body, rec.nktImage ? [rec.nktImage] : []);
          rec.nktBody = body;
          rec.nktFields = built.fields;
          if (ctx.dry) {
            rec.preview = { ...(rec.preview || {}), nkt: { method: 'PUT', path: `/gwp/portal/api/v1/products/requests/${rec.nktRequestId}`, body } };
            ctx.log({ sku: rec.sku, action: 'Исправить заявку НКТ (пробно)', target: 'nkt', request: short(JSON.stringify(body), 900), response: 'не отправлено (NTIN_DRY_RUN)', ok: true });
            return;
          }
          await nkt.updateRequest(rec.nktRequestId, body);
          ctx.log({ sku: rec.sku, action: 'Заявка НКТ исправлена', target: 'nkt', request: short(JSON.stringify(body), 900), response: 'OK', ok: true });
          await sendToModeration(rec, ctx);
          return;
        }
        await createOne(rec, ctx, { schema, generated: await products.generatedIsbns() });
      });
    case 'kaspi':
      return withRecord(sku, async (rec, ctx) => {
        if (!codes.kaspiBarcodeOk(rec.ntin)) throw bad('У товара ещё нет NTIN');
        rec.status = 'found';
        rec.waitProduct = false;
        await sendKaspi([rec], ctx);
      });
    case 'nkt-status':
      return withRecord(sku, async (rec, ctx) => {
        if (!rec.nktRequestId) throw bad('У товара нет заявки НКТ');
        await pollOne(rec, ctx);
      });
    case 'duplicate':
      return withRecord(sku, async (rec, ctx) => {
        if (!rec.nktRequestId) throw bad('У товара нет заявки НКТ');
        const decision = b.decision === 'USE_EXISTING' ? 'USE_EXISTING' : 'CONTINUE';
        if (decision === 'USE_EXISTING' && !codes.validNtin(b.ntin)) throw bad('Нужен NTIN выбранной карточки');
        const req = decision === 'USE_EXISTING' ? { decision, ntin: String(b.ntin) } : { decision };
        if (ctx.dry) {
          rec.preview = { ...(rec.preview || {}), nkt: { method: 'POST', path: `/gwp/portal/api/v1/products/requests/${rec.nktRequestId}/duplicate-decision`, body: req } };
          ctx.log({ sku: rec.sku, action: 'Решение по дублю (пробно)', target: 'nkt', request: JSON.stringify(req), response: 'не отправлено (NTIN_DRY_RUN)', ok: true });
          return;
        }
        await nkt.duplicateDecision(rec.nktRequestId, decision, b.ntin);
        rec.status = 'nkt_moderation';
        rec.duplicates = [];
        ctx.log({ sku: rec.sku, action: decision === 'USE_EXISTING' ? 'Дубль: это мой товар' : 'Дубль: создать новый', target: 'nkt', request: JSON.stringify(req), response: 'OK', ok: true });
        await pollOne(rec, ctx);
      });
    case 'reset':
      return withRecord(sku, async (rec) => {
        if (rec.nktRequestId && IN_NKT_WORK.has(rec.status)) throw bad('Заявка НКТ в работе — сначала дождитесь ответа НКТ', 409);
        for (const k of Object.keys(rec)) if (!['sku', 'name', 'photo', 'kaspiUrl', 'kaspiCode', 'category', 'createdAt'].includes(k)) delete rec[k];
        rec.status = 'no_barcode';
      });
    default:
      throw bad('Неизвестная операция', 404);
  }
}

const OVERRIDE_KEYS = ['oktru', 'tnved', 'country', 'measure_unit', 'name_ru', 'name_kk', 'short_name_ru', 'short_name_kk', 'brand', 'manufacturer', 'gtin'];
function cleanOverrides(o) {
  const out = {};
  for (const k of OVERRIDE_KEYS) {
    if (o[k] == null) continue;
    const v = String(o[k]).replace(/\s+/g, ' ').trim().slice(0, 500);
    if (!v) continue;
    if (k === 'gtin') { const code = codes.realIsbn(v); if (!code) throw bad('GTIN — настоящий ISBN-13 (978/979…) с правильной контрольной цифрой'); out[k] = code; continue; }
    if (k === 'country') { const c = builder.countryCode(v); if (!c) throw bad('Страна — код ISO из 2 букв, например RU, KZ, CN'); out[k] = c; continue; }
    if (k === 'oktru' && !/^\d{4}(-\d{4}){2}-\d{6,12}$/.test(v)) throw bad('ОКТРУ в виде 1028-0001-0001-100008367');
    if (k === 'tnved' && !/^\d{10}$/.test(v.replace(/\D/g, ''))) throw bad('ТН ВЭД — 10 цифр');
    out[k] = k === 'tnved' ? v.replace(/\D/g, '') : v;
  }
  return out;
}

// ---------- состояние для сайта ----------

const COMPACT_KEYS = ['sku', 'status', 'ntin', 'ntinUrl', 'ntinName', 'matchSource', 'candidates', 'isbn', 'isbnRaw', 'isbnSource', 'author', 'publisher', 'country', 'language', 'isBook', 'title',
  'nktRequestId', 'nktStatus', 'nktStatusText', 'nktComment', 'nktProductUrl', 'revision', 'duplicates', 'photoModeration', 'missing', 'overrides', 'nktFields', 'preview',
  'kaspiStatus', 'kaspiTries', 'lastError', 'note', 'enrichVia', 'enrichError', 'similar', 'updatedAt', 'doneAt', 'aiPick', 'aiCheckedAt', 'kaspiRetryAt', 'matchScore', 'autoCandidates', 'autoFixed', 'prevNtin'];

function compact(rec) {
  if (!rec) return null;
  const out = {};
  for (const k of COMPACT_KEYS) if (rec[k] != null && rec[k] !== '' && !(Array.isArray(rec[k]) && !rec[k].length)) out[k] = rec[k];
  return out;
}

function tab(status) {
  if (status === 'done') return 'done';
  if (['need_choice', 'nkt_duplicates'].includes(status)) return 'choice';
  if (['nkt_draft', 'nkt_moderation'].includes(status)) return 'moderation';
  if (['need_data', 'need_category', 'nkt_revision'].includes(status)) return 'data';
  if (['nkt_rejected', 'nkt_cancelled', 'kaspi_error', 'sku_error', 'error'].includes(status)) return 'errors';
  return 'todo';
}

function counts(list, records) {
  const c = { total: list.length, withBarcode: 0, without: 0, found: 0, moderation: 0, choice: 0, errors: 0, data: 0, done: 0 };
  for (const p of list) {
    const r = records[p.sku];
    if (hasBarcode(p, r)) { c.withBarcode += 1; if (r && r.status === 'done') c.done += 1; continue; }
    c.without += 1;
    if (!r) continue;
    if (TO_KASPI.has(r.status)) c.found += 1;
    const t = tab(r.status);
    if (t === 'moderation') c.moderation += 1;
    else if (t === 'choice') c.choice += 1;
    else if (t === 'errors') c.errors += 1;
    else if (t === 'data') c.data += 1;
  }
  return c;
}

async function state() {
  const [{ list, cabinet, catalogTotal }, records, settings] = await Promise.all([loadProducts(), store.records(), store.settings()]);
  const rows = list.map((p) => [p.sku, p.name || '', p.photo || '', p.kaspiUrl || '', p.barcode || '']);
  const recs = {};
  for (const [sku, r] of Object.entries(records)) recs[sku] = compact(r);
  return {
    ok: true,
    dryRun: dryRun(),
    deadline: DEADLINE.toISOString(),
    daysLeft: Math.max(0, Math.ceil((DEADLINE.getTime() - Date.now()) / 86_400_000)),
    settings,
    configured: { nkt: nkt.configured(), kaspi: kaspi.configured(), worker: Boolean(products.workerConfig()), nktViaWorker: Boolean(nkt.viaWorker()) },
    source: cabinet ? `кабинет Kaspi (${cabinet.total}, ${new Date(cabinet.at).toISOString()}) + «Прайс KASPI»` : '«Прайс KASPI» (кабинет не подключён)',
    cabinet,
    catalogTotal,
    counts: counts(list, records),
    statuses: STATUS,
    fields: ['sku', 'name', 'photo', 'kaspiUrl', 'barcode'],
    rows,
    records: recs,
  };
}

async function log() {
  return { ok: true, log: await store.log() };
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function csv() {
  const [{ list }, records] = await Promise.all([loadProducts(), store.records()]);
  const lines = [['SKU', 'Название', 'ISBN', 'NTIN', 'Статус'].join(';')];
  for (const p of list) {
    const r = records[p.sku] || {};
    const status = p.barcode ? `Со штрихкодом (${p.barcode})` : STATUS[r.status || 'no_barcode'] || r.status;
    lines.push([p.sku, p.name, r.isbn || '', r.ntin || '', status].map(csvCell).join(';'));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

// ---------- /api/ntin/ping ----------

async function timed(name, fn) {
  const t = Date.now();
  try {
    const note = await fn();
    return { name, ok: true, ms: Date.now() - t, note: note || 'OK' };
  } catch (error) {
    return { name, ok: false, ms: Date.now() - t, note: errText(error) };
  }
}

async function ping() {
  const checks = await Promise.all([
    timed('НКТ: официальный API (ключ)', async () => {
      if (!nkt.configured()) throw new Error('NKT_API_KEY не задан');
      const cards = await nkt.byGtin('9785699815272');
      return `ключ принят, ответ получен (${cards.length} карт.)`;
    }),
    timed('НКТ: схема атрибутов', async () => {
      if (!nkt.configured()) throw new Error('NKT_API_KEY не задан');
      const s = await nkt.schema({ force: true });
      return `${s.length} атрибутов, обязательных ${s.filter((a) => a.isRequired).length}`;
    }),
    timed('НКТ: публичный поиск', async () => {
      const r = await nkt.searchPublic('Мастер и Маргарита', { size: 1 });
      if (!r.items.length) throw new Error('пустой ответ');
      return `ответ получен (${r.total} результатов)`;
    }),
    timed('Kaspi API (токен)', async () => {
      if (!kaspi.configured()) throw new Error('KASPI_API_TOKEN не задан');
      const base = String(process.env.KASPI_API_BASE_URL || 'https://kaspi.kz/shop/api/v2').replace(/\/$/, '');
      const q = new URLSearchParams({ 'page[number]': '0', 'page[size]': '1', 'filter[orders][state]': 'NEW', 'filter[orders][creationDate][$ge]': String(Date.now() - 86_400_000), 'filter[orders][creationDate][$le]': String(Date.now()) });
      const r = await fetch(`${base}/orders?${q}`, {
        headers: { 'X-Auth-Token': String(process.env.KASPI_API_TOKEN || process.env.KASPI_TOKEN || process.env.KASPI_API_KEY || '').trim(), Accept: 'application/vnd.api+json', 'Content-Type': 'application/vnd.api+json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(20_000),
      });
      if (r.status === 401 || r.status === 403) throw new Error(`Kaspi ${r.status}: токен не принят`);
      if (!r.ok) throw new Error(`Kaspi HTTP ${r.status}`);
      return 'токен принят';
    }),
    timed('Воркер кабинета Kaspi', async () => {
      const cfg = products.workerConfig();
      if (!cfg) throw new Error('нет KASPI_WORKER_URL — список товаров берётся из «Прайс KASPI»');
      const r = await fetch(`${cfg.url}/health`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json().catch(() => ({}));
      const fresh = Array.isArray(j.features) && j.features.includes('products-barcodes-file');
      if (!fresh) throw new Error('на связи, но версия старая — без файла штрихкодов: сделайте Redeploy воркера на Railway');
      if (kaspiVia() === 'worker' && !j.features.includes('barcodes-upload')) throw new Error('на связи, но версия без загрузки штрихкодов в кабинет — Railway ещё собирает новую версию');
      return `на связи, версия ${j.commit || 'новая'}`;
    }),
  ]);
  const required = checks.filter((c) => !/Воркер/.test(c.name));
  return {
    ok: required.every((c) => c.ok),
    dryRun: dryRun(),
    region: process.env.VERCEL_REGION || '',
    nktViaWorker: Boolean(nkt.viaWorker()),
    checks,
    hint: checks.slice(0, 3).some((c) => !c.ok && /не ответил|недоступен/.test(c.note))
      ? 'nationalcatalog.kz не отвечает с серверов Vercel — включите NTIN_NKT_VIA_WORKER=1, чтобы запросы НКТ шли через kaspi-cabinet-worker на Railway'
      : '',
  };
}

async function saveSettings(b) {
  const patch = {};
  if (typeof b.autoName === 'boolean') patch.autoName = b.autoName;
  if (typeof b.autoAll === 'boolean') patch.autoAll = b.autoAll;
  if (typeof b.ai === 'boolean') patch.ai = b.ai;
  if (b.autoThreshold != null) {
    const n = Math.round(Number(b.autoThreshold));
    if (!Number.isFinite(n) || n < AUTO_THRESHOLD_MIN || n > 99) throw bad(`Порог автопривязки — от ${AUTO_THRESHOLD_MIN} до 99 %`);
    patch.autoThreshold = n;
  }
  return { ok: true, ...(await store.saveSettings(patch)) };
}

module.exports = {
  aiChoice,
  chooseBest,
  sendAllKaspi,
  cardsCron,
  cardsLink,
  searchCard,
  confirmFromCabinet,
  kaspiVia,
  DEADLINE,
  STATUS,
  action,
  compact,
  counts,
  cron,
  csv,
  dryRun,
  log,
  ping,
  refreshCabinet,
  run,
  saveSettings,
  state,
  tab,
  __test: { sendNewViaApi, adoptCard, adoptCards, releaseWaiting, applyBest, bestCandidate, aiDecide, aiResolve, kaspiAllQueue, createContext, handleDuplicates, kaspiDue, pendingSearch, pollOne, processBatch, searchOne, sendKaspi, createOne, cleanOverrides },
};
