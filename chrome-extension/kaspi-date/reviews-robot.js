'use strict';
// GRANTS BOOK · «Отзывы»: robot that sends «спасибо за покупку, оставьте отзыв» into the Kaspi chat.
// Loaded by background.js (importScripts). Works in a background tab of kaspi.kz/mc with the
// seller session already open in this Chrome — no login or password is stored anywhere.
//
// Rules:
//   • every 20 min: take the queue from the site (GET /api/reviews?op=queue)
//   • DRY_RUN is ON by default: opens the chat, checks it, logs what it would send, sends nothing.
//     Test requests from the site («Отправить тест») are sent for real.
//   • 20–60 s random pause between orders, ≤ 30 real messages per rolling hour
//   • no automatic sending between 22:00 and 9:00 Asia/Almaty (the queue waits for the morning);
//     only a test request confirmed on the site («Отправить тест») is sent at night
//   • duplicates: server status (sent/sending) + this local list (chrome.storage.local) — an order
//     in either one is never sent again. «sending» is written BEFORE the text is typed.
//   • the chat already contains our productreview link → «пропущено»
//   • the robot never answers buyer messages: one message per order and nothing else.

const GBR = {
  VERSION: chrome.runtime.getManifest().version,
  CYCLE_ALARM: 'gb-reviews-cycle',
  HEARTBEAT_ALARM: 'gb-reviews-heartbeat',
  CYCLE_MINUTES: 20,
  HEARTBEAT_MINUTES: 5,
  PAUSE_MIN_MS: 20_000,
  PAUSE_MAX_MS: 60_000,
  HOURLY_LIMIT: 30,
  QUIET_FROM: 22,
  QUIET_TO: 9,
  // Order card (checked on a real order): #/orders/{code}?from=ARCHIVED → div.single-order.
  ORDER_URL: 'https://kaspi.kz/mc/#/orders/{code}?from=ARCHIVED',
  HOME_URL: 'https://kaspi.kz/mc/',
  LOCK_MS: 45 * 60_000,
};

let gbrRunning = null;

const gbrSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Long waits keep the MV3 service worker alive (an extension API call every 15 s).
async function gbrWait(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await gbrSleep(Math.min(15_000, Math.max(0, end - Date.now())));
    try { await chrome.runtime.getPlatformInfo(); } catch (_) { /* ignore */ }
  }
}

function gbrAlmatyHour(date = new Date()) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Almaty', hour: '2-digit', hourCycle: 'h23' }).format(date));
}

function gbrQuiet(date = new Date()) {
  const h = gbrAlmatyHour(date);
  return h >= GBR.QUIET_FROM || h < GBR.QUIET_TO;
}

