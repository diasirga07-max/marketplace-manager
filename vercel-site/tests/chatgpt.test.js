'use strict';

// «Открыть в ChatGPT»: prompt template ↔ text, link length, photo route (allow-list, checks, limits), returned photo.

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const gpt = require('../public/gb-cards-chatgpt.js');
const images = require('../lib/cards/images');
const { createChatgpt, __test } = require('../lib/cards/chatgpt');
const cards = require('../lib/cards/handler');
const { createService } = require('../lib/cards/service');
const DEFAULT_TEMPLATE = require('../lib/cards/design-template');

const WB = 'https://basket-12.wbbasket.ru/vol1/part1/1/images/big/1.webp';
const KASPI = 'https://resources.cdn-kaspi.kz/img/m/p/a/b.jpg?format=gallery-large';
const BLOB = 'https://abc123.public.blob.vercel-storage.com/cards/1/u-1.jpg';
const pic = (format = 'webp', width = 60, height = 80) => sharp({ create: { width, height, channels: 3, background: '#c33' } })[format]().toBuffer();
const answer = (buf, type = 'image/webp', status = 200) => new Response(buf, { status, headers: { 'content-type': type } });

test('prompt: the current design template with the title and the author; edits are saved as a template', () => {
  const book = { title: 'Герой нашего времени', author: 'М. Лермонтов' };
  const base = gpt.baseTemplate({ designTemplate: DEFAULT_TEMPLATE });
  let p = gpt.renderPrompt(base, book);
  assert.ok(p.text.startsWith(DEFAULT_TEMPLATE));
  assert.match(p.text, /Книга: «Герой нашего времени»\. Автор: М\. Лермонтов\.$/);
  assert.equal(gpt.toTemplate(p), base);

  p = gpt.editPrompt(p, p.text.replace('Создай', 'Сделай'), book);
  p = gpt.editPrompt(p, `${p.text} Фон тёмный.`, book);
  const saved = gpt.toTemplate(p);
  assert.match(saved, /^Сделай[\s\S]*Книга: «\{название\}»\. Автор: \{автор\}\. Фон тёмный\.$/);
  assert.match(gpt.renderPrompt(gpt.baseTemplate({ designTemplate: 'x', chatgptTemplate: saved }), { title: 'Абай жолы', author: 'М. Әуезов' }).text, /«Абай жолы»\. Автор: М\. Әуезов\. Фон/);
});

test('prompt: title retyped for one book does not leak into the template; paste and delete work', () => {
  const book = { title: 'Лес зимой', author: 'Иванов' };
  let p = gpt.renderPrompt('Книга «{название}», {автор}. Конец', book);
  assert.equal(gpt.toTemplate(gpt.editPrompt(p, p.text.replace('зимой', 'летом'), book)), 'Книга «{название}», {автор}. Конец');
  assert.equal(gpt.toTemplate(gpt.editPrompt(p, 'Книга «Лес зимой». Конец', book)), 'Книга «{название}». Конец');
  assert.equal(gpt.toTemplate(gpt.editPrompt(p, 'Нарисуй: Лес зимой!', book)), 'Нарисуй: {название}!');
  p = gpt.editPrompt(p, '', book);
  assert.equal(gpt.toTemplate(p), '');
});

test('prompt: no author → the phrase is hidden, but stays in the template', () => {
  const p = gpt.renderPrompt(gpt.baseTemplate({ designTemplate: 'Ш' }), { title: 'Т' });
  assert.equal(p.text, 'Ш\n\nКнига: «Т».');
  assert.equal(gpt.toTemplate(gpt.editPrompt(p, `Мой ${p.text}`, { title: 'Т' })), 'Мой Ш\n\nКнига: «{название}». Автор: {автор}.');
});

test('link: exact address, q encoded, longer than 6000 characters → without q', () => {
  const s = gpt.chatUrl('Фон & свет?');
  assert.equal(s.url, `https://chatgpt.com/?hints=picture_v2&q=${encodeURIComponent('Фон & свет?')}`);
  const head = 'https://chatgpt.com/?hints=picture_v2&q='.length;
  assert.equal(gpt.chatUrl('a'.repeat(6000 - head)).long, false);
  assert.deepEqual(gpt.chatUrl('a'.repeat(6001 - head)), { url: 'https://chatgpt.com/?hints=picture_v2', long: true, length: 6001 });
  assert.equal(gpt.chatUrl(gpt.renderPrompt(gpt.baseTemplate({ designTemplate: DEFAULT_TEMPLATE }), { title: 'Герой нашего времени', author: 'Михаил Лермонтов' }).text).long, false, 'the standard prompt fits');
  assert.doesNotThrow(() => gpt.chatUrl('обрезано \ud83d'), 'half of an emoji');
});

test('photo route: only https WB / Kaspi CDN / our Blob', async () => {
  const saved = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_ABC123_secret';
  try {
    for (const ok of [WB, KASPI, BLOB]) assert.ok(__test.allowedUrl(ok));
    for (const no of ['', 'x', 'http://basket-12.wbbasket.ru/1.webp', 'https://basket-12.wbbasket.ru.evil.com/1.webp', 'https://evil.com/?basket-12.wbbasket.ru', 'https://basket-12.wbbasket.ru:8443/1.webp',
      'https://u:p@resources.cdn-kaspi.kz/1.jpg', 'https://kaspi.kz/1.jpg', 'https://other.public.blob.vercel-storage.com/1.jpg', 'https://127.0.0.1/1.jpg', 'file:///etc/passwd']) {
      assert.throws(() => __test.allowedUrl(no), (e) => e.httpStatus === 400, no);
    }
  } finally {
    if (saved === undefined) delete process.env.BLOB_READ_WRITE_TOKEN; else process.env.BLOB_READ_WRITE_TOKEN = saved;
  }
});

