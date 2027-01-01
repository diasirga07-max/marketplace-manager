'use strict';

// «✨ Дизайн по шаблону» / «Белый фон» / «Свой запрос» for one card photo.
//   1) text AI → JSON plan: image_prompt + kz/ru texts + style (Agnes AI agnes-3.0-flash; Gemini only without AGNES_API_KEY);
//   2) image model → background/product image from the source photo:
//      Agnes AI (AGNES_API_KEY, agnes-image-2.5-flash); Cloudflare Workers AI only without AGNES_API_KEY;
//   3) the texts are drawn by CODE (satori → SVG → resvg → PNG), then layered over the image with sharp.
// The AI image and the texts are stored separately, so editing a text only re-renders the overlay.
// The Cloudflare token is used only here, on the server, and is never logged or returned.

const fs = require('node:fs');
const path = require('node:path');
const dns = require('node:dns').promises;
const net = require('node:net');
const sharp = require('sharp');
const groq = require('./groq');

const SIZE = 1024;
const MODEL_DEFAULT = '@cf/black-forest-labs/flux-2-klein-4b';
const QUOTA_MESSAGE = 'Дневной бесплатный лимит ИИ исчерпан, обновится в 05:00';

class DesignError extends Error {
  constructor(message, code = 'design_error', status = 502) {
    super(message);
    this.code = code;
    this.httpStatus = status;
  }
}

// ---------- Cloudflare Workers AI ----------

function cfConfig() {
  return {
    account: String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim(),
    token: String(process.env.CLOUDFLARE_API_TOKEN || '').trim(),
    model: String(process.env.CLOUDFLARE_IMAGE_MODEL || '').trim() || MODEL_DEFAULT,
  };
}

function cfConfigured() {
  const c = cfConfig();
  return Boolean(c.account && c.token);
}

function isQuota(status, text) {
  return status === 429 || /quota|neuron|daily (free )?(allocation|limit)|limit (has been )?exceeded|rate.?limit/i.test(String(text || ''));
}

// The model needs both sides < 512 px.
async function shrinkForModel(buffer) {
  return sharp(buffer, { failOn: 'none' }).rotate().flatten({ background: '#ffffff' })
    .resize({ width: 511, height: 511, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 92 }).toBuffer();
}

// ---------- Agnes AI (OpenAI-compatible, https://apihub.agnes-ai.com/v1) ----------
// POST /v1/images/generations { model, prompt, size: '1K', ratio: '1:1', extra_body: { image: [dataUri], response_format: 'url' } }
// → data[].url (or data[].b64_json). Image editing keeps `image` inside `extra_body`, as the official examples do.

const AGNES_BASE = 'https://apihub.agnes-ai.com/v1';
const AGNES_MODEL_DEFAULT = 'agnes-image-2.5-flash';

function agnesConfig() {
  return {
    key: String(process.env.AGNES_API_KEY || '').trim(),
    model: String(process.env.AGNES_IMAGE_MODEL || '').trim() || AGNES_MODEL_DEFAULT,
  };
}

function agnesConfigured() {
  return Boolean(agnesConfig().key);
}