function gbrStamp() {
  return new Date().toLocaleString('ru-RU', { timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

async function gbrConfig() {
  // Site address + access code: the single gbSite record, re-read on every call (no memory cache).
  const site = await GBSiteConfig.read();
  const s = await chrome.storage.local.get([
    'gbReviewsDryRun', 'gbReviewsLocal', 'gbReviewsSendTimes',
    'gbReviewsSelectors', 'gbReviewsOutbox', 'gbReviewsKaspi',
  ]);
  const hourAgo = Date.now() - 3_600_000;
  return {
    origin: site.origin,
    accessCode: site.accessCode,
    site,
    dryRun: s.gbReviewsDryRun !== false, // DRY_RUN unless explicitly switched off
    local: s.gbReviewsLocal && typeof s.gbReviewsLocal === 'object' ? s.gbReviewsLocal : {},
    sendTimes: (Array.isArray(s.gbReviewsSendTimes) ? s.gbReviewsSendTimes : []).filter((t) => t > hourAgo),
    selectors: s.gbReviewsSelectors && typeof s.gbReviewsSelectors === 'object' ? s.gbReviewsSelectors : {},
    outbox: Array.isArray(s.gbReviewsOutbox) ? s.gbReviewsOutbox : [],
    kaspi: s.gbReviewsKaspi || 'unknown',
  };
}

async function gbrLogLocal(lines) {
  if (!lines.length) return;
  const s = await chrome.storage.local.get(['gbReviewsLog']);
  const log = [...(Array.isArray(s.gbReviewsLog) ? s.gbReviewsLog : []), ...lines].slice(-200);
  await chrome.storage.local.set({ gbReviewsLog: log });
}

async function gbrApi(cfg, op, { method = 'GET', body, params = {} } = {}) {
  const q = new URLSearchParams({ module: 'reviews', op, ...params, t: String(Date.now()) });
  const headers = { accept: 'application/json' };
  // Header values may be ISO-8859-1 only: a Cyrillic access code would make fetch() throw.
  // Encoded like gb-api-guard.js; lib/access-guard.js decodes it. Texts go only in the JSON body.
  if (cfg.accessCode) headers['X-GB-Access'] = GBSiteConfig.headerValue(cfg.accessCode);
  if (body) headers['content-type'] = 'application/json';
  const response = await fetch(`${cfg.origin}/api/data?${q.toString()}`, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  const json = await response.json().catch(() => null);
  if (response.status === 401 && json && json.code === 'access_required') {
    // Two different situations — say which one.
    const error = cfg.accessCode
      ? `Сервер ${cfg.origin} отклонил код доступа: введите правильный код в окне расширения (значок → «Код доступа и адрес сайта»)`
      : 'Нет кода доступа GRANTS BOOK: откройте сайт GRANTS BOOK в этом Chrome и введите код, или впишите его в окне расширения';
    if (cfg.accessCode) await GBSiteConfig.markResult(false, error);
    throw new Error(error);
  }
  if (response.status === 401 || response.status === 403) throw new Error(`Адрес ${cfg.origin} закрыт защитой Vercel (HTTP ${response.status})`);
  if (!json) throw new Error(`Сайт ответил HTTP ${response.status} без данных`);
  if (!response.ok || json.ok === false) throw new Error(json.error || `Сайт ответил HTTP ${response.status}`);
  await GBSiteConfig.markResult(true); // the server accepted this code → «подключён» is true
  return json;
}

// Reports are never lost: a failed one waits in the outbox and is re-sent next time.
async function gbrReport(cfg, payload) {
  try {
    await gbrApi(cfg, 'report', { method: 'POST', body: payload });
    return true;
  } catch (error) {
    const s = await chrome.storage.local.get(['gbReviewsOutbox']);
    const outbox = [...(Array.isArray(s.gbReviewsOutbox) ? s.gbReviewsOutbox : []), payload].slice(-200);
    await chrome.storage.local.set({ gbReviewsOutbox: outbox });
    return false;
  }
}

async function gbrFlushOutbox(cfg) {
  if (!cfg.outbox.length) return;
  const left = [];
  for (const payload of cfg.outbox) {
    try { await gbrApi(cfg, 'report', { method: 'POST', body: payload }); } catch (_) { left.push(payload); }
  }
  await chrome.storage.local.set({ gbReviewsOutbox: left });
  cfg.outbox = left;
}

async function gbrHeartbeat(cfg, extra = {}) {
  const oldest = cfg.sendTimes.length ? Math.min(...cfg.sendTimes) : 0;
  const body = {
    version: GBR.VERSION,
    dryRun: cfg.dryRun,
    kaspi: cfg.kaspi,
    quiet: gbrQuiet(),
    sentLastHour: cfg.sendTimes.length,
    nextAllowedAt: cfg.sendTimes.length >= GBR.HOURLY_LIMIT ? oldest + 3_600_000 : 0,
    ...extra,
  };
  try { await gbrApi(cfg, 'heartbeat', { method: 'POST', body }); } catch (_) { /* site unreachable — the site will show «нет связи» */ }
}

async function gbrSetLocal(code, entry) {
  const s = await chrome.storage.local.get(['gbReviewsLocal']);
  const local = s.gbReviewsLocal && typeof s.gbReviewsLocal === 'object' ? s.gbReviewsLocal : {};
  if (entry) local[code] = entry; else delete local[code];
  // Forget skipped orders after 60 days; sent/sending are kept (they are tiny).
  const limit = Date.now() - 60 * 86_400_000;
  for (const [k, v] of Object.entries(local)) if (v && v.status === 'skipped' && v.at < limit) delete local[k];
  await chrome.storage.local.set({ gbReviewsLocal: local });
  return local;
}

async function gbrInPage(tabId, fn, args) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['review-links.js', 'kaspi-review.js'] });
  const result = await chrome.scripting.executeScript({
    target: { tabId },
    func: (name, a) => window.__GB_REVIEW__[name](a),
    args: [fn, args || {}],
  });
  return result && result[0] ? result[0].result : null;
}

async function gbrLoad(tabId, url) {
  // A clean page for every order. The reload must happen only after the tab is on the new #route —
  // reloading right after tabs.update() races it and reloads the previous address.
  await chrome.tabs.update(tabId, { url });
  const onTarget = async () => { try { return (await chrome.tabs.get(tabId)).url === url; } catch (_) { return false; } };
  for (let i = 0; i < 40 && !(await onTarget()); i += 1) await gbrSleep(150);
  await chrome.tabs.reload(tabId);
  await gbrSleep(800);
  await waitTabComplete(tabId, 40_000);
  if (!(await onTarget())) { await chrome.tabs.update(tabId, { url }); await waitTabComplete(tabId, 40_000); }
  await gbrSleep(2000);
}

async function gbrCycleInner(reason) {
  const cfg = await gbrConfig();
  const lines = [];
  const log = (text) => { const line = `${gbrStamp()} ${text}`; lines.push(line); console.log('[GB reviews]', line); };
  const flushLog = async () => { const copy = lines.splice(0); await gbrLogLocal(copy); return copy; };
  let tab = null;
  let processed = 0;
  let sent = 0;
  let errorText = '';
  try {
    await gbrFlushOutbox(cfg);
    await chrome.storage.local.set({ gbReviewsLastCycleAt: Date.now() });
    const queue = await gbrApi(cfg, 'queue', { params: { dryRun: cfg.dryRun ? '1' : '0' } });
    let items = Array.isArray(queue.items) ? queue.items : [];
    if (gbrQuiet()) {
      // Night: only «Отправить тест» (confirmed on the site) may go out; automatic sending waits for 9:00.
      const waiting = items.filter((item) => !item.test).length;
      items = items.filter((item) => item.test);
      if (!items.length) {
        log(`Ночь по Алматы (22:00–9:00): отправка отложена до утра${waiting ? ` (в очереди ${waiting})` : ''}`);
        await gbrHeartbeat(cfg, { cycle: 'end', ok: true, log: await flushLog() });
        return { ok: true, quiet: true };
      }
      log(`Ночь по Алматы: отправляю только тест (${items.length}), остальное утром`);
    }
    if (!items.length) {
      if (reason !== 'alarm') log(`Очередь пуста${queue.autoSend ? '' : ' (автоотправка выключена)'}`);
      await gbrHeartbeat(cfg, { cycle: 'end', ok: true, log: await flushLog() });
      return { ok: true, processed: 0 };
    }
    log(`Очередь: ${items.length} (${cfg.dryRun ? 'DRY_RUN — без отправки' : 'боевой режим'}${queue.autoSend ? '' : ', автоотправка выкл.'})`);

    tab = await chrome.tabs.create({ url: GBR.HOME_URL, active: false });
    await waitTabComplete(tab.id, 40_000);
    await gbrSleep(2500);
    const login = await gbrInPage(tab.id, 'loginState');
    if (!login || !login.loggedIn) {
      cfg.kaspi = 'needs_login';
      await chrome.storage.local.set({ gbReviewsKaspi: 'needs_login' });
      log('Нужен вход: откройте kaspi.kz/mc в этом Chrome и войдите (при необходимости по SMS)');
      await gbrHeartbeat(cfg, { cycle: 'end', error: 'Нужен вход в кабинет Kaspi', log: await flushLog() });
      return { ok: false, needsLogin: true };
    }
    cfg.kaspi = 'ok';
    await chrome.storage.local.set({ gbReviewsKaspi: 'ok' });

    for (const item of items) {
      const code = String(item.code);
      const real = !cfg.dryRun || item.test;
      if (gbrQuiet() && !item.test) { log(`${item.code}: наступила ночь — утром`); continue; }

      const local = cfg.local[code];
      if (local && (local.status === 'sent' || local.status === 'sending')) {
        // Second layer: this Chrome already sent (or started sending) it — tell the site, never resend.
        log(`${code}: уже ${local.status === 'sent' ? 'отправлено' : 'отправлялось'} этим расширением — пропуск`);
        await gbrReport(cfg, local.status === 'sent'
          ? { code, status: 'sent', sentAt: local.at, testId: item.testId }
          : { code, status: 'error', beforeSend: false, error: 'Отправка была прервана', testId: item.testId });
        continue;
      }
      if (real) {
        cfg.sendTimes = cfg.sendTimes.filter((t) => t > Date.now() - 3_600_000);
        if (cfg.sendTimes.length >= GBR.HOURLY_LIMIT) { log(`Лимит ${GBR.HOURLY_LIMIT} сообщений в час — продолжу позже`); break; }
      }

      if (processed > 0) {
        const pause = GBR.PAUSE_MIN_MS + Math.floor(Math.random() * (GBR.PAUSE_MAX_MS - GBR.PAUSE_MIN_MS + 1));
        await gbrWait(pause);
      }
      processed += 1;

      await gbrLoad(tab.id, GBR.ORDER_URL.replace('{code}', encodeURIComponent(code)));
      const opened = await gbrInPage(tab.id, 'openChat', { code, firstName: item.firstName || '', cfg: cfg.selectors });
      if (!opened || !opened.ok) {
        if (opened && opened.needsLogin) {
          cfg.kaspi = 'needs_login';
          await chrome.storage.local.set({ gbReviewsKaspi: 'needs_login' });
          log('Kaspi просит вход — остановка');
          errorText = 'Нужен вход в кабинет Kaspi';
          break;
        }
        const why = (opened && opened.error) || 'чат не открылся';
        log(`${code}: ${why}`);
        await gbrReport(cfg, real
          ? { code, status: 'error', beforeSend: true, error: why, testId: item.testId }
          : { code, status: 'dry_run', error: why, detail: 'DRY_RUN: чат не открылся' });
        continue;
      }
      const chat = await gbrInPage(tab.id, 'readChat', { cfg: cfg.selectors, marker: item.marker || 'productreview' });
      if (!chat || !chat.ok) {
        const why = (chat && chat.error) || 'не удалось прочитать чат';
        log(`${code}: ${why}`);
        await gbrReport(cfg, real ? { code, status: 'error', beforeSend: true, error: why, testId: item.testId } : { code, status: 'dry_run', error: why });
        continue;
      }
      if (chat.hasMarker) {
        log(`${code}: в чате уже есть ссылка на отзыв — пропуск`);
        await gbrSetLocal(code, { status: 'skipped', at: Date.now() });
        await gbrReport(cfg, { code, status: 'skipped', error: 'В чате уже есть наше сообщение со ссылкой на отзыв', testId: item.testId });
        continue;
      }
      // Review links: product code from the order card (/shop/p/…-<code>), never the seller article.
      const fixed = GBReviewLinks.fixMessage({ message: item.message, orderCode: code, links: item.links, pageProducts: opened.products });
      if (!fixed.ok) {
        log(`${code}: ${fixed.error}`);
        await gbrReport(cfg, real ? { code, status: 'error', beforeSend: true, error: fixed.error, testId: item.testId } : { code, status: 'dry_run', error: fixed.error });
        continue;
      }
      const changedLinks = fixed.links.filter((l) => l.from !== l.to);
      if (changedLinks.length) log(`${code}: код товара исправлен по странице заказа: ${changedLinks.map((l) => `${l.from} → ${l.to}`).join(', ')}`);
      const message = fixed.text;
      if (!real) {
        const link = (message.match(/https:\/\/kaspi\.kz\/shop\/review\/productreview\?\S+/) || [''])[0];
        log(`DRY_RUN ${code} (${item.firstName || 'без имени'}, чат «${opened.header || '—'}»): отправил бы ${message.length} символов · ${link}`);
        await gbrReport(cfg, { code, status: 'dry_run', detail: `${link} · ${message.slice(0, 200)}` });
        continue;
      }

      let claim;
      try {
        claim = await gbrApi(cfg, 'claim', { method: 'POST', body: { code, testId: item.testId } });
      } catch (error) {
        log(`${code}: сайт не подтвердил отправку (${error.message}) — пропуск`);
        continue;
      }
      if (!claim.ok) {
        log(`${code}: не отправляю — ${claim.error || claim.reason}`);
        if (claim.reason === 'no_storage') { errorText = claim.error; break; }
        continue;
      }
      cfg.local = await gbrSetLocal(code, { status: 'sending', at: Date.now() });

      const result = await gbrInPage(tab.id, 'sendMessage', { text: message, code, cfg: cfg.selectors });
      if (result && result.ok) {
        const at = Date.now();
        cfg.local = await gbrSetLocal(code, { status: 'sent', at });
        cfg.sendTimes.push(at);
        await chrome.storage.local.set({ gbReviewsSendTimes: cfg.sendTimes });
        sent += 1;
        log(`${code}: отправлено${item.test ? ' (тест)' : ''}`);
        await gbrReport(cfg, { code, status: 'sent', sentAt: at, testId: item.testId });
      } else if (!result || !result.clicked) {
        cfg.local = await gbrSetLocal(code, null);
        const why = (result && result.error) || 'ошибка отправки';
        log(`${code}: ${why}`);
        await gbrReport(cfg, { code, status: 'error', beforeSend: true, error: why, testId: item.testId });
      } else {
        // The send button was pressed but the message was not seen: keep «sending» locally → never retried.
        cfg.sendTimes.push(Date.now());
        await chrome.storage.local.set({ gbReviewsSendTimes: cfg.sendTimes });
        log(`${code}: кнопка нажата, но сообщение не подтвердилось — проверьте чат вручную`);
        await gbrReport(cfg, { code, status: 'error', beforeSend: false, error: result.error, testId: item.testId });
      }
    }
    log(`Готово: обработано ${processed}, отправлено ${sent}`);
    await gbrHeartbeat(cfg, errorText ? { cycle: 'end', error: errorText, log: await flushLog() } : { cycle: 'end', ok: true, log: await flushLog() });
    return { ok: !errorText, processed, sent, error: errorText };
  } catch (error) {
    log(`Ошибка: ${error.message || error}`);
    await gbrHeartbeat(cfg, { cycle: 'end', error: String(error.message || error), log: await flushLog() });
    await chrome.storage.local.set({ gbReviewsLastError: String(error.message || error), gbReviewsLastErrorAt: Date.now() });
    return { ok: false, error: String(error.message || error) };
  } finally {
    await gbrLogLocal(lines.splice(0));
    if (tab && tab.id) { try { await chrome.tabs.remove(tab.id); } catch (_) { /* already closed */ } }
  }
}

async function gbrCycle(reason = 'alarm') {
  if (gbrRunning) return gbrRunning;
  // A cycle can outlive a service-worker restart: a stored lock stops a parallel one.
  const s = await chrome.storage.local.get(['gbReviewsLockUntil']);
  if (Number(s.gbReviewsLockUntil) > Date.now()) return { ok: true, skipped: 'цикл уже идёт' };
  await chrome.storage.local.set({ gbReviewsLockUntil: Date.now() + GBR.LOCK_MS });
  gbrRunning = gbrCycleInner(reason).finally(async () => {
    gbrRunning = null;
    await chrome.storage.local.set({ gbReviewsLockUntil: 0 });
  });
  return gbrRunning;
}

function gbrEnsureAlarms() {
  chrome.alarms.get(GBR.CYCLE_ALARM, (a) => { if (!a) chrome.alarms.create(GBR.CYCLE_ALARM, { delayInMinutes: 1, periodInMinutes: GBR.CYCLE_MINUTES }); });
  chrome.alarms.get(GBR.HEARTBEAT_ALARM, (a) => { if (!a) chrome.alarms.create(GBR.HEARTBEAT_ALARM, { delayInMinutes: 0.5, periodInMinutes: GBR.HEARTBEAT_MINUTES }); });
}

gbrEnsureAlarms();
chrome.runtime.onInstalled.addListener(gbrEnsureAlarms);
chrome.runtime.onStartup.addListener(gbrEnsureAlarms);

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm) return;
  if (alarm.name === GBR.CYCLE_ALARM) gbrCycle('alarm');
  if (alarm.name === GBR.HEARTBEAT_ALARM) gbrConfig().then((cfg) => gbrFlushOutbox(cfg).then(() => gbrHeartbeat(cfg)));
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return;
  if (message.type === 'REVIEWS_RUN_NOW') {
    gbrCycle('manual').then(sendResponse).catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  if (message.type === 'REVIEWS_SITE_CONFIG') {
    // From grants-bridge.js on the GRANTS BOOK site. The code is saved only if the server accepts it,
    // so a stale code in the site's localStorage can no longer overwrite a working one.
    if (typeof message.accessCode !== 'string' || !message.accessCode.trim()) { sendResponse({ ok: true, version: GBR.VERSION }); return; }
    GBSiteConfig.save({ origin: message.origin, accessCode: message.accessCode }, { source: 'site' })
      .then((r) => sendResponse({ ok: true, version: GBR.VERSION, saved: r.saved, status: r.site.status }))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  if (message.type === 'REVIEWS_SAVE_SITE') {
    // From the popup: check with the server first, then save.
    const patch = {};
    if (typeof message.origin === 'string' && message.origin.trim()) patch.origin = message.origin;
    if (typeof message.accessCode === 'string' && message.accessCode.trim()) patch.accessCode = message.accessCode;
    GBSiteConfig.save(patch, { source: 'popup' })
      .then((r) => sendResponse({ ok: true, ...r }))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  if (message.type === 'REVIEWS_VERIFY_SITE') {
    GBSiteConfig.verify().then((r) => sendResponse({ ok: true, ...r })).catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  if (message.type === 'REVIEWS_STATUS') {
    gbrConfig().then(async (cfg) => {
      const s = await chrome.storage.local.get(['gbReviewsLog', 'gbReviewsLastCycleAt', 'gbReviewsLastError', 'gbReviewsLastErrorAt']);
      sendResponse({
        ok: true,
        version: GBR.VERSION,
        running: Boolean(gbrRunning),
        dryRun: cfg.dryRun,
        origin: cfg.origin,
        site: { status: cfg.site.status, verifiedAt: cfg.site.verifiedAt, checkedAt: cfg.site.checkedAt, lastError: cfg.site.lastError, source: cfg.site.source, hasCode: Boolean(cfg.accessCode) },
        kaspi: cfg.kaspi,
        quiet: gbrQuiet(),
        sentLastHour: cfg.sendTimes.length,
        localSent: Object.values(cfg.local).filter((v) => v && v.status === 'sent').length,
        outbox: cfg.outbox.length,
        lastCycleAt: s.gbReviewsLastCycleAt || 0,
        lastError: s.gbReviewsLastError || '',
        log: (s.gbReviewsLog || []).slice(-25),
      });
    });
    return true;
  }
});