test('photo route: real images only, size limit, no redirects, Kaspi relay as a reserve', async () => {
  const webp = await pic();
  const make = (fetchImpl, extra = {}) => createChatgpt({ images, fetchImpl, ...extra });
  let init;
  const ok = await make(async (url, i) => { init = i; return answer(webp); }).photo({ url: WB });
  assert.equal(ok.type, 'image/webp');
  assert.deepEqual(ok.buffer, webp, 'the original bytes, no extra compression');
  assert.equal(init.redirect, 'error');

  const bad = (r, code) => assert.rejects(make(async () => r).photo({ url: WB }), (e) => e.code === code, code);
  await bad(answer('<html>', 'text/html'), 'not_image');
  await bad(answer('<html>', 'image/webp'), 'not_image');
  await bad(answer('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>', 'image/svg+xml'), 'not_image');
  await bad(answer('x', 'image/webp', 404), 'photo_unavailable');
  await bad(new Response(webp, { headers: { 'content-type': 'image/webp', 'content-length': String(13 * 1024 * 1024) } }), 'too_large');
  const endless = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1024 * 1024)); } });
  await bad(new Response(endless, { headers: { 'content-type': 'image/webp' } }), 'too_large');

  const jpeg = await pic('jpeg');
  let asked = '';
  const r = await make(async (url) => { asked = url; return answer('', 'text/plain', 403); }, { kaspiImages: async (urls) => new Map([[urls[0], jpeg]]) }).photo({ url: KASPI });
  assert.equal(asked, 'https://resources.cdn-kaspi.kz/img/m/p/a/b.jpg', 'the largest size');
  assert.deepEqual(r.buffer, jpeg);
});

test('routes are closed by the access code; writing needs POST', async () => {
  for (const op of ['chatgpt-photo', 'chatgpt-result', 'chatgpt-template']) assert.equal(cards.isPublic({ query: { op } }), false, op);
  for (const op of ['chatgpt-result', 'chatgpt-template']) {
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end() {} };
    await cards.handler({ method: 'GET', query: { op }, headers: {} }, res);
    assert.equal(res.statusCode, 405, op);
  }
});

test('returned photo: added to the same card, the source stays, over the Kaspi limit too', async () => {
  const card = { id: 'c1', sourceId: '777', images: Array.from({ length: 12 }, (_, i) => `https://x/${i}.webp`) };
  const uploads = [];
  const up = { ...images, async upload(buf, { folder }) { uploads.push(folder); return `https://blob/${folder}/new.jpg`; } };
  const service = { find: async () => card, save: async ({ patch }) => { card.images = patch.images; return { card }; } };
  const draft = { id: 'd1', kaspiCode: '5', status: 'sent', images: [] };
  const drafts = { get: async () => ({ draft: draft }), save: async ({ patch }) => { draft.images = patch.images; return { draft }; } };
  const api = createChatgpt({ images: up, service, flip: drafts, kwb: drafts });
  const data = (await pic('jpeg')).toString('base64');
  const r = await api.result({ id: 'c1', data });
  assert.equal(r.images.length, 13);
  assert.equal(r.images[0], 'https://x/0.webp');
  assert.equal(r.images[12], r.url);
  assert.equal((await api.result({ id: 'c1', data })).existing, true);
  assert.equal(card.images.length, 13, 'the same file is not added twice');
  await assert.rejects(api.result({ id: 'c1', data: Buffer.from('hello').toString('base64') }), /не изображение/);
  await assert.rejects(api.result({ kind: 'constructor', id: 'c1', data }), /Неизвестный раздел/);
  await assert.rejects(api.result({ kind: 'flip', id: 'd1', data }), /уже отправлена/);
  draft.status = 'draft';
  assert.match((await api.result({ kind: 'wb', id: 'd1', data })).url, /blob\/wb\/5\//);
});

test('own ChatGPT prompt never touches the Agnes template and survives other settings', async () => {
  const mem = new Map();
  const store = { async getValue(k, d) { return mem.has(k) ? mem.get(k) : d; }, async set(k, v) { mem.set(k, v); } };
  const s = createService({ store, images: { async upload() { return 'https://x/sheet.jpg'; } } });
  const origin = 'https://site';
  let v = (await s.saveChatgptTemplate({ template: 'Мой {название}', origin })).settings;
  assert.equal(v.chatgptTemplate, 'Мой {название}');
  assert.equal(v.designTemplate, DEFAULT_TEMPLATE);
  v = (await s.saveSettings({ designTemplate: 'Для Agnes', origin })).settings;
  assert.equal(v.chatgptTemplate, 'Мой {название}');
  v = (await s.settingsImage({ data: 'aGk=', origin })).settings;
  assert.equal(v.chatgptTemplate, 'Мой {название}');
  v = (await s.saveChatgptTemplate({ template: '', origin })).settings;
  assert.equal(v.chatgptTemplate, '');
  assert.equal(v.designTemplate, 'Для Agnes');
});