const RATE_WAIT_MS = 60_000; // «requests per minute»: the limit is free again in a minute, unlike an empty balance
async function agnesImage({ prompt, image, fetchImpl = fetch, timeout = 40000 }) {
  const c = agnesConfig();
  if (!c.key) throw new DesignError('Agnes AI не подключён: добавьте AGNES_API_KEY в Vercel', 'not_configured', 503);
  const jpeg = await sharp(image, { failOn: 'none' }).rotate().flatten({ background: '#ffffff' })
    .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
  const body = {
    model: c.model,
    prompt,
    size: '1K',
    ratio: '1:1',
    extra_body: { image: [`data:image/jpeg;base64,${jpeg.toString('base64')}`], response_format: 'url' },
  };
  let r;
  try {
    r = await fetchImpl(`${AGNES_BASE}/images/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw new DesignError(`Agnes AI не ответил за ${Math.round(timeout / 1000)} с`, 'timeout', 504);
    throw new DesignError('Нет связи с Agnes AI', 'network', 502);
  }
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  const errMsg = (json && json.error && (json.error.message || json.error.code)) || (json && json.message) || (!json ? text.slice(0, 300) : '');
  if (!r.ok) {
    if (r.status === 402) throw new DesignError('Agnes AI: закончился баланс или квота', 'ai_quota', 429);
    if (r.status === 429) console.warn(`[cards] Agnes AI (картинка) 429: ${String(errMsg || '').slice(0, 300)}`);
    if (r.status === 429) throw Object.assign(new DesignError('Agnes AI: слишком много запросов в минуту — повторите чуть позже', 'ai_quota', 429), { retryMs: RATE_WAIT_MS });
    if (r.status === 401 || r.status === 403) throw new DesignError(`Agnes AI отклонил ключ (${r.status}): проверьте AGNES_API_KEY`, 'agnes_auth', 502);
    throw new DesignError(`Agnes AI ${r.status}: ${String(errMsg || 'ошибка генерации').slice(0, 300)}`, 'agnes_error', 502);
  }
  const item = json && Array.isArray(json.data) ? json.data[0] : null;
  if (item && item.b64_json) return Buffer.from(String(item.b64_json).replace(/^data:[^,]+,/, ''), 'base64');
  const url = item && item.url;
  if (!url) throw new DesignError('Agnes AI вернул ответ без картинки', 'agnes_error', 502);
  if (/^data:/.test(url)) return Buffer.from(url.replace(/^data:[^,]+,/, ''), 'base64');
  const img = await fetchImpl(url, { signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (!img || !img.ok) throw new DesignError('Не удалось скачать картинку Agnes AI', 'agnes_error', 502);
  return Buffer.from(await img.arrayBuffer());
}

// Photo design uses only Agnes AI when its key is set: the text plan (agnes-3.0-flash) and the
// picture (agnes-image-2.5-flash). No Gemini, no Cloudflare fallback. Cloudflare draws only when
// AGNES_API_KEY is not set at all.
async function generateImage({ prompt, image, fetchImpl = fetch, timeout = 40000 }) {
  if (agnesConfigured()) {
    const t0 = Date.now();
    try {
      const buf = await agnesImage({ prompt, image, fetchImpl, timeout: Math.max(5000, Math.min(40000, timeout)) });
      console.log(`[cards] картинка: Agnes AI ${agnesConfig().model} ${Date.now() - t0}ms`);
      return buf;
    } catch (error) {
      console.warn(`[cards] Agnes AI картинка: ${error.message}`);
      throw error;
    }
  }
  return cloudflareImage({ prompt, image, fetchImpl });
}

function imageAiName() {
  if (agnesConfigured()) return `Agnes AI (текст: ${agnesTextModel()}, картинка: ${agnesConfig().model})`;
  return cfConfigured() ? 'Cloudflare Workers AI' : '';
}

const AGNES_TEXT_DEFAULT = 'agnes-3.0-flash';
function agnesTextModel() {
  return String(process.env.AGNES_TEXT_MODEL || '').trim() || AGNES_TEXT_DEFAULT;
}

// The free plan of Agnes takes about 20 text requests a minute. Extra ones are not sent to be refused: they wait for
// their turn here (covers and card texts share one line). Override: AGNES_TEXT_RPM.
const TURNS = { times: [], blockedUntil: 0, blockMs: 10_000 }; // blockMs: a pause after a refusal (another server spent the limit)
const WINDOW_MS = 60_000;
const agnesRpm = () => Math.max(1, Number(process.env.AGNES_TEXT_RPM) || 18);
const rateError = (ms) => Object.assign(new DesignError('Agnes AI (текст): слишком много запросов — повторите чуть позже', 'ai_quota', 429), { retryMs: Math.max(5000, ms), textOnly: true });

// Takes the next free turn; does not wait when it comes later than maxWait.
async function agnesTurn(maxWait) {
  const t = Date.now();
  TURNS.times = TURNS.times.filter((x) => x > t - WINDOW_MS);
  const rpm = agnesRpm();
  const at = Math.max(t, TURNS.blockedUntil, TURNS.times.length >= rpm ? TURNS.times[TURNS.times.length - rpm] + WINDOW_MS : 0);
  if (at - t > maxWait) throw rateError(at - t);
  TURNS.times.push(at);
  if (at > t) await new Promise((r) => { setTimeout(r, at - t); });
}

const agnesTextWait = () => Math.max(0, TURNS.blockedUntil - Date.now());

// Agnes chat (OpenAI-compatible /v1/chat/completions): the design plan and the reserve for card texts.
async function agnesChat(system, user, { timeout = 25000, ...opts } = {}) {
  const deadline = Date.now() + timeout;
  const work = Math.min(10_000, timeout / 2); // time the answer itself needs
  for (;;) {
    await agnesTurn(deadline - Date.now() - work);
    try {
      return await agnesAsk(system, user, { ...opts, timeout: Math.max(1000, deadline - Date.now()) });
    } catch (error) {
      if (!error.retryMs) throw error;
      TURNS.blockedUntil = Math.max(TURNS.blockedUntil, Date.now() + (error.daily ? error.retryMs : TURNS.blockMs));
    }
  }
}

// The design plan is only text: when the text quota of Agnes is over, Groq writes it and Agnes still draws the picture.
async function agnesOrGroq(system, user, opts) {
  try {
    return await agnesChat(system, user, opts);
  } catch (error) {
    if (error.code !== 'ai_quota' || !groq.configured()) throw error;
    try {
      return await groq.chat(system, user, opts);
    } catch (e) {
      console.warn(`[cards] план обложки: ${e.message}`);
      throw error;
    }
  }
}

async function agnesAsk(system, user, { maxTokens = 1500, timeout, temperature = 0.6, fetchImpl = fetch } = {}) {
  const c = agnesConfig();
  let r;
  try {
    r = await fetchImpl(`${AGNES_BASE}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: agnesTextModel(), messages: [{ role: 'system', content: system }, { role: 'user', content: user }], max_tokens: maxTokens, temperature }),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw new DesignError(`Agnes AI (текст) не ответил за ${Math.round(timeout / 1000)} с — нажмите «Повторить»`, 'timeout', 504);
    throw new DesignError('Нет связи с Agnes AI', 'network', 502);
  }
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  if (!r.ok) {
    const msg = (json && json.error && (json.error.message || json.error.code)) || (json && json.message) || text.slice(0, 200);
    if (r.status === 402) throw new DesignError('Agnes AI (текст): закончился баланс или квота', 'ai_quota', 429);
    if (r.status === 429) {
      console.warn(`[cards] Agnes AI (текст) 429: ${String(msg || '').slice(0, 200)}`);
      // «You have used up today's text quota and are now limited to 1 request every 5 minutes»
      const slow = /every (\d+) minutes?/i.exec(String(msg || ''));
      if (slow) throw Object.assign(rateError(Number(slow[1]) * 60_000), { daily: true, message: `Agnes AI (текст): закончился дневной лимит, сейчас 1 запрос в ${slow[1]} мин` });
      throw rateError(TURNS.blockMs);
    }
    if (r.status === 401 || r.status === 403) throw new DesignError(`Agnes AI отклонил ключ (${r.status}): проверьте AGNES_API_KEY`, 'agnes_auth', 502);
    throw new DesignError(`Agnes AI (текст) ${r.status}: ${String(msg).slice(0, 200)}`, 'agnes_error', 502);
  }
  const content = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
  if (!content) throw new DesignError('Agnes AI (текст) вернул пустой ответ — нажмите «Повторить»', 'plan_error', 502);
  return Array.isArray(content) ? content.map((x) => x.text || '').join('') : String(content);
}

