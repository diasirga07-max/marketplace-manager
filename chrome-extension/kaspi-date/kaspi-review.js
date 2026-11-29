// GRANTS BOOK · «Отзывы»: helpers that run inside the kaspi.kz/mc tab.
// Injected with chrome.scripting.executeScript({ files: ['review-links.js', 'kaspi-review.js'] }),
// then called as window.__GB_REVIEW__[name](args). Re-injection is safe.
//
// Kaspi seller cabinet, checked on a real order (1160522435), 29.11.2026:
//   order card   https://kaspi.kz/mc/#/orders/{code}?from=ARCHIVED → div.single-order
//   products     a[href*="/shop/p/"] in the card; the number at the end is the Kaspi product code
//   open chat    div.web-chat-trigger («Сообщения по заказу», block «Покупатель») → click
//   chat widget  <webchat-widget>, OPEN shadow root, no iframe; stable data-testid:
//                textarea[data-testid="composer-input"] (placeholder «Сообщение...»)
//                div[data-testid="composer-send"] — a DIV; visible (parent
//                  .chat-composer-input__send--visible) only when the field has text
//                [data-testid="message-bubble"], [data-testid="message-list"],
//                [data-testid="chat-header"], [data-testid="frame-control-close"]
//   typing (Vue) native value setter + input event (bubbles, composed)
// Overrides: chrome.storage.local.gbReviewsSelectors arrive here as `cfg`.
(() => {
  'use strict';
  if (window.__GB_REVIEW__ && window.__GB_REVIEW__.version === 4) return;

  const SEL = {
    orderCard: 'div.single-order',
    productLinks: 'a[href*="/shop/p/"]',
    chatTrigger: 'div.web-chat-trigger',
    widget: 'webchat-widget',
    input: 'textarea[data-testid="composer-input"]',
    send: '[data-testid="composer-send"]',
    sendVisibleClass: 'chat-composer-input__send--visible',
    bubble: '[data-testid="message-bubble"]',
    list: '[data-testid="message-list"]',
    header: '[data-testid="chat-header"]',
    close: '[data-testid="frame-control-close"]',
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => !!(el && el.isConnected && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  const textOf = (el) => String((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
  const sel = (cfg) => ({ ...SEL, ...(cfg || {}) });

  async function waitFor(fn, timeout = 15000, step = 250) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      try { const v = fn(); if (v) return v; } catch (_) { /* keep waiting */ }
      await sleep(step);
    }
    return null;
  }

  function click(el) {
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (_) { /* ignore */ }
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      try { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, view: window })); } catch (_) { /* ignore */ }
    }
    el.click();
  }

  function widgetRoot(s) {
    const host = document.querySelector(s.widget);
    return host ? host.shadowRoot : null; // the shadow root is open
  }

  const inputOf = (s) => { const r = widgetRoot(s); const el = r && r.querySelector(s.input); return visible(el) ? el : null; };
  const bubbles = (s) => { const r = widgetRoot(s); return r ? [...r.querySelectorAll(s.bubble)] : []; };
  const bubbleText = (b) => `${b.textContent || ''} ${[...b.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).join(' ')}`;

  function loginState() {
    const password = [...document.querySelectorAll('input[type="password"]')].some(visible);
    const onMc = location.hostname === 'kaspi.kz' && location.pathname.startsWith('/mc');
    const loginRoute = /login|signin|auth|idmc/i.test(location.hash + location.pathname + location.hostname);
    return { url: location.href, title: document.title, loggedIn: onMc && !password && !loginRoute, password, loginRoute };
  }

  // Products of the order card: [{ code, name, href }] — the code comes from the /shop/p/ link.
  function orderProducts(s) {
    const card = document.querySelector(s.orderCard);
    if (!card) return [];
    const seen = new Map();
    for (const a of card.querySelectorAll(s.productLinks)) {
      const code = globalThis.GBReviewLinks.productCodeFromHref(a.getAttribute('href'));
      if (code && !seen.has(code)) seen.set(code, { code, name: textOf(a) || a.getAttribute('title') || '', href: a.getAttribute('href') });
    }
    return [...seen.values()];
  }

  const norm = (v) => String(v || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}]+/gu, '');

  // The robot loads #/orders/{code}?from=ARCHIVED first; this waits for the card and opens the chat.
  async function openChat({ code, firstName = '', cfg } = {}) {
    const s = sel(cfg);
    const state = loginState();
    if (!state.loggedIn) return { ok: false, step: 'login', needsLogin: true, error: 'Kaspi просит вход', state };
    // The robot loads #/orders/{code}?from=ARCHIVED; make sure the SPA really is on that route.
    if (!location.hash.startsWith(`#/orders/${code}`)) location.hash = `#/orders/${code}?from=ARCHIVED`;
    const card = await waitFor(() => { const c = document.querySelector(s.orderCard); return c && visible(c) && textOf(c).includes(String(code)) ? c : null; }, 25000);
    if (!card) return { ok: false, step: 'order', error: `Карточка заказа ${code} не открылась (нет div.single-order с этим номером)` };
    await sleep(800);
    const products = orderProducts(s);
    if (!inputOf(s)) {
      const trigger = [...card.querySelectorAll(s.chatTrigger)].find(visible) || [...document.querySelectorAll(s.chatTrigger)].find(visible);
      if (!trigger) return { ok: false, step: 'chat_trigger', error: 'В карточке нет «Сообщения по заказу» (div.web-chat-trigger)', products };
      click(trigger);
    }
    const input = await waitFor(() => inputOf(s), 15000);
    if (!input) return { ok: false, step: 'chat_input', error: 'Чат не открылся: нет поля composer-input', products };
    // The chat must be with this order's buyer: the header shows the buyer's name.
    const root = widgetRoot(s);
    const header = textOf(root.querySelector(s.header));
    const want = norm(firstName).slice(0, 4);
    if (want.length >= 3 && header && !norm(header).includes(want)) {
      return { ok: false, step: 'wrong_chat', error: `Открылся чат «${header}», а покупатель — ${firstName}`, products };
    }
    // Let the history load (message list present; give the bubbles a moment).
    await waitFor(() => root.querySelector(s.list), 8000);
    await sleep(1500);
    return { ok: true, products, header };
  }

  function readChat({ cfg, marker = 'productreview' } = {}) {
    const s = sel(cfg);
    if (!inputOf(s)) return { ok: false, error: 'Окно чата не открыто' };
    const all = bubbles(s);
    const m = marker.toLowerCase();
    return { ok: true, hasMarker: all.some((b) => bubbleText(b).toLowerCase().includes(m)), bubbles: all.length };
  }

  function setValue(ta, value) {
    ta.focus();
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    set.call(ta, value);
    ta.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  }

  function sendVisible(s) {
    const r = widgetRoot(s);
    const btn = r && r.querySelector(s.send);
    if (!btn) return null;
    const parentOn = btn.parentElement && btn.parentElement.classList.contains(s.sendVisibleClass);
    return parentOn || visible(btn) ? btn : null;
  }

  // → { ok, clicked, verified, via, error }. `clicked` = the message may have gone out (never retry then).
  async function sendMessage({ text, code, cfg } = {}) {
    const s = sel(cfg);
    const ta = inputOf(s);
    if (!ta) return { ok: false, clicked: false, error: 'Поле composer-input не найдено' };
    const value = String(text);
    const needle = `orderCode=${code}`;
    const before = bubbles(s).length;
    setValue(ta, value);
    const btn = await waitFor(() => sendVisible(s), 5000, 150);
    if (ta.value !== value) return { ok: false, clicked: false, error: 'Текст не вставился в поле ввода' };
    let via = 'button';
    if (btn) click(btn);
    else {
      via = 'enter'; // fallback only: the send button did not appear
      for (const type of ['keydown', 'keypress', 'keyup']) {
        ta.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, composed: true, cancelable: true }));
      }
    }
    // Confirmed: the field is empty and the last bubble carries our productreview link for this order.
    const confirmed = await waitFor(() => {
      const field = inputOf(s);
      const list = bubbles(s);
      const last = list[list.length - 1];
      return (!field || field.value === '') && list.length > before && last && /productreview/i.test(bubbleText(last)) && bubbleText(last).includes(needle);
    }, 15000, 400);
    if (confirmed) return { ok: true, clicked: true, verified: true, via };
    const field = inputOf(s);
    if (field && field.value === value && bubbles(s).length === before) {
      // Nothing happened: our text is still in the field and no new bubble → certainly not sent.
      setValue(field, '');
      return { ok: false, clicked: false, via, error: via === 'button' ? 'Кнопка отправки не сработала' : 'Кнопка отправки не появилась, Enter не отправил' };
    }
    return { ok: false, clicked: true, verified: false, via, error: 'Отправка не подтвердилась за 15 секунд' };
  }

  function closeChat({ cfg } = {}) {
    const s = sel(cfg);
    const r = widgetRoot(s);
    const btn = r && r.querySelector(s.close);
    if (btn) click(btn);
    return { ok: Boolean(btn) };
  }

  const describe = (el) => (el ? { tag: el.tagName.toLowerCase(), testid: el.getAttribute('data-testid') || '', cls: String(el.className || '').slice(0, 120), text: textOf(el).slice(0, 80) } : null);

  function probe({ cfg } = {}) {
    const s = sel(cfg);
    const r = widgetRoot(s);
    return {
      login: loginState(),
      orderCard: Boolean(document.querySelector(s.orderCard)),
      products: orderProducts(s),
      chatTrigger: describe(document.querySelector(s.chatTrigger)),
      widget: { present: Boolean(document.querySelector(s.widget)), shadowOpen: Boolean(r) },
      input: describe(r && r.querySelector(s.input)),
      send: describe(r && r.querySelector(s.send)),
      header: describe(r && r.querySelector(s.header)),
      bubbles: r ? r.querySelectorAll(s.bubble).length : 0,
      chatHasReviewLink: inputOf(s) ? readChat({ cfg }).hasMarker : null,
    };
  }

  function snapshot({ cfg } = {}) {
    const s = sel(cfg);
    const clone = document.documentElement.cloneNode(true);
    clone.querySelectorAll('script, noscript').forEach((el) => el.remove());
    const r = widgetRoot(s);
    const shadow = r ? `\n<!-- SHADOW ROOT of <webchat-widget> -->\n<template data-gb-shadow-host="webchat-widget">${r.innerHTML.replace(/<script[\s\S]*?<\/script>/gi, '')}</template>` : '';
    return {
      url: location.href,
      title: document.title,
      frame: window === window.top ? 'top' : 'iframe',
      viewport: { width: innerWidth, height: innerHeight },
      probe: probe({ cfg }),
      shadowRoots: r ? 1 : 0,
      html: `<!-- GRANTS BOOK snapshot ${new Date().toISOString()} ${location.href} -->\n${clone.outerHTML}${shadow}`,
    };
  }

  window.__GB_REVIEW__ = { version: 4, SEL, loginState, orderProducts: ({ cfg } = {}) => orderProducts(sel(cfg)), openChat, readChat, sendMessage, closeChat, probe, snapshot };
})();
