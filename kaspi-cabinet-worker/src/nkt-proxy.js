'use strict';

// Запасной путь для раздела «🏷 NTIN» сайта: если nationalcatalog.kz не отвечает серверам Vercel,
// сайт (NTIN_NKT_VIA_WORKER=1) шлёт запросы НКТ сюда, а воркер повторяет их со своего адреса.
// POST /nkt { method, path, headers:{Accept, X-API-KEY}, json?, file?:{name,type,base64} } → { status, text }
// Только https://nationalcatalog.kz и только пути API НКТ; ключ НКТ приходит от сайта и нигде не сохраняется и не пишется в журнал.

const HOST = 'https://nationalcatalog.kz';
const PATH_RE = /^\/(gwp\/portal\/api\/v[12]\/|gw\/search\/api\/v1\/search$)[\w\-./?=&%[\]]*$/;
const METHODS = new Set(['GET', 'POST', 'PUT']);
const TIMEOUT_MS = 40_000;

function bad(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function createNktProxy({ fetchImpl = fetch } = {}) {
  async function nkt(body = {}) {
    const method = String(body.method || 'GET').toUpperCase();
    const path = String(body.path || '');
    if (!METHODS.has(method)) throw bad('Недопустимый метод');
    if (!PATH_RE.test(path) || path.includes('..')) throw bad('Недопустимый путь НКТ');
    const src = body.headers && typeof body.headers === 'object' ? body.headers : {};
    const headers = { Accept: 'application/json' };
    if (src['X-API-KEY']) headers['X-API-KEY'] = String(src['X-API-KEY']);
    const init = { method, headers, signal: AbortSignal.timeout(TIMEOUT_MS) };
    if (body.file && body.file.base64) {
      const bytes = Buffer.from(String(body.file.base64), 'base64');
      if (bytes.length > 5 * 1024 * 1024) throw bad('Фото больше 5 МБ');
      const fd = new FormData();
      fd.append('file', new Blob([bytes], { type: String(body.file.type || 'image/jpeg') }), String(body.file.name || 'front.jpg'));
      init.body = fd;
    } else if (body.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body.json);
    }
    let r;
    try {
      r = await fetchImpl(HOST + path, init);
    } catch (error) {
      const timeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw Object.assign(new Error(timeout ? 'НКТ не ответил воркеру за 40 с' : 'НКТ недоступен и с воркера'), { status: 502 });
    }
    const text = await r.text();
    return { status: r.status, text: text.slice(0, 2_000_000) };
  }
  nkt.maxBody = 8 * 1024 * 1024; // фото до 5 МБ в base64
  return nkt;
}

module.exports = { createNktProxy, PATH_RE };
