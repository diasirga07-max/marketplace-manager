'use strict';

// «Демпинг»: удержание 1-го места по цене на Kaspi для выбранных товаров.
// Товары — из листа «Прайс KASPI» (только чтение), настройки — лист «ДЕМПИНГ»,
// результаты/история/настройки бота — GB_Demping (см. store.js).
// Новая цена уходит в Kaspi через XML-прайс: kaspi-xml-proxy забирает op=feed.

const catalogCache = require('./catalog');
const engine = require('./engine');
const costs = require('./costs');
const offers = require('./offers');
const store = require('./store');

const PRICE_SHEET = catalogCache.PRICE_SHEET;
// Cron: stop starting new Kaspi requests after this, leaving time to save before the 300 s limit.
const cronDeadlineMs = () => Number(process.env.GB_DEMPING_DEADLINE_MS) || 230_000; // read per run (tests shorten it)
const MANUAL_DEADLINE_MS = 240_000;
const MANUAL_MAX = 60;
const FLUSH_EVERY = 25;
const CATALOG_WARM_MS = 25_000; // прогрев каталога «Прайс KASPI» в cron
const TABLE_READ_MS = 60_000; // чтение листа «ДЕМПИНГ» в cron
const SHEET_COPY_MS = 40_000; // после дедлайна проверки: копия в лист «ДЕМПИНГ» (запас до 300 с)
const FEED_BUDGET_MS = 1500;
const FEED_CATALOG_MS = 5_000; // каталог для проверки на убыток обычно уже в памяти
const SEARCH_LIMIT = 60;

