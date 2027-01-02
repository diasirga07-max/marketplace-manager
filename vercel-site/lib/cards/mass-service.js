'use strict';

// «📦 Массовое добавление по шаблону»: до 100 ссылок WB → карточки по Excel-шаблону Kaspi → отправка партиями по 7.
// Очередь живёт на сервере (ключ mass-queue): cron ведёт её и при закрытой странице. Этапы одной ссылки:
//   fetch    WB → карточка (данные, фото, артикул WBBOOK…)
//   category категория Kaspi по смыслу книги (ИИ); job.cat — подобранная, job.want — выбранная пользователем
//   barcode  поиск штрихкода в НКТ (lib/ntin): после публикации раздел NTIN сам пишет его в Kaspi
//   attrs    характеристики шаблона: WB → Google Books по ISBN → ИИ, один запрос на все пустые поля.
//            Жанр, тип, возраст, язык ИИ ставит сам; неуверенные год, страницы, переплет — только предложение (job.suggest)
//   text     описание KZ + RU
//   cover    дизайн обложки (Agnes AI, «Дизайн по шаблону»)
//   check    все обязательные поля шаблона + проверка Kaspi → ready / attention
//   ready    ждёт партию; sent — ушло в Kaspi, дальше статус берётся из карточки
// ISBN здесь не генерируется: есть на WB / найден / НКТ, иначе «Без ISBN» или «Нужно дополнить».

const crypto = require('node:crypto');
const mapping = require('./mapping');
const isbnLib = require('./isbn');
const tpl = require('./kaspi-template');
const zip = require('./zip');
const { updateValue } = require('./update');

const BATCH = 7;
const MAX_LINKS = 100;
const MAX_JOBS = 500;
const MAX_REFILL = 700; // «Заполнить заново» с готовой категорией: ИИ не нужен, пока обязательные поля есть
const WORKERS = 14;
const MAX_TRIES = 3;
const MAX_WAITS = 100; // ожидания обложки: около 20 часов, дневной лимит картинок успевает сброситься
const coverWait = (waits, ms) => Math.max(ms, waits < 10 ? 0 : waits < 20 ? 5 * 60_000 : 15 * 60_000);
const MAX_AI_WAITS = 200; // ожидания текстового ИИ: около 16 часов, дневной лимит успевает сброситься
const BUDGET_MS = 270_000; // api/cards.js: maxDuration 300 с
const LEASE_MS = 300_000;
const LOCK_MS = 180_000;
const HANDOVER_MS = 76_000; // под конец запуска новые товары берёт уже следующий запуск, этот доделывает начатые
const aiWait = (waits) => (waits < 10 ? 45_000 : 5 * 60_000); // запросы к запасному ИИ идут по очереди: место освобождается каждую минуту
// Причина (какой провайдер занят) — в логах; на странице только то, что товар продолжится сам.
function waitAi(job, reason) {
  const wait = aiWait(job.waits);
  console.log(`[cards] массово: ${job.nm} ждёт ИИ: ${reason}`);
  return { wait, message: queued(wait) };
}
const queued = (wait) => `В очереди к ИИ — продолжится сам ${wait < 90_000 ? 'через минуту' : `через ${Math.round(wait / 60_000)} мин`}`;
const AI_VALUES_MAX = 400; // длиннее — список не помещается в запрос к ИИ, поле дополняет пользователь
const DONE_KEEP = 200; // последние обработанные товары: по ним считается скорость
const RATE_MS = 60 * 60_000;
const RATE_MIN = 3; // меньше — прогноз был бы угадыванием
const SOON_MS = 3 * 60_000;
const NO_ISBN = 'Без ISBN';
const ACTIVE = ['fetch', 'category', 'barcode', 'attrs', 'text', 'cover', 'check'];
const STAGE_MAX_MS = { fetch: 75_000, category: 70_000, barcode: 60_000, attrs: 70_000, text: 50_000, cover: 62_000, check: 30_000 };
const SEND_MAX_MS = 75_000;
const STAGE_RU = {
  fetch: 'Данные и фото с WB', category: 'Категория Kaspi', barcode: 'Штрихкод (НКТ)', attrs: 'Поля шаблона', text: 'Описание KZ + RU', cover: 'Дизайн обложки', check: 'Проверка',
  ready: 'Готово к отправке', sent: 'На проверке Kaspi', published: 'Опубликован', rejected: 'Отклонён Kaspi', attention: 'Нужно дополнить', failed: 'Ошибка', skipped: 'Пропущено',
};
const BOOK = /книг|учебн|тетрад|пособ|словар|атлас|букварь|азбук|пропис|хрестомат|справочник|сборник|самоучител|тренаж|карт(?:а|ы)\b|оқулық|кітап|дәптер|жинақ/i;

// Смысловые поля: ошибка ИИ здесь не обманывает покупателя, поэтому ставятся сразу.
const SOFT = /\*(type|genrenew|age|language|subject)$/i;

const empty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);
const isQuota = (e) => Boolean(e) && (['ai_quota', 'ai_unavailable'].includes(e.code) || /^AI недоступен/.test(e.message || ''));
function bad(message) {
  return Object.assign(new Error(message), { code: 'bad_request' });
}

