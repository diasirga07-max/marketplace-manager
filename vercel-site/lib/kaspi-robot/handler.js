'use strict';

const { kaspiWorkerSecret } = require('../kaspi-worker-secret');

// Помощь сайта роботу чатов Kaspi (папка kaspi-cabinet-worker).
// Served by api/data.js with module=kaspi-robot (/api/kaspi-robot is rewritten there).
// Every op requires GB_ACCESS_CODE (lib/access-guard.js) except op=health.
//   GET  op=health
//   GET  op=templates      ответы из листа «Шаблон сообщений для клиентов» (без «технических» строк)
//   POST op=draft {buyerName, transcript, products, previousTexts, greeted}
//                          черновик ответа покупателю от Gemini: {action, kz, ru, reason}
//   POST op=report {date, ...counters, pending, notes}
//                          итог дня → видимый лист «Kaspi робот: итоги» в GRANTS BOOK
//   GET  op=summary        итог дня прямо с воркера (KASPI_WORKER_URL), иначе последняя строка листа
//   GET  op=probe          разметка виджета «Сообщения» с воркера (без текстов), чтобы поправить селекторы
//
// Логина, пароля и кодов Kaspi здесь нет: робот присылает только переписку и факты о товаре.

const sheets = require('../google-sheets');
const ai = require('../cards/ai');

const TEMPLATE_SHEET = 'Шаблон сообщений для клиентов';
const REPORT_SHEET = 'Kaspi робот: итоги';
const REPORT_HEADER = ['Дата', 'Ответов покупателям', 'Просьб об отзыве', 'Ждёт решения', 'Заметки', 'Обновлено'];
const ACTIONS = new Set(['reply', 'refund_or_cancel', 'needs_owner']);

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.end(JSON.stringify(data));
}

function body(req) {
  let value = req.body || {};
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = {}; }
  }
  return value && typeof value === 'object' ? value : {};
}

const clip = (v, max) => String(v == null ? '' : v).replace(/\u0000/g, '').slice(0, max);

// Строки листа → шаблоны. Строки про технические причины задержки не берём:
// по правилам владельца про технические ошибки покупателям не пишем.
function parseTemplates(rows) {
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const [num, category, topic, kz, ru, , when, active] = (row || []).map((c) => String(c == null ? '' : c).trim());
    if (!/^\d+$/.test(num) || (!kz && !ru)) continue;
    if (active && !/^(да|yes|1|true)$/i.test(active)) continue;
    if (/техни/i.test(`${topic} ${kz} ${ru} ${when}`)) continue;
    out.push({ category, topic, kz, ru, when });
  }
  return out;
}

async function templates() {
  if (!sheets.configured()) return { ok: false, error: 'Нет GOOGLE_SERVICE_ACCOUNT_JSON', templates: [] };
  const rows = await sheets.getValues(TEMPLATE_SHEET, 'A1:H200');
  return { ok: true, sheet: TEMPLATE_SHEET, templates: parseTemplates(rows) };
}

