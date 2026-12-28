'use strict';

// «Приёмка заказов» на сайте GRANTS BOOK: на какие даты Kaspi разрешает перенести «Планируемую
// дату прибытия» предзаказа, и сам перенос — без расширения, из кабинета, в который вошёл воркер.
// Это тот же внутренний API кабинета, что у кнопки «Изменить» в карточке заказа:
//   GET  https://mc.shop.kaspi.kz/mc/api/order/postpone/availableDates/<код>?_m=<merchantUid>
//        → {"1":"2026-12-14T18:59:50.000+00:00",…} — ключ: на сколько дней; {} — переносить нельзя
//   POST https://mc.shop.kaspi.kz/mc/api/order/postpone/<код>?days=<N>&_m=<merchantUid>
// Запросы выполняются внутри открытой страницы kaspi.kz/mc (page.evaluate) — с её куками и merchantUid.
// pageScript — копия gbKaspiPostponePage из chrome-extension/kaspi-date/kaspi-postpone.js: меняйте обе.

// Там же — сама «Планируемая дата прибытия» (в Kaspi Shop API её нет):
//   POST https://mc.shop.kaspi.kz/mc/facade/graphql?opName=getOrderDetails
//        → orderDetail.delivery.plannedPointDeliveryDate

const MAX_CODES = 400;

// Runs inside the kaspi.kz page (page.evaluate): self-contained.
async function pageScript([op, payload]) {
  const API = 'https://mc.shop.kaspi.kz/mc/api/order/postpone/';
  let merchant = '';
  try { merchant = localStorage.getItem('merchantUid') || localStorage.getItem('lastSuccessUid') || ''; } catch (_) {}
  const loginError = (detail) => ({ ok: false, code: 'NOT_LOGGED_IN', error: 'Нет входа в кабинет продавца Kaspi' + (detail ? ' (' + detail + ')' : '') });
  if (!merchant) return loginError('');
  const call = (method, url) => new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    x.withCredentials = true;
    x.timeout = 20000;
    x.setRequestHeader('Accept', 'application/json, text/plain, */*');
    x.setRequestHeader('X-Auth-Version', '3');
    x.onloadend = () => resolve({ status: x.status, text: String(x.responseText || '') });
    x.send();
  });
  const almatyDay = (iso) => {
    const t = Date.parse(iso);
    return Number.isFinite(t) ? new Date(t + 5 * 3600000).toISOString().slice(0, 10) : '';
  };
  const brief = (text) => String(text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
  async function dates(code) {
    const r = await call('GET', API + 'availableDates/' + encodeURIComponent(code) + '?_m=' + encodeURIComponent(merchant));
    if (r.status === 401 || r.status === 403) return loginError('HTTP ' + r.status);
    if (r.status !== 200) return { ok: false, code: 'KASPI_HTTP', error: 'Kaspi HTTP ' + (r.status || 'нет ответа') };
    let data;
    try { data = JSON.parse(r.text || '{}'); } catch (_) { return { ok: false, code: 'KASPI_BAD_JSON', error: 'Kaspi вернул не JSON' }; }
    const options = Object.entries(data && typeof data === 'object' ? data : {})
      .map(([days, iso]) => ({ days: Number(days), date: almatyDay(iso) }))
      .filter((o) => Number.isInteger(o.days) && o.days > 0 && o.date)
      .sort((a, b) => a.days - b.days);
    return { ok: true, options };
  }

  if (op === 'dates') {
    const codes = Array.isArray(payload && payload.codes) ? payload.codes : [];
    const results = {};
    let next = 0;
    let stop = null;
    const worker = async () => {
      while (next < codes.length && !stop) {
        const code = codes[next++];
        const r = await dates(code);
        if (r.code === 'NOT_LOGGED_IN') stop = r;
        else results[code] = r;
      }
    };
    await Promise.all([0, 1, 2, 3].map(worker));
    return stop || { ok: true, results };
  }

  if (op === 'postpone') {
    const code = String(payload && payload.code || '');
    const days = Number(payload && payload.days);
    // Перед записью ещё раз спрашиваем Kaspi: список мог измениться с момента показа на сайте.
    const before = await dates(code);
    if (!before.ok) return before;
    const option = before.options.find((o) => o.days === days);
    if (!option) return { ok: false, code: 'DATE_NOT_AVAILABLE', error: 'Kaspi больше не предлагает этот перенос', options: before.options };
    if (payload.date && payload.date !== option.date) {
      return { ok: false, code: 'DATE_CHANGED', error: 'Kaspi изменил список дат — обновите и выберите снова', options: before.options };
    }
    const r = await call('POST', API + encodeURIComponent(code) + '?days=' + days + '&_m=' + encodeURIComponent(merchant));
    if (r.status === 401 || r.status === 403) return loginError('HTTP ' + r.status);
    if (r.status < 200 || r.status >= 300) {
      const detail = brief(r.text);
      return { ok: false, code: 'KASPI_HTTP', error: 'Kaspi отклонил перенос (HTTP ' + (r.status || 'нет ответа') + ')' + (detail ? ': ' + detail : '') };
    }
    const after = await dates(code);
    return { ok: true, code, days, date: option.date, optionsAfter: after.ok ? after.options : null };
  }
  return { ok: false, code: 'BAD_OP', error: 'Неизвестная операция' };
}

