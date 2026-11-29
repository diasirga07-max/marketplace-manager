'use strict';
// GRANTS BOOK · where the site is and its access code — ONE record in chrome.storage.local.
// Loaded by background.js (importScripts) only; popup.js and grants-bridge.js never write it
// themselves, they ask the background (messages REVIEWS_SAVE_SITE / REVIEWS_SITE_CONFIG).
//
//   chrome.storage.local.gbSite = {
//     origin,        // always the production site unless typed by hand in the popup
//     accessCode,    // as entered (Cyrillic allowed); sent encodeURIComponent()-encoded
//     status,        // 'ok' | 'rejected' | 'unverified' | 'none'
//     verifiedAt,    // last time the SERVER accepted this code
//     checkedAt, lastError, source // 'popup' | 'site' | 'migrated'
//   }
//
// Nothing is cached in service-worker memory: every reader calls read() again, so a restarted
// worker sees exactly what the popup saved.
(function (g) {
  const KEY = 'gbSite';
  const PROD = 'https://grants-book-kaspi-assistant.vercel.app';
  const ANY_DEPLOYMENT = /^https:\/\/grants-book-kaspi-assistant(?:-[a-z0-9-]+)?\.vercel\.app$/i;

  const clean = (v) => String(v == null ? '' : v).trim();
  const headerValue = (code) => encodeURIComponent(clean(code)); // header values must be ISO-8859-1

  function normalize(c) {
    const origin = clean(c && c.origin).replace(/\/+$/, '');
    return {
      origin: ANY_DEPLOYMENT.test(origin) ? origin : PROD,
      accessCode: clean(c && c.accessCode),
      status: (c && c.status) || 'none',
      verifiedAt: Number(c && c.verifiedAt) || 0,
      checkedAt: Number(c && c.checkedAt) || 0,
      lastError: clean(c && c.lastError),
      source: clean(c && c.source),
    };
  }

  async function read() {
    const s = await chrome.storage.local.get([KEY, 'gbSiteOrigin', 'gbAccessCode']);
    if (s[KEY] && typeof s[KEY] === 'object') return normalize(s[KEY]);
    // 1.5.0–1.5.2 kept two separate keys: move them into the one record once.
    // The old bridge accepted any deployment host (old builds reject encoded Cyrillic codes) → production.
    const migrated = normalize({ origin: PROD, accessCode: s.gbAccessCode, status: s.gbAccessCode ? 'unverified' : 'none', source: 'migrated' });
    if (s.gbSiteOrigin || s.gbAccessCode) {
      await chrome.storage.local.set({ [KEY]: migrated });
      await chrome.storage.local.remove(['gbSiteOrigin', 'gbAccessCode']);
    }
    return migrated;
  }

  async function write(c) {
    const n = normalize(c);
    await chrome.storage.local.set({ [KEY]: n });
    return n;
  }

  // Real request with this code to a protected endpoint. The access guard runs before the
  // handler, so anything but its JSON 401 means the code was accepted.
  async function check(c, fetchImpl = fetch) {
    const cfg = normalize(c);
    if (!cfg.accessCode) return { ok: false, reason: 'no_code', error: 'Код доступа не задан' };
    const url = `${cfg.origin}/api/data?module=reviews&op=ping&t=${Date.now()}`;
    let response;
    try {
      response = await fetchImpl(url, { headers: { accept: 'application/json', 'X-GB-Access': headerValue(cfg.accessCode) }, cache: 'no-store' });
    } catch (error) {
      return { ok: false, reason: 'network', error: `Сайт ${cfg.origin} недоступен: ${error && error.message || error}` };
    }
    const json = await response.json().catch(() => null);
    if (response.status === 401 && json && json.code === 'access_required') {
      return { ok: false, reason: 'rejected', error: `Сервер ${cfg.origin} отклонил код доступа` };
    }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, reason: 'protected', error: `Адрес ${cfg.origin} закрыт защитой Vercel — нужен основной адрес сайта` };
    }
    if (!json) return { ok: false, reason: 'http', error: `Сайт ответил HTTP ${response.status}` };
    return { ok: true };
  }

  // Save a new origin/code. A code the server rejects never replaces a working one.
  // → { saved, site, result }
  async function save(patch, { source = 'popup', fetchImpl } = {}) {
    const cur = await read();
    const next = normalize({ ...cur, ...patch, source });
    const wanted = clean(patch.origin).replace(/\/+$/, '');
    // Only a hand-typed address may point at a specific deployment; the site bridge may only confirm production.
    if (patch.origin !== undefined && (!ANY_DEPLOYMENT.test(wanted) || (source === 'site' && wanted !== PROD))) next.origin = cur.origin;
    if (!next.accessCode) return { saved: false, site: cur, result: { ok: false, reason: 'no_code', error: 'Код доступа не задан' } };
    if (next.origin === cur.origin && next.accessCode === cur.accessCode && cur.status === 'ok' && Date.now() - cur.verifiedAt < 10 * 60_000) {
      return { saved: false, unchanged: true, site: cur, result: { ok: true } };
    }
    const result = await check(next, fetchImpl);
    const now = Date.now();
    if (result.ok) return { saved: true, site: await write({ ...next, status: 'ok', verifiedAt: now, checkedAt: now, lastError: '' }), result };
    if (result.reason === 'network') {
      // Could not ask the server: keep the new code but do not call it «подключён».
      return { saved: true, site: await write({ ...next, status: 'unverified', checkedAt: now, lastError: result.error }), result };
    }
    // Rejected / wrong address: keep what was there, remember why.
    return { saved: false, site: await write({ ...cur, checkedAt: now, lastError: `${result.error} (${source === 'site' ? 'код с сайта' : 'введённый код'} не сохранён)` }), result };
  }

  // After a real robot request: keep the status truthful.
  async function markResult(ok, error) {
    const cur = await read();
    const now = Date.now();
    if (ok) {
      if (cur.status === 'ok' && now - cur.verifiedAt < 10 * 60_000) return cur;
      return write({ ...cur, status: 'ok', verifiedAt: now, checkedAt: now, lastError: '' });
    }
    return write({ ...cur, status: 'rejected', checkedAt: now, lastError: clean(error) });
  }

  async function verify(fetchImpl) {
    const cur = await read();
    const result = await check(cur, fetchImpl);
    const now = Date.now();
    if (result.ok) return { site: await write({ ...cur, status: 'ok', verifiedAt: now, checkedAt: now, lastError: '' }), result };
    const status = result.reason === 'rejected' ? 'rejected' : result.reason === 'no_code' ? 'none' : 'unverified';
    return { site: await write({ ...cur, status, checkedAt: now, lastError: result.error }), result };
  }

  g.GBSiteConfig = { KEY, PROD, headerValue, normalize, read, check, save, verify, markResult };
})(globalThis);