const SYSTEM = `Ты пишешь ответы покупателям книжного магазина GRANTS BOOK в чате Kaspi.kz от имени менеджера Инабат.
Верни ТОЛЬКО JSON: {"action":"reply|refund_or_cancel|needs_owner","kz":"...","ru":"...","reason":"..."}.
Правила:
1. Два текста с одним смыслом: "kz" на казахском, "ru" на русском. Каждый 1–3 коротких предложения, вежливо, без эмодзи.
2. НЕ пиши приветствие, обращение по имени и подпись: робот добавит их сам, если нужно. Начинай сразу с сути.
3. Если покупатель просит вернуть деньги, оформить возврат или отменить заказ — action "refund_or_cancel", тексты пустые.
4. Вопросы о сроках доставки: отвечай, что сроки доставки устанавливает сам Kaspi (можно добавить, что по доставке помогает Kaspi Гид).
5. Никогда не предлагай отменить заказ, передумать, вернуть товар или взять другой/аналогичный товар.
6. Никогда не пиши про технические ошибки, сбои, технические причины задержек.
7. Факты о товаре (переплёт, число страниц, язык, формат, автор, издательство, возраст и т.п.) бери ТОЛЬКО из блока «Карточка товара». Если нужного факта там нет — action "needs_owner", reason: какого факта не хватает. Ничего не выдумывай.
8. Прочитай всю переписку. Если покупатель уже присылал фото, видео или голосовое ([фото]/[видео]/[голосовое]/[файл]), не проси прислать их снова.
9. Опирайся на шаблоны магазина по смыслу, но перефразируй своими словами. Не повторяй дословно ни шаблоны, ни прежние сообщения магазина из списка «Уже отправляли».
10. Не обещай того, чего нет в переписке, шаблонах или карточке (скидки, подарки, точные даты, возвраты).
11. Если покупатель просто благодарит или прощается — коротко поблагодари в ответ.
12. Если не понимаешь, о чём просит покупатель, или вопрос требует решения владельца (деньги, претензия, брак, пересорт) — action "needs_owner" с кратким reason.`;

function draftPrompt(b, tpls) {
  const transcript = (Array.isArray(b.transcript) ? b.transcript : []).slice(-40)
    .map((m) => `${m.from === 'shop' ? 'Магазин' : 'Покупатель'}: ${clip(m.text, 1500)}${m.media ? ` [${clip(m.media, 40)}]` : ''}`)
    .join('\n');
  const products = (Array.isArray(b.products) ? b.products : []).slice(0, 5)
    .map((p) => `Товар ${clip(p.code, 20)} «${clip(p.name, 200)}»\n${clip(p.facts, 3000) || '(характеристик нет)'}`)
    .join('\n\n') || '(товар не определён)';
  const previous = (Array.isArray(b.previousTexts) ? b.previousTexts : []).slice(-20).map((t) => `- ${clip(t, 400)}`).join('\n') || '(нет)';
  const templateText = tpls.map((t) => `• ${t.topic}: ${t.kz} / ${t.ru}`).join('\n') || '(шаблонов нет)';
  return `Покупатель: ${clip(b.buyerName, 80) || 'не указан'}

Переписка (старые сверху):
${transcript || '(пусто)'}

Карточка товара:
${products}

Шаблоны магазина:
${templateText}

Уже отправляли этому покупателю:
${previous}`;
}

function normalizeDraft(raw) {
  const action = ACTIONS.has(raw && raw.action) ? raw.action : 'needs_owner';
  return {
    action,
    kz: action === 'reply' ? clip(raw.kz, 1200).trim() : '',
    ru: action === 'reply' ? clip(raw.ru, 1200).trim() : '',
    reason: clip(raw && raw.reason, 300),
  };
}

async function draft(b, { chat = ai.chat, loadTemplates = templates } = {}) {
  let tpls = [];
  try {
    tpls = (await loadTemplates()).templates || [];
  } catch (error) {
    console.warn('[kaspi-robot] templates:', error.message);
  }
  const text = await chat(null, SYSTEM, draftPrompt(b, tpls), { json: true, maxTokens: 1200, timeout: 40_000 });
  const result = normalizeDraft(ai.extractJson(text));
  if (result.action === 'reply' && (!result.kz || !result.ru)) return { action: 'needs_owner', kz: '', ru: '', reason: 'AI не дал оба текста' };
  return result;
}

function reportRow(b, now = new Date()) {
  const pending = (Array.isArray(b.pending) ? b.pending : []).slice(0, 30)
    .map((p) => `${clip(p.buyer, 60)}${p.product ? ` (${clip(p.product, 80)})` : ''}: ${clip(p.reason, 120)}`).join('; ');
  return [
    clip(b.date, 10),
    Number(b.replies) || 0,
    Number(b.reviewRequests) || 0,
    pending || '—',
    clip(b.notes, 1000),
    now.toISOString().replace('T', ' ').slice(0, 16) + ' UTC',
  ];
}