async function cloudflareImage({ prompt, image, fetchImpl = fetch }) {
  const c = cfConfig();
  if (!c.account || !c.token) throw new DesignError('ИИ для картинок не подключён: добавьте CLOUDFLARE_ACCOUNT_ID и CLOUDFLARE_API_TOKEN в Vercel', 'not_configured', 503);
  const small = await shrinkForModel(image);
  const form = new FormData();
  form.append('prompt', prompt);
  form.append('input_image_0', new Blob([small], { type: 'image/jpeg' }), 'input.jpg');
  form.append('width', String(SIZE));
  form.append('height', String(SIZE));
  if (!/^@?[\w.-]+(\/[\w.-]+)*$/.test(c.model)) throw new DesignError('Некорректное CLOUDFLARE_IMAGE_MODEL', 'not_configured', 503);
  // Cloudflare expects the model path as is: /ai/run/@cf/black-forest-labs/flux-2-klein-4b
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(c.account)}/ai/run/${c.model}`;
  let r;
  try {
    r = await fetchImpl(url, { method: 'POST', headers: { Authorization: `Bearer ${c.token}` }, body: form, signal: AbortSignal.timeout(45000) });
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw new DesignError('ИИ для картинок не ответил за 45 с — нажмите «Повторить»', 'timeout', 504);
    throw new DesignError('Нет связи с Cloudflare Workers AI', 'network', 502);
  }
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  const errMsg = (json && Array.isArray(json.errors) && json.errors.map((e) => e.message || e.code).filter(Boolean).join('; ')) || (!json ? text.slice(0, 300) : '');
  if (!r.ok || (json && json.success === false)) {
    if (isQuota(r.status, errMsg)) throw new DesignError(QUOTA_MESSAGE, 'ai_quota', 429);
    if (r.status === 401 || r.status === 403) throw new DesignError(`Cloudflare отклонил ключ (${r.status}): проверьте CLOUDFLARE_API_TOKEN и CLOUDFLARE_ACCOUNT_ID`, 'cf_auth', 502);
    throw new DesignError(`Cloudflare Workers AI ${r.status}: ${errMsg || 'ошибка генерации'}`, 'cf_error', 502);
  }
  const b64 = json && json.result && (json.result.image || (Array.isArray(json.result.images) && json.result.images[0]));
  if (!b64) throw new DesignError('Cloudflare Workers AI вернул ответ без картинки', 'cf_error', 502);
  return Buffer.from(String(b64).replace(/^data:[^,]+,/, ''), 'base64');
}

// ---------- prompts ----------

const KEEP = 'Keep the product exactly as in the input photo: same shape, colours, proportions, materials, cover design, illustrations and any original printed text on the product. Do not add objects or details that are not there.';
const CLEAN = 'Remove any marketplace interface, foreign logos, watermarks, price tags, stickers, frames and advertising captions that are not printed on the product itself.';
const NO_TEXT = 'The image must contain NO added text, letters, numbers or typography anywhere outside the product itself.';

function templatePrompt(plan) {
  return [
    String(plan.image_prompt || '').trim(),
    KEEP, CLEAN,
    'Place the product large and centred, with soft realistic shadows and professional lighting on a premium themed background.',
    'Leave about 20% of clean, calm background at the top and about 20% at the bottom of the square frame for captions.',
    NO_TEXT,
  ].filter(Boolean).join(' ');
}

function whitePrompt() {
  return `Put the product on a pure white (#FFFFFF) seamless studio background, centred and large, with a soft natural shadow. ${KEEP} ${CLEAN} ${NO_TEXT}`;
}

