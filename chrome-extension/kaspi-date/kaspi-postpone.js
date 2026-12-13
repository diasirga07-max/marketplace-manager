'use strict';

// GRANTS BOOK · перенос «Планируемой даты прибытия» предзаказов Kaspi (раздел «Приёмка заказов»).
// В Kaspi Shop API этого нет, поэтому работаем так же, как кнопка «Изменить» в карточке заказа:
// через внутренний API кабинета, из вкладки kaspi.kz, где продавец уже вошёл. Логин и пароль
// расширение не знает и не хранит.
//   GET  https://mc.shop.kaspi.kz/mc/api/order/postpone/availableDates/<код>?_m=<merchantUid>
//        → {"1":"2026-12-14T18:59:50.000+00:00","2":"2026-12-15T18:59:50.000+00:00"}
//          ключ — на сколько дней перенести; {} — Kaspi не даёт переносить этот заказ
//   POST https://mc.shop.kaspi.kz/mc/api/order/postpone/<код>?days=<N>&_m=<merchantUid>
// Сайт GRANTS BOOK → grants-bridge.js → сообщение KASPI_POSTPONE → эта функция во вкладке Kaspi.

const GB_POSTPONE_KASPI_URL = 'https://kaspi.kz/mc/';
const GB_POSTPONE_MAX_CODES = 400;
const GB_POSTPONE_IDLE_MS = 3 * 60 * 1000;
const GB_POSTPONE_SITE = /^https:\/\/grants-book-kaspi-assistant(?:-[a-z0-9-]+)?\.vercel\.app\//i;
let gbPostponeOwnTab = null;
let gbPostponeIdleTimer = null;

// Runs inside the kaspi.kz page (chrome.scripting.executeScript, world MAIN): self-contained.
async function gbKaspiPostponePage(op, payload) {
  const API = 'https://mc.shop.kaspi.kz/mc/api/order/postpone/';
  let merchant = '';
  try { merchant = localStorage.getItem('merchantUid') || localStorage.getItem('lastSuccessUid') || ''; } catch (_) {}
  const loginError = (detail) => ({ ok: false, code: 'NOT_LOGGED_IN', error: 'Войдите в кабинет продавца Kaspi в этом Chrome' + (detail ? ' (' + detail + ')' : '') });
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

function gbPostponeValid(message) {
  const op = message && message.op;
  if (op === 'dates') {
    const codes = Array.isArray(message.codes) ? message.codes.map((c) => String(c).trim().replace(/-1$/, '')) : [];
    const clean = [...new Set(codes.filter((c) => /^\d{6,15}$/.test(c)))].slice(0, GB_POSTPONE_MAX_CODES);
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

function gbPostponeSleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function gbPostponeTab() {
  const tabs = await chrome.tabs.query({ url: ['https://kaspi.kz/mc/*'] });
  let tab = tabs.find((t) => t.id === gbPostponeOwnTab) || tabs.find((t) => t.status === 'complete') || tabs[0] || null;
  if (!tab) {
    tab = await chrome.tabs.create({ url: GB_POSTPONE_KASPI_URL, active: false });
    gbPostponeOwnTab = tab.id;
  }
  const started = Date.now();
  while (Date.now() - started < 25000) {
    try {
      tab = await chrome.tabs.get(tab.id);
      if (tab.status === 'complete') break;
    } catch (_) { break; }
    await gbPostponeSleep(300);
  }
  return tab;
}

function gbPostponeScheduleClose() {
  if (gbPostponeIdleTimer) clearTimeout(gbPostponeIdleTimer);
  if (gbPostponeOwnTab == null) return;
  gbPostponeIdleTimer = setTimeout(() => {
    const id = gbPostponeOwnTab;
    gbPostponeOwnTab = null;
    try { chrome.tabs.remove(id, () => void chrome.runtime.lastError); } catch (_) {}
  }, GB_POSTPONE_IDLE_MS);
}

async function gbPostponeRun(message) {
  const job = gbPostponeValid(message);
  if (!job) return { ok: false, code: 'BAD_REQUEST', error: 'Неверный запрос' };
  const tab = await gbPostponeTab();
  if (!tab || !/^https:\/\/kaspi\.kz\//i.test(tab.url || '')) {
    return { ok: false, code: 'NOT_LOGGED_IN', error: 'Откройте kaspi.kz/mc и войдите в кабинет продавца' };
  }
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      func: gbKaspiPostponePage,
      args: [job.op, job.payload],
    });
    return (res && res.result) || { ok: false, code: 'NO_RESULT', error: 'Вкладка Kaspi не ответила' };
  } finally {
    gbPostponeScheduleClose();
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== 'KASPI_POSTPONE') return;
  if (!sender || !GB_POSTPONE_SITE.test(String(sender.url || ''))) {
    sendResponse({ ok: false, code: 'FORBIDDEN', error: 'Запрос не с сайта GRANTS BOOK' });
    return;
  }
  gbPostponeRun(message)
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, code: 'EXTENSION_ERROR', error: String(error && error.message || error) }));
  return true;
});