function httpError(message, status = 400, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// ---------- «Прайс KASPI» (только чтение, через общий кэш lib/demping/catalog.js) ----------

// Products with costs. Served from memory / Runtime Cache; Google Sheets only on a cold cache or force.
async function loadCatalog({ force = false } = {}) {
  const { entry } = await catalogCache.get({ force });
  return catalogCache.view(entry);
}

// ---------- items for the UI ----------

function kaspiLink(product, row, settings) {
  if (product && product.kaspiUrl) return product.kaspiUrl;
  const code = (product && product.kaspiCode) || row.kaspiCode;
  return code ? `https://kaspi.kz/shop/p/-${code}/?c=${settings.cityId}` : '';
}

function configProblems(row, product) {
  if (!product) return [{ code: 'notInPrice', text: engine.STATUS.notInPrice }];
  if (!product.kaspiCode && !row.kaspiCode) return [{ code: 'noCode', text: engine.STATUS.noCode }];
  if (!product.basePrice) return [{ code: 'noBase', text: engine.STATUS.noBase }];
  if (row.enabled && row.min == null) return [{ code: 'noMin', text: engine.STATUS.noMin }];
  const check = engine.validate({ min: row.min, max: row.max, step: row.step, enabled: row.enabled }, { basePrice: product.basePrice });
  if (!check.ok) return [{ code: 'invalid', text: `${engine.STATUS.invalid}: ${Object.values(check.errors)[0]}`, fields: check.errors }];
  return [];
}

function buildItem(row, product, result, settings) {
  const r = result || {};
  const base = product ? product.basePrice : null;
  const price = r.price != null ? r.price : row.sheetPrice;
  const current = price != null ? price : base;
  const problems = configProblems(row, product);
  const status = problems[0] || r.status || { code: 'unchecked', text: row.enabled ? 'Ещё не проверялся' : 'Выключен' };
  const profit = product && current ? costs.profitAt(current, product.costs) : null;
  const error = engine.ERROR_CODES.has(status.code);
  return {
    sku: row.sku,
    row: row.row,
    enabled: row.enabled,
    min: row.min,
    max: row.max,
    step: row.step,
    lower: row.lower,
    raise: row.raise,
    name: product ? product.name : '',
    photo: product ? product.photo : '',
    url: kaspiLink(product, row, settings),
    kaspiCode: (product && product.kaspiCode) || row.kaspiCode || '',
    basePrice: base,
    bounds: engine.bounds(base),
    quantity: product ? product.quantity : null,
    deliveryDays: product ? product.deliveryDays : null,
    recommendedMin: product ? costs.recommendedMin(product.costs, settings.minProfit) : null,
    price,
    profit: profit == null ? null : Math.round(profit),
    myKaspiPrice: r.myKaspiPrice ?? null,
    place: r.place ?? null,
    total: r.total ?? null,
    leaderPrice: r.leaderPrice ?? null,
    leaderName: r.leaderName || '',
    firstPrice: r.firstPrice ?? null,
    firstName: r.firstName || '',
    firstIsMine: Boolean(r.firstIsMine),
    offers: Array.isArray(r.offers) ? r.offers : [],
    checkedAt: r.checkedAt || 0,
    reason: r.reason || '',
    error: problems.length ? problems[0].text : (r.error || ''),
    fieldErrors: (problems[0] && problems[0].fields) || {},
    status,
    flags: {
      first: row.enabled && !error && r.place === 1,
      notFirst: row.enabled && !error && Boolean(r.checkedAt) && r.place !== 1,
      atMin: row.enabled && !error && Boolean(r.atMin),
      error,
    },
  };
}

function counters(items) {
  return {
    total: items.length,
    inDemping: items.filter((i) => i.enabled).length,
    first: items.filter((i) => i.flags.first).length,
    notFirst: items.filter((i) => i.flags.notFirst).length,
    atMin: items.filter((i) => i.flags.atMin).length,
    errors: items.filter((i) => i.flags.error).length,
    disabled: items.filter((i) => !i.enabled).length,
  };
}

const EMPTY_CATALOG = { products: [], bySku: new Map(), missing: [], at: 0 };

async function state({ force = false } = {}) {
  const [settings, table, results, catalog, feed, top] = await Promise.all([
    store.getSettings({ fresh: force }),
    store.readTable(),
    store.getResults({ fresh: force }),
    loadCatalog({ force }).catch((error) => ({ ...EMPTY_CATALOG, error: error.message })),
    store.getFeed().catch(() => null),
    store.getTop({ fresh: force }).catch(() => []),
  ]);
  const items = table.items.map((row) => buildItem(row, catalog.bySku.get(row.sku), results[row.sku], settings));
  return {
    ok: true,
    settings,
    items,
    counters: counters(items),
    top,
    catalog: { sheet: PRICE_SHEET, rows: catalog.products.length, at: catalog.at, missing: catalog.missing, notes: catalog.notes || [], error: catalog.error || '' },
    feed: feed ? { updatedAt: feed.updatedAt, mode: feed.mode, count: Object.keys(feed.prices || {}).length } : null,
    storage: store.storageStatus(),
    proxy: Boolean(offers.proxyFromEnv()),
    relay: offers.relayStatus(),
    transport: offers.autoTransport(),
    region: process.env.VERCEL_REGION || '',
  };
}

// ---------- «Добавить товары» ----------

function searchKey(value) {
  return String(value ?? '').normalize('NFKC').toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
}

async function search(q, { limit = SEARCH_LIMIT } = {}) {
  // Kept for compatibility; the window «Добавить товары» uses op=catalog and filters in the browser.
  const [catalog, table] = await Promise.all([loadCatalog(), store.readTable()]);
  const inTable = new Set(table.items.map((item) => item.sku));
  const tokens = searchKey(q).split(' ').filter(Boolean);
  const hits = [];
  for (const p of catalog.products) {
    if (tokens.length) {
      const hay = searchKey(`${p.sku} ${p.name}`);
      if (!tokens.every((t) => hay.includes(t))) continue;
    }
    hits.push(p);
    if (hits.length >= limit) break;
  }
  return {
    ok: true,
    query: String(q || ''),
    total: catalog.products.length,
    items: hits.map((p) => ({
      sku: p.sku,
      name: p.name,
      photo: p.photo,
      basePrice: p.basePrice,
      kaspiCode: p.kaspiCode,
      quantity: p.quantity,
      deliveryDays: p.deliveryDays,
      recommendedMin: costs.recommendedMin(p.costs, catalog.minProfit),
      inDemping: inTable.has(p.sku),
      eligible: !p.reason && !inTable.has(p.sku),
      reason: inTable.has(p.sku) ? 'Уже в демпинге' : p.reason,
    })),
  };
}

// Defaults of a newly added product: рекомендованная мин. цена, макс. = базовая,
// шаг 10, Снижение и Поднятие ВКЛ, Включён = НЕТ.
function defaultsFor(product, settings) {
  const b = engine.bounds(product.basePrice);
  const rec = costs.recommendedMin(product.costs, settings.minProfit);
  let min = rec == null ? null : Math.min(Math.max(rec, b.lo), product.basePrice);
  let note = '';
  if (rec == null) note = 'Не удалось рассчитать рекомендуемую мин. цену — задайте её вручную';
  else if (rec > product.basePrice) note = `Рекомендуемая мин. цена ${rec} ₸ выше базовой ${product.basePrice} ₸ — мин. цена = базовой`;
  else if (rec < b.lo) note = `Рекомендуемая мин. цена ${rec} ₸ ниже 50% базовой — мин. цена = ${b.lo} ₸`;
  if (min != null && min > product.basePrice) min = product.basePrice;
  return {
    values: { sku: product.sku, enabled: false, min, max: product.basePrice, step: engine.DEFAULT_STEP, lower: true, raise: true, kaspiCode: product.kaspiCode },
    note,
  };
}

const ALREADY = 'Уже в демпинге';
const ADD_MAX = 500; // за один запрос; «В демпинг» для большего выбора шлёт несколько запросов

async function addProducts(skus) {
  const list = [...new Set((Array.isArray(skus) ? skus : []).map(store.cleanSku).filter(Boolean))].slice(0, ADD_MAX);
  if (!list.length) throw httpError('Не выбраны товары');
  const [catalog, table, settings] = await Promise.all([loadCatalog(), store.readTable(), store.getSettings()]);
  const inTable = new Set(table.items.map((item) => item.sku));
  const skipped = [];
  const notes = [];
  const rows = [];
  for (const sku of list) {
    const product = catalog.bySku.get(sku);
    if (!product) { skipped.push({ sku, reason: engine.STATUS.notInPrice }); continue; }
    if (product.reason) { skipped.push({ sku, reason: product.reason }); continue; }
    if (inTable.has(sku)) { skipped.push({ sku, reason: ALREADY }); continue; }
    const { values, note } = defaultsFor(product, settings);
    if (note) notes.push({ sku, note });
    rows.push(values);
  }
  const added = rows.length ? await store.appendItems(rows) : [];
  // Rows already in «ДЕМПИНГ» are skipped untouched (also those another tab added meanwhile).
  const already = skipped.filter((x) => x.reason === ALREADY).length + (rows.length - added.length);
  return { ok: true, added, skipped, already, notes };
}

// ★ ТОП: POST op=star {sku, on} (or {skus:[…], on}). Only the mark; demping is not changed.
async function star({ sku, skus, on } = {}) {
  const list = Array.isArray(skus) ? skus : [sku];
  const top = await store.setTop(list, Boolean(on));
  return { ok: true, top, count: top.length };
}

// ---------- изменения настроек товаров ----------

const NUMBER_FIELDS = ['min', 'max', 'step'];
const TOGGLE_FIELDS = ['enabled', 'lower', 'raise'];

// list: [{ sku, min?, max?, step?, lower?, raise?, enabled?, minFromRecommended? }]
async function updateProducts(list) {
  const input = (Array.isArray(list) ? list : []).slice(0, 2000);
  if (!input.length) throw httpError('Нет изменений');
  const [catalog, table, settings] = await Promise.all([loadCatalog(), store.readTable(), store.getSettings()]);
  const bySku = new Map(table.items.map((item) => [item.sku, item]));
  const errors = {};
  const updates = [];
  for (const raw of input) {
    const sku = store.cleanSku(raw && raw.sku);
    const row = bySku.get(sku);
    if (!row) { errors[sku || '?'] = { sku: 'Товара нет в листе «ДЕМПИНГ»' }; continue; }
    const product = catalog.bySku.get(sku);
    const fields = {};
    for (const f of NUMBER_FIELDS) if (f in raw) fields[f] = raw[f];
    for (const f of TOGGLE_FIELDS) if (f in raw) fields[f] = Boolean(raw[f]);
    if ('minFromRecommended' in raw) {
      const rec = product ? costs.recommendedMin(product.costs, settings.minProfit) : null;
      const delta = engine.parseInteger(raw.minFromRecommended);
      if (rec == null) { errors[sku] = { min: 'Нет рекомендуемой мин. цены' }; continue; }
      if (Number.isNaN(delta) || delta == null) { errors[sku] = { min: 'Надбавка — целое число ₸' }; continue; }
      fields.min = rec + delta;
    }
    if (!Object.keys(fields).length) continue;
    if (!product && fields.enabled) { errors[sku] = { enabled: engine.STATUS.notInPrice }; continue; }
    if (product && product.reason && fields.enabled) { errors[sku] = { enabled: product.reason }; continue; }
    const merged = { min: row.min, max: row.max, step: row.step, enabled: row.enabled, ...fields };
    const check = engine.validate(merged, { basePrice: product ? product.basePrice : null });
    const changed = new Set(Object.keys(fields));
    // Errors of fields that are being changed (min/max are checked together); enabling needs everything valid.
    const relevant = Object.keys(check.errors).filter((f) => changed.has(f)
      || (f === 'min' && changed.has('max')) || (f === 'max' && changed.has('min'))
      || (f === 'enabled' && merged.enabled)
      || (fields.enabled === true));
    if (relevant.length) { errors[sku] = Object.fromEntries(relevant.map((f) => [f, check.errors[f]])); continue; }
    const out = {};
    for (const f of Object.keys(fields)) out[f] = NUMBER_FIELDS.includes(f) ? check.value[f] : fields[f];
    updates.push({ sku, fields: out });
  }
  if (updates.length) await store.updateSettings(updates);
  if (updates.some((u) => Object.keys(u.fields).some((f) => ['enabled', 'min', 'max'].includes(f)))) await refreshFeed().catch((e) => console.warn('Demping feed refresh', e.message));
  // ok:true even with per-field errors: the UI highlights them next to the inputs.
  return { ok: true, saved: updates.map((u) => ({ sku: u.sku, fields: u.fields })), errors };
}

async function removeProducts(skus) {
  const list = (Array.isArray(skus) ? skus : []).map(store.cleanSku).filter(Boolean);
  if (!list.length) throw httpError('Не выбраны товары');
  const removed = await store.removeItems(list);
  if (removed.length) {
    await store.mergeResults({}, { drop: removed });
    await refreshFeed().catch((e) => console.warn('Demping feed refresh', e.message));
  }
  return { ok: true, removed };
}

async function saveSettings(input) {
  const before = await store.getSettings();
  const settings = await store.saveSettings(input || {});
  if (settings.minProfit !== before.minProfit) {
    await catalogCache.setMinProfit(settings.minProfit).catch((e) => console.warn('Demping catalog minProfit', e.message));
  }
  const feed = await refreshFeed({ settings }).catch((e) => ({ error: e.message }));
  return { ok: true, settings, feed: feed && !feed.error ? { mode: feed.mode, count: Object.keys(feed.prices).length, updatedAt: feed.updatedAt } : null };
}

// ---------- проверка цен ----------

// Мин. цена задаётся один раз, а опт растёт: ниже безубыточной по сегодняшнему опту бот не ставит.
function guardDecision(decided, product, { lo, hi }) {
  const guard = costs.guardPrice(decided.price, product.costs, { lo: lo || 1, hi });
  if (!guard.guarded) return decided;
  const text = guard.loss ? `даже макс. цена ${hi} ₸ ниже безубыточной — поднимите её` : `по сегодняшнему опту убыток — ставим ${guard.price} ₸`;
  return {
    ...decided,
    price: guard.price,
    changed: guard.price !== decided.from,
    reason: `${decided.reason}; ${text}`,
    atMin: decided.atMin && guard.price === decided.price,
    guarded: true,
    loss: guard.loss,
  };
}

function evaluate(row, product, fetched, prev, settings) {
  const m = engine.market(fetched.offers, { merchantId: settings.merchantId });
  const base = product.basePrice;
  const myPrice = prev.price ?? row.sheetPrice ?? base;
  const hi = row.max ?? base;
  const decided = engine.decide({
    myPrice,
    leaderPrice: m.leaderPrice,
    min: row.min,
    max: hi,
    step: row.step ?? engine.DEFAULT_STEP,
    lower: row.lower,
    raise: row.raise,
  });
  const decision = guardDecision(decided, product, { lo: row.min, hi });
  const apply = row.enabled;
  const price = apply ? decision.price : (prev.price ?? null);
  const status = engine.statusOf({ market: m, decision: apply ? decision : null });
  const now = Date.now();
  const top = [...(m.mine ? [m.mine] : []), ...m.competitors].sort((a, b) => a.price - b.price).slice(0, 5)
    .map((o) => ({ n: o.merchantName, p: o.price, m: o === m.mine }));
  const result = {
    price,
    place: m.place,
    total: m.total,
    myKaspiPrice: m.myKaspiPrice,
    leaderPrice: m.leaderPrice,
    leaderName: m.leaderName,
    firstPrice: m.firstPrice,
    firstName: m.firstName,
    firstIsMine: m.firstIsMine,
    atMin: apply && decision.atMin,
    checkedAt: now,
    status,
    reason: apply ? decision.reason : `Товар выключен — цена не меняется (бот поставил бы ${new Intl.NumberFormat('ru-RU').format(decision.price)} ₸)`,
    error: '',
    offers: top,
  };
  const history = apply && price !== myPrice
    ? { at: now, sku: row.sku, from: myPrice, to: price, leader: m.leaderPrice, leaderName: m.leaderName, reason: decision.reason, mode: settings.mode }
    : null;
  return { result, history };
}

async function checkProducts(skus, { source = 'manual', deadline, preload = {} } = {}) {
  const started = Date.now();
  const stopAt = deadline || started + MANUAL_DEADLINE_MS;
  const wanted = [...new Set((Array.isArray(skus) ? skus : []).map(store.cleanSku).filter(Boolean))];
  if (source === 'manual' && wanted.length > MANUAL_MAX) throw httpError(`За один раз — не больше ${MANUAL_MAX} товаров`);
  const [settings, table, catalog, results] = await Promise.all([
    preload.settings || store.getSettings({ fresh: true }),
    preload.table || store.readTable(),
    loadCatalog(),
    store.getResults({ fresh: store.kv.durable() }),
  ]);
  const order = new Map(wanted.map((sku, i) => [sku, i]));
  const rows = table.items.filter((row) => order.has(row.sku)).sort((a, b) => order.get(a.sku) - order.get(b.sku));
  const all = {};
  let pending = {};
  let pendingHistory = [];
  const processed = new Set();
  const tasks = [];
  for (const row of rows) {
    const product = catalog.bySku.get(row.sku);
    const problems = configProblems(row, product);
    if (problems.length) {
      const prev = results[row.sku] || {};
      all[row.sku] = pending[row.sku] = { ...prev, status: problems[0], error: problems[0].text, checkedAt: Date.now(), atMin: false };
      processed.add(row.sku);
      continue;
    }
    tasks.push({ row, product, code: product.kaspiCode || row.kaspiCode });
  }
  const flush = async () => {
    const batch = pending;
    const history = pendingHistory;
    pending = {};
    pendingHistory = [];
    if (Object.keys(batch).length) await store.mergeResults(batch);
    if (history.length) await store.appendHistory(history);
  };
  let changed = 0;
  let failed = 0;
  let sinceFlush = 0;
  const transports = {};
  const unchanged = []; // «SKU (причина; цена N)» — цена демпинга не изменена, Kaspi не ответил
  // Several SKUs may share one Kaspi product card: one request per code.
  const byCode = new Map();
  for (const task of tasks) byCode.set(task.code, [...(byCode.get(task.code) || []), task]);
  const fetched = await offers.fetchMany([...byCode.keys()], {
    cityId: settings.cityId,
    deadline: stopAt, // relay batches that would not finish by then are left for the next run
    shouldStop: () => Date.now() > stopAt,
    onResult: async (code, reply) => {
      const transport = (reply.ok ? reply.value.transport : reply.error && reply.error.transport) || 'direct';
      transports[transport] = (transports[transport] || 0) + 1;
      for (const task of byCode.get(code) || []) {
        const prev = results[task.row.sku] || {};
        let outcome;
        if (reply.ok) {
          outcome = evaluate(task.row, task.product, reply.value, prev, settings);
          outcome.result.transport = transport;
        } else {
          // Kaspi did not answer: the dempinged price stays as it was (prev.price), only the status changes.
          failed += 1;
          const code = reply.error && reply.error.kind === 'timeout' ? 'kaspiTimeout' : 'kaspiError';
          outcome = { result: { ...prev, status: { code, text: engine.STATUS[code] }, error: reply.error.message, transport, checkedAt: Date.now(), atMin: false }, history: null };
          unchanged.push(`${task.row.sku} (${reply.error.message}${Number.isInteger(prev.price) ? `; цена ${prev.price}` : ''})`);
        }
        all[task.row.sku] = pending[task.row.sku] = outcome.result;
        if (outcome.history) { changed += 1; pendingHistory.push(outcome.history); }
        processed.add(task.row.sku);
        sinceFlush += 1;
      }
      if (sinceFlush >= FLUSH_EVERY) { sinceFlush = 0; await flush(); }
    },
  });
  await flush();
  if (fetched.stats.relayError) console.warn(`Demping: ретранслятор — ${fetched.stats.relayError}`);
  if (unchanged.length) {
    const list = unchanged.slice(0, 30).join(', ') + (unchanged.length > 30 ? ` и ещё ${unchanged.length - 30}` : '');
    console.warn(`[DEMPING] цена не изменена у ${unchanged.length} товаров: ${list}`);
  }
  const deferred = rows.length - processed.size; // not checked: the run's time ran out, nothing was changed
  if (deferred > 0) {
    console.warn(source === 'cron'
      ? `[DEMPING] не успели до конца запуска: ${deferred} товаров — следующий запуск продолжит с них по курсору`
      : `[DEMPING] не успели проверить ${deferred} товаров — не хватило времени запроса, их данные не менялись`);
  }
  // Копия результатов в видимый лист «ДЕМПИНГ» — только для просмотра (источник правды — хранилище).
  // Таблица бывает перегружена: ждём не дольше, чем осталось до конца запуска (cron — 300 с на всё).
  try {
    if (Object.keys(all).length) await withTimeout(store.writeResults(all), Math.max(5_000, stopAt + SHEET_COPY_MS - Date.now()));
  } catch (error) {
    console.warn('Demping: результаты не записаны в лист «ДЕМПИНГ»', error.message === 'timeout' ? 'Google Таблица не ответила вовремя — запишутся в следующий запуск' : error.message);
  }
  await refreshFeed({ settings, table }).catch((e) => console.warn('Demping feed refresh', e.message));
  return {
    ok: true,
    source,
    requested: wanted.length,
    checked: processed.size,
    changed,
    errors: failed,
    stopped: processed.size < rows.length,
    processed: [...processed],
    transports,
    relayError: fetched.stats.relayError || '',
    relayTimedOut: fetched.stats.relayTimedOut || 0,
    deferred,
    ms: Date.now() - started,
    results: all,
  };
}

async function checkNow(skus) {
  await store.kv.setLock('check', 290_000); // the cron skips its run while a manual check is going (released in finally)
  try {
    const result = await checkProducts(skus, { source: 'manual' });
    return { ...result, ...(await state()) };
  } finally {
    await store.kv.releaseLock('check');
  }
}

// Vercel Cron every 15 minutes: only enabled products, continues from the cursor.
async function warmCatalog() {
  const started = Date.now();
  try {
    // Таблица перегружена — не ждём больше CATALOG_WARM_MS: проверка идёт по каталогу из кэша,
    // а сборка доделается в фоне (или в следующий запуск).
    const entry = await withTimeout(catalogCache.refresh(), CATALOG_WARM_MS);
    return { rows: entry.rows.length, ms: Date.now() - started };
  } catch (error) {
    console.warn('Demping: каталог не прогрет', error.message === 'timeout' ? `Google Таблица не ответила за ${CATALOG_WARM_MS / 1000} с — проверка по каталогу из кэша` : error.message);
    return { error: error.message, ms: Date.now() - started };
  }
}

// Лист «ДЕМПИНГ» для cron: не дольше TABLE_READ_MS; не ответил — последний снимок (не старше суток).
async function readTableForCron() {
  try {
    const table = await withTimeout(store.readTable({ patient: true }), TABLE_READ_MS);
    await store.setTableSnapshot(table).catch((e) => console.warn('Demping: снимок листа не сохранён', e.message));
    return table;
  } catch (error) {
    const snap = await store.getTableSnapshot();
    if (snap && Array.isArray(snap.items) && Date.now() - (snap.at || 0) < 86_400_000) {
      console.warn(`Demping: лист «ДЕМПИНГ» не прочитан (${error.message === 'timeout' ? `таблица не ответила за ${TABLE_READ_MS / 1000} с` : error.message}) — работаю по снимку от ${new Date(snap.at).toISOString()}`);
      return { items: snap.items, cols: null, fromSnapshot: true };
    }
    throw error;
  }
}

async function cron() {
  const started = Date.now();
  const catalog = await warmCatalog(); // op=catalog / state read it from the cache, not from Sheets
  if (await store.kv.hasLock('check')) return { ok: true, skipped: 'Предыдущая проверка ещё идёт', catalog };
  const settings = await store.getSettings({ fresh: true });
  if (!settings.botEnabled) {
    const feed = await refreshFeed({ settings }).catch(() => null);
    return { ok: true, skipped: 'Бот выключен', feedMode: feed && feed.mode, catalog };
  }
  await store.kv.setLock('check', 290_000);
  try {
    const table = await readTableForCron();
    const enabled = table.items.filter((row) => row.enabled).map((row) => row.sku);
    if (!enabled.length) {
      await refreshFeed({ settings, table }).catch(() => null);
      return { ok: true, skipped: 'Нет включённых товаров', catalog };
    }
    const cursor = await store.getCursor();
    let start = enabled.indexOf(cursor.lastSku) + 1;
    if (start <= 0 || start >= enabled.length) start = Number(cursor.next) > 0 && Number(cursor.next) < enabled.length ? Number(cursor.next) : 0;
    const batch = enabled.slice(start);
    const result = await checkProducts(batch, { source: 'cron', deadline: started + cronDeadlineMs(), preload: { settings, table } });
    const firstPending = batch.findIndex((sku) => !result.processed.includes(sku));
    const finished = firstPending < 0;
    const lastDone = finished ? batch[batch.length - 1] : batch[firstPending - 1];
    const next = finished ? { next: 0, lastSku: '', cycle: (Number(cursor.cycle) || 0) + 1 } : { next: start + firstPending, lastSku: lastDone || '', cycle: Number(cursor.cycle) || 0 };
    await store.setCursor({ ...next, lastRunAt: Date.now(), lastChecked: result.checked });
    return {
      ok: true,
      enabled: enabled.length,
      from: start,
      checked: result.checked,
      changed: result.changed,
      errors: result.errors,
      deferred: result.deferred,
      finishedCycle: finished,
      next: next.next,
      catalog,
      ms: Date.now() - started,
    };
  } finally {
    await store.kv.releaseLock('check');
  }
}

// ---------- фид для XML-прокси ----------

// mode: ТЕСТ → "test"; БОЕВОЙ при остановленном боте → "off"; БОЕВОЙ и бот активен → "live".
// Prices go out only in "live", and only for enabled products whose demping price lies within [мин; макс].
// catalog (если прочитан): цена, ставшая убыточной после роста опта, поправляется и до следующей проверки товара.
function buildFeed({ settings, rows, results, catalog = null, now = Date.now() }) {
  const mode = settings.mode !== 'live' ? 'test' : settings.botEnabled ? 'live' : 'off';
  const prices = {};
  if (mode === 'live') {
    for (const row of rows) {
      if (!row.enabled || !(row.min > 0) || !(row.max > 0) || row.min > row.max) continue;
      const price = results[row.sku] && results[row.sku].price;
      if (Number.isInteger(price) && price >= row.min && price <= row.max) {
        const product = catalog && catalog.bySku.get(row.sku);
        prices[row.sku] = product ? costs.guardPrice(price, product.costs, { lo: row.min, hi: row.max }).price : price;
      }
    }
  }
  return { ok: true, mode, updatedAt: new Date(now).toISOString(), prices };
}

async function refreshFeed({ settings, table } = {}) {
  const s = settings || await store.getSettings({ fresh: true });
  let snapshot;
  try {
    const [t, results, catalog] = await Promise.all([
      table || store.readTable({ patient: true }),
      store.getResults({ fresh: store.kv.durable() }),
      s.mode === 'live' && s.botEnabled ? withTimeout(loadCatalog(), FEED_CATALOG_MS).catch(() => null) : null,
    ]);
    snapshot = buildFeed({ settings: s, rows: t.items, results, catalog });
  } catch (error) {
    // Could not read the table: never keep stale live prices — send none.
    snapshot = { ...buildFeed({ settings: s, rows: [], results: {} }), warning: error.message };
  }
  await store.setFeed(snapshot);
  return snapshot;
}

// GET op=feed: answered from the stored snapshot (no Kaspi calls), within ~1.5 s.
async function feed() {
  const snapshot = await withTimeout(store.getFeed(), FEED_BUDGET_MS).catch(() => null);
  if (snapshot && snapshot.mode) return snapshot;
  return withTimeout(refreshFeed(), FEED_BUDGET_MS).catch(() => null);
}

// ---------- диагностика и история ----------

async function probe({ sku, code, transport } = {}) {
  const settings = await store.getSettings();
  let kaspiCode = offers.cleanCode(code);
  let product = null;
  if (!kaspiCode && sku) {
    const catalog = await loadCatalog();
    product = catalog.bySku.get(store.cleanSku(sku)) || null;
    if (!product) return { ok: false, error: `Артикула ${sku} нет в «${PRICE_SHEET}»` };
    kaspiCode = product.kaspiCode;
  }
  if (!kaspiCode) return { ok: false, error: 'Укажите sku=артикул или code=код товара Kaspi' };
  const result = await offers.probe(kaspiCode, { cityId: settings.cityId, transport: transport || 'auto' });
  if (Array.isArray(result.offers)) result.offers = result.offers.map((o) => ({ ...o, mine: engine.isMine(o, { merchantId: settings.merchantId }) }));
  return { ...result, sku: product ? product.sku : (sku || ''), product: product ? { name: product.name, basePrice: product.basePrice } : null, merchantId: settings.merchantId };
}

async function history({ sku, limit = 300 } = {}) {
  const all = await store.getHistory();
  const key = store.cleanSku(sku);
  const items = key ? all.filter((entry) => entry.sku === key) : all;
  return { ok: true, sku: key, items: items.slice(0, Math.min(3000, Math.max(1, Number(limit) || 300))) };
}

module.exports = {
  addProducts,
  buildFeed,
  checkNow,
  checkProducts,
  cron,
  feed,
  history,
  loadCatalog,
  probe,
  refreshFeed,
  removeProducts,
  saveSettings,
  search,
  star,
  state,
  updateProducts,
  __test: { buildFeed, buildItem, catalogFromColumns: catalogCache.catalogFromColumns, configProblems, counters, defaultsFor, evaluate, kaspiCodeFrom: catalogCache.kaspiCodeFrom, productFrom: catalogCache.productFrom, reset: () => catalogCache.__test.reset() },
};
