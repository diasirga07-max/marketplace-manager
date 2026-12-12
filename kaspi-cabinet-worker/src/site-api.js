'use strict';

// Связь воркера с сайтом GRANTS BOOK (GB_SITE_URL) по коду доступа GB_ACCESS_CODE.
// На сайт уходят переписка (для черновика ответа), счётчики дня и отчёты об отзывах.
// Логин, пароль и коды Kaspi сюда не попадают.

function createSiteApi({ baseUrl, accessCode, fetchImpl = globalThis.fetch, timeoutMs = 60_000 } = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const configured = Boolean(base && accessCode);

  async function call(path, { method = 'GET', payload } = {}) {
    if (!configured) throw Object.assign(new Error('Не заданы GB_SITE_URL и GB_ACCESS_CODE'), { code: 'site_off' });
    const response = await fetchImpl(`${base}${path}`, {
      method,
      headers: { 'x-gb-access': accessCode, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      const error = new Error(`Сайт ${path.split('?')[0]}: ${data.error || response.status}`);
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  return {
    configured,
    draft: (payload) => call('/api/kaspi-robot?op=draft', { method: 'POST', payload }),
    report: (payload) => call('/api/kaspi-robot?op=report', { method: 'POST', payload }),
    reviewsQueue: () => call('/api/reviews?op=queue&dryRun=0'),
    reviewsList: () => call('/api/reviews?op=list'),
    reviewsSettings: (payload) => call('/api/reviews?op=settings', { method: 'POST', payload }),
    reviewsClaim: (payload) => call('/api/reviews?op=claim', { method: 'POST', payload }),
    reviewsReport: (payload) => call('/api/reviews?op=report', { method: 'POST', payload }),
    reviewsHeartbeat: (payload) => call('/api/reviews?op=heartbeat', { method: 'POST', payload }),
  };
}

module.exports = { createSiteApi };
