(() => {
  'use strict';
  if (window.__GB_KASPI_GRANTS_BRIDGE__) return;
  window.__GB_KASPI_GRANTS_BRIDGE__ = true;

  const DATE_STORE = 'gbPreorderDateOverridesV2';
  const codeKey = s => String(s || '').trim().replace(/-1$/, '');

  function validIso(s) {
    const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return false;
    const y = +m[1], mo = +m[2], d = +m[3];
    const x = new Date(Date.UTC(y, mo - 1, d));
    return x.getUTCFullYear() === y && x.getUTCMonth() === mo - 1 && x.getUTCDate() === d;
  }
  function parseDate(v) {
    const s = String(v || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return validIso(s) ? s : '';
    const m = s.match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})$/);
    if (!m) return '';
    const iso = `${m[3]}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    return validIso(iso) ? iso : '';
  }
  function fmt(iso) {
    if (!iso) return '—';
    const [y, m, d] = String(iso).split('-');
    return y && m && d ? `${d}.${m}.${y}` : String(iso);
  }
  function show(message, type = 'warn') {
    const box = document.getElementById('pdmsg');
    if (!box) return;
    box.textContent = message;
    box.className = 'pdmsg show ' + type;
  }
  function saveLocal(code, date) {
    try {
      const all = JSON.parse(localStorage.getItem(DATE_STORE) || '{}') || {};
      all[codeKey(code)] = date;
      localStorage.setItem(DATE_STORE, JSON.stringify(all));
    } catch (_) {}
  }
  function clearLocal(code) {
    try {
      const all = JSON.parse(localStorage.getItem(DATE_STORE) || '{}') || {};
      delete all[codeKey(code)];
      localStorage.setItem(DATE_STORE, JSON.stringify(all));
    } catch (_) {}
  }
  function dateInput(code) {
    const key = codeKey(code);
    return [...document.querySelectorAll('[data-date-input]')].find(el => el.dataset.dateInput === key) || null;
  }
  function setButton(button, label, disabled) {
    if (!button) return;
    button.textContent = label;
    button.disabled = !!disabled;
  }
  function injectStatus() {
    const head = document.querySelector('#gbPre .pdh');
    if (!head || document.getElementById('gbKaspiExtStatus')) return;
    const badge = document.createElement('span');
    badge.id = 'gbKaspiExtStatus';
    badge.textContent = '🧩 GRANTS BOOK расширение ' + chrome.runtime.getManifest().version + ' подключено';
    badge.style.cssText = 'display:inline-flex;align-items:center;padding:8px 10px;border-radius:999px;background:#ecfdf3;color:#027a48;font:800 12px Inter,Arial,sans-serif;border:1px solid #abefc6;';
    const close = document.getElementById('pdclose');
    head.insertBefore(badge, close || null);
  }

  new MutationObserver(injectStatus).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', injectStatus, { once: true });

  document.addEventListener('click', (event) => {
    const button = event.target && event.target.closest ? event.target.closest('#gbPre [data-change]') : null;
    if (!button) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const code = String(button.dataset.change || '').trim();
    const input = dateInput(code);
    const newDate = parseDate(input && input.value);
    if (!newDate) {
      show('Введите корректную дату в формате ДД.ММ.ГГГГ или выберите её календарём.', 'warn');
      if (input) input.focus();
      return;
    }

    saveLocal(code, newDate);
    setButton(button, 'Проверяю в Kaspi…', true);
    show('Передаю дату ' + fmt(newDate) + ' для заказа ' + codeKey(code) + ' в кабинет Kaspi…', 'ok');

    chrome.runtime.sendMessage({ type: 'CHANGE_ARRIVAL_DATE', orderCode: codeKey(code), newDate }, (result) => {
      const runtimeError = chrome.runtime.lastError;
      if (runtimeError) {
        setButton(button, 'Сохранить дату', false);
        show('Ошибка расширения: ' + runtimeError.message, 'err');
        return;
      }

      if (result && result.ok && result.verified) {
        clearLocal(code);
        setButton(button, 'Изменено ✓', true);
        show(result.message || ('Дата ' + fmt(newDate) + ' подтверждена в Kaspi.'), 'ok');
        setTimeout(() => location.reload(), 1400);
        return;
      }

      setButton(button, 'Сохранить дату', false);
      if (result && result.code === 'DATE_NOT_AVAILABLE') {
        const available = [...new Set(result.availableDates || [])].slice(0, 20).map(fmt).join(', ');
        show('Kaspi не предлагает дату ' + fmt(newDate) + '.' + (available ? ' Доступные даты: ' + available : ' Выберите дату, доступную в кабинете Kaspi.'), 'err');
      } else if (result && result.code === 'VERIFY_FAILED') {
        show('Kaspi не изменил дату заказа ' + codeKey(code) + '. Запрошено: ' + fmt(result.requestedDate || newDate) + '. Фактически в Kaspi: ' + fmt(result.actualDate) + '.', 'err');
      } else if (result && result.code === 'SAVE_DISABLED') {
        const available = [...new Set(result.availableDates || [])].slice(0, 20).map(fmt).join(', ');
        show('Kaspi не разрешил сохранить эту дату.' + (available ? ' Доступные даты: ' + available : ''), 'err');
      } else if (result && result.code === 'NOT_LOGGED_IN') {
        show('Сначала войдите в кабинет продавца Kaspi в открытой вкладке, затем нажмите «Сохранить дату» ещё раз.', 'err');
      } else {
        show('Не удалось изменить дату в Kaspi: ' + String(result && (result.error || result.message) || 'неизвестная ошибка'), 'err');
      }
    });
  }, true);
  // ---------- «Отзывы»: связь сайта с роботом ----------
  // Only on the GRANTS BOOK site itself (the manifest also matches other *.vercel.app hosts).
  const GB_SITE = /^grants-book-kaspi-assistant(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(location.hostname);
  if (GB_SITE) {
    const shareConfig = () => {
      let accessCode = '';
      try { accessCode = localStorage.getItem('gb_access_code') || ''; } catch (_) {}
      try { chrome.runtime.sendMessage({ type: 'REVIEWS_SITE_CONFIG', origin: location.origin, accessCode }, () => void chrome.runtime.lastError); } catch (_) {}
    };
    // The site page is rebuilt with document.write (which drops event listeners), so the channel
    // is a 1-second poll of attributes on <html>; timers survive the rewrite.
    // gb-reviews.js sets data-gb-reviews-run="<id>" → robot checks the queue now → result in data-gb-reviews-result.
    let lastRun = '';
    let lastCode = null;
    setInterval(() => {
      let code = '';
      try { code = localStorage.getItem('gb_access_code') || ''; } catch (_) {}
      if (code !== lastCode) { lastCode = code; shareConfig(); } // the code is often entered after the page loads
      const root = document.documentElement;
      if (!root) return;
      const version = chrome.runtime.getManifest().version;
      if (root.getAttribute('data-gb-extension') !== version) root.setAttribute('data-gb-extension', version);
      const run = root.getAttribute('data-gb-reviews-run') || '';
      if (!run || run === lastRun) return;
      lastRun = run;
      shareConfig();
      chrome.runtime.sendMessage({ type: 'REVIEWS_RUN_NOW' }, (result) => {
        const error = chrome.runtime.lastError;
        const payload = error ? { ok: false, error: error.message } : (result || { ok: false });
        document.documentElement.setAttribute('data-gb-reviews-result', JSON.stringify({ id: run, ...payload }));
      });
    }, 1000);

    // «Приёмка заказов»: даты переноса и перенос даты прибытия через кабинет Kaspi (kaspi-postpone.js).
    // gb-priemka.js кладёт запрос в data-gb-kaspi-req='{"id","op",...}', ответ — data-gb-kaspi-res='{"id",...}'.
    let lastKaspiReq = '';
    setInterval(() => {
      const root = document.documentElement;
      if (!root) return;
      const raw = root.getAttribute('data-gb-kaspi-req') || '';
      if (!raw || raw === lastKaspiReq) return;
      lastKaspiReq = raw;
      let req;
      try { req = JSON.parse(raw); } catch (_) { return; }
      if (!req || !req.id) return;
      const reply = (payload) => document.documentElement.setAttribute('data-gb-kaspi-res', JSON.stringify({ id: req.id, ...payload }));
      try {
        chrome.runtime.sendMessage({ type: 'KASPI_POSTPONE', op: req.op, codes: req.codes, code: req.code, days: req.days, date: req.date }, (result) => {
          const error = chrome.runtime.lastError;
          reply(error ? { ok: false, code: 'EXTENSION_ERROR', error: error.message } : (result || { ok: false, error: 'Расширение не ответило' }));
        });
      } catch (error) {
        reply({ ok: false, code: 'EXTENSION_ERROR', error: String(error && error.message || error) });
      }
    }, 400);
  }
})();
