// GRANTS BOOK · «Отзывы»: helpers that run inside the kaspi.kz/mc tab.
// Injected by reviews-robot.js / popup.js with chrome.scripting.executeScript({ files: ['kaspi-review.js'] }),
// then called as window.__GB_REVIEW__[name](args). Re-injection is safe.
//
// What the cabinet looks like (snapshot 29.11.2026):
//   • the chat is NOT part of the page: it is the web component <webchat-widget> with its own
//     shadow DOM — a «Сообщения» panel on the right (search «Поиск в чатах», tabs Все / Новые /
//     Заказы / Товары, conversation view with the field «Сообщение…»). Ordinary querySelector
//     does not see inside it, so every lookup here walks the shadow roots too
//     (chrome.dom.openOrClosedShadowRoot also opens closed roots for an extension).
//   • there is no /orders/{code} page: an order is opened with the «Номер заказа» field + «Поиск»,
//     the same way the date feature (kaspi-automation.js) does it.
// Selector overrides live in chrome.storage.local.gbReviewsSelectors and arrive here as `cfg`.
(() => {
  'use strict';
  if (window.__GB_REVIEW__ && window.__GB_REVIEW__.version === 3) return;

  const DEFAULTS = {
    archiveHash: '#/orders?status=ARCHIVED',
    chatButtonTexts: ['Написать покупателю', 'Чат с покупателем', 'Написать сообщение', 'Связаться с покупателем', 'Открыть чат', 'Написать', 'Чат'],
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

  // ---------- shadow DOM ----------
  function shadowOf(el) {
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && chrome.dom.openOrClosedShadowRoot) return chrome.dom.openOrClosedShadowRoot(el) || null;
    } catch (_) { /* not an extension context */ }
    return null;
  }

  // document + every shadow root inside it (recursively).
  function allRoots() {
    const roots = [document];
    for (let i = 0; i < roots.length; i += 1) {
      for (const el of roots[i].querySelectorAll('*')) {
        const sr = shadowOf(el);
        if (sr && !roots.includes(sr)) roots.push(sr);
      }
    }
    return roots;
  }

  function qa(selector, scope) {
    const roots = scope ? [scope] : allRoots();
    const out = [];
    for (const r of roots) for (const el of r.querySelectorAll(selector)) out.push(el);
    return out;
  }

  function widgetRoot() {
    const host = document.querySelector('webchat-widget');
    return host ? shadowOf(host) : null;
  }

  // Inside a shadow root walk up across the host boundary.
  function parentOf(el) {
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode && el.getRootNode();
    return root && root.host ? root.host : null;
  }

  function click(el) {
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (_) { /* ignore */ }
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      try { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, view: window })); } catch (_) { /* ignore */ }
    }
    el.click();
  }

  function setNativeValue(input, value) {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(input, value); else input.value = value;
    input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
    input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  function loginState() {
    const href = location.href;
    const password = qa('input[type="password"]').some(visible);
    const onMc = location.hostname === 'kaspi.kz' && location.pathname.startsWith('/mc');
    const loginRoute = /login|signin|auth|idmc/i.test(location.hash + location.pathname + location.hostname);
    const smsHint = /код из sms|sms-код|введите код|смс/i.test(textOf(document.body).slice(0, 4000));
    return { url: href, title: document.title, loggedIn: onMc && !password && !loginRoute, password, loginRoute, smsHint };
  }

  // ---------- order ----------
  const orderSearchInput = () => [...document.querySelectorAll('input')].filter(visible)
    .find((i) => /номер заказа/i.test(`${i.placeholder || ''} ${i.getAttribute('aria-label') || ''}`)) || null;

  // Opens the order card by its code: Архив → «Номер заказа» → «Поиск» → the order in the results.
  async function openOrder({ code, cfg } = {}) {
    const c = conf(cfg);
    const want = String(code);
    if (!/^#\/orders/.test(location.hash)) location.hash = c.archiveHash;
    let input = await waitFor(orderSearchInput, 15000);
    if (!input) { location.hash = c.archiveHash; input = await waitFor(orderSearchInput, 15000); }
    if (!input) return { ok: false, step: 'order_search', error: 'Не найдено поле «Номер заказа» в кабинете' };
    input.focus();
    setNativeValue(input, want);
    const button = [...document.querySelectorAll('button')].filter(visible).find((b) => textOf(b) === 'Поиск');
    if (button) click(button); else input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    const isCode = (el) => { const t = textOf(el); return t === want || t === `№ ${want}` || t === `№${want}`; };
    // Prefer the clickable element itself (a link / button with the number), not the table cell around it.
    const findHit = () => {
      const matches = [...document.querySelectorAll('a, button, [role="button"], td, span, div')].filter(visible).filter(isCode);
      if (!matches.length) return null;
      return matches.find((el) => el.matches('a, button, [role="button"]'))
        || matches.map((el) => el.querySelector('a, button, [role="button"]')).find(Boolean)
        || matches.map((el) => el.closest('a, button, [role="button"]')).find(Boolean)
        || matches[matches.length - 1];
    };
    const hit = await waitFor(findHit, 20000);
    if (!hit) return { ok: false, step: 'order_not_found', error: `Заказ ${want} не найден поиском в кабинете` };
    const before = location.href;
    click(hit);
    // The card is open when the URL changed or the search list is gone while the number is still on screen.
    const opened = await waitFor(() => location.href !== before || (!orderSearchInput() && textOf(document.body).includes(want)), 12000);
    if (!opened) return { ok: false, step: 'order_card', error: `Карточка заказа ${want} не открылась` };
    await sleep(1500);
    return { ok: true, url: location.href };
  }

  // ---------- chat ----------
  function chatInputs(c) {
    if (c.inputSelector) return qa(c.inputSelector).filter(visible);
    const wr = widgetRoot();
    const pick = (scope) => {
      const all = qa('textarea, [contenteditable="true"], [contenteditable=""], input[type="text"], input:not([type])', scope).filter(visible);
      return all.filter((el) => !/поиск/i.test(el.getAttribute('placeholder') || '')
        && (/сообщ|message|напиш|хабарлама|жаз/i.test(`${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('data-placeholder') || ''}`)
          || el.tagName === 'TEXTAREA' || el.isContentEditable));
    };
    if (wr) { const inWidget = pick(wr); if (inWidget.length) return inWidget; }
    return pick(null);
  }

  function chatInput(c) {
    const list = chatInputs(c);
    return list.length ? list[list.length - 1] : null;
  }

  function chatRoot(c, input) {
    if (c.chatRootSelector) return qa(c.chatRootSelector)[0] || null;
    if (!input) return null;
    let el = parentOf(input);
    for (let i = 0; el && i < 14; i += 1, el = parentOf(el)) {
      if (el.tagName === 'WEBCHAT-WIDGET') return el;
      const rect = el.getBoundingClientRect();
      if (rect.height >= 280 && textOf(el).length > 0) return el;
    }
    return parentOf(input);
  }

  function chatButtonCandidates(c) {
    if (c.chatButtonSelector) return qa(c.chatButtonSelector).filter(visible);
    const nodes = qa('button, a, [role="button"], [role="tab"]').filter(visible);
    const out = [];
    for (const t of c.chatButtonTexts) {
      const q = t.toLowerCase();
      for (const el of nodes) {
        const label = `${textOf(el)} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.toLowerCase().trim();
        if ((label === q || (q.length > 4 && label.includes(q))) && !out.includes(el)) out.push(el);
      }
    }
    return out;
  }

  function sendButton(c, root, input) {
    if (c.sendButtonSelector) return qa(c.sendButtonSelector).filter(visible).pop() || null;
    const scope = root && root.tagName === 'WEBCHAT-WIDGET' ? widgetRoot() : root;
    const buttons = qa('button, [role="button"]', scope || null).filter(visible);
    const byLabel = buttons.find((b) => /отправ|send|жіберу/i.test(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.getAttribute('type') === 'submit' ? 'send' : ''}`));
    if (byLabel) return byLabel;
    const byText = buttons.find((b) => c.sendButtonTexts.some((t) => textOf(b).toLowerCase() === t.toLowerCase()));
    if (byText) return byText;
    return null; // icon-only button unknown → Enter in the field (see sendMessage)
  }

  function describe(el) {
    if (!el) return null;
    const attrs = {};
    for (const a of ['id', 'class', 'role', 'type', 'name', 'placeholder', 'aria-label', 'title', 'data-testid', 'contenteditable', 'href']) {
      const v = el.getAttribute && el.getAttribute(a);
      if (v != null && v !== '') attrs[a] = String(v).slice(0, 120);
    }
    const root = el.getRootNode && el.getRootNode();
    return { tag: el.tagName.toLowerCase(), attrs, text: textOf(el).slice(0, 80), inShadow: Boolean(root && root.host) };
  }

  async function openChat({ code, cfg } = {}) {
    const c = conf(cfg);
    const state = loginState();
    if (!state.loggedIn) return { ok: false, step: 'login', needsLogin: true, error: 'Kaspi просит вход', state };
    const order = await openOrder({ code, cfg });
    if (!order.ok) return order;
    let input = chatInput(c);
    if (!input) {
      const candidates = chatButtonCandidates(c);
      if (!candidates.length) return { ok: false, step: 'chat_button', error: 'В карточке заказа не найдена кнопка чата с покупателем' };
      click(candidates[0]);
      input = await waitFor(() => chatInput(c), 15000);
      if (!input) return { ok: false, step: 'chat_input', error: 'Чат не открылся (нет поля «Сообщение…»)', clicked: describe(candidates[0]) };
    }
    const root = chatRoot(c, input);
    await sleep(1500); // let the history load
    return { ok: true, input: describe(input), root: describe(root) };
  }

  function chatText(root) {
    if (!root) return { text: '', hrefs: [] };
    const scope = root.tagName === 'WEBCHAT-WIDGET' ? widgetRoot() : root;
    const els = scope && scope.querySelectorAll ? [...scope.querySelectorAll('*')] : [];
    const text = root.tagName === 'WEBCHAT-WIDGET' ? els.map((e) => (e.children.length ? '' : e.textContent || '')).join(' ') : textOf(root);
    const hrefs = els.filter((e) => e.tagName === 'A').map((a) => a.getAttribute('href') || '');
    return { text, hrefs };
  }

  function readChat({ cfg, marker = 'productreview' } = {}) {
    const c = conf(cfg);
    const input = chatInput(c);
    if (!input) return { ok: false, error: 'Окно чата не открыто' };
    const root = chatRoot(c, input);
    const { text, hrefs } = chatText(root);
    const m = marker.toLowerCase();
    return { ok: true, hasMarker: text.toLowerCase().includes(m) || hrefs.some((h) => h.toLowerCase().includes(m)), textLength: text.length };
  }

  function setText(input, value) {
    input.focus();
    if (input.isContentEditable) {
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, value);
      if (textOf(input) !== value.replace(/\s+/g, ' ').trim()) {
        input.textContent = value;
        input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
      }
      return;
    }
    setNativeValue(input, value);
  }

  const inputValue = (input) => (input.isContentEditable ? textOf(input) : String(input.value || '')).trim();
  const count = (text, needle) => (needle ? text.split(needle).length - 1 : 0);
  const occurrences = (root, needle) => { const { text, hrefs } = chatText(root); return count(`${text} ${hrefs.join(' ')}`, needle); };

  // → { ok, clicked, verified, error }. `clicked` = the send action was triggered (never retry then).
  async function sendMessage({ text, code, cfg } = {}) {
    const c = conf(cfg);
    const input = chatInput(c);
    if (!input) return { ok: false, clicked: false, error: 'Поле «Сообщение…» не найдено' };
    const root = chatRoot(c, input);
    const needle = `orderCode=${code}`;
    const before = occurrences(root, needle);
    setText(input, String(text));
    await sleep(600);
    if (!inputValue(input)) return { ok: false, clicked: false, error: 'Текст не вставился в поле ввода' };
    const button = sendButton(c, root, input);
    if (button) {
      if (button.disabled || button.getAttribute('aria-disabled') === 'true') return { ok: false, clicked: false, error: 'Кнопка «Отправить» неактивна' };
      click(button);
    } else {
      // Icon-only send button not recognised: Enter in the field (the usual chat behaviour).
      for (const type of ['keydown', 'keypress', 'keyup']) {
        input.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, composed: true, cancelable: true }));
      }
    }
    const verified = await waitFor(() => {
      const field = chatInput(c);
      const r = chatRoot(c, field) || root;
      return occurrences(r, needle) > before && (!field || !inputValue(field));
    }, 15000, 400);
    if (!verified) {
      const field = chatInput(c);
      if (!button && field && inputValue(field) === inputValue({ isContentEditable: false, value: String(text) })) {
        // Enter did nothing: our text is still in the field untouched → certainly not sent. Clear it, allow a retry.
        setText(field, '');
        return { ok: false, clicked: false, via: 'enter', error: 'Не найдена кнопка отправки, Enter не отправил сообщение' };
      }
      return { ok: false, clicked: true, verified: false, via: button ? 'button' : 'enter', error: 'Сообщение не появилось в чате за 15 секунд' };
    }
    return { ok: true, clicked: true, verified: true, via: button ? 'button' : 'enter' };
  }

  // What the robot would pick on this page — included in «Снять структуру чата».
  function probe({ cfg } = {}) {
    const c = conf(cfg);
    const input = chatInput(c);
    const root = chatRoot(c, input);
    const wr = widgetRoot();
    return {
      login: loginState(),
      widget: { present: Boolean(document.querySelector('webchat-widget')), shadowReadable: Boolean(wr), elements: wr ? wr.querySelectorAll('*').length : 0 },
      orderSearch: describe(orderSearchInput()),
      chatButtons: chatButtonCandidates(c).slice(0, 5).map(describe),
      inputs: chatInputs(c).slice(0, 5).map(describe),
      chosenInput: describe(input),
      chatRoot: describe(root),
      sendButton: describe(sendButton(c, root, input)),
      chatHasReviewLink: input ? readChat({ cfg }).hasMarker : null,
      iframes: [...document.querySelectorAll('iframe')].map((f) => ({ src: String(f.src || '').slice(0, 200), visible: visible(f) })),
    };
  }

  function snapshot({ cfg } = {}) {
    const clone = document.documentElement.cloneNode(true);
    clone.querySelectorAll('script, noscript').forEach((el) => el.remove());
    const live = document.querySelectorAll('input, textarea');
    const copies = clone.querySelectorAll('input, textarea');
    live.forEach((el, i) => { if (copies[i]) copies[i].setAttribute('data-gb-value', String(el.value || '').slice(0, 200)); });
    // Shadow roots (the chat widget) are not part of outerHTML: append each one as a <template>.
    const shadows = allRoots().slice(1).map((sr) => {
      const host = describe(sr.host);
      const html = sr.innerHTML.replace(/<script[\s\S]*?<\/script>/gi, '');
      return `\n<!-- SHADOW ROOT of <${host.tag}> (${sr.mode || 'open'}) -->\n<template data-gb-shadow-host="${host.tag}">${html}</template>`;
    });
    const interactive = qa('button, a, input, textarea, select, [role], [contenteditable]').filter(visible).slice(0, 600).map(describe);
    return {
      url: location.href,
      title: document.title,
      frame: window === window.top ? 'top' : 'iframe',
      viewport: { width: innerWidth, height: innerHeight },
      probe: probe({ cfg }),
      shadowRoots: shadows.length,
      interactive,
      html: `<!-- GRANTS BOOK snapshot ${new Date().toISOString()} ${location.href} -->\n${clone.outerHTML}${shadows.join('')}`,
    };
  }

  window.__GB_REVIEW__ = { version: 3, loginState, openOrder, openChat, readChat, sendMessage, probe, snapshot };
})();