function customPrompt(userPrompt) {
  return `${String(userPrompt || '').trim()}. ${KEEP} ${NO_TEXT}`;
}

// ---------- book photo (no captions) ----------
// The user's prompt (2026-12-11), in English for the image model; `idea` is the background the text AI
// picked for this book's theme.
const BOOK_RULES = [
  'Create a premium, selling product photo of this book for the Kaspi marketplace, based on the uploaded original image.',
  'Strictly preserve the book: it is forbidden to change the original cover design. Do not change any text, fonts, the title, the author name, illustrations or the publisher logo. Keep the original colours, size, thickness, shape and proportions of the book. Do not redraw the cover and do not regenerate any text.',
  'Background: beautiful, modern, aesthetic and expensive-looking, chosen individually to match the theme of the book. Use studio set decoration, noble textures, soft gradients and natural lighting. The background colour must clearly contrast with the cover colours and must never blend with them. The background must emphasise the beauty of the book, not distract from it.',
  'Composition: the book is large and centred; it occupies about 75-85% of the image height. Soft realistic shadow.',
  'Remove any marketplace interface, foreign logos, watermarks, price tags, stickers and frames that are not printed on the book itself.',
  'Do not add any text, letters, numbers, captions or typography outside the book itself.',
].join(' ');

function bookPrompt(plan) {
  const idea = String((plan && plan.background) || '').trim();
  return `${BOOK_RULES}${idea ? ` Background idea for this book: ${idea}` : ''}`;
}