function validate(message) {
  const op = message && message.op;
  if (op === 'dates' || op === 'arrival') {
    const codes = Array.isArray(message.codes) ? message.codes.map((c) => String(c).trim().replace(/-1$/, '')) : [];
    const clean = [...new Set(codes.filter((c) => /^\d{6,15}$/.test(c)))].slice(0, MAX_CODES);
    return clean.length ? { op, payload: { codes: clean } } : null;
  }
  if (op === 'postpone') {
    const code = String(message.code || '').trim().replace(/-1$/, '');
    const days = Number(message.days);
    const date = String(message.date || '');
    if (!/^\d{6,15}$/.test(code) || !Number.isInteger(days) || days < 1 || days > 30) return null;
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    return { op, payload: { code, days, date } };
  }
  return null;
}

const API = 'https://mc.shop.kaspi.kz/mc/api/order/postpone/';
const GRAPHQL = 'https://mc.shop.kaspi.kz/mc/facade/graphql?opName=getOrderDetails';
const ARRIVAL_QUERY = 'query getOrderDetails($merchantUid: String!, $orderCode: String!) { merchant(id: $merchantUid) { orderDetail(code: $orderCode) { code delivery { plannedPointDeliveryDate } } } }';
const HEADERS = {
  Accept: 'application/json, text/plain, */*',
  'X-Auth-Version': '3',
  Origin: 'https://kaspi.kz',
  Referer: 'https://kaspi.kz/',
};
const FAST_CONCURRENCY = 8;

function almatyDay(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t + 5 * 3_600_000).toISOString().slice(0, 10) : '';
}

