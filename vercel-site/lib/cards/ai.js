'use strict';

// AI helpers through the Google Gemini API (key: GEMINI_API_KEY) — the cheapest current
// Flash-Lite model. Every helper has a deterministic fallback (WB transfer, keywords), so the
// section keeps working without AI; errors are reported as one short line «AI недоступен…».

const cr = require('./copyright');
const dahl = require('./dahl');
const groq = require('./groq');

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models';
// First available wins; GEMINI_MODEL overrides. A model that answers 404 is skipped and remembered.
const MODELS = [String(process.env.GEMINI_MODEL || '').trim(), 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite'].filter(Boolean);

function apiKey() {
  return String(process.env.GEMINI_API_KEY || '').trim();
}

// After a refusal (no key / bad key / quota) remember it for a while, so every card does not
// wait for the same refusal again.
const DOWN = globalThis.__GB_CARDS_AI_DOWN || (globalThis.__GB_CARDS_AI_DOWN = { until: 0, reason: '', model: '' });

// Paid key of another tariff (GEMINI_API_KEY_PAID): card texts only, and only when the free limit is over. The cheapest model first.
const PAID = { until: 0, reason: '', model: '' };
const PAID_MODELS = ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'];
const paidKey = () => String(process.env.GEMINI_API_KEY_PAID || '').trim();

function friendly(status, message) {
  if (status === 429 || /quota|RESOURCE_EXHAUSTED/i.test(message)) return 'AI недоступен: исчерпан лимит Gemini';
  if (status === 400 && /API key/i.test(message)) return 'AI недоступен: неверный GEMINI_API_KEY';
  if (status === 401 || status === 403) return 'AI недоступен: нет доступа к Gemini API';
  return `AI недоступен: ошибка Gemini ${status}`;
}

async function callModel(key, model, system, user, { maxTokens, timeout, signal, json }) {
  const r = await fetch(`${GEMINI}/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: maxTokens, ...(json ? { responseMimeType: 'application/json' } : {}) },
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
  });
  const body = await r.json().catch(() => ({}));
  return { r, body };
}

// A model that is overloaded (5xx), out of quota (429), silent or unknown (404) is put at the end of
// the queue for a while: the next request starts with a model that works.
// day: the daily quota is over; checked again every 10 minutes, so paid billing starts working without a redeploy.
const COOL_MS = { missing: 60 * 60_000, day: 10 * 60_000, quota: 60_000, busy: 30_000 };

function cooling(state) {
  return state.cool || (state.cool = {});
}

function modelOrder(state, models) {
  const cool = cooling(state);
  const t = Date.now();
  const rest = (m) => (cool[m] && cool[m].until > t ? cool[m] : null);
  const list = [...new Set(models)].filter((m) => !(rest(m) && rest(m).why === 'missing'));
  return [...list.filter((m) => !rest(m)), ...list.filter((m) => rest(m))];
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// req is unused (kept for the call sites); json: ask Gemini for a JSON answer.
// timeout is the limit for the WHOLE call, retries included; attemptTimeout — for one request.
// Overload (503) is frequent and short: the next model is asked at once, then a second round after a pause.
async function geminiChat(req, system, user, { maxTokens = 2000, timeout = 20000, attemptTimeout = Math.max(12_000, timeout / 2), signal, json = false, paid = false } = {}) {
  const key = paid ? paidKey() : apiKey();
  const state = paid ? PAID : DOWN;
  const list = paid ? PAID_MODELS : MODELS;
  if (!key) throw new Error('AI недоступен: нет ключа GEMINI_API_KEY');
  if (state.until > Date.now()) throw new Error(state.reason);
  const deadline = Date.now() + timeout;
  const cool = (model, why) => { cooling(state)[model] = { why, until: Date.now() + COOL_MS[why] }; };
  let lastReason = '';
  for (let round = 0; round < 2; round += 1) {
    if (round) {
      if (deadline - Date.now() < 3000) break;
      await sleep(800);
    }
    const models = modelOrder(state, list);
    let quota = 0;
    let daily = 0;
    let quotaReason = '';
    for (const model of models) {
      const left = deadline - Date.now();
      if (signal && signal.aborted) throw new Error('AI недоступен: запрос отменён');
      if (left < 1000) break;
      let res;
      try {
        res = await callModel(key, model, system, user, { maxTokens, timeout: Math.round(Math.min(left, attemptTimeout)), signal, json });
      } catch (error) {
        if (signal && signal.aborted) throw new Error(`AI недоступен: Gemini не ответил за ${Math.round(timeout / 1000)} с`);
        const slow = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
        lastReason = slow ? `AI недоступен: Gemini не ответил за ${Math.round(timeout / 1000)} с` : 'AI недоступен: нет связи с Gemini';
        console.warn(`[cards] Gemini ${model}: ${slow ? 'нет ответа вовремя' : 'нет связи'} — следующая модель`);
        cool(model, 'busy');
        continue;
      }
      const { r, body } = res;
      if (r.status === 404) { cool(model, 'missing'); continue; } // not available for this key
      if (!r.ok) {
        const message = String((body.error && (body.error.message || body.error.status)) || '');
        const reason = friendly(r.status, message);
        const limits = ((body.error && body.error.details) || []).flatMap((d) => (d && d.violations) || []).map((v) => v.quotaId).filter(Boolean); // per minute or per day
        console.warn(`[cards] Gemini ${model} ${r.status}: ${limits.length ? limits.join(', ') : message.slice(0, 200)}`);
        if (r.status === 429) { quota += 1; quotaReason = reason; lastReason = reason; const day = limits.some((q) => /PerDay/i.test(q)); if (day) daily += 1; cool(model, day ? 'day' : 'quota'); continue; }
        if (r.status >= 500) { lastReason = 'AI недоступен: Gemini перегружен, попробуйте через минуту'; cool(model, 'busy'); continue; }
        if ([400, 401, 403].includes(r.status)) Object.assign(state, { until: Date.now() + 10 * 60_000, reason });
        throw new Error(reason);
      }
      const parts = (body.candidates && body.candidates[0] && body.candidates[0].content && body.candidates[0].content.parts) || [];
      const text = parts.map((p) => p.text || '').join('').trim();
      if (!text) { lastReason = 'AI недоступен: пустой ответ Gemini'; continue; }
      state.model = model;
      delete cooling(state)[model];
      if (paid) {
        const u = body.usageMetadata || {};
        console.log(`[cards] ответил платный Gemini ${model}: вход ${u.promptTokenCount || 0}, выход ${(u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0)} токенов`);
      }
      return text;
    }
    const available = modelOrder(state, list).length;
    if (!available) break;
    if (quota >= available) { // every model is out of quota: no point in asking again right away
      Object.assign(state, { until: Date.now() + (daily >= available ? COOL_MS.day : COOL_MS.quota), reason: quotaReason });
      throw new Error(quotaReason);
    }
  }
  throw new Error(lastReason || 'AI недоступен: модель Gemini Flash-Lite не найдена');
}

// Gemini, then (only with dahl: true) the reserve AIs within the same total time: the paid Gemini key, Groq, Agnes AI, then Dahl.
// Agnes goes first: it answers in seconds, while the free Dahl is often full or silent until the time is over.
// dahl: true is for product cards only: buyers' reviews and messages must never go to the reserve AIs.
const AGNES_MS = 14_000;

async function chat(req, system, user, { dahl: allowReserve = false, agnesTimeout = AGNES_MS, ...opts } = {}) {
  const deadline = Date.now() + (opts.timeout || 20000);
  const reserve = allowReserve && (Boolean(String(process.env.AGNES_API_KEY || '').trim()) || Boolean(paidKey()) || groq.configured() || dahl.configured());
  const left = () => deadline - Date.now();
  const stop = () => left() < 3000 || Boolean(opts.signal && opts.signal.aborted);
  const reasons = [];
  try {
    // a silent Gemini must leave agnesTimeout for the reserve
    const own = reserve ? { ...opts, timeout: Math.max(8000, (opts.timeout || 20000) - agnesTimeout) } : opts;
    return await geminiChat(req, system, user, own);
  } catch (error) {
    if (!reserve || stop()) throw error;
    reasons.push(error.message);
  }
  if (paidKey()) {
    try {
      return await geminiChat(req, system, user, { ...opts, timeout: Math.max(5000, left() - agnesTimeout), paid: true });
    } catch (error) {
      reasons.push(error.message.replace(/^AI недоступен: /, 'платный ключ: '));
    }
  }
  if (groq.configured() && !stop()) {
    try {
      return await groq.chat(system, user, { maxTokens: opts.maxTokens, timeout: left(), signal: opts.signal });
    } catch (error) {
      reasons.push(error.message);
    }
  }
  if (String(process.env.AGNES_API_KEY || '').trim() && !stop()) {
    const design = require('./design'); // lazy: sharp is heavy
    const t = Date.now();
    try {
      const out = await design.agnesChat(system, user, { maxTokens: opts.maxTokens, timeout: left(), temperature: 0.2 });
      console.log(`[cards] ${reasons[0]} — ответил запасной Agnes AI за ${Date.now() - t}ms`);
      return out;
    } catch (error) {
      console.warn(`[cards] запасной Agnes AI: ${error.message}`);
      reasons.push(error.message);
    }
  }
  if (dahl.configured() && !stop()) {
    try {
      return await dahl.chat(system, user, { maxTokens: opts.maxTokens, timeout: left(), signal: opts.signal });
    } catch (error) {
      reasons.push(error.message);
    }
  }
  throw new Error(reasons.join('; '));
}

// How long until some text AI can take a card text, 0 — now. Dahl is not counted: its free places open at random.
function busyFor() {
  const until = (t) => Math.max(0, t - Date.now());
  const waits = [apiKey() ? until(DOWN.until) : Infinity, paidKey() ? until(PAID.until) : Infinity, groq.waitMs()];
  if (String(process.env.AGNES_API_KEY || '').trim()) waits.push(require('./design').agnesTextWait());
  const ms = Math.min(...waits);
  return Number.isFinite(ms) ? ms : 0;
}

function aiStatus() {
  if (!apiKey()) return 'AI недоступен: нет ключа GEMINI_API_KEY';
  return DOWN.until > Date.now() ? DOWN.reason : `Gemini${DOWN.model ? ` (${DOWN.model})` : ''}`;
}

function extractJson(text) {
  const s = String(text || '');
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : s;
  const start = body.search(/[[{]/);
  if (start < 0) throw new Error('AI не вернул JSON');
  const open = body[start];
  const close = open === '{' ? '}' : ']';
  const end = body.lastIndexOf(close);
  return JSON.parse(body.slice(start, end + 1));
}

// ---------- text helpers ----------

const STOP = new Set(['для', 'и', 'в', 'на', 'с', 'по', 'от', 'до', 'из', 'к', 'о', 'об', 'лет', 'год', 'книга', 'книги', 'шт', 'the', 'a', 'of']);

function words(text) {
  return String(text || '').toLowerCase().replace(/ё/g, 'е').match(/[a-zа-яәіңғүұқөһ0-9]{3,}/gi) || [];
}

function stems(text) {
  return [...new Set(words(text).filter((w) => !STOP.has(w)).map((w) => w.slice(0, 5)))];
}

function overlap(a, b) {
  if (!a.length || !b.length) return 0;
  const sb = new Set(b);
  const hit = a.filter((x) => sb.has(x)).length;
  return hit / Math.max(1, Math.min(a.length, b.length));
}

function optionsText(options) {
  return (options || []).map((o) => `${o.name}: ${o.value}`).join('\n');
}

function isBook(wb) {
  return /книг|книж/i.test(`${wb.subject} ${wb.subjectRoot}`);
}

// ---------- category ----------

const BOOK_CAT = /book|книг|литератур|энциклопед|учебн|словар|комикс|манга|сказк|азбук|букварь|пособи/i;
const COLORING_CAT = /coloring|colouring|раскраск/i;
const KIDS_HINT = /малыш|детск|для детей|ребен|ребён|дошкол|школьник|сказк|\b[0-9]\s*\+|от [0-9] лет/i;

// For a WB book only Kaspi book categories are candidates; colouring books only when the
// WB title says «раскраска». Falls back to all categories if Kaspi has no book categories.
function candidatePool(categories, wb) {
  if (!isBook(wb)) return categories;
  const wantsColoring = /раскраск/i.test(`${wb.title}`);
  const pool = categories.filter((c) => {
    const text = `${c.code} ${c.title}`;
    if (COLORING_CAT.test(text)) return wantsColoring;
    return BOOK_CAT.test(text);
  });
  return pool.length ? pool : categories;
}

function rankCategories(categories, wb, limit = 30) {
  const target = stems(`${wb.title} ${wb.subject} ${optionsText((wb.options || []).filter((o) => /жанр|тематик|тип|назначен|вид/i.test(o.name)))}`);
  const pool = candidatePool(categories, wb);
  const kids = KIDS_HINT.test(`${wb.title} ${optionsText(wb.options)}`);
  return pool
    .map((c) => {
      const text = `${c.title} ${c.code}`;
      const cs = stems(text);
      let score = overlap(cs, target);
      if (wb.subject && stems(wb.subject).some((s) => cs.includes(s))) score += 0.5;
      if (isBook(wb) && kids && /kids|детск/i.test(text)) score += 1;
      if (isBook(wb) && /раскраск/i.test(wb.title || '') && COLORING_CAT.test(text)) score += 2;
      return { ...c, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function learnedMatch(learned, wb) {
  const target = stems(`${wb.title} ${wb.subject}`);
  let best = null;
  for (const l of learned || []) {
    if (l.subject && wb.subject && l.subject !== wb.subject) continue;
    const s = overlap(l.stems || [], target);
    if (!best || s > best.score) best = { ...l, score: s };
  }
  return best && best.score >= 0.3 ? best : null;
}

async function pickCategory(req, { categories, wb, learned }) {
  const mine = learnedMatch(learned, wb);
  if (mine && mine.score >= 0.5 && categories.some((c) => c.code === mine.category)) {
    return { code: mine.category, by: 'learned' };
  }
  const top = rankCategories(categories, wb);
  const pool = new Set(candidatePool(categories, wb).map((c) => c.code));
  if (mine) {
    const c = categories.find((x) => x.code === mine.category);
    if (c && !top.some((x) => x.code === c.code)) top.unshift({ ...c, score: 99 });
  }
  if (!top.length) return { code: '', by: 'none' };
  try {
    const answer = await chat(req,
      'Ты подбираешь категорию Kaspi.kz для товара. Отвечай только JSON {"code":"<код категории из списка>"} без пояснений.',
      [
        `Товар с Wildberries:\nНазвание: ${wb.title}\nПредмет WB: ${wb.subject} / ${wb.subjectRoot}\nБренд: ${wb.brand}`,
        `Характеристики:\n${optionsText(wb.options).slice(0, 2500)}`,
        `Описание: ${String(wb.description || '').slice(0, 1200)}`,
        mine ? `Пользователь раньше выбирал для похожего товара категорию ${mine.category} — предпочти её, если она подходит.` : '',
        `Кандидаты (code — title):\n${top.map((c) => `${c.code} — ${c.title}`).join('\n')}`,
      ].filter(Boolean).join('\n\n'), { maxTokens: 200, timeout: 28_000, json: true, dahl: true });
    const code = String(extractJson(answer).code || '');
    if (categories.some((c) => c.code === code) && (pool.has(code) || (mine && code === mine.category))) return { code, by: 'ai' };
  } catch (error) {
    console.warn('cards ai category', error.message);
    return { code: top[0].code, by: 'keywords', aiError: error.message };
  }
  return { code: top[0].code, by: 'keywords' };
}

// ---------- attributes ----------

function coerce(attr, raw) {
  if (raw == null || raw === '') return null;
  const arr = Array.isArray(raw) ? raw : attr.multiValued && typeof raw === 'string' && attr.dictionary ? raw.split(/\s*[;,]\s*/) : [raw];
  const one = (v) => {
    if (attr.dictionary) {
      const s = String(v).trim().toLowerCase();
      const hit = attr.values.find((x) => x.code.toLowerCase() === s) || attr.values.find((x) => x.name.toLowerCase() === s);
      return hit ? hit.code : null;
    }
    if (['number', 'integer', 'double', 'float'].includes(attr.type)) {
      const m = String(v).replace(',', '.').match(/-?\d+(?:\.\d+)?/);
      return m ? Number(m[0]) : null;
    }
    if (attr.type === 'boolean') {
      if (v === true || /^(true|да|yes|1)$/i.test(String(v).trim())) return true;
      if (v === false || /^(false|нет|no|0)$/i.test(String(v).trim())) return false;
      return null;
    }
    const s = String(v).trim();
    return s || null;
  };
  const vals = arr.map(one).filter((v) => v != null);
  if (!vals.length) return null;
  return attr.multiValued ? [...new Set(vals)] : vals[0];
}

function heuristicAttributes(attrs, wb) {
  const out = {};
  const opts = (wb.options || []).map((o) => ({ ...o, s: stems(o.name) }));
  for (const a of attrs) {
    const as = stems(a.title);
    let best = null;
    for (const o of opts) {
      const sc = overlap(o.s, as);
      if (sc > 0.5 && (!best || sc > best.sc)) best = { o, sc };
    }
    if (/бренд|brand|издательств/i.test(a.title) && wb.brand) best = best || { o: { value: wb.brand } };
    if (best) {
      const v = coerce(a, best.o.value);
      if (v != null) out[a.code] = v;
    }
  }
  return out;
}

async function fillAttributes(req, { attrs, wb, heuristic = true }) {
  const base = heuristic ? heuristicAttributes(attrs, wb) : {};
  if (!attrs.length) return { values: base, by: 'none' };
  const spec = attrs.map((a) => ({
    code: a.code,
    title: a.title,
    type: a.type,
    mandatory: a.mandatory,
    multiValued: a.multiValued,
    allowed: a.dictionary ? a.values.slice(0, 150).map((v) => (v.code === v.name ? v.code : `${v.code}=${v.name}`)) : undefined,
  }));
  try {
    const answer = await chat(req,
      'Ты заполняешь характеристики карточки Kaspi.kz по данным Wildberries. Верни только JSON-объект {"<code атрибута>": значение}. '
      + 'Для атрибутов с allowed используй ТОЛЬКО код из allowed (часть до "="), иначе не включай атрибут. '
      + 'multiValued — массив. number — число без единиц. boolean — true/false. Если данных нет — не включай атрибут. Не выдумывай.',
      [
        `Товар: ${wb.title}\nБренд: ${wb.brand}\nПредмет WB: ${wb.subject}`,
        `Характеристики WB:\n${optionsText(wb.options).slice(0, 3000)}`,
        `Описание: ${String(wb.description || '').slice(0, 1500)}`,
        `Атрибуты категории Kaspi:\n${JSON.stringify(spec)}`,
      ].join('\n\n'), { maxTokens: 3000, timeout: 28_000, json: true, dahl: true });
    const raw = extractJson(answer);
    const values = { ...base };
    for (const a of attrs) {
      if (!(a.code in raw)) continue;
      const v = coerce(a, raw[a.code]);
      if (v != null) values[a.code] = v;
    }
    return { values, by: 'ai' };
  } catch (error) {
    console.warn('cards ai attributes', error.message);
    return { values: base, by: 'heuristic', error: error.message };
  }
}

// Second pass for the mandatory fields that are still empty: here the AI may use what it knows about the book.
// Every value comes with «sure»; the caller decides what to do with the unsure ones.
// → { <code>: { value: 'text' | ['…'], sure: boolean } }; throws when the AI is unavailable.
async function completeFields(req, { fields, wb, isbn = '' }) {
  const spec = fields.map((f) => ({ code: f.code, title: f.title, multiValued: f.kind === 'many', optional: f.mandatory === false || undefined, allowed: f.kind === 'text' ? undefined : f.values }));
  const answer = await chat(req,
    'Ты заполняешь недостающие поля карточки книги для Kaspi.kz. Ответь только JSON {"<code>": {"value": значение, "sure": true|false}}. '
    + 'Заполни КАЖДОЕ поле; поле с optional: true — только если значение есть в данных или ты в нём уверен, иначе не включай его. Если есть allowed — бери значения ТОЛЬКО из allowed, слово в слово; multiValued — массив. '
    + 'Жанр, тип и возраст определи по смыслу книги; язык издания — по названию и описанию. '
    + 'Автора, год, количество страниц и переплет бери из данных товара или из того, что ты точно знаешь об этом издании. '
    + 'sure: true — только если значение есть в данных или ты в нём уверен; sure: false — если это предположение. '
    + 'Автора не выдумывай: не знаешь — не включай это поле.',
    [
      `Книга: ${wb.title}\nИздательство/бренд: ${wb.brand}\nПредмет WB: ${wb.subject}${isbn ? `\nISBN: ${isbn}` : ''}`,
      `Характеристики WB:\n${optionsText(wb.options).slice(0, 3000)}`,
      `Описание: ${String(wb.description || '').slice(0, 2500)}`,
      `Поля:\n${JSON.stringify(spec)}`,
    ].join('\n\n'), { maxTokens: 1500, timeout: 28_000, json: true, dahl: true });
  const raw = extractJson(answer);
  const out = {};
  for (const f of fields) {
    const x = raw && raw[f.code];
    if (!x || typeof x !== 'object' || Array.isArray(x)) continue;
    const list = (Array.isArray(x.value) ? x.value : [x.value]).map((v) => String(v == null ? '' : v).trim()).filter(Boolean);
    const ok = f.kind === 'text' ? list : list.map((v) => f.values.find((a) => a.toLowerCase() === v.toLowerCase())).filter(Boolean);
    if (ok.length) out[f.code] = { value: f.kind === 'many' ? [...new Set(ok)] : f.kind === 'one' ? [ok[0]] : [ok.join(', ')], sure: x.sure === true };
  }
  return out;
}

// ---------- text rewrite ----------

const BANNED = /(?<![\p{L}\d])(wb|wildberries|вайлдберриз|хит|скидк\p{L}*|распродаж\p{L}*)(?![\p{L}\d])/giu;

function cleanTitle(s) {
  return String(s || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(BANNED, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?])/g, '$1')
    .trim()
    .replace(/[.]+$/, '')
    .slice(0, 200);
}

function cleanDescription(s) {
  return String(s || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\d[\d\s]*(?:₽|руб\.?|рублей|р\.)/gi, '')
    .replace(BANNED, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function rewriteTitle(req, { title, brand, wb }) {
  try {
    const out = await chat(req,
      'Ты пишешь названия товаров для Kaspi.kz. Формат: «<Тип товара> <Название> <Автор или бренд>», до 200 символов, по-русски, без эмодзи, без капслока, '
      + 'без слов «WB», «Wildberries», «хит», «скидка», без кавычек вокруг всего названия. Ответь только названием.',
      `Текущее название: ${title}\nБренд: ${brand || '—'}\nПредмет: ${(wb && wb.subject) || '—'}\nХарактеристики:\n${optionsText(wb && wb.options).slice(0, 1200)}`,
      { maxTokens: 200, dahl: true });
    return cleanTitle(out.replace(/^["«]|["»]$/g, '')) || cleanTitle(title);
  } catch (error) {
    const err = new Error(error.message.startsWith('AI') ? error.message : `AI недоступен: ${error.message}`);
    err.code = 'ai_unavailable';
    throw err;
  }
}

// Kaspi description in two languages: first the Kazakh translation, then the Russian text
// (each ≈ 80–100 words, so both fit the 250-word limit together with the copyright block).
// A broken answer (cut JSON, no Kazakh part) is asked for once more within the same total time.
const DESCRIPTION_MS = 40_000;

async function rewriteDescription(req, input) {
  const deadline = Date.now() + DESCRIPTION_MS;
  try {
    return await describeOnce(req, input, DESCRIPTION_MS);
  } catch (error) {
    const left = deadline - Date.now();
    if (!error.badAnswer || left < 8000) throw error;
    console.warn(`[cards] AI описание: ${error.message} — повтор`);
    return describeOnce(req, input, left);
  }
}

async function describeOnce(req, { title, description, wb }, timeout) {
  let raw;
  let answered = false;
  try {
    const out = await chat(req,
      'Ты пишешь уникальные описания товаров для Kaspi.kz на двух языках. '
      + 'Сначала напиши описание своими словами по-русски: 80–100 слов (строго не больше 105 слов), 1–3 абзаца, без упоминаний Wildberries/WB, '
      + 'без цен в рублях, без ссылок, без эмодзи, без выдуманных фактов. '
      + 'Затем переведи это русское описание на казахский язык (кириллица, грамотный литературный казахский, с буквами ә, ғ, қ, ң, ө, ұ, ү, һ, і), '
      + 'по смыслу полностью, с тем же числом абзацев. Название книги, автора и бренд не переводи. '
      + 'Ответь только JSON {"kk":"<описание на казахском>","ru":"<описание на русском>"}; абзацы внутри текста разделяй \\n\\n.',
      `Название: ${title}\nИсходное описание:\n${String(description || '').slice(0, 4000)}\n\nХарактеристики:\n${optionsText(wb && wb.options).slice(0, 1500)}`,
      { maxTokens: 4000, timeout, attemptTimeout: 15_000, json: true, dahl: true, agnesTimeout: 20_000 });
    answered = true;
    raw = extractJson(out);
  } catch (error) {
    const err = new Error(error.message.startsWith('AI') ? error.message : `AI недоступен: ${error.message}`);
    err.code = 'ai_unavailable';
    err.badAnswer = answered;
    throw err;
  }
  const kk = cleanDescription(raw && raw.kk);
  const ru = cleanDescription(raw && raw.ru);
  if (!ru) return '';
  if (!kk || !cr.isKazakh(kk)) {
    const err = new Error('ИИ не вернул перевод на казахский — попробуйте ещё раз');
    err.code = 'ai_unavailable';
    err.badAnswer = true;
    throw err;
  }
  return cr.joinLangs(kk, ru);
}

// Russian names for Kaspi attribute codes / values that came without a Russian title.
// texts: array of strings → { text: russian }. Only strings that are not Russian yet are sent.
async function translateLabels(req, texts) {
  const list = [...new Set(texts.map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 150);
  if (!list.length) return {};
  const answer = await chat(req,
    'Ты переводишь названия характеристик и значения из каталога маркетплейса Kaspi.kz на русский язык. '
    + 'Отвечай только JSON-объектом {"исходная строка": "перевод"}. Перевод короткий, как подпись поля в интернет-магазине, с заглавной буквы. '
    + 'Код вида «Kids books*Large font» переводи по смыслу части после «*» («Крупный шрифт»). Единицы, бренды, артикулы и числа не переводи.',
    JSON.stringify(list), { maxTokens: 4000, json: true, dahl: true });
  const raw = extractJson(answer);
  const out = {};
  for (const t of list) {
    const v = raw && typeof raw[t] === 'string' ? raw[t].trim() : '';
    if (v && /[а-яё]/i.test(v)) out[t] = v.slice(0, 120);
  }
  return out;
}

module.exports = {
  aiStatus,
  busyFor,
  chat,
  extractJson,
  translateLabels,
  cleanDescription,
  cleanTitle,
  coerce,
  completeFields,
  fillAttributes,
  pickCategory,
  rewriteDescription,
  rewriteTitle,
  stems,
  __test: { candidatePool, extractJson, heuristicAttributes, learnedMatch, rankCategories },
};
