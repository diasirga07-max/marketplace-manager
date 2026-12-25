'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const openai = require('../lib/cards/openai-image');
const { createService } = require('../lib/cards/service');

const KEYS = ['OPENAI_API_KEY', 'OPENAI_IMAGE_MODEL', 'OPENAI_IMAGE_QUALITY'];
const pic = () => sharp({ create: { width: 600, height: 800, channels: 3, background: '#c33' } }).jpeg().toBuffer();
const usage = { input_tokens: 1400, input_tokens_details: { text_tokens: 400, image_tokens: 1000 }, output_tokens: 1449 };

async function withEnv(vars, fn) {
  const old = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  KEYS.forEach((k) => delete process.env[k]);
  Object.assign(process.env, vars);
  try { return await fn(); } finally { KEYS.forEach((k) => { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; }); }
}

test('OpenAI: request fields, picture and the real cost from usage', () => withEnv({ OPENAI_API_KEY: 'sk-test' }, async () => {
  const image = await pic();
  let sent;
  const r = await openai.generate({ prompt: 'p', image, fetchImpl: async (url, o) => { sent = { url, ...o }; return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ b64_json: image.toString('base64') }], usage }) }; } });
  assert.equal(sent.url, 'https://api.openai.com/v1/images/edits');
  assert.equal(sent.headers.Authorization, 'Bearer sk-test');
  assert.equal(sent.body.get('model'), 'gpt-image-2.6-flare');
  assert.equal(sent.body.get('quality'), 'medium');
  assert.equal(sent.body.get('size'), '1024x1024');
  assert.equal(sent.body.getAll('image[]').length, 1);
  assert.deepEqual(r.buffer, image);
  assert.equal(r.cost.usd, 0.05347); // 400×$5 + 1000×$8 + 1449×$30 per 1M
  assert.equal(openai.costUsd('gpt-image-1', usage), null, 'prices of other models are not guessed');
  assert.equal(openai.costUsd('gpt-image-2.6-flare', { output_tokens: 5 }), null);
}));

test('OpenAI: errors are clear, asked once, the key is not shown', () => withEnv({ OPENAI_API_KEY: 'sk-test' }, async () => {
  const image = await pic();
  let calls = 0;
  const fail = (status, error) => openai.generate({ prompt: 'p', image, fetchImpl: async () => { calls += 1; return { ok: false, status, text: async () => JSON.stringify({ error }) }; } });
  await assert.rejects(fail(429, { code: 'insufficient_quota' }), (e) => e.code === 'openai_quota' && /балансе/.test(e.message));
  await assert.rejects(fail(429, { code: 'rate_limit_exceeded' }), (e) => e.code === 'openai_rate');
  await assert.rejects(fail(401, { message: 'Incorrect key sk-abc123' }), (e) => e.code === 'openai_auth' && !/abc123/.test(e.message));
  await assert.rejects(fail(403, { message: 'must be verified' }), /верификация/);
  assert.equal(calls, 4);
  await assert.rejects(openai.generate({ prompt: 'p', image, fetchImpl: async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); } }), /мог списать/);
}));

test('₸ rate: National Bank, then the reserve, then none', async () => {
  const xml = '<item><title>EUR</title><description>600.1</description></item><item><title>USD</title><pubDate>x</pubDate><description>512.34</description></item>';
  const reply = (t) => ({ ok: true, text: async () => t });
  const { resetRate } = openai.__test;
  resetRate(); assert.equal(await openai.kztRate({ fetchImpl: async () => reply(xml) }), 512.34);
  resetRate(); assert.equal(await openai.kztRate({ fetchImpl: async (u) => (u.includes('nationalbank') ? { ok: false, status: 500 } : reply('{"rates":{"KZT":510}}')) }), 510);
  resetRate(); assert.equal(await openai.kztRate({ fetchImpl: async () => { throw new Error('net'); } }), 0);
});

test('service: OpenAI only when asked by name; default and automatic cover stay on Agnes', async () => {
  const image = await pic();
  const src = 'https://basket-01.wbbasket.ru/vol1/part1/1/images/big/1.webp';
  const data = { cards: [{ id: 'c1', sourceId: '1', status: 'draft', createdAt: 1, images: [src], title: 'Книга' }] };
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const list = async () => clone(data.cards);
  const store = {
    getValue: async (k, d) => (k in data ? clone(data[k]) : d), setValue: async (k, v) => { data[k] = clone(v); },
    getCards: list, loadCards: list, saveCards: async (v) => { data.cards = clone(v); },
    update: async (k, d, fn) => { const cur = k in data ? clone(data[k]) : d; const out = await fn(cur); data[k] = clone(out === undefined ? cur : out); return data[k]; },
  };
  let agnes = 0; let paid = 0; let on = true; let sentPrompt = '';
  const design = { ...require('../lib/cards/design'), planBackground: async () => ({ background: 'x' }), generateImage: async () => { agnes += 1; return image; } };
  const openaiImage = { cardPrompt: openai.cardPrompt, configured: () => on, config: () => ({ model: 'm', quality: 'medium' }), kztRate: async () => 500, generate: async ({ prompt }) => { paid += 1; sentPrompt = prompt; return { buffer: image, cost: { usd: 0.05, model: 'm', quality: 'medium' } }; } };
  const svc = createService({ store, design, openaiImage, ai: {}, kaspi: {}, price: {}, wb: { isWbImage: () => true, image: async () => image }, images: { putJpeg: async (p) => `https://blob/${p}` } });
  const a = await svc.designPhoto({}, { id: 'c1', imageUrl: src, action: 'white' });
  assert.deepEqual([agnes, paid, a.design.cost], [1, 0, undefined]);
  const b = await svc.designPhoto({}, { id: 'c1', imageUrl: src, action: 'white', engine: 'openai' });
  assert.deepEqual([agnes, paid], [1, 1]);
  assert.equal(b.design.cost.usd, 0.05);
  assert.equal(b.design.cost.kzt, 25);
  await svc.designPhoto({}, { id: 'c1', imageUrl: src, action: 'template', engine: 'openai' });
  assert.match(sentPrompt, /^Ты — профессиональный дизайнер продающих карточек/);
  assert.match(sentPrompt, /Балаларға арналған ертегі/);
  assert.match(sentPrompt, /Название: Книга/);
  await svc.saveSettings({ openaiTemplate: 'Мой промт', origin: 'https://s' });
  const kept = (await svc.saveSettings({ autoCover: true, origin: 'https://s' })).settings;
  assert.equal(kept.openaiTemplate, 'Мой промт', 'another setting does not reset the prompt');
  assert.doesNotMatch(kept.designTemplate, /Мой промт/, 'Agnes template is separate');
  await svc.designPhoto({}, { id: 'c1', imageUrl: src, action: 'template', engine: 'openai' });
  assert.match(sentPrompt, /^Мой промт/);
  assert.equal((await svc.saveSettings({ openaiTemplate: '', origin: 'https://s' })).settings.openaiTemplate, kept.defaultOpenaiTemplate);
  paid = 1;
  data.cards[0].designs = [];
  const cron = await svc.coversCron({});
  assert.equal(cron.done, 'c1', JSON.stringify(cron));
  assert.deepEqual([agnes, paid], [2, 1], 'the automatic cover never spends money');
  on = false;
  await assert.rejects(svc.designPhoto({}, { id: 'c1', imageUrl: src, action: 'white', engine: 'openai' }), /OPENAI_API_KEY/);
  assert.equal(agnes, 2, 'no silent switch to another AI');
});
