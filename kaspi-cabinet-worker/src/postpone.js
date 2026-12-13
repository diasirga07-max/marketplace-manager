'use strict';

// «Приёмка заказов» на сайте GRANTS BOOK: на какие даты Kaspi разрешает перенести «Планируемую
// дату прибытия» предзаказа, и сам перенос — без расширения, из кабинета, в который вошёл воркер.
// Это тот же внутренний API кабинета, что у кнопки «Изменить» в карточке заказа:
//   GET  https://mc.shop.kaspi.kz/mc/api/order/postpone/availableDates/<код>?_m=<merchantUid>
//        → {"1":"2026-12-14T18:59:50.000+00:00",…} — ключ: на сколько дней; {} — переносить нельзя
//   POST https://mc.shop.kaspi.kz/mc/api/order/postpone/<код>?days=<N>&_m=<merchantUid>
// Запросы выполняются внутри открытой страницы kaspi.kz/mc (page.evaluate) — с её куками и merchantUid.
// pageScript — копия gbKaspiPostponePage из chrome-extension/kaspi-date/kaspi-postpone.js: меняйте обе.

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
  if (op === 'dates') {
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

function createPostpone({ withCabinetPage, cabinetUrl }) {
  async function run(op, body) {
    const job = validate({ ...(body || {}), op });
    if (!job) throw Object.assign(new Error('Неверный запрос'), { status: 400 });
    return withCabinetPage(async (page) => {
      if (!/^https:\/\/kaspi\.kz\//i.test(page.url())) {
        await page.goto(cabinetUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      }
      return page.evaluate(pageScript, [job.op, job.payload]);
    });
  }
  return {
    dates: (body) => run('dates', body),
    postpone: (body) => run('postpone', body),
  };
}

module.exports = { createPostpone, pageScript, validate, MAX_CODES };
