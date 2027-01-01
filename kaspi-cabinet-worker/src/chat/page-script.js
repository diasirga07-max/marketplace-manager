'use strict';

// Помощники, которые выполняются ВНУТРИ страницы кабинета kaspi.kz/mc (page.evaluate).
// Чат Kaspi — <webchat-widget> с открытым shadow root (проверено 29.11.2026 на карточке
// заказа, см. chrome-extension/kaspi-date/kaspi-review.js):
//   поле ввода   textarea[data-testid="composer-input"]
//   отправка     [data-testid="composer-send"] (видна, когда родитель .chat-composer-input__send--visible)
//   сообщения    [data-testid="message-bubble"] внутри [data-testid="message-list"]
//   шапка        [data-testid="chat-header"], закрыть [data-testid="frame-control-close"]
// Список чатов виджета «Сообщения» на живой странице НЕ проверен: селекторы ниже — догадки
// с запасными вариантами. Если список не найден, робот сохраняет probe() (только data-testid
// и классы, без текста покупателей), по нему селекторы правятся в одном месте — LIST.

function pageScript() {
  if (window.__GB_KC__ && window.__GB_KC__.version === 1) return;

  const SEL = {
    widget: 'webchat-widget',
    input: 'textarea[data-testid="composer-input"]',
    send: '[data-testid="composer-send"]',
    sendVisibleClass: 'chat-composer-input__send--visible',
    bubble: '[data-testid="message-bubble"]',
    list: '[data-testid="message-list"]',
    header: '[data-testid="chat-header"]',
    close: '[data-testid="frame-control-close"]',
    orderCard: 'div.single-order',
    orderChatTrigger: 'div.web-chat-trigger',
    productLinks: 'a[href*="/shop/p/"]',
  };

  // Кнопка, открывающая виджет «Сообщения», и элементы списка чатов (по порядку попыток).
  const LIST = {
    triggers: [
      '[data-testid*="messages-trigger"]', '[data-testid*="chat-trigger"]', '[data-testid*="launcher"]',
      '[data-testid*="webchat"]', '[class*="messages-widget"]', '[class*="chat-launcher"]', '[class*="webchat-trigger"]',
    ],
    triggerText: /^(сообщения|хабарламалар|чаты|мессенджер)(\s*\d+)?$/i,
    // Внутри виджета <webchat-widget> (shadow root) — все варианты по порядку.
    items: [
      '[data-testid="chat-list-item"]', '[data-testid*="chat-list-item"]', '[data-testid*="chat-item"]',
      '[data-testid*="conversation-item"]', '[data-testid*="conversation"]', '[data-testid*="dialog-item"]',
      '[data-testid*="channel-item"]', '[data-testid*="chat-preview"]', '[data-testid*="list-item"]',
      '[role="listitem"]', 'li',
    ],
    // На самой странице кабинета — только то, что прямо названо чатом. Общие li и
    // [role=listitem] там совпадают с вкладками статусов заказов, а не с чатами.
    pageItems: [
      '[data-testid="chat-list-item"]', '[data-testid*="chat-list-item"]', '[data-testid*="chat-item"]',
      '[data-testid*="conversation-item"]', '[data-testid*="dialog-item"]', '[data-testid*="chat-preview"]',
    ],
    back: ['[data-testid*="back"]', '[data-testid*="frame-control-back"]', '[aria-label*="Назад"]', '[aria-label*="back" i]'],
  };

  // Тот же шаблон, что CABINET_TAB в rules.js (тест проверяет совпадение).
  const CABINET_TAB = /^(kaspi\s*доставка|предзаказ|упаковка|передача|возвраты?|новые|архив|выданные|отмен[её]нные|на доставке|в пути|заказы|товары|склад|настройки|аналитика|финансы|отзывы|продажи|главная)(\s*\(?\d+\)?)?$/i;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => !!(el && el.isConnected && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  const textOf = (el) => String((el && (el.innerText || el.textContent)) || '').replace(/[ \t]+/g, ' ').trim();
  const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  async function waitFor(fn, timeout = 15000, step = 250) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      try { const v = fn(); if (v) return v; } catch (_) { /* ждём */ }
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

  function hosts() {
    return [...document.querySelectorAll(SEL.widget)].filter((h) => h.shadowRoot);
  }
  function root() {
    const all = hosts();
    return (all.find((h) => visible(h)) || all[0] || {}).shadowRoot || null;
  }
  const qa = (r, s) => (r ? [...r.querySelectorAll(s)] : []);

  const inputOf = () => { const el = qa(root(), SEL.input)[0]; return visible(el) ? el : null; };
  const bubbles = () => qa(root(), SEL.bubble);
  const bubbleRaw = (b) => `${b.textContent || ''} ${[...b.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).join(' ')}`;

  function loginState() {
    const password = [...document.querySelectorAll('input[type="password"]')].some(visible);
    const onMc = location.hostname === 'kaspi.kz' && location.pathname.startsWith('/mc');
    return { loggedIn: onMc && !password };
  }

  // ---------- список чатов ----------
  function firstLine(el) {
    return oneLine(String((el && (el.innerText || el.textContent)) || '').split('\n').find((l) => l.trim()) || '');
  }
  // Ссылка уводит страницу (вкладка статуса, пункт меню) — это не чат виджета.
  function leavesPage(el) {
    const a = el.matches && el.matches('a[href]') ? el : (el.closest && el.closest('a[href]')) || (el.querySelector && el.querySelector('a[href]'));
    if (!a) return false;
    const href = String(a.getAttribute('href') || '').trim();
    return Boolean(href) && href !== '#' && !/^javascript:/i.test(href);
  }
  function chatLike(el) {
    return visible(el) && !el.closest(SEL.list) && textOf(el).length > 1 && !CABINET_TAB.test(firstLine(el)) && !leavesPage(el);
  }

  function listItems() {
    const scopes = hosts().map((h) => ({ scope: h.shadowRoot, selectors: LIST.items, inShadow: true }));
    scopes.push({ scope: document, selectors: LIST.pageItems, inShadow: false });
    for (const { scope, selectors, inShadow } of scopes) {
      for (const s of selectors) {
        const found = qa(scope, s).filter(chatLike);
        if (found.length) return { items: found, selector: s, inShadow };
      }
    }
    return { items: [], selector: '', inShadow: false };
  }

  function listChats() {
    const { items, selector, inShadow } = listItems();
    return {
      ok: items.length > 0,
      selector,
      inShadow,
      chats: items.map((el, index) => {
        const lines = String(el.innerText || el.textContent || '').split('\n').map(oneLine).filter(Boolean).slice(0, 8);
        const badge = el.querySelector('[data-testid*="unread"], [class*="unread"], [class*="badge"], [class*="counter"]');
        return { index, lines, unread: Boolean(badge && /\d/.test(textOf(badge))) };
      }),
    };
  }

  function triggerCandidates() {
    const found = [];
    for (const s of LIST.triggers) found.push(...[...document.querySelectorAll(s)].filter(visible));
    const textual = [...document.querySelectorAll('button, a, div, span')]
      .filter((el) => visible(el) && el.children.length <= 3 && LIST.triggerText.test(oneLine(el.innerText || el.textContent)))
      .sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
    found.push(...textual);
    return found.filter((el) => !el.closest(SEL.orderCard));
  }

  async function openList() {
    if (!loginState().loggedIn) return { ok: false, step: 'login' };
    if (inputOf()) await back();
    let list = listChats();
    if (list.ok) return { ok: true, ...list, opened: false };
    const triggers = triggerCandidates();
    for (const t of triggers.slice(0, 4)) {
      click(t);
      const appeared = await waitFor(() => listChats().ok, 8000, 300);
      if (appeared) return { ok: true, ...listChats(), opened: true };
    }
    return { ok: false, step: triggers.length ? 'list' : 'trigger', triggers: triggers.length };
  }

  async function back() {
    const r = root();
    for (const s of LIST.back) {
      const el = qa(r, s).find(visible);
      if (el) {
        click(el);
        if (await waitFor(() => !inputOf(), 3000, 200)) return true;
      }
    }
    for (const target of [r && r.activeElement, document.activeElement, document]) {
      if (!target) continue;
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, composed: true }));
    }
    return Boolean(await waitFor(() => !inputOf(), 3000, 200));
  }

  async function openChatAt({ index }) {
    const { items } = listItems();
    const el = items[index];
    if (!el) return { ok: false, error: 'Чат пропал из списка' };
    click(el);
    const input = await waitFor(() => inputOf(), 10000);
    if (!input) return { ok: false, error: 'Чат не открылся: нет поля ввода' };
    await waitFor(() => qa(root(), SEL.list)[0], 6000);
    await sleep(1200);
    return { ok: true, header: headerLines() };
  }

  // ---------- переписка ----------
  function headerLines() {
    const h = qa(root(), SEL.header)[0];
    return String((h && (h.innerText || h.textContent)) || '').split('\n').map(oneLine).filter(Boolean).slice(0, 6);
  }

  const SHOP = /(^|[\s_-])(own|out|outgoing|outbound|my|mine|self|sent|right|merchant|seller|operator|agent)([\s_-]|$)/;
  const BUYER = /(^|[\s_-])(in|incoming|inbound|left|received|client|customer|buyer|interlocutor|other|companion)([\s_-]|$)/;

  function sideOf(b, listRect) {
    let el = b;
    for (let k = 0; k < 5 && el && el !== document.body; k += 1) {
      const c = `${typeof el.className === 'string' ? el.className : ''} ${(el.getAttribute && el.getAttribute('data-testid')) || ''}`.toLowerCase();
      if (/outgoing|outbound|--own|--out\b|--my\b|--self|--right/.test(c)) return { side: 'shop', by: 'class' };
      if (/incoming|inbound|--in\b|--left|--other|--client|--customer/.test(c)) return { side: 'buyer', by: 'class' };
      el = el.parentElement;
    }
    if (listRect && listRect.width > 0) {
      const r = b.getBoundingClientRect();
      if (r.width > 0 && r.width < listRect.width * 0.92) {
        const mid = listRect.left + listRect.width / 2;
        return { side: r.left + r.width / 2 > mid ? 'shop' : 'buyer', by: 'position' };
      }
    }
    el = b;
    for (let k = 0; k < 5 && el && el !== document.body; k += 1) {
      const c = `${typeof el.className === 'string' ? el.className : ''}`.toLowerCase();
      if (SHOP.test(c)) return { side: 'shop', by: 'word' };
      if (BUYER.test(c)) return { side: 'buyer', by: 'word' };
      el = el.parentElement;
    }
    return { side: 'unknown', by: '' };
  }

  function mediaOf(b) {
    const kinds = [];
    if (b.querySelector('video, [data-testid*="video" i], [class*="video"]')) kinds.push('видео');
    if (b.querySelector('audio, [data-testid*="voice" i], [data-testid*="audio" i], [class*="voice"], [class*="audio"]')) kinds.push('голосовое');
    const imgs = [...b.querySelectorAll('img')].filter((i) => (i.naturalWidth || i.width) > 48 || (i.naturalHeight || i.height) > 48);
    if (imgs.length || b.querySelector('[data-testid*="image" i], [data-testid*="photo" i], [class*="image-message"], [class*="photo"]')) kinds.push('фото');
    if (b.querySelector('[data-testid*="file" i], [data-testid*="attachment" i], [class*="file"], [class*="attachment"]')) kinds.push('файл');
    return [...new Set(kinds)].join(', ');
  }

  function cleanBubbleText(b) {
    return oneLine(b.innerText || b.textContent)
      .replace(/\s*(\d{1,2}[:.]\d{2})(\s*(прочитано|доставлено|оқылды|жеткізілді|✓+))?\s*$/i, '')
      .trim();
  }

  function readChat() {
    if (!inputOf()) return { ok: false, error: 'Окно чата не открыто' };
    const r = root();
    const list = qa(r, SEL.list)[0];
    const listRect = list ? list.getBoundingClientRect() : null;
    const messages = bubbles().map((b) => {
      const s = sideOf(b, listRect);
      return { from: s.side, by: s.by, text: cleanBubbleText(b), media: mediaOf(b), raw: bubbleRaw(b).slice(0, 4000) };
    });
    const codes = new Set();
    for (const a of qa(r, 'a[href*="/shop/p/"]')) {
      const m = String(a.getAttribute('href') || '').match(/-(\d{5,})(?:\/|\?|#|$)/);
      if (m) codes.add(m[1]);
    }
    return { ok: true, header: headerLines(), messages, productCodes: [...codes] };
  }

  function setValue(ta, value) {
    ta.focus();
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    set.call(ta, value);
    ta.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  }

  function sendButton() {
    const btn = qa(root(), SEL.send)[0];
    if (!btn) return null;
    const on = btn.parentElement && btn.parentElement.classList.contains(SEL.sendVisibleClass);
    return on || visible(btn) ? btn : null;
  }

  const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

  // → { ok, clicked, verified, error }. clicked=true: сообщение могло уйти — не повторять.
  async function sendText({ text, needle }) {
    const ta = inputOf();
    if (!ta) return { ok: false, clicked: false, error: 'Поле ввода не найдено' };
    const value = String(text);
    const want = norm(needle || value.slice(0, 40));
    const before = bubbles().length;
    setValue(ta, value);
    const btn = await waitFor(() => sendButton(), 5000, 150);
    if (ta.value !== value) return { ok: false, clicked: false, error: 'Текст не вставился в поле ввода' };
    if (!btn) {
      setValue(ta, '');
      return { ok: false, clicked: false, error: 'Кнопка отправки не появилась' };
    }
    click(btn);
    const confirmed = await waitFor(() => {
      const field = inputOf();
      const list = bubbles();
      const last = list[list.length - 1];
      return (!field || field.value === '') && list.length > before && last && norm(bubbleRaw(last)).includes(want);
    }, 15000, 400);
    if (confirmed) return { ok: true, clicked: true, verified: true };
    const field = inputOf();
    if (field && field.value === value && bubbles().length === before) {
      setValue(field, '');
      return { ok: false, clicked: false, error: 'Кнопка отправки не сработала' };
    }
    return { ok: false, clicked: true, verified: false, error: 'Отправка не подтвердилась за 15 секунд' };
  }

  function closeChat() {
    const btn = qa(root(), SEL.close).find(visible);
    if (btn) click(btn);
    return { ok: Boolean(btn) };
  }

  // ---------- карточка заказа ----------
  function orderProducts() {
    const card = document.querySelector(SEL.orderCard);
    if (!card) return [];
    const seen = new Map();
    for (const a of card.querySelectorAll(SEL.productLinks)) {
      const m = String(a.getAttribute('href') || '').match(/-(\d{5,})(?:\/|\?|#|$)/);
      if (m && !seen.has(m[1])) seen.set(m[1], { code: m[1], name: oneLine(a.innerText || a.textContent) || a.getAttribute('title') || '' });
    }
    return [...seen.values()];
  }

  async function openOrderChat({ code, firstName = '' }) {
    if (!loginState().loggedIn) return { ok: false, step: 'login', error: 'Kaspi просит вход' };
    if (!location.hash.startsWith(`#/orders/${code}`)) location.hash = `#/orders/${code}?from=ARCHIVED`;
    const card = await waitFor(() => { const c = document.querySelector(SEL.orderCard); return c && visible(c) && textOf(c).includes(String(code)) ? c : null; }, 25000);
    if (!card) return { ok: false, step: 'order', error: `Карточка заказа ${code} не открылась` };
    await sleep(800);
    const products = orderProducts();
    if (!inputOf()) {
      const trigger = [...card.querySelectorAll(SEL.orderChatTrigger)].find(visible) || [...document.querySelectorAll(SEL.orderChatTrigger)].find(visible);
      if (!trigger) return { ok: false, step: 'chat_trigger', error: 'В карточке нет «Сообщения по заказу»', products };
      click(trigger);
    }
    if (!(await waitFor(() => inputOf(), 15000))) return { ok: false, step: 'chat_input', error: 'Чат заказа не открылся', products };
    const header = headerLines().join(' ');
    const want = norm(firstName).replace(/[^\p{L}]+/gu, '').slice(0, 4);
    if (want.length >= 3 && header && !norm(header).replace(/[^\p{L}]+/gu, '').includes(want)) {
      return { ok: false, step: 'wrong_chat', error: 'Открылся чат другого покупателя', products };
    }
    await waitFor(() => qa(root(), SEL.list)[0], 8000);
    await sleep(1500);
    return { ok: true, products };
  }

  // ---------- характеристики товара (страница kaspi.kz/shop/p/...) ----------
  function productFacts() {
    const title = oneLine((document.querySelector('h1') || {}).innerText || document.title);
    const specs = [];
    for (const row of document.querySelectorAll('.specifications-list__spec, [class*="specifications"] li, dl > div, table tr')) {
      const t = oneLine(row.innerText || row.textContent);
      if (t && t.length < 300) specs.push(t);
    }
    let text = specs.join('\n');
    if (!text) {
      const body = String(document.body.innerText || '');
      const at = body.search(/Характеристики|Сипаттамалары/i);
      text = at >= 0 ? body.slice(at, at + 2500) : '';
    }
    const descEl = document.querySelector('[class*="description"]');
    const description = descEl ? oneLine(descEl.innerText).slice(0, 1200) : '';
    return { title, facts: `${text}${description ? `\nОписание: ${description}` : ''}`.slice(0, 3500) };
  }

  // ---------- диагностика без текста покупателей ----------
  function probe() {
    const r = root();
    const testids = (scope) => {
      const out = {};
      for (const el of qa(scope, '[data-testid]')) {
        const k = el.getAttribute('data-testid');
        out[k] = (out[k] || 0) + 1;
      }
      return out;
    };
    const classes = (scope) => {
      const out = {};
      for (const el of qa(scope, '[class]')) {
        for (const c of String(el.className || '').split(/\s+/)) {
          if (/chat|message|dialog|convers|list|item|bubble|inbox|unread|webchat|widget/i.test(c)) out[c] = (out[c] || 0) + 1;
        }
      }
      return Object.fromEntries(Object.entries(out).slice(0, 150));
    };
    const itemCounts = {};
    for (const s of LIST.items) itemCounts[s] = { shadow: qa(r, s).filter(visible).length, page: qa(document, s).filter(visible).length };
    const triggers = triggerCandidates().slice(0, 8).map((el) => ({ tag: el.tagName.toLowerCase(), testid: el.getAttribute('data-testid') || '', cls: String(el.className || '').slice(0, 120) }));
    return {
      url: location.href.replace(/[?#].*$/, ''),
      hash: location.hash.split('?')[0].replace(/\d{5,}/g, '<n>'),
      widgets: hosts().length,
      chatOpen: Boolean(inputOf()),
      shadowTestids: testids(r),
      shadowClasses: classes(r),
      pageTestids: testids(document),
      pageClasses: classes(document),
      itemCounts,
      triggers,
    };
  }

  window.__GB_KC__ = { version: 1, loginState, openList, listChats, openChatAt, readChat, sendText, back, closeChat, orderProducts, openOrderChat, productFacts, probe };
}

module.exports = { pageScript };