// The text AI (Agnes) reads the template + the book data and returns only the background idea.
async function planBackground(ai, req, { template, card, fetchImpl = fetch }) {
  const data = {
    title: card.title,
    brand: card.brand,
    description: String(card.description || '').slice(0, 2000),
    characteristics: ((card.wb && card.wb.options) || []).slice(0, 25),
  };
  const system = `${template}

ФОРМАТ ОТВЕТА. Ты не рисуешь картинку сам и не пишешь никаких надписей. Верни только JSON-объект {"background": "..."}:
- background — на английском, 1–3 предложения: какой фон и декор подходят теме этой книги (материалы, текстуры, свет, цвета, контрастные к обложке). Без людей и без текста.`;
  const user = `Данные книги:\n${JSON.stringify(data)}`;
  let answer;
  try {
    answer = agnesConfigured()
      ? await agnesChat(system, user, { maxTokens: 400, timeout: 25000, fetchImpl })
      : await ai.chat(req, system, user, { maxTokens: 400, json: true, timeout: 25000 });
  } catch (error) {
    // The idea is optional: the picture model sees the cover and BOOK_RULES ask for a matching background.
    // Waiting for a text quota would stop every cover, and Groq is kept for the descriptions.
    if (!error.textOnly) throw error;
    console.log(`[cards] обложка без идеи фона: ${error.message}`);
    return { background: '' };
  }
  let raw = null;
  try { raw = (ai && ai.extractJson ? ai.extractJson(answer) : JSON.parse(answer)); } catch { raw = null; }
  const background = cleanText((raw && raw.background) || '', 600);
  return { background };
}

// ---------- text plan (Gemini) ----------

const HEX = /^#[0-9a-f]{6}$/i;

function cleanText(s, max) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalizePlan(raw, fallbackStyle) {
  const pts = (v) => (Array.isArray(v) ? v : []).map((x) => cleanText(x, 48)).filter(Boolean).slice(0, 3);
  const st = raw && typeof raw.style === 'object' ? raw.style : {};
  const fb = fallbackStyle || {};
  const style = {
    background: cleanText(st.background || fb.background, 200),
    theme: (st.theme || fb.theme) === 'dark' ? 'dark' : 'light',
    text_color: HEX.test(st.text_color) ? st.text_color : (HEX.test(fb.text_color) ? fb.text_color : ''),
    accent_color: HEX.test(st.accent_color) ? st.accent_color : (HEX.test(fb.accent_color) ? fb.accent_color : '#e21b2d'),
    font: (st.font || fb.font) === 'serif' ? 'serif' : 'sans',
  };
  if (!style.text_color) style.text_color = style.theme === 'dark' ? '#ffffff' : '#1d1d1f';
  return {
    image_prompt: cleanText(raw && raw.image_prompt, 1200),
    texts: {
      kz_title: cleanText(raw && raw.kz_title, 70),
      kz_points: pts(raw && raw.kz_points),
      ru_title: cleanText(raw && raw.ru_title, 70),
      ru_points: pts(raw && raw.ru_points),
    },
    style,
  };
}

async function planDesign(ai, req, { template, card, index, total, style, fetchImpl = fetch }) {
  const data = {
    title: card.title,
    brand: card.brand,
    description: String(card.description || '').slice(0, 2500),
    characteristics: (card.wb && card.wb.options) || [],
  };
  const system = `${template}

ФОРМАТ ОТВЕТА. Ты не рисуешь картинку сам: верни только JSON-объект
{"image_prompt": "...", "kz_title": "...", "kz_points": ["..."], "ru_title": "...", "ru_points": ["..."], "style": {"background": "...", "theme": "light|dark", "text_color": "#RRGGBB", "accent_color": "#RRGGBB", "font": "sans|serif"}}
- image_prompt — на английском, для модели генерации изображений по входному фото: сохранить товар без изменений, крупно и по центру; тематический премиальный фон по теме товара; мягкие тени и свет; убрать интерфейс маркетплейсов, логотипы, водяные знаки, ценники и рамки; оставить сверху и снизу около 20% чистого фона под текст; на изображении НЕ должно быть текста, букв и цифр.
- kz_title — короткий заголовок на казахском (до 40 символов), kz_points — до 3 коротких пунктов на казахском (до 35 символов каждый).
- ru_title и ru_points — на русском, точно по смыслу казахского.
- style — общий стиль товара (фон, палитра, шрифт): одинаковый для всех фото одной карточки${style ? '; используй уже выбранный стиль из запроса' : ''}.
- Используй только факты из данных карточки. Ничего не выдумывай: если факта нет — не пиши его.`;
  const user = `Данные карточки:\n${JSON.stringify(data)}\n\nФото №${index} из ${total}.${style ? `\nВыбранный стиль этой карточки (сохрани его): ${JSON.stringify(style)}` : ''}`;
  const answer = agnesConfigured()
    ? await agnesOrGroq(system, user, { maxTokens: 1500, timeout: 25000, fetchImpl })
    : await ai.chat(req, system, user, { maxTokens: 1500, json: true, timeout: 25000 });
  const plan = normalizePlan(ai.extractJson(answer), style);
  if (!plan.image_prompt) throw new DesignError('AI не вернул image_prompt — нажмите «Повторить»', 'plan_error', 502);
  if (!plan.texts.kz_title && !plan.texts.ru_title) throw new DesignError('AI не вернул тексты для карточки — нажмите «Повторить»', 'plan_error', 502);
  return plan;
}