// The worker on Railway waits 60 s for op=report. A slow Google Sheet must not cut the day's row
// at 10 s (that lost the 17:00 summary on 13 Dec), so the report reads wait 25 s once each.
const ROBOT_READ = Object.freeze({ timeoutMs: 25_000, attempts: 1 });

async function report(b) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date || ''))) {
    throw Object.assign(new Error('Нужна дата YYYY-MM-DD'), { code: 'bad_request' });
  }
  if (!sheets.configured()) return { ok: false, error: 'Нет GOOGLE_SERVICE_ACCOUNT_JSON' };
  await sheets.ensureSheet(REPORT_SHEET, REPORT_HEADER, { hidden: false, read: ROBOT_READ });
  const rows = (await sheets.getValues(REPORT_SHEET, 'A1:A400', ROBOT_READ)) || [];
  const row = reportRow(b);
  let index = rows.findIndex((r) => r && String(r[0]) === row[0]);
  if (index < 1) index = Math.max(rows.length, 1);
  await sheets.putValues(REPORT_SHEET, `A${index + 1}:F${index + 1}`, [row]);
  return { ok: true, sheet: REPORT_SHEET, row: index + 1 };
}

async function summary({ fetchImpl = globalThis.fetch } = {}) {
  const url = String(process.env.KASPI_WORKER_URL || '').trim().replace(/\/+$/, '');
  const secret = kaspiWorkerSecret();
  if (url && secret) {
    try {
      const r = await fetchImpl(`${url}/summary`, { headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(15_000) });
      if (r.ok) return { ok: true, source: 'worker', ...(await r.json()) };
    } catch {}
  }
  if (!sheets.configured()) return { ok: false, error: 'Воркер недоступен и нет доступа к таблице' };
  const rows = (await sheets.getValues(REPORT_SHEET, 'A1:F400', ROBOT_READ).catch(() => [])) || [];
  const last = rows.length > 1 ? rows[rows.length - 1] : null;
  return { ok: true, source: 'sheet', sheet: REPORT_SHEET, last: last ? Object.fromEntries(REPORT_HEADER.map((h, i) => [h, last[i] || ''])) : null };
}

async function probe({ fetchImpl = globalThis.fetch } = {}) {
  const url = String(process.env.KASPI_WORKER_URL || '').trim().replace(/\/+$/, '');
  const secret = kaspiWorkerSecret();
  if (!url || !secret) return { ok: false, error: 'Нет KASPI_WORKER_URL' };
  const r = await fetchImpl(`${url}/probe`, { headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(15_000) });
  return { ok: r.ok, ...(await r.json().catch(() => ({}))) };
}

const POST_OPS = new Set(['draft', 'report']);

async function handler(req, res) {
  const op = String((req.query && req.query.op) || 'health');
  try {
    if (POST_OPS.has(op) && req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { ok: false, error: 'Нужен POST' });
    }
    switch (op) {
      case 'health': return send(res, 200, { ok: true, ai: ai.aiStatus(), sheets: sheets.configured() });
      case 'templates': return send(res, 200, await templates());
      case 'draft': return send(res, 200, { ok: true, ...(await draft(body(req))) });
      case 'report': return send(res, 200, await report(body(req)));
      case 'summary': return send(res, 200, await summary());
      case 'probe': return send(res, 200, await probe());
      default: return send(res, 400, { ok: false, error: `Неизвестная операция ${op}` });
    }
  } catch (error) {
    const status = error && error.code === 'bad_request' ? 400 : /AI недоступен/.test(String(error && error.message)) ? 503 : 500;
    console.error('kaspi-robot', op, error && error.message);
    return send(res, status, { ok: false, error: (error && error.message) || String(error) });
  }
}

function isPublic(req) {
  return String((req.query && req.query.op) || 'health') === 'health';
}

module.exports = { handler, isPublic, parseTemplates, normalizeDraft, draft, report, reportRow, ROBOT_READ, REPORT_SHEET, TEMPLATE_SHEET };
