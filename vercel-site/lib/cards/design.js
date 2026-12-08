'use strict';

// «✨ Дизайн по шаблону» / «Белый фон» / «Свой запрос» for one card photo.
//   1) text AI (the same provider as «Дополнить AI» — Gemini) → JSON plan: image_prompt + kz/ru texts + style;
//   2) Cloudflare Workers AI image model → background/product image (source photo as input_image_0);
//   3) the texts are drawn by CODE (satori → SVG → resvg → PNG), then layered over the image with sharp.
// The AI image and the texts are stored separately, so editing a text only re-renders the overlay.
// The Cloudflare token is used only here, on the server, and is never logged or returned.

const fs = require('node:fs');
const path = require('node:path');
const dns = require('node:dns').promises;
const net = require('node:net');
const sharp = require('sharp');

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

async function generateImage({ prompt, image, fetchImpl = fetch }) {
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

async function planDesign(ai, req, { template, card, index, total, style }) {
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
  const answer = await ai.chat(req, system, user, { maxTokens: 1500, json: true, timeout: 25000 });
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
  DesignError, QUOTA_MESSAGE, SIZE,
  cfConfigured, compose, customPrompt, downloadImage, generateImage, isQuota, planDesign, templatePrompt, toSquareJpeg, whitePrompt,
  __test: { assertPublicUrl, layout, normalizePlan, overlayPng, privateIp, shrinkForModel },
};
