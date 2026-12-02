'use strict';

// Photos for Kaspi: WB webp → JPG (sharp, q90, long side ≤ 2000px) → Vercel Blob (public).
// Kaspi downloads photos itself, so it gets the public Blob URLs.
// Without BLOB_READ_WRITE_TOKEN the WB photos are served through the public, cached
// converter op=img on this site instead (only wbbasket.ru sources are allowed).

const crypto = require('node:crypto');
const wb = require('./wb');

const MAX_SIDE = 2000;

function blobConfigured() {
  return Boolean(String(process.env.BLOB_READ_WRITE_TOKEN || '').trim());
}

async function toJpeg(buffer) {
  const sharp = require('sharp');
  return sharp(buffer, { failOn: 'none' })
    .rotate()
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();
}

async function putBlob(pathname, buffer) {
  const { put } = require('@vercel/blob');
  const res = await put(pathname, buffer, {
    access: 'public',
    contentType: 'image/jpeg',
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: 365 * 86400,
  });
  return res.url;
}

function hash(value) {
  return crypto.createHash('sha1').update(String(value)).digest('hex').slice(0, 12);
}

function proxyUrl(origin, src) {
  return `${origin}/api/cards?op=img&u=${encodeURIComponent(src)}`;
}

// Returns the URL Kaspi should download for one photo.
async function publish(src, { origin, folder }) {
  if (/\.blob\.vercel-storage\.com\//i.test(src)) return src; // already ours
  if (!wb.isWbImage(src)) throw new Error(`Фото должно быть с WB или загружено вручную: ${src}`);
  if (!blobConfigured()) return proxyUrl(origin, src);
  const jpg = await toJpeg(await wb.image(src));
  return putBlob(`cards/${folder}/${hash(src)}.jpg`, jpg);
}

async function upload(buffer, { folder }) {
  if (!blobConfigured()) {
    const err = new Error('Vercel Blob не подключён к проекту (нет BLOB_READ_WRITE_TOKEN) — загрузка своих фото недоступна');
    err.code = 'not_configured';
    throw err;
  }
  const jpg = await toJpeg(buffer);
  return putBlob(`cards/${folder}/u-${hash(jpg)}.jpg`, jpg);
}

// Any generated JPG (design results) — same Blob store and format as the other card photos.
async function putJpeg(pathname, buffer) {
  if (!blobConfigured()) {
    const err = new Error('Vercel Blob не подключён к проекту (нет BLOB_READ_WRITE_TOKEN)');
    err.code = 'not_configured';
    throw err;
  }
  return putBlob(pathname, buffer);
}

module.exports = { blobConfigured, proxyUrl, publish, putJpeg, toJpeg, upload };