// ---------- text overlay (code, not AI) ----------

const FONT_DIR = path.join(__dirname, 'fonts');
let fontsCache = null;
function fonts() {
  if (!fontsCache) {
    const f = (n) => fs.readFileSync(path.join(FONT_DIR, n));
    fontsCache = [
      { name: 'Noto Sans', data: f('NotoSans-Regular.ttf'), weight: 400, style: 'normal' },
      { name: 'Noto Sans', data: f('NotoSans-SemiBold.ttf'), weight: 600, style: 'normal' },
      { name: 'Noto Sans', data: f('NotoSans-Bold.ttf'), weight: 700, style: 'normal' },
      { name: 'Noto Serif', data: f('NotoSerif-Bold.ttf'), weight: 700, style: 'normal' },
    ];
  }
  return fontsCache;
}

let satoriPromise = null;
function satori() {
  if (!satoriPromise) satoriPromise = import('satori').then((m) => m.default || m.satori || m);
  return satoriPromise;
}

const h = (type, style, children) => ({ type, props: { style, children } });

function rgba(hex, a) {
  const n = parseInt(String(hex).slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function titleSize(text, big) {
  const n = String(text || '').length;
  // Large captions: readable on a phone screen in the Kaspi feed.
  if (big) return n > 44 ? 50 : n > 34 ? 56 : n > 24 ? 64 : 74;
  return n > 44 ? 42 : n > 34 ? 48 : n > 24 ? 54 : 60;
}

function pointsRow(points, { size, color, accent, weight }) {
  if (!points.length) return null;
  return h('div', { display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 10 },
    points.map((p) => h('div', {
      display: 'flex', alignItems: 'center', gap: 9, padding: '6px 16px', borderRadius: 999,
      backgroundColor: rgba(accent, 0.14), border: `2px solid ${rgba(accent, 0.55)}`,
      fontSize: size, fontWeight: weight, color,
    }, [h('div', { width: 14, height: 14, borderRadius: 999, backgroundColor: accent }, []), p])));
}

// Kazakh block on top (bigger, visual priority), Russian at the bottom, «Модель GB100» in a corner.
function layout(texts, style) {
  const dark = style.theme === 'dark';
  const scrim = dark ? '0,0,0' : '255,255,255';
  const family = style.font === 'serif' ? 'Noto Serif' : 'Noto Sans';
  const color = style.text_color;
  const accent = style.accent_color;
  const band = (dir) => `linear-gradient(${dir}, rgba(${scrim},0.88) 0%, rgba(${scrim},0.72) 60%, rgba(${scrim},0) 100%)`;
  return h('div', { width: SIZE, height: SIZE, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', position: 'relative', fontFamily: 'Noto Sans' }, [
    h('div', { display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '50px 60px 40px', backgroundImage: band('to bottom') }, [
      texts.kz_title ? h('div', { display: 'flex', textAlign: 'center', justifyContent: 'center', fontFamily: family, fontWeight: 700, fontSize: titleSize(texts.kz_title, true), lineHeight: 1.12, color }, texts.kz_title) : null,
      pointsRow(texts.kz_points, { size: 32, color, accent, weight: 600 }),
    ].filter(Boolean)),
    h('div', { display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '36px 60px 26px', backgroundImage: band('to top') }, [
      texts.ru_title ? h('div', { display: 'flex', textAlign: 'center', justifyContent: 'center', fontFamily: family, fontWeight: 700, fontSize: titleSize(texts.ru_title, false), lineHeight: 1.15, color }, texts.ru_title) : null,
      pointsRow(texts.ru_points, { size: 28, color, accent, weight: 400 }),
    ].filter(Boolean)),
    h('div', {
      position: 'absolute', top: 14, right: 16, display: 'flex', padding: '3px 10px', borderRadius: 8,
      fontSize: 22, fontWeight: 600, color: dark ? '#ffffff' : '#1d1d1f', backgroundColor: dark ? 'rgba(0,0,0,0.45)' : 'rgba(255,255,255,0.75)',
      border: `1px solid ${dark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.15)'}`,
    }, 'Модель GB100'),
  ]);
}

async function overlayPng(texts, style) {
  const svg = await (await satori())(layout(texts, style), { width: SIZE, height: SIZE, fonts: fonts() });
  const { Resvg } = require('@resvg/resvg-js');
  return new Resvg(svg, { fitTo: { mode: 'width', value: SIZE }, font: { loadSystemFonts: false } }).render().asPng();
}

// background (any size) + texts → final 1024×1024 JPG
async function compose(background, texts, style) {
  const base = await sharp(background, { failOn: 'none' }).resize(SIZE, SIZE, { fit: 'cover' }).toBuffer();
  if (!texts) return sharp(base).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
  const over = await overlayPng(texts, normalizePlan({ style }, style).style);
  return sharp(base).composite([{ input: over }]).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
}

async function toSquareJpeg(buffer) {
  return sharp(buffer, { failOn: 'none' }).resize(SIZE, SIZE, { fit: 'cover' }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
}

// ---------- downloading images (no SSRF) ----------

function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const s = ip.toLowerCase();
  return s === '::1' || s === '::' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe80') || s.startsWith('::ffff:') && privateIp(s.slice(7));
}

async function assertPublicUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw new DesignError('Это не ссылка на картинку', 'bad_request', 400); }
  if (!/^https?:$/.test(u.protocol)) throw new DesignError('Поддерживаются только ссылки http(s)', 'bad_request', 400);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) throw new DesignError('Недопустимый адрес картинки', 'bad_request', 400);
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new DesignError('Не удалось открыть ссылку на картинку', 'bad_request', 400);
  if (addrs.some((a) => privateIp(a.address))) throw new DesignError('Недопустимый адрес картинки', 'bad_request', 400);
  return u;
}

