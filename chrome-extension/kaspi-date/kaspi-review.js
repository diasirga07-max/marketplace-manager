// GRANTS BOOK · «Отзывы»: helpers that run inside the kaspi.kz/mc tab.
// Injected by background.js / popup.js with chrome.scripting.executeScript({ files: ['kaspi-review.js'] }),
// then called as window.__GB_REVIEW__[name](args). Re-injection is safe.
//
// Selectors are not documented by Kaspi: the defaults below are guesses by visible text and
// element type. Use «Снять структуру чата» in the extension popup and send the files to fit them;
// overrides live in chrome.storage.local.gbReviewsSelectors and arrive here as `cfg`.
(() => {
  'use strict';
  if (window.__GB_REVIEW__ && window.__GB_REVIEW__.version === 2) return;

  const DEFAULTS = {
    chatButtonTexts: ['Чат с покупателем', 'Написать покупателю', 'Написать сообщение', 'Открыть чат', 'Чат', 'Сообщения', 'Написать'],
    chatButtonSelector: '',
    inputSelector: '',
    sendButtonSelector: '',
    sendButtonTexts: ['Отправить'],
    chatRootSelector: '',
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => !!(el && el.isConnected && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  const textOf = (el) => String((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
  const conf = (cfg) => ({ ...DEFAULTS, ...(cfg || {}) });

  async function waitFor(fn, timeout = 15000, step = 250) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      try { const v = fn(); if (v) return v; } catch (_) { /* keep waiting */ }
      await sleep(step);
    }
    return null;
  }

  function click(el) {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      try { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window })); } catch (_) { /* ignore */ }
    }
    el.click();
  }

  function loginState() {
    const href = location.href;
    const password = [...document.querySelectorAll('input[type="password"]')].some(visible);
    const onMc = location.hostname === 'kaspi.kz' && location.pathname.startsWith('/mc');
    const loginRoute = /login|signin|auth|idmc/i.test(location.hash + location.pathname + location.hostname);
    const smsHint = /код из sms|sms-код|введите код|смс/i.test(textOf(document.body).slice(0, 4000));
    return { url: href, title: document.title, loggedIn: onMc && !password && !loginRoute, password, loginRoute, smsHint };
  }

  // ---------- locating the chat ----------
  function chatInputs(c) {
    if (c.inputSelector) return [...document.querySelectorAll(c.inputSelector)].filter(visible);
    const all = [...document.querySelectorAll('textarea, [contenteditable="true"], [contenteditable=""], input[type="text"], input:not([type])')].filter(visible);
    const hinted = all.filter((el) => /сообщ|message|напиш|хабарлама|жаз/i.test(`${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('data-placeholder') || ''}`));
    if (hinted.length) return hinted;
    return all.filter((el) => el.tagName === 'TEXTAREA' || el.isContentEditable);
  }

  function chatInput(c) {
    const list = chatInputs(c);
    return list.length ? list[list.length - 1] : null;
  }

  function chatRoot(c, input) {
    if (c.chatRootSelector) return document.querySelector(c.chatRootSelector);
    if (!input) return null;
    let el = input.parentElement;
    for (let i = 0; el && i < 12; i += 1, el = el.parentElement) {
      const rect = el.getBoundingClientRect();
      if (rect.height >= 280 && textOf(el).length > 0) return el;
    }
    return input.parentElement;
  }

  function chatButtonCandidates(c) {
    if (c.chatButtonSelector) return [...document.querySelectorAll(c.chatButtonSelector)].filter(visible);
    const nodes = [...document.querySelectorAll('button, a, [role="button"], [role="tab"]')].filter(visible);
    const out = [];
    for (const t of c.chatButtonTexts) {
      const q = t.toLowerCase();
      for (const el of nodes) {
        const label = `${textOf(el)} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.toLowerCase().trim();
        if (label === q || (q.length > 4 && label.includes(q))) if (!out.includes(el)) out.push(el);
      }
    }
    return out;
  }

  function sendButton(c, root, input) {
    if (c.sendButtonSelector) return [...document.querySelectorAll(c.sendButtonSelector)].filter(visible).pop() || null;
    const scope = root || document;
    const buttons = [...scope.querySelectorAll('button, [role="button"]')].filter(visible);
    const byLabel = buttons.find((b) => /отправ|send|жіберу/i.test(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.getAttribute('type') === 'submit' ? 'send' : ''}`));
    if (byLabel) return byLabel;
    const byText = buttons.find((b) => c.sendButtonTexts.some((t) => textOf(b).toLowerCase() === t.toLowerCase()));
    if (byText) return byText;
    // The button right next to the input (icon-only send buttons).
    let el = input && input.parentElement;
    for (let i = 0; el && i < 4; i += 1, el = el.parentElement) {
      const near = [...el.querySelectorAll('button, [role="button"]')].filter(visible);
      if (near.length) return near[near.length - 1];
    }
    return null;
  }

  function describe(el) {
    if (!el) return null;
    const attrs = {};
    for (const a of ['id', 'class', 'role', 'type', 'name', 'placeholder', 'aria-label', 'title', 'data-testid', 'contenteditable']) {
      const v = el.getAttribute && el.getAttribute(a);
      if (v != null && v !== '') attrs[a] = String(v).slice(0, 120);
    }
    return { tag: el.tagName.toLowerCase(), attrs, text: textOf(el).slice(0, 80) };
  }

  // ---------- actions ----------
  async function openChat({ code, cfg } = {}) {
    const c = conf(cfg);
    const state = loginState();
    if (!state.loggedIn) return { ok: false, step: 'login', needsLogin: true, error: 'Kaspi просит вход', state };
    const loaded = await waitFor(() => textOf(document.body).includes(String(code)), 25000);
    if (!loaded) return { ok: false, step: 'order', error: `Страница заказа ${code} не открылась` };
    await sleep(800);
    let input = chatInput(c);
    if (!input) {
      const candidates = chatButtonCandidates(c);
      if (!candidates.length) return { ok: false, step: 'chat_button', error: 'Не найдена кнопка чата с покупателем' };
      click(candidates[0]);
      input = await waitFor(() => chatInput(c), 15000);
      if (!input) return { ok: false, step: 'chat_input', error: 'Чат открылся без поля ввода (или не открылся)', clicked: describe(candidates[0]) };
    }
    const root = chatRoot(c, input);
    await sleep(1500); // let the history load
    return { ok: true, input: describe(input), root: describe(root) };
  }

  function readChat({ cfg, marker = 'productreview' } = {}) {
    const c = conf(cfg);
    const input = chatInput(c);
    const root = chatRoot(c, input);
    if (!root) return { ok: false, error: 'Окно чата не найдено' };
    const text = textOf(root);
    const hrefs = [...root.querySelectorAll('a[href]')].map((a) => a.getAttribute('href') || '');
    const hasMarker = text.toLowerCase().includes(marker.toLowerCase()) || hrefs.some((h) => h.toLowerCase().includes(marker.toLowerCase()));
    return { ok: true, hasMarker, textLength: text.length };
  }

  function setText(input, value) {
    input.focus();
    if (input.isContentEditable) {
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, value);
      if (textOf(input) !== value.replace(/\s+/g, ' ').trim()) {
        input.textContent = value;
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      }
      return;
    }
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value') && Object.getOwnPropertyDescriptor(proto, 'value').set;
    if (setter) setter.call(input, value); else input.value = value;
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const inputValue = (input) => (input.isContentEditable ? textOf(input) : String(input.value || '')).trim();
  const count = (text, needle) => (needle ? text.split(needle).length - 1 : 0);

  // → { ok, clicked, verified, error }. `clicked` = the send action was triggered (never retry then).
  async function sendMessage({ text, code, cfg } = {}) {
    const c = conf(cfg);
    const input = chatInput(c);
    if (!input) return { ok: false, clicked: false, error: 'Поле ввода чата не найдено' };
    const root = chatRoot(c, input);
    const needle = `orderCode=${code}`;
    const before = count(textOf(root) + [...(root || document).querySelectorAll('a[href]')].map((a) => a.href).join(' '), needle);
    setText(input, String(text));
    await sleep(500);
    if (!inputValue(input)) return { ok: false, clicked: false, error: 'Текст не вставился в поле ввода' };
    const button = sendButton(c, root, input);
    if (!button) return { ok: false, clicked: false, error: 'Кнопка «Отправить» не найдена' };
    if (button.disabled || button.getAttribute('aria-disabled') === 'true') return { ok: false, clicked: false, error: 'Кнопка «Отправить» неактивна' };
    click(button);
    const verified = await waitFor(() => {
      const r = chatRoot(c, chatInput(c)) || root;
      const now = count(textOf(r) + [...r.querySelectorAll('a[href]')].map((a) => a.href).join(' '), needle);
      const field = chatInput(c);
      return now > before && (!field || !inputValue(field));
    }, 15000, 400);
    if (!verified) return { ok: false, clicked: true, verified: false, error: 'Сообщение не появилось в чате за 15 секунд' };
    return { ok: true, clicked: true, verified: true };
  }

  // What the robot would pick on this page — included in «Снять структуру чата».
  function probe({ cfg } = {}) {
    const c = conf(cfg);
    const input = chatInput(c);
    const root = chatRoot(c, input);
    return {
      login: loginState(),
      chatButtons: chatButtonCandidates(c).slice(0, 5).map(describe),
      inputs: chatInputs(c).slice(0, 5).map(describe),
      chosenInput: describe(input),
      chatRoot: describe(root),
      sendButton: describe(sendButton(c, root, input)),
      chatHasReviewLink: root ? readChat({ cfg }).hasMarker : null,
      iframes: [...document.querySelectorAll('iframe')].map((f) => ({ src: String(f.src || '').slice(0, 200), visible: visible(f) })),
    };
  }

  function snapshot({ cfg } = {}) {
    const clone = document.documentElement.cloneNode(true);
    clone.querySelectorAll('script, noscript').forEach((el) => el.remove());
    // Keep values of form fields visible in the saved HTML.
    const live = document.querySelectorAll('input, textarea');
    const copies = clone.querySelectorAll('input, textarea');
    live.forEach((el, i) => { if (copies[i]) copies[i].setAttribute('data-gb-value', String(el.value || '').slice(0, 200)); });
    const interactive = [...document.querySelectorAll('button, a, input, textarea, select, [role], [contenteditable]')]
      .filter(visible).slice(0, 400).map(describe);
    return {
      url: location.href,
      title: document.title,
      frame: window === window.top ? 'top' : 'iframe',
      viewport: { width: innerWidth, height: innerHeight },
      probe: probe({ cfg }),
      interactive,
      html: `<!-- GRANTS BOOK snapshot ${new Date().toISOString()} ${location.href} -->\n${clone.outerHTML}`,
    };
  }

  window.__GB_REVIEW__ = { version: 2, loginState, openChat, readChat, sendMessage, probe, snapshot };
})();
