'use strict';

// AI helpers through Vercel AI Gateway (OpenAI-compatible endpoint).
// Auth: AI_GATEWAY_API_KEY, or the deployment's OIDC token (works on Vercel without a key).
// Every helper has a deterministic fallback, so the section works even when AI is unavailable.

const GATEWAY = 'https://ai-gateway.vercel.sh/v1/chat/completions';
const MODEL = String(process.env.CARDS_AI_MODEL || 'anthropic/claude-sonnet-5.5').trim();

async function authToken(req) {
  const key = String(process.env.AI_GATEWAY_API_KEY || '').trim();
  if (key) return key;
  try {
    const { getVercelOidcToken } = require('@vercel/functions/oidc');
    const t = await getVercelOidcToken();
    if (t) return t;
  } catch { /* not on Vercel */ }
  const h = req && req.headers && req.headers['x-vercel-oidc-token'];
  if (h) return String(h);
  return String(process.env.VERCEL_OIDC_TOKEN || '').trim();
}

// When the gateway refuses (e.g. 403 «needs a credit card»), remember it for 10 minutes so
// every card does not wait for the same refusal again.
const DOWN = globalThis.__GB_CARDS_AI_DOWN || (globalThis.__GB_CARDS_AI_DOWN = { until: 0, reason: '' });

function friendly(status, message) {
  if (status === 403 && /credit card/i.test(message)) return 'AI недоступен: в Vercel AI Gateway не добавлена карта';
  if (status === 401) return 'AI недоступен: нет доступа к AI Gateway';
  if (status === 429) return 'AI недоступен: превышен лимит запросов';
  return `AI недоступен: ошибка ${status}`;
}

async function chat(req, system, user, { maxTokens = 2000, timeout = 20000, signal } = {}) {
  if (DOWN.until > Date.now()) throw new Error(DOWN.reason);
  const token = await authToken(req);
  if (!token) throw new Error('AI недоступен: нет ключа AI Gateway');
  let r;
  try {
    r = await fetch(GATEWAY, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: maxTokens,
        temperature: 0.2,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
    });
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw new Error(`AI недоступен: не ответил за ${Math.round(timeout / 1000)} с`);
    throw error;
  }
  const json = await r.json().catch(() => ({}));
  if (!r.ok) {
    const message = String((json.error && (json.error.message || json.error)) || '');
    const reason = friendly(r.status, message);
    if (r.status === 401 || r.status === 403) Object.assign(DOWN, { until: Date.now() + 10 * 60_000, reason });
    throw new Error(reason);
  }
  return String((json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) || '').trim();
}

function aiStatus() {
  return DOWN.until > Date.now() ? DOWN.reason : '';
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
      ].filter(Boolean).join('\n\n'), { maxTokens: 200 });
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
      ].join('\n\n'), { maxTokens: 3000 });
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
      { maxTokens: 200 });
    return cleanTitle(out.replace(/^["«]|["»]$/g, '')) || cleanTitle(title);
  } catch (error) {
    const err = new Error(error.message.startsWith('AI') ? error.message : `AI недоступен: ${error.message}`);
    err.code = 'ai_unavailable';
    throw err;
  }
}

async function rewriteDescription(req, { title, description, wb }) {
  try {
    const out = await chat(req,
      'Ты пишешь уникальные описания товаров для Kaspi.kz. Перепиши описание своими словами по-русски: 600–1500 символов, абзацы, без упоминаний Wildberries/WB, '
      + 'без цен в рублях, без ссылок, без эмодзи, без выдуманных фактов. Ответь только текстом описания.',
      `Название: ${title}\nИсходное описание:\n${String(description || '').slice(0, 4000)}\n\nХарактеристики:\n${optionsText(wb && wb.options).slice(0, 1500)}`,
      { maxTokens: 1500 });
    return cleanDescription(out);
  } catch (error) {
    const err = new Error(error.message.startsWith('AI') ? error.message : `AI недоступен: ${error.message}`);
    err.code = 'ai_unavailable';
    throw err;
  }
}

module.exports = {
  aiStatus,
  cleanDescription,
  cleanTitle,
  coerce,
  fillAttributes,
  pickCategory,
  rewriteDescription,
  rewriteTitle,
  stems,
  __test: { candidatePool, extractJson, heuristicAttributes, learnedMatch, rankCategories },
};