function parseOptions(text) {
  const data = JSON.parse(text || '{}');
  return Object.entries(data && typeof data === 'object' ? data : {})
    .map(([days, iso]) => ({ days: Number(days), date: almatyDay(iso) }))
    .filter((o) => Number.isInteger(o.days) && o.days > 0 && o.date)
    .sort((a, b) => a.days - b.days);
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

class SessionExpired extends Error {}

const { isDeadTarget } = require('./dead-target');
const firstLine = (error) => String((error && error.message) || error || '').split('\n')[0].slice(0, 160);

// Быстрый путь: запросы к API кабинета прямо из Node через context.request (те же куки, что у
// открытого кабинета), без перехода по страницам и без очереди робота чатов.
// Если куки устарели (401/403) — один раз входим заново (ensureLogin) и повторяем.
// Если и так не вышло — старый путь: XHR внутри страницы кабинета (withCabinetPage + pageScript).
// getContext() → BrowserContext | null; ensureLogin() → { ok }.
function createPostpone({ withCabinetPage, cabinetUrl, getContext = () => null, ensureLogin = async () => ({ ok: false }), log = null }) {
  let merchant = '';

  async function merchantUid(ctx) {
    if (merchant) return merchant;
    const state = await ctx.storageState();
    for (const origin of state.origins || []) {
      for (const item of origin.localStorage || []) {
        if ((item.name === 'merchantUid' || item.name === 'lastSuccessUid') && item.value) merchant = merchant || item.value;
      }
    }
    return merchant;
  }

  async function request(method, urlOf, bodyOf) {
    const ctx = getContext();
    if (!ctx) throw new SessionExpired('нет открытого кабинета');
    try {
      const m = await merchantUid(ctx);
      if (!m) throw new SessionExpired('нет merchantUid');
      const options = { method, headers: HEADERS, timeout: 20_000, failOnStatusCode: false };
      if (bodyOf) {
        options.headers = { ...HEADERS, 'Content-Type': 'application/json' };
        options.data = JSON.stringify(bodyOf(m));
      }
      const res = await ctx.request.fetch(urlOf(m), options);
      const status = res.status();
      if (status === 401 || status === 403) throw new SessionExpired(`HTTP ${status}`);
      return { status, text: await res.text() };
    } catch (error) {
      // Вкладка или контекст кабинета упали — как истёкшая сессия: ensureLogin() пересоздаст их.
      if (!(error instanceof SessionExpired) && isDeadTarget(error)) throw new SessionExpired(firstLine(error));
      throw error;
    }
  }

  const call = (method, path) => request(method, (m) => `${API}${path}${path.includes('?') ? '&' : '?'}_m=${encodeURIComponent(m)}`);

  // «Планируемая дата прибытия» заказа — та же, что в карточке заказа в кабинете.
  async function arrival(code) {
    const r = await request('POST', () => GRAPHQL, (m) => ({ operationName: 'getOrderDetails', variables: { merchantUid: m, orderCode: code }, query: ARRIVAL_QUERY }));
    if (r.status !== 200) return { ok: false, code: 'KASPI_HTTP', error: `Kaspi HTTP ${r.status}` };
    let data;
    try { data = JSON.parse(r.text); } catch { return { ok: false, code: 'KASPI_BAD_JSON', error: 'Kaspi вернул не JSON' }; }
    const date = almatyDay(data?.data?.merchant?.orderDetail?.delivery?.plannedPointDeliveryDate);
    return date ? { ok: true, date } : { ok: false, code: 'NO_DATE', error: 'Kaspi не вернул дату прибытия' };
  }

  async function dates(code) {
    const r = await call('GET', `availableDates/${encodeURIComponent(code)}`);
    if (r.status !== 200) return { ok: false, code: 'KASPI_HTTP', error: `Kaspi HTTP ${r.status}` };
    try {
      return { ok: true, options: parseOptions(r.text) };
    } catch {
      return { ok: false, code: 'KASPI_BAD_JSON', error: 'Kaspi вернул не JSON' };
    }
  }

  async function fast(op, payload) {
    if (op === 'dates' || op === 'arrival') {
      const read = op === 'dates' ? dates : arrival;
      // Сбой по одному заказу (таймаут Kaspi и т. п.) не роняет весь список: ошибка только у этого заказа.
      const list = await mapLimit(payload.codes, FAST_CONCURRENCY, async (code) => {
        try {
          return await read(code);
        } catch (error) {
          if (error instanceof SessionExpired) throw error;
          return { ok: false, code: 'KASPI_ERROR', error: `Kaspi не ответил: ${firstLine(error)}` };
        }
      });
      return { ok: true, results: Object.fromEntries(payload.codes.map((c, i) => [c, list[i]])) };
    }
    const { code, days, date } = payload;
    const before = await dates(code);
    if (!before.ok) return before;
    const option = before.options.find((o) => o.days === days);
    if (!option) return { ok: false, code: 'DATE_NOT_AVAILABLE', error: 'Kaspi больше не предлагает этот перенос', options: before.options };
    if (date && date !== option.date) return { ok: false, code: 'DATE_CHANGED', error: 'Kaspi изменил список дат — обновите и выберите снова', options: before.options };
    const r = await call('POST', `${encodeURIComponent(code)}?days=${days}`);
    if (r.status < 200 || r.status >= 300) {
      const detail = String(r.text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
      return { ok: false, code: 'KASPI_HTTP', error: `Kaspi отклонил перенос (HTTP ${r.status})${detail ? `: ${detail}` : ''}` };
    }
    const after = await dates(code).catch(() => null);
    return { ok: true, code, days, date: option.date, optionsAfter: after && after.ok ? after.options : null };
  }

  async function slow(op, payload) {
    return withCabinetPage(async (page) => {
      if (!/^https:\/\/kaspi\.kz\//i.test(page.url())) {
        await page.goto(cabinetUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      }
      return page.evaluate(pageScript, [op, payload]);
    });
  }

  async function run(op, body) {
    const job = validate({ ...(body || {}), op });
    if (!job) throw Object.assign(new Error('Неверный запрос'), { status: 400 });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await fast(job.op, job.payload);
      } catch (error) {
        if (!(error instanceof SessionExpired)) throw error;
        merchant = '';
        if (attempt === 0) {
          const login = await ensureLogin();
          if (!login || !login.ok) break;
        }
      }
    }
    // Даты прибытия — только чтение для списка: без входа сайт покажет расчётные даты с предупреждением.
    if (job.op === 'arrival') throw Object.assign(new Error('Воркер не вошёл в кабинет Kaspi'), { status: 503 });
    if (log) log.warn('Перенос дат: быстрый путь не принят, запрос через страницу кабинета');
    return slow(job.op, job.payload);
  }

  return {
    dates: (body) => run('dates', body),
    arrival: (body) => run('arrival', body),
    postpone: (body) => run('postpone', body),
  };
}

module.exports = { createPostpone, pageScript, validate, MAX_CODES };