async function downloadImage(raw, { maxBytes = 12 * 1024 * 1024, fetchImpl = fetch } = {}) {
  const u = await assertPublicUrl(raw);
  const r = await fetchImpl(u.toString(), {
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0 Safari/537.36', accept: 'image/avif,image/webp,image/*,*/*;q=0.8' },
    redirect: 'follow',
    signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  if (!r || !r.ok) throw new DesignError(`Картинка по ссылке не скачалась${r ? ` (HTTP ${r.status})` : ''}`, 'bad_request', 400);
  const type = String(r.headers.get('content-type') || '');
  if (type && !/^image\//i.test(type) && !/octet-stream/i.test(type)) throw new DesignError('По ссылке не картинка', 'bad_request', 400);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > maxBytes) throw new DesignError('Картинка больше 12 МБ', 'bad_request', 400);
  try { await sharp(buf).metadata(); } catch { throw new DesignError('По ссылке не картинка', 'bad_request', 400); }
  return buf;
}

module.exports = {
  agnesChat,
  agnesTextWait,
  DesignError, QUOTA_MESSAGE, SIZE,
  agnesConfigured, bookPrompt, cfConfigured, compose, planBackground, customPrompt, imageAiName, downloadImage, generateImage, isQuota, planDesign, templatePrompt, toSquareJpeg, whitePrompt,
  __test: { TURNS, agnesImage, assertPublicUrl, layout, normalizePlan, overlayPng, privateIp, shrinkForModel },
};