function createMassService({ store, service, wb, images, design, barcodes, ai = require('./ai'), isbn = isbnLib, now = () => Date.now(), putFile = null, pollMs = 3000 }) {
  // ---------- очередь ----------
  // Товары из прежней версии сайта получали одну категорию на всех: до отправки подбираем её заново.
  const recheck = (j) => (!j.cat && j.cardId && (j.stage === 'ready' || (ACTIVE.includes(j.stage) && !['fetch', 'category'].includes(j.stage))) ? { ...j, stage: 'category' } : j);
  const parse = (v) => ({ paused: Boolean(v && v.paused), batchNo: Number(v && v.batchNo) || 0, done: (v && v.done) || [], sentLog: (v && v.sentLog) || [], jobs: (Array.isArray(v && v.jobs) ? v.jobs : []).map(recheck) });
  const read = async (fresh = false) => parse(await store.getValue('mass-queue', null, { fresh }));

  // fn(state) меняет состояние и может выполниться повторно (lib/cards/update.js).
  async function mutate(fn) {
    let result;
    await updateValue(store, 'mass-queue', null, async (v) => {
      const s = parse(v);
      result = await fn(s);
      s.done = s.done.slice(-DONE_KEEP);
      s.sentLog = s.sentLog.slice(-DONE_KEEP);
      if (s.jobs.length > MAX_JOBS) {
        const extra = s.jobs.length - MAX_JOBS;
        const old = new Set(s.jobs.filter((j) => ['sent', 'skipped', 'failed'].includes(j.stage)).slice(0, extra).map((j) => j.id));
        s.jobs = s.jobs.filter((j) => !old.has(j.id));
      }
      return s;
    });
    return result;
  }

  const setJobs = (ids, fields) => mutate((s) => {
    const want = new Set(ids);
    for (const j of s.jobs) if (want.has(j.id)) Object.assign(j, typeof fields === 'function' ? fields(j) : fields, { updatedAt: now() });
  });

  // ---------- время обработки ----------
  // Скорость за последний час. Окно короче часа, если данных ещё мало: иначе прогноз был бы завышен.
  function speed(log, size = () => 1) {
    const recent = log.filter((x) => x.at > now() - RATE_MS);
    const n = recent.reduce((sum, x) => sum + size(x), 0);
    if (n < RATE_MIN) return { n, perMs: 0 };
    const span = log.length > recent.length ? RATE_MS : now() - Math.min(...recent.map((x) => x.from || x.at));
    return { n, perMs: n / Math.min(RATE_MS, Math.max(span, 60_000)) };
  }

  function timing(s) {
    const avg = (list) => (list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : 0);
    const active = s.jobs.filter((j) => ACTIVE.includes(j.stage));
    const sending = s.jobs.filter((j) => j.stage === 'ready' && ((j.opts && j.opts.autoSend) || j.sendNow)).length;
    const made = speed(s.done);
    const sent = speed(s.sentLog, (x) => x.n);
    const stages = ACTIVE.map((stage) => ({ stage, name: STAGE_RU[stage], ms: avg(s.done.map((d) => (d.times || {})[stage]).filter((x) => x > 0)) })).filter((x) => x.ms);
    return {
      now: now(), active: active.length, waiting: active.filter((j) => j.waiting).length, doneHour: made.n, sentHour: sent.n, sending,
      leftMs: made.perMs ? Math.round(active.length / made.perMs) : 0, sendMs: sent.perMs ? Math.round(sending / sent.perMs) : 0,
      workMs: avg(s.done.map((d) => d.work)), totalMs: avg(s.done.map((d) => d.at - d.from)), stages,
    };
  }

  async function view() {
    const [s, cards] = await Promise.all([read(), store.getValue('cards', [])]);
    const byId = new Map((Array.isArray(cards) ? cards : []).map((c) => [c.id, c]));
    const counts = { all: s.jobs.length, active: 0, ready: 0, sent: 0, published: 0, rejected: 0, attention: 0, failed: 0, skipped: 0 };
    const jobs = s.jobs.map((j) => {
      const c = byId.get(j.cardId);
      let { stage, message } = j;
      if (stage === 'sent' && c) {
        if (c.status === 'published') { stage = 'published'; message = 'Карточка принята Kaspi'; }
        if (c.status === 'error') { stage = 'rejected'; message = c.kaspiError || 'Kaspi отклонил карточку'; }
      }
      const active = ACTIVE.includes(stage);
      if (active) counts.active += 1; else counts[stage] = (counts[stage] || 0) + 1;
      return {
        id: j.id, url: j.url, nm: j.nm, cardId: c ? c.id : '', stage, stageRu: STAGE_RU[stage] || stage, active, working: active && Number(j.lockUntil) > now() && !j.waiting,
        waiting: Boolean(j.waiting), message, missing: j.missing || [], suggest: stage === 'attention' ? suggested(j) : {}, askForce: Boolean(j.askForce), askDesign: Boolean(j.askDesign), batch: j.batch || 0, updatedAt: j.updatedAt,
        title: (c && c.title) || j.title || '', sku: (c && c.sku) || '', photo: (c && (c.images || [])[0]) || '', isbn: (c && c.isbn) || '',
        category: (c && (c.categoryTitle || c.categoryCode)) || '', resend: Boolean(j.resend), choose: canChoose(j),
        time: { from: j.startedAt || 0, done: active ? 0 : j.doneAt || 0, work: j.workMs || 0, stageAt: active ? j.stageAt || 0 : 0, next: active && j.waiting ? Number(j.lockUntil) || 0 : 0 },
        nkt: c && c.nkt ? { status: c.nkt.status, ntin: c.nkt.ntin || '' } : null,
      };
    });
    return { time: timing(s), paused: s.paused, jobs: jobs.reverse(), counts, batchSize: BATCH };
  }

  // Предложения ИИ — только для полей, которых всё ещё не хватает.
  const suggested = (j) => Object.fromEntries((j.missing || []).filter((m) => (j.suggest || {})[m.code]).map((m) => [m.code, j.suggest[m.code]]));

  // «Дополнить всё с ИИ»: товары с незаполненными полями ещё раз проходят этап attrs.
  async function aiFill() {
    await mutate((s) => {
      for (const j of s.jobs) {
        if (j.stage !== 'attention' || !j.cardId || !(j.missing || []).length) continue;
        Object.assign(j, { stage: 'attrs', message: 'ИИ дополняет поля', tries: 0, waits: 0, lockUntil: 0, waiting: false, batch: 0, updatedAt: now() });
      }
      s.paused = false;
    });
    return view();
  }

  // «Принять предложения ИИ» — у одного товара (id) или у всех.
  async function accept(req, { id = '' } = {}) {
    const jobs = (await read(true)).jobs.filter((j) => j.stage === 'attention' && (!id || j.id === id) && Object.keys(suggested(j)).length);
    if (!jobs.length) throw bad('Предложений ИИ нет');
    const failed = [];
    for (const j of jobs) {
      try { await fix(req, { id: j.id, values: suggested(j), source: 'ai' }); } catch (error) { failed.push(error.message); }
    }
    if (failed.length === jobs.length) throw bad(failed[0]);
    return view();
  }

  // Поля шаблона для формы «Нужно дополнить».
  function template() {
    return { category: tpl.load().category, columns: tpl.load().attributes.map(({ code, title, mandatory, kind, values }) => ({ code, title, mandatory, kind, values })) };
  }

  // Поля категории: «Учебники и пособия» — из Excel-шаблона, остальные — из Kaspi API.
  const isTemplate = (code) => code === tpl.load().category;
  async function fieldsOf(req, code) {
    const { attributes: attrs, partial } = await service.attributesRu(req, code);
    if (isTemplate(code)) return { attrs, columns: tpl.load().attributes };
    if (partial || attrs.some((a) => a.valuesError)) throw new Error('Справочники Kaspi загрузились не полностью');
    return { attrs, columns: tpl.columnsOf(attrs) };
  }

  // Колонки формы «Дополнить» для одного товара.
  async function fields(req, { id }) {
    const job = await jobOf(id);
    const { columns } = await fieldsOf(req, (await service.find(job.cardId)).categoryCode);
    const want = new Set((job.missing || []).map((x) => x.code));
    return { columns: columns.filter((c) => want.has(c.code)) };
  }

  async function categories() {
    return { categories: (await service.bookCategories()).map((c) => ({ code: c.code, title: c.title || c.code })) };
  }

  // Категория, выбранная вручную, пока товар не отправлен. Товар, который ждёт ИИ на этапе категории, больше его не ждёт.
  const canChoose = (j) => Boolean(j.cardId) && (j.stage === 'attention'
    || (j.stage === 'ready' && !(Number(j.lockUntil) > now()))
    || (j.stage === 'category' && (j.waiting || !(Number(j.lockUntil) > now()))));

  async function chooseCategory({ id, ids, category }) {
    const code = String(category || '');
    if (!code) throw bad('Выберите категорию');
    const want = new Set((Array.isArray(ids) ? ids : [id]).filter(Boolean).map(String));
    if (!want.size) throw bad('Отметьте товары');
    const changed = await mutate((s) => {
      const jobs = s.jobs.filter((j) => want.has(j.id) && canChoose(j));
      jobs.forEach((j) => Object.assign(j, { stage: 'category', want: code, cat: '', message: 'Смена категории', tries: 0, waits: 0, lockUntil: 0, waiting: false, batch: 0, sendNow: false, missing: [], suggest: {}, updatedAt: now() }));
      return jobs.length;
    });
    if (!changed) throw bad('Категорию можно менять до отправки в Kaspi');
    return { changed, ...(await view()) };
  }

  // ---------- «Сменить категорию и отправить заново» ----------
  // Kaspi API отвечает только о приёме файла; отказ модерации виден лишь в кабинете, поэтому товары выбирает пользователь.
  async function resendable() {
    const [s, cards] = await Promise.all([read(true), store.getValue('cards', [], { fresh: true })]);
    const busy = new Set(s.jobs.filter((j) => [...ACTIVE, 'ready', 'attention'].includes(j.stage)).map((j) => j.cardId));
    return (Array.isArray(cards) ? cards : []).filter((c) => isTemplate(c.categoryCode) && ['published', 'error'].includes(c.status) && !busy.has(c.id));
  }

  async function resendList() {
    return { max: MAX_LINKS, maxRefill: MAX_REFILL, cards: (await resendable()).reverse().map((c) => ({ id: c.id, title: c.title, sku: c.sku, photo: (c.images || [])[0] || '', status: c.status })) };
  }

  // ids — отмеченные карточки; skus + category — список артикулов, всем одна категория без ИИ.
  async function resend({ ids, skus, category = '', illustrated = false } = {}) {
    const code = String(category || '');
    const byNumber = [...new Set((Array.isArray(skus) ? skus : String(skus || '').split(/[\s,;]+/)).map((x) => String(x).trim().toUpperCase()).filter(Boolean))];
    const want = new Set((Array.isArray(ids) ? ids : []).map(String));
    if (byNumber.length && !code) throw bad('Выберите категорию');
    if (code && !(await service.bookCategories()).some((c) => c.code === code)) throw bad('Такой книжной категории нет в Kaspi');
    const size = want.size + byNumber.length;
    const max = code ? MAX_REFILL : MAX_LINKS;
    if (!size) throw bad(code ? 'Вставьте артикулы' : 'Отметьте товары');
    if (size > max) throw bad(`За раз — до ${max} товаров, сейчас ${size}`);
    const numbers = new Set(byNumber);
    const cards = (await resendable()).filter((c) => want.has(c.id) || numbers.has(String(c.sku).toUpperCase()));
    const found = new Set(cards.map((c) => String(c.sku).toUpperCase()));
    const notFound = byNumber.filter((x) => !found.has(x));
    if (!cards.length) throw bad('Эти товары уже в очереди или изменились — обновите список');
    await mutate((s) => {
      const of = new Set(cards.map((c) => c.id));
      s.jobs = s.jobs.filter((j) => !of.has(j.cardId));
      const fresh = [];
      for (const c of cards) {
        fresh.push({
          id: crypto.randomUUID(), url: c.sourceUrl || '', nm: String(c.sourceId || ''), cardId: c.id, title: c.title, stage: 'category', resend: true, ...(code ? { want: code, direct: true, illustrated: Boolean(illustrated) } : {}), message: 'В очереди', tries: 0, waits: 0, lockUntil: 0, addedAt: now(), updatedAt: now(),
          opts: { design: false, autoSend: false, noIsbn: true }, // фото и описание уже готовы; отправка — только по кнопке
        });
      }
      s.jobs = code ? [...fresh, ...s.jobs] : [...s.jobs, ...fresh]; // без ИИ — вперёд очереди
      s.paused = false;
    });
    return { added: cards.length, notFound, ...(await view()) };
  }

  // categories — отмеченные категории: одна ставится сразу, из нескольких для общего списка ссылок выбирает ИИ.
  // groups [{category, urls}] — ссылки, которым пользователь сам назначил категорию: ИИ для неё не нужен.
  async function enqueue({ urls, categories: chosen = [], groups = [], design: withDesign = true, autoSend = true, noIsbn = true } = {}) {
    const split = (v) => (Array.isArray(v) ? v : String(v || '').split(/\s+/)).map((u) => String(u).trim()).filter(Boolean);
    const allow = [...new Set((Array.isArray(chosen) ? chosen : []).map(String).filter(Boolean))];
    const own = (Array.isArray(groups) ? groups : []).map((g) => ({ want: String((g && g.category) || ''), urls: split(g && g.urls) })).filter((g) => g.urls.length);
    if (own.some((g) => !g.want)) throw bad('Выберите категорию для ссылок');
    const codes = [...allow, ...own.map((g) => g.want)];
    if (codes.length) {
      const known = new Set((await service.bookCategories()).map((c) => c.code));
      if (codes.some((c) => !known.has(c))) throw bad('Такой книжной категории нет в Kaspi — обновите страницу');
    }
    const pick = allow.length === 1 ? { want: allow[0] } : allow.length ? { allow } : {};
    const lines = [...own.flatMap((g) => g.urls.map((url) => ({ url, pick: { want: g.want } }))), ...split(urls).map((url) => ({ url, pick }))];
    if (!lines.length) throw bad('Вставьте ссылки на товары Wildberries');
    if (lines.length > MAX_LINKS) throw bad(`За раз — до ${MAX_LINKS} ссылок, сейчас ${lines.length}`);
    const invalid = [];
    const repeated = [];
    const added = await mutate((s) => {
      invalid.length = 0;
      repeated.length = 0;
      const busy = new Set(s.jobs.filter((j) => [...ACTIVE, 'ready', 'attention'].includes(j.stage)).map((j) => j.nm));
      let n = 0;
      for (const { url, pick: category } of lines) {
        const nm = String(wb.parseNmId(url) || '');
        if (!nm) { invalid.push(url); continue; }
        if (busy.has(nm)) { repeated.push(url); continue; }
        busy.add(nm);
        s.jobs.push({
          id: crypto.randomUUID(), url, nm, cardId: '', stage: 'fetch', message: 'В очереди', tries: 0, waits: 0, lockUntil: 0, addedAt: now(), updatedAt: now(), ...category,
          opts: { design: withDesign !== false, autoSend: autoSend !== false, noIsbn: noIsbn !== false },
        });
        n += 1;
      }
      if (n) s.paused = false;
      return n;
    });
    return { added, invalid, repeated, ...(await view()) };
  }

  async function pause({ paused }) {
    await mutate((s) => { s.paused = Boolean(paused); });
    return view();
  }

  async function clear() {
    const done = new Set((await view()).jobs.filter((j) => ['published', 'skipped', 'failed'].includes(j.stage)).map((j) => j.id));
    await mutate((s) => { s.jobs = s.jobs.filter((j) => !done.has(j.id)); });
    return view();
  }

  // Убрать ссылку из очереди. Сама карточка остаётся в «Копировании карточек».
  async function remove({ id }) {
    await mutate((s) => { s.jobs = s.jobs.filter((j) => j.id !== id); });
    return view();
  }

  async function jobOf(id) {
    const job = (await read(true)).jobs.find((j) => j.id === id);
    if (!job) throw bad('Товар не найден в очереди');
    return job;
  }

  // mode: '' — повторить; 'force' — добавить, хотя товар не похож на книгу; 'no-design' — оставить фото WB.
  async function retry({ id, mode = '' }) {
    const job = await jobOf(id);
    if (ACTIVE.includes(job.stage) && !job.waiting) throw bad('Товар ещё обрабатывается');
    const card = job.cardId ? await service.find(job.cardId).catch(() => null) : null;
    const again = Boolean(job.resend && !job.cat); // повторная отправка: прежний статус карточки ещё не снят
    if (card && !again && ['review', 'published'].includes(card.status)) throw bad('Карточка уже отправлена в Kaspi');
    if (card && !again) {
      await service.patchCard(card.id, (c) => {
        if (c.status === 'error') c.status = 'draft';
        if (mode === 'no-design') keepPhoto(c);
        else if (c.auto && c.auto.cover && c.auto.cover.state === 'error') delete c.auto.cover;
      });
    }
    await setJobs([id], (j) => ({
      stage: !card ? 'fetch' : again ? 'category' : mode === 'no-design' ? 'check' : mode === 'force' ? 'fetch' : 'barcode', message: 'Повтор', tries: 0, waits: 0, lockUntil: 0, waiting: false, batch: 0, solo: false,
      opts: { ...j.opts, ...(mode === 'force' ? { force: true } : {}), ...(mode === 'no-design' ? { design: false } : {}) },
    }));
    return view();
  }

  // Недостающие поля из формы: { code: 'текст' | ['значение', …] } — коды колонок шаблона.
  async function fix(req, { id, values, source = 'manual' }) {
    const job = await jobOf(id);
    if (!['attention', 'ready'].includes(job.stage)) throw bad('Поля можно дополнить, когда товар в «Нужно дополнить»');
    const card = await service.find(job.cardId);
    if (!['draft', 'error'].includes(card.status)) throw bad('Карточка уже отправлена в Kaspi');
    const { attrs, columns } = await fieldsOf(req, card.categoryCode);
    const set = {};
    let isbn = null;
    for (const [code, given] of Object.entries(values && typeof values === 'object' ? values : {})) {
      const col = columns.find((c) => c.code === code);
      const list = (Array.isArray(given) ? given : [given]).map((v) => String(v == null ? '' : v).trim()).filter(Boolean);
      if (!col || !list.length) continue;
      if (col.kind !== 'text' && list.some((v) => !col.values.includes(v))) throw bad(`«${col.title}»: выберите значение из списка`);
      if (/isbn/i.test(code) && /^[\d\sXx-]{10,}$/.test(list[0])) {
        isbn = isbnLib.normalize(list[0]);
        if (!isbn) throw bad('ISBN неверный: проверьте цифры');
        list[0] = isbn;
      }
      const a = tpl.attrOf(col, attrs);
      const v = a ? toAttr(a, list) : list.join(', ');
      if (empty(v)) throw bad(`«${col.title}»: Kaspi не принимает значение «${list.join(', ')}»`);
      set[a ? a.code : code] = v;
    }
    await service.patchCard(card.id, (c) => {
      c.attributes = { ...c.attributes, ...set };
      c.attrSource = { ...c.attrSource, ...Object.fromEntries(Object.keys(set).map((k) => [k, source])) };
      if (isbn) { c.isbn = isbn; c.isbnSource = 'manual'; }
      if (c.status === 'error') c.status = 'draft';
    });
    await setJobs([id], { stage: 'check', message: 'Поля дополнены', tries: 0, lockUntil: 0, missing: [], suggest: {} });
    return view();
  }

  function toAttr(a, list) {
    if (!a.dictionary) return mapping.fit(a, list.join(', '));
    const codes = list.map((v) => mapping.fit({ ...a, multiValued: false }, v)).filter((v) => v != null);
    return a.multiValued ? codes : codes[0];
  }

  // ---------- этапы ----------
  const isGenerated = (c) => c.isbnSource === 'generated';

  async function fetchStage(req, job) {
    const list = await store.getValue('cards', [], { fresh: true });
    let card = list.find((c) => c.id === job.cardId) || list.find((c) => c.source === 'WB' && c.sourceId === job.nm);
    if (card && ['review', 'published'].includes(card.status)) {
      return { stage: 'skipped', cardId: card.id, title: card.title, message: card.status === 'published' ? 'Этот товар уже опубликован на Kaspi' : 'Этот товар уже на проверке Kaspi' };
    }
    if (!card) card = (await service.createFromWb(req, { url: job.url })).card;
    const book = isbnLib.isBookWb(card.wb) || BOOK.test(`${card.title} ${(card.wb && card.wb.subject) || ''}`);
    if (!book && !(job.opts && job.opts.force)) {
      return { stage: 'attention', cardId: card.id, title: card.title, askForce: true, missing: [], message: 'Не похоже на книгу, а раздел — для книг и пособий' };
    }
    const brand = tpl.brand(card.brand);
    const noBrand = brand === tpl.NO_BRAND && card.brand && mapping.norm(card.brand) !== mapping.norm(tpl.NO_BRAND);
    card = await service.patchCard(card.id, (c) => {
      c.brand = brand;
      if (c.status === 'error') c.status = 'draft';
      if (isGenerated(c)) dropIsbn(c);
      if (!(job.opts && job.opts.design)) keepPhoto(c);
    });
    return { stage: 'category', cat: '', cardId: card.id, title: card.title, message: `Скопировано с WB: фото ${card.images.length}${noBrand ? '; бренда нет в списке Kaspi — Noname' : ''}` };
  }

  async function categoryStage(req, job) {
    const card = await service.find(job.cardId);
    if (card.status === 'review' || (card.status === 'published' && !job.resend)) return { stage: 'skipped', message: 'Карточка уже отправлена в Kaspi' };
    let code = job.want || '';
    if (!code) {
      const busy = aiBusy(job);
      if (busy) return busy;
      const pick = await service.suggestCategory(req, { id: card.id, any: Boolean(job.opts && job.opts.force), allow: job.allow || [] });
      if (pick.aiError && job.waits < MAX_AI_WAITS) return waitAi(job, pick.aiError);
      if (!pick.code || pick.by !== 'ai') throw new Error('Категорию подобрать не удалось — выберите её кнопкой «Категория»');
      code = pick.code;
      if (job.resend && code === card.categoryCode) return { stage: 'skipped', cat: code, message: 'Категория уже подходит — заново не отправляем. Если Kaspi отклонил товар, причина другая' };
    }
    const c = await service.setCategory(req, { id: card.id, categoryCode: code, after: job.resend ? keepPhoto : null });
    return { stage: job.resend ? 'attrs' : 'barcode', cat: code, want: '', message: `Категория: ${c.categoryTitle}` };
  }

  // «Без дизайна»: автоматическая обложка (cover-cron) эту карточку тоже не трогает.
  function keepPhoto(c) {
    if (!(c.auto && c.auto.cover && c.auto.cover.url)) c.auto = { ...(c.auto || {}), cover: { state: 'done', at: now() } };
  }

  // Придуманный ISBN в Kaspi не отправляем.
  function dropIsbn(c) {
    for (const [k, v] of Object.entries(c.attributes || {})) if (String(Array.isArray(v) ? v[0] : v) === c.isbn) delete c.attributes[k];
    c.isbn = '';
    c.isbnSource = '';
    if (c.auto && c.auto.notes) delete c.auto.notes.isbn;
  }

  async function barcodeStage(req, job) {
    const before = await service.find(job.cardId);
    let nkt = before.nkt && before.nkt.status === 'found' ? before.nkt : null;
    if (!nkt) {
      try {
        nkt = (await barcodes().find({ id: job.cardId })).nkt;
        if (nkt.status === 'error') throw new Error(nkt.error || 'НКТ не ответил');
      } catch (error) {
        if (job.tries + 1 < MAX_TRIES) throw error;
        return { stage: 'attrs', message: `Штрихкод пока не найден: ${error.message}` }; // без штрихкода карточка всё равно создаётся
      }
    }
    if (nkt.status !== 'found') return { stage: 'attrs', message: nkt.status === 'need_choice' ? 'Похожие штрихкоды есть — выберите в карточке' : 'Штрихкода в НКТ нет' };
    // Штрихкод книги — это её ISBN; берём только при уверенном совпадении: 60–79 % может быть другим изданием.
    const real = /^97[89]/.test(nkt.ntin) && isbnLib.normalize(nkt.ntin);
    if (real && !before.isbn && (['isbn', 'manual'].includes(nkt.source) || Number(nkt.score) >= 0.8)) {
      await service.patchCard(job.cardId, (c) => { if (!c.isbn) { c.isbn = real; c.isbnSource = 'nkt'; } });
    }
    return { stage: 'attrs', message: `Штрихкод ${nkt.ntin}` };
  }

  // Товар уже ждал ИИ, а места всё нет — ждёт дальше, не перечитывая и не переписывая карточки.
  function aiBusy(job) {
    const ms = job.waits && ai.busyFor ? ai.busyFor() : 0;
    if (ms < 10_000) return null;
    const wait = Math.min(10 * 60_000, ms) + Math.round(Math.random() * 10_000);
    return { wait, idle: true, message: queued(wait) };
  }

  async function attrsStage(req, job) {
    const busy = aiBusy(job);
    if (busy) return busy;
    const { attrs, columns } = await fieldsOf(req, (await service.find(job.cardId)).categoryCode);
    const { card, partial } = await service.autoAttributes(req, { id: job.cardId }, { useAi: false, after: (c) => { adopt(c, attrs); known(c, attrs, columns, job.opts || {}); if (job.direct) refill(c, attrs, job); } });
    if (partial && job.tries + 1 < MAX_TRIES) throw new Error('Справочники Kaspi загрузились не полностью');
    const r = await complete(req, card, attrs, columns, Boolean(job.direct));
    const gaps = tpl.rowFor(r.card, attrs, { columns }).missing.filter((m) => m.code !== 'description'); // описание готовит следующий этап
    const aiError = r.error;
    if (gaps.length && aiError && job.waits < MAX_AI_WAITS) return waitAi(job, aiError);
    return { stage: job.resend ? 'check' : 'text', suggest: r.suggest, message: gaps.length ? `Не заполнено: ${gaps.map((m) => m.title).join(', ')}` : 'Поля заполнены' };
  }

  // Раньше поля из формы могли сохраниться под кодом шаблона, которого Kaspi API не знает, — переносим под код API.
  function adopt(c, attrs) {
    if (!isTemplate(c.categoryCode)) return;
    for (const col of tpl.load().attributes) {
      const a = tpl.attrOf(col, attrs);
      const old = (c.attributes || {})[col.code];
      if (!a || a.code === col.code || old === undefined) continue;
      const v = empty(old) ? null : toAttr(a, a.dictionary ? [old].flat().flatMap((x) => String(x).split(/\s*,\s*/)) : [old].flat());
      c.attributes = { ...c.attributes };
      c.attrSource = { ...c.attrSource };
      if (!empty(v)) { c.attributes[a.code] = v; c.attrSource[a.code] = c.attrSource[col.code] || 'manual'; }
      delete c.attributes[col.code];
      delete c.attrSource[col.code];
    }
  }

  // Поля, пустые после переноса с WB: Google Books (точное издание по ISBN) → ИИ, один запрос на товар.
  // → { card, suggest, error }: неуверенные факты в карточку не пишутся, их подтверждает пользователь. ISBN ИИ не спрашиваем.
  // direct — спрашиваем только обязательные пустые поля; нет таких — ИИ не нужен.
  async function complete(req, card, attrs, columns, direct = false) {
    const valueOf = (col) => { const a = tpl.attrOf(col, attrs); return (card.attributes || {})[a ? a.code : col.code]; };
    const todo = (found) => columns.filter((col) => col.mandatory && !/\*(isbn|name)$/i.test(col.code) && !found[col.code]
      && (tpl.rowFor(card, attrs, { columns }).missing.some((m) => m.code === col.code) || (!direct && /\*author$/i.test(col.code) && mapping.isNoAuthor(valueOf(col)))));
    const found = {};
    const suggest = {};
    const sources = {};
    let error = '';
    const optional = direct ? [] : columns.filter((col) => !col.mandatory && empty(valueOf(col)));
    if (!todo(found).length && !optional.length) return { card, suggest, error };
    const book = todo(found).length && card.isbn && !isGenerated(card) ? await isbn.details(card.isbn) : {};
    for (const col of todo(found)) {
      const key = { author: 'author', year: 'year', 'number of pages': 'pages' }[col.code.split('*').pop()];
      const v = key && book[key];
      if (v && (col.kind === 'text' || col.values.includes(v))) { found[col.code] = [v]; sources[col.code] = 'search'; }
    }
    // Все пустые поля — одним запросом к ИИ: обязательные и, если есть уверенный ответ, остальные.
    const left = [...todo(found), ...optional].filter((col) => col.values.length <= AI_VALUES_MAX);
    if (left.length) {
      try {
        const answer = await ai.completeFields(req, { fields: left, wb: { ...card.wb, title: card.title || (card.wb && card.wb.title), brand: (card.wb && card.wb.brand) || card.brand }, isbn: isGenerated(card) ? '' : card.isbn });
        for (const col of left) {
          const x = answer[col.code];
          if (!x) continue;
          const author = /\*author$/i.test(col.code);
          if (author && mapping.isNoAuthor(x.value)) continue;
          if (/pages$/i.test(col.code)) {
            const n = Number((String(x.value[0]).match(/\d+/) || [])[0]);
            if (!(n > 0 && n <= 3000)) continue;
            x.value = [String(n)];
          }
          if (x.sure || SOFT.test(col.code)) { found[col.code] = x.value; sources[col.code] = 'ai'; } else if (!author && col.mandatory) suggest[col.code] = x.value;
        }
      } catch (e) {
        error = e.message;
      }
    }
    if (!Object.keys(found).length) return { card, suggest, error };
    const updated = await service.patchCard(card.id, (c) => {
      if (c.categoryCode !== card.categoryCode) return; // категорию сменили, пока отвечал ИИ
      for (const col of columns) {
        if (!found[col.code]) continue;
        const a = tpl.attrOf(col, attrs);
        const code = a ? a.code : col.code;
        const now1 = (c.attributes || {})[code];
        if (!empty(now1) && !mapping.isNoAuthor(now1)) continue; // пользователь успел заполнить сам
        const v = a ? toAttr(a, found[col.code]) : found[col.code].join(', ');
        if (empty(v)) continue;
        c.attributes = { ...c.attributes, [code]: v };
        c.attrSource = { ...c.attrSource, [code]: sources[col.code] };
      }
    });
    return { card: updated, suggest, error };
  }

  // «Иллюстрации: да» ставится только по галочке пользователя; «17x1 см» — ошибка WB (высота 1 см), такой формат не отправляем.
  function refill(c, attrs, job) {
    c.attributes = { ...c.attributes };
    c.attrSource = { ...c.attrSource };
    const pictures = job.illustrated && attrs.find((a) => a.mandatory && /illustrations/i.test(a.code));
    if (pictures && empty(c.attributes[pictures.code])) {
      const v = mapping.fit(pictures, 'Да');
      if (!empty(v)) { c.attributes[pictures.code] = v; c.attrSource[pictures.code] = 'manual'; }
    }
    for (const a of attrs) {
      if (!a.mandatory && /\*size$/i.test(a.code) && /^\d+\s*[xх×]\s*1\s*см$/i.test(String(c.attributes[a.code] || ''))) { delete c.attributes[a.code]; delete c.attrSource[a.code]; }
    }
  }

  // Поля, значение которых уже известно из карточки; ничего не придумывается.
  function known(c, attrs, columns, opts) {
    const put = (re, title, value, source) => {
      const col = columns.find((x) => re.test(x.code)) || columns.find((x) => title.test(x.title));
      const a = col && tpl.attrOf(col, attrs);
      const code = a ? a.code : col && col.code;
      if (!code || !value || col.kind !== 'text' || !empty((c.attributes || {})[code])) return;
      c.attributes = { ...c.attributes, [code]: a && a.multiValued ? [value] : value };
      c.attrSource = { ...c.attrSource, [code]: source };
    };
    const wbBrand = String((c.wb && c.wb.brand) || '').trim(); // у книг WB пишет в «Бренд» издательство
    put(/\*name$/i, /^название книги/i, String(c.title || '').slice(0, 255), 'wb');
    put(/\*publisher$/i, /^издательство/i, wbBrand, 'wb');
    put(/\*isbn$/i, /isbn/i, c.isbn || (opts.noIsbn ? NO_ISBN : ''), 'isbn');
  }

  async function textStage(req, job) {
    const busy = aiBusy(job);
    if (busy) return busy;
    try {
      const r = await service.autoDescription(req, { id: job.cardId });
      return { stage: 'cover', message: r.skipped ? 'Описание уже готово' : 'Описание KZ + RU готово' };
    } catch (error) {
      if (isQuota(error) && job.waits < MAX_AI_WAITS) return waitAi(job, error.message);
      if (job.tries + 1 < MAX_TRIES) throw error;
      return { stage: 'cover', message: 'Описание осталось с WB: ИИ не ответил' };
    }
  }

  async function coverStage(req, job) {
    if (!(job.opts && job.opts.design)) return { stage: 'check', message: 'Фото WB без дизайна' };
    const r = await service.coverNow(req, { id: job.cardId });
    if (r.done) return { stage: 'check', message: 'Обложка готова' };
    if (r.wait && job.waits < MAX_WAITS) {
      if (!r.error) return { wait: r.wait, message: 'Обложка уже рисуется' };
      const wait = coverWait(job.waits || 0, r.wait);
      return { wait, rate: r.rate, message: `Дизайн ждёт ИИ — продолжится сам ${wait < 90_000 ? 'через минуту' : `через ${Math.round(wait / 60_000)} мин`}` };
    }
    if (!r.final && !r.wait) throw new Error(`Дизайн: ${r.error}`);
    return { stage: 'attention', askDesign: true, missing: [], message: `Дизайн не получился: ${r.error || 'ИИ не отвечает'}` };
  }

  async function checkStage(req, job) {
    await service.repairSkus({ id: job.cardId });
    const { attrs, columns } = await fieldsOf(req, (await service.find(job.cardId)).categoryCode);
    const card = await adopted(job.cardId, attrs);
    const { missing } = tpl.rowFor(card, attrs, { columns });
    if (missing.length) return { stage: 'attention', missing, message: `Заполните: ${missing.map((m) => m.title).join(', ')}` };
    return { stage: 'ready', missing: [], message: job.resend ? 'Ждёт кнопки отправки' : 'Ждёт отправки партией' };
  }

  async function adopted(id, attrs) {
    const card = await service.find(id);
    const old = isTemplate(card.categoryCode) && tpl.load().attributes.some((col) => { const a = tpl.attrOf(col, attrs); return a && a.code !== col.code && (card.attributes || {})[col.code] !== undefined; });
    return old ? service.patchCard(id, (c) => adopt(c, attrs)) : card;
  }

  const RUN = { fetch: fetchStage, category: categoryStage, barcode: barcodeStage, attrs: attrsStage, text: textStage, cover: coverStage, check: checkStage };

  // ---------- партии ----------
  // Партия уходит, когда готовы 7 товаров; неполная — когда больше ничего скоро не подойдёт.
  function nextBatch(s) {
    const ready = s.jobs.filter((j) => j.stage === 'ready' && (j.opts.autoSend || j.sendNow) && !(Number(j.lockUntil) > now()));
    if (!ready.length) return [];
    if (ready[0].solo) return [ready[0]];
    const group = ready.filter((j) => !j.solo).slice(0, BATCH);
    const soon = s.jobs.some((j) => ACTIVE.includes(j.stage) && !(j.waiting && Number(j.lockUntil) > now() + SOON_MS));
    return group.length === BATCH || !soon || group.some((j) => j.sendNow) ? group : [];
  }

  async function sendBatch(req, origin) {
    const before = await read(true);
    if (before.paused || !nextBatch(before).length) return false;
    const claim = await mutate((s) => {
      const group = s.paused ? [] : nextBatch(s);
      if (!group.length) return null;
      s.batchNo += 1;
      group.forEach((j) => Object.assign(j, { batch: s.batchNo, lockUntil: now() + LOCK_MS, message: 'Отправляется в Kaspi', updatedAt: now() }));
      return { no: s.batchNo, jobs: structuredClone(group) };
    });
    if (!claim) return false;
    const { no, jobs } = claim;
    const of = (ids) => jobs.filter((j) => ids.includes(j.cardId)).map((j) => j.id);
    let invalid = [];
    try {
      const own = jobs.filter((j) => isTemplate(j.cat));
      const attrs = own.length ? (await service.attributesRu(req, tpl.load().category)).attributes : [];
      for (const j of own) await adopted(j.cardId, attrs).catch(() => null); // удалённую карточку отметит publishBatch
      const r = await service.publishBatch(req, { ids: jobs.map((j) => j.cardId), origin, maxPhotos: tpl.MAX_PHOTOS });
      invalid = r.invalid;
      await setJobs(of(r.sent), { stage: 'sent', message: `Партия ${no}: отправлено в Kaspi`, lockUntil: 0, sendNow: false, solo: false });
      if (r.sent.length) await mutate((s) => { s.sentLog.push({ at: now(), n: r.sent.length }); });
      console.log(`[cards] массово: партия ${no}, отправлено ${r.sent.length}, код ${r.code || '—'}`);
    } catch (error) {
      console.warn(`[cards] массово: партия ${no}`, error.message);
      invalid = error.invalid || [];
      const ids = error.sent ? of(error.sent) : jobs.filter((j) => !invalid.some((x) => x.id === j.cardId)).map((j) => j.id);
      // Kaspi отклонил запрос целиком: по одному видно, какой товар виноват.
      const refused = error.status >= 400 && error.status < 500 && ![401, 403, 429].includes(error.status);
      await setJobs(ids, (j) => {
        const tries = (j.tries || 0) + 1;
        const back = { batch: 0, tries };
        if (refused && jobs.length > 1) return { ...back, tries: 0, solo: true, lockUntil: 0, message: 'Kaspi отклонил партию — отправляем по одному' };
        if (refused || tries >= MAX_TRIES) return { ...back, stage: 'attention', missing: [], lockUntil: 0, message: error.message };
        return { ...back, lockUntil: now() + 2 * 60_000, message: `Повтор отправки: ${error.message}` };
      });
    }
    for (const x of invalid) {
      await setJobs(of([x.id]), x.already
        ? { stage: 'sent', message: 'Уже отправлено в Kaspi', lockUntil: 0, batch: 0 }
        : { stage: 'attention', missing: [], lockUntil: 0, batch: 0, message: x.errors.map((e) => e.message).join('; ') });
    }
    return true;
  }

  // limit — только первые N: после смены категории сначала проверяем несколько товаров.
  async function sendReady({ limit = 0, ids = null } = {}) {
    const marked = Array.isArray(ids) ? new Set(ids.map(String)) : null; // только отмеченные
    await mutate((s) => {
      s.paused = false;
      const ready = s.jobs.filter((j) => j.stage === 'ready' && (!marked || marked.has(j.id)));
      (Number(limit) > 0 ? ready.slice(0, Number(limit)) : ready).forEach((j) => { Object.assign(j, { sendNow: true, lockUntil: 0 }); });
    });
    return view();
  }

  // ---------- исполнитель ----------
  const hasWork = (s) => !s.paused && (nextBatch(s).length > 0 || s.jobs.some((j) => ACTIVE.includes(j.stage) && !(Number(j.lockUntil) > now())));

  async function step(req, { origin, budgetMs = BUDGET_MS } = {}) {
    if (!hasWork(await read(true))) return { idle: true, steps: 0 };
    const by = crypto.randomUUID();
    let mine = false;
    await updateValue(store, 'mass-runner', null, (v) => {
      mine = !(v && Number(v.until) > now());
      return mine ? { until: now() + LEASE_MS, by } : v;
    });
    if (!mine) return { busy: true, steps: 0 };
    const started = now();
    const left = () => budgetMs - (now() - started);
    const running = { fetch: 0, cover: 0 };
    const limit = { fetch: 3, cover: 6 }; // артикулы при этом не повторяются: freeSku в service.js
    let steps = 0;
    let sending = null;

    const canStart = (stage) => left() > STAGE_MAX_MS[stage] && !(running[stage] >= limit[stage]);
    const candidate = (s) => (s.paused ? null : s.jobs.find((x) => ACTIVE.includes(x.stage) && !(Number(x.lockUntil) > now()) && canStart(x.stage)));
    let released = false;
    const release = () => {
      released = true;
      return updateValue(store, 'mass-runner', null, (v) => (v && v.by === by ? { until: 0, by } : v)).catch(() => {});
    };
    const take = async () => {
      if (!released && budgetMs > 2 * HANDOVER_MS && left() < HANDOVER_MS) await release();
      if (released) return null;
      if (!candidate(await read(true))) return null; // нечего брать — без лишней записи в хранилище
      return mutate((s) => {
        const j = candidate(s);
        if (!j) return null;
        if (!j.startedAt || j.doneAt) Object.assign(j, { startedAt: now(), doneAt: 0, workMs: 0, times: {} });
        Object.assign(j, { lockUntil: now() + LOCK_MS, waiting: false, stageAt: now() });
        return structuredClone(j);
      });
    };

    // Один товар идёт по этапам подряд: результат этапа и начало следующего — одна запись в очередь.
    async function runOne(first) {
      let job = first;
      while (job) {
        const { stage } = job;
        let next;
        const begun = now();
        try {
          const r = await RUN[stage](req, job);
          if (r.rate) limit.cover = Math.max(1, Math.floor(limit.cover / 2)); // ИИ просит реже — до конца запуска рисуем меньше сразу
          if (r.wait) {
            next = { message: r.message, waits: (job.waits || 0) + (r.idle ? 0 : 1), lockUntil: now() + r.wait, waiting: true };
          } else {
            next = { askForce: false, askDesign: false, ...r, tries: 0, waits: 0, lockUntil: 0, waiting: false };
          }
        } catch (error) {
          const tries = (job.tries || 0) + 1;
          console.warn(`[cards] массово: ${job.nm} ${stage}`, error.message);
          next = tries >= MAX_TRIES
            ? { stage: job.cardId ? 'attention' : 'failed', message: error.message, missing: [], tries, lockUntil: 0 }
            : { message: `Повтор ${tries}: ${error.message}`, tries, lockUntil: now() + 5_000 * tries };
        }
        const spent = now() - begun;
        if (stage in running) running[stage] -= 1;
        const go = !next.lockUntil && ACTIVE.includes(next.stage) && canStart(next.stage);
        if (go && next.stage in running) running[next.stage] += 1;
        let following = null;
        try {
          following = await mutate((s) => {
            const j = s.jobs.find((x) => x.id === job.id);
            if (!j) return null; // удалён пользователем
            Object.assign(j, next, { updatedAt: now(), workMs: (j.workMs || 0) + spent, times: { ...j.times, [stage]: ((j.times || {})[stage] || 0) + spent } });
            if (['ready', 'attention'].includes(j.stage)) {
              j.doneAt = now();
              s.done.push({ at: j.doneAt, from: j.startedAt || begun, work: j.workMs, times: j.times });
            }
            if (!go || s.paused) return null;
            j.lockUntil = now() + LOCK_MS;
            j.stageAt = now();
            return structuredClone(j);
          });
        } finally {
          if (go && !following && next.stage in running) running[next.stage] -= 1;
        }
        steps += 1;
        job = following;
        if (!job) trySend();
      }
    }

    // Отправка идёт одна за раз и не останавливает обработку остальных.
    const trySend = () => {
      if (!sending && left() > SEND_MAX_MS) {
        sending = sendBatch(req, origin).catch((e) => { console.warn('[cards] массово: отправка', e.message); return false; }).finally(() => { sending = null; });
      }
      return sending;
    };

    let picking = Promise.resolve(); // выбор задания — строго по очереди, иначе пределы running не работают
    const pick = () => {
      picking = picking.then(take, take).then((j) => { if (j && j.stage in running) running[j.stage] += 1; return j; });
      return picking;
    };
    let busy = 0;
    async function worker() {
      for (;;) {
        busy += 1;
        const job = await pick().catch((e) => { busy -= 1; throw e; });
        if (job) {
          try { await runOne(job); } finally { busy -= 1; }
          continue;
        }
        busy -= 1;
        if (released || !busy || left() < Math.min(...Object.values(STAGE_MAX_MS))) return;
        await new Promise((r) => { setTimeout(r, pollMs); }); // другой исполнитель скоро освободит следующий этап
      }
    }
    const work = async () => {
      await Promise.all(Array.from({ length: WORKERS }, worker));
      while (left() > SEND_MAX_MS && await (sending || trySend())) { /* остальные партии */ }
      if (sending) await sending;
    };
    try {
      await (store.quiet ? store.quiet(work) : work());
    } finally {
      if (!released) await release();
    }
    return { steps, more: hasWork(await read(true)) };
  }

  // ---------- файлы ----------
  async function save(name, data, contentType) {
    if (putFile) return putFile(name, data, contentType);
    if (!images.blobConfigured()) throw Object.assign(new Error('Vercel Blob не подключён — файл негде сохранить'), { code: 'not_configured' });
    const { put } = require('@vercel/blob');
    return (await put(`cards/mass/${crypto.randomUUID()}/${name}`, data, { access: 'public', contentType, addRandomSuffix: false })).url;
  }

  // xlsm — заполненный шаблон; zip — шаблон + images/<артикул>/1…5.jpg, как просит кабинет (партия = batch).
  async function file(req, { kind = 'xlsm', batch = 0, origin }) {
    const v = await view();
    const jobs = v.jobs.slice().reverse().filter((j) => j.cardId && (batch ? j.batch === Number(batch) : ['ready', 'sent', 'published', 'rejected'].includes(j.stage)));
    if (!jobs.length) throw bad('Пока нет готовых товаров');
    if (kind === 'zip' && jobs.length > BATCH) throw bad('ZIP с фото — по одной партии');
    const { attributes: attrs } = await service.attributesRu(req, tpl.load().category);
    const cards = [];
    for (const j of jobs) {
      const { card } = await service.view(j.cardId, origin);
      if (isTemplate(card.categoryCode)) cards.push(card);
    }
    if (!cards.length) throw bad('Excel-шаблон есть только для «Учебники и пособия», а таких товаров здесь нет');
    const xlsm = tpl.fill(cards.map((c) => tpl.rowFor(c, attrs).row));
    const suffix = batch ? `-partiya-${Number(batch)}` : '';
    if (kind !== 'zip') return { url: await save(`kaspi-shablon${suffix}.xlsm`, xlsm, 'application/vnd.ms-excel.sheet.macroEnabled.12'), count: cards.length };
    const files = [{ name: tpl.FILE_NAME, data: xlsm, store: true }];
    for (const c of cards) {
      const urls = await service.templatePhotos(c, { origin, max: tpl.MAX_PHOTOS });
      const photos = await Promise.all(urls.map(async (u) => images.toJpeg(await design.downloadImage(u))));
      photos.forEach((data, i) => files.push({ name: `images/${c.sku}/${i + 1}.jpg`, data, store: true }));
    }
    return { url: await save(`kaspi${suffix}.zip`, zip.write(files), 'application/zip'), count: cards.length };
  }

  return { accept, aiFill, categories, chooseCategory, clear, enqueue, fields, file, fix, resend, resendList, pause, remove, retry, sendReady, step, template, view, __test: { nextBatch } };
}

module.exports = { BATCH, NO_ISBN, createMassService };
