'use strict';

// «Открыть в ChatGPT» (public/gb-cards-chatgpt.js). No OpenAI API here: the user works in ChatGPT by hand.
//   photo()  — a card photo for the browser (WB / Kaspi CDN / our Vercel Blob only): the browser cannot read
//              these files itself (CORS), but needs the pixels to put a PNG into the clipboard;
//   result() — the finished photo the user brought back → JPG → Blob → added to the same card. Nothing is replaced.
// Both ops are under GB_ACCESS_CODE (lib/access-guard.js), like the rest of the section.

const sharp = require('sharp');
const kaspiCard = require('./kaspi-card');

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_SEND = 4 * 1024 * 1024; // a Vercel function cannot answer with more than 4.5 MB
const MAX_PIXELS = 50_000_000;
const TIMEOUT_MS = 12_000;
const MIME = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const READABLE = new Set([...Object.keys(MIME), 'gif', 'heif']); // no SVG: it is a document, not a photo
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0 Safari/537.36';

function fail(message, status = 400, code = 'bad_request') {
  const err = new Error(message);
  err.code = code;
  err.httpStatus = status;
  return err;
}

// Our own Blob store: vercel_blob_rw_<storeId>_<secret> → <storeid>.public.blob.vercel-storage.com
function blobHostAllowed(host) {
  const m = /^([a-z0-9]+)\.public\.blob\.vercel-storage\.com$/.exec(host);
  if (!m) return false;
  const id = /^vercel_blob_rw_([a-z0-9]+)_/i.exec(String(process.env.BLOB_READ_WRITE_TOKEN || '').trim());
  return !id || id[1].toLowerCase() === m[1];
}

function allowedUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw fail('Это не ссылка на фото'); }
  const host = u.hostname.toLowerCase();
  const known = /^basket-\d{2,3}\.wbbasket\.ru$/.test(host) || host === 'resources.cdn-kaspi.kz' || blobHostAllowed(host);
  if (u.protocol !== 'https:' || u.port || u.username || u.password || !known) {
    throw fail('Фото можно взять только с WB, Kaspi или из хранилища сайта. Скачайте его и нажмите «Своё фото»', 400, 'host_not_allowed');
  }
  return u;
}

// Reads at most maxBytes: a huge or endless answer is cut off instead of filling the memory.
async function readLimited(r, maxBytes) {
  const tooBig = () => fail(`Фото больше ${Math.round(maxBytes / 1024 / 1024)} МБ`, 413, 'too_large');
  if (Number(r.headers.get('content-length')) > maxBytes) {
    if (r.body) await r.body.cancel().catch(() => {});
    throw tooBig();
  }
  const parts = [];
  let size = 0;
  for await (const chunk of r.body || []) {
    size += chunk.length;
    if (size > maxBytes) throw tooBig();
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

async function download(u, { fetchImpl = fetch, maxBytes = MAX_BYTES } = {}) {
  let r;
  try {
    // A redirect could lead outside the allowed hosts, so it is an error.
    r = await fetchImpl(u.toString(), { headers: { 'user-agent': USER_AGENT, accept: 'image/webp,image/*;q=0.8' }, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw fail(`Фото не скачалось с ${u.hostname}`, 502, 'photo_unavailable');
  }
  if (!r.ok) {
    if (r.body) await r.body.cancel().catch(() => {});
    throw fail(`Фото не скачалось с ${u.hostname} (HTTP ${r.status})`, 502, 'photo_unavailable');
  }
  const type = String(r.headers.get('content-type') || '');
  if (type && !/^image\//i.test(type) && !/octet-stream/i.test(type)) {
    if (r.body) await r.body.cancel().catch(() => {});
    throw fail('По ссылке не изображение', 415, 'not_image');
  }
  return readLimited(r, maxBytes);
}

// The bytes decide, not the header.
async function inspect(buf) {
  let meta = null;
  try { meta = await sharp(buf, { failOn: 'none' }).metadata(); } catch { meta = null; }
  if (!meta || !READABLE.has(meta.format) || !meta.width || !meta.height) throw fail('Это не изображение', 415, 'not_image');
  if (meta.width * meta.height > MAX_PIXELS) throw fail('Слишком большое изображение', 413, 'too_large');
  return meta;
}

function createChatgpt({ images, service, flip, kwb, kaspiImages = kaspiCard.fetchImages, fetchImpl }) {
  async function photo({ url }) {
    const u = allowedUrl(url);
    const kaspi = u.hostname.toLowerCase() === 'resources.cdn-kaspi.kz';
    let buf;
    try {
      buf = await download(kaspi ? new URL(kaspiCard.maxImageUrl(u.toString())) : u, { fetchImpl: fetchImpl || fetch });
    } catch (error) {
      if (!kaspi || error.code !== 'photo_unavailable') throw error;
      // Kaspi CDN sometimes refuses the server → the same relay the drafts use (direct attempt is already done).
      const got = await kaspiImages([u.toString()], { fetchImpl: async () => { throw new Error(error.message); }, relayFetchImpl: fetchImpl || fetch });
      buf = [...got.values()][0];
      if (!Buffer.isBuffer(buf)) throw error;
      if (buf.length > MAX_BYTES) throw fail('Фото больше 12 МБ', 413, 'too_large');
    }
    const meta = await inspect(buf);
    if (MIME[meta.format] && buf.length <= MAX_SEND) return { buffer: buf, type: MIME[meta.format] };
    const jpg = await images.toJpeg(buf);
    if (jpg.length > MAX_SEND) throw fail('Фото слишком большое', 413, 'too_large');
    return { buffer: jpg, type: 'image/jpeg' };
  }

  const KINDS = {
    kaspi: { max: 60, load: async (id) => service.find(id), save: async (id, list) => (await service.save({ id, patch: { images: list } })).card, folder: (c) => c.sourceId || c.id },
    flip: { max: 30, locked: ['sent', 'moderation'], load: async (id) => (await flip.get({ id })).draft, save: async (id, list) => (await flip.save({ id, patch: { images: list } })).draft, folder: (d) => `flip/${d.kaspiCode || d.article || d.id}` },
    wb: { max: 30, locked: ['sent', 'created'], load: async (id) => (await kwb.get({ id })).draft, save: async (id, list) => (await kwb.save({ id, patch: { images: list } })).draft, folder: (d) => `wb/${d.kaspiCode || d.article || d.id}` },
  };

  // WB takes photos from 700×900; the drafts' own converter skips files that are already in Blob.
  async function wbSize(buf, meta) {
    if (meta.width >= 700 && meta.height >= 900) return buf;
    return sharp(buf, { failOn: 'none' }).rotate().resize({ width: 900, height: 1200, fit: 'contain', background: '#ffffff' })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer();
  }

  async function result({ kind = 'kaspi', id, data }) {
    const k = Object.hasOwn(KINDS, kind) ? KINDS[kind] : null;
    if (!k) throw fail('Неизвестный раздел карточки');
    const buf = Buffer.from(String(data || '').replace(/^data:[^,]+,/, ''), 'base64');
    if (!buf.length) throw fail('Пустой файл');
    if (buf.length > MAX_SEND) throw fail('Файл больше 4 МБ', 413, 'too_large');
    const meta = await inspect(buf);
    const card = await k.load(String(id || ''));
    if ((k.locked || []).includes(card.status)) throw fail('Карточка уже отправлена — фото не меняется', 409, 'locked');
    if ((card.images || []).length >= k.max) throw fail(`В карточке уже ${k.max} фото — удалите лишние`);
    const url = await images.upload(kind === 'wb' ? await wbSize(buf, meta) : buf, { folder: k.folder(card) });
    const fresh = (await k.load(card.id)).images || []; // the upload takes seconds: the list could change
    if (fresh.includes(url)) return { url, images: fresh, existing: true };
    const saved = await k.save(card.id, [...fresh, url]);
    if (!saved.images.includes(url)) throw fail('Фото не добавлено: в карточке нет места');
    return { url, images: saved.images, existing: false };
  }

  return { photo, result };
}

module.exports = { createChatgpt, __test: { allowedUrl, download, inspect } };
