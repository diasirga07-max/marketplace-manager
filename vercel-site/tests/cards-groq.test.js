'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const groq = require('../lib/cards/groq');
const dahl = require('../lib/cards/dahl');
const design = require('../lib/cards/design');

const KEYS = ['GEMINI_API_KEY', 'GEMINI_API_KEY_PAID', 'GROQ_API_KEY', 'GROQ_MODEL', 'AGNES_API_KEY', 'DAHL_API_KEY', 'DAHL_MODEL'];
const ok = (content, finish = 'stop', total = 900) => ({ ok: true, status: 200, json: async () => ({ usage: { total_tokens: total, completion_tokens: 200 }, choices: [{ finish_reason: finish, message: { content } }] }) });
const no = (status, message = '', retry) => ({ ok: false, status, headers: new Headers(retry ? { 'retry-after': String(retry) } : {}), json: async () => ({ error: { message } }), text: async () => JSON.stringify({ error: { message } }) });
const geminiDay = { ok: false, status: 429, json: async () => ({ error: { message: 'quota', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } }) };

async function sandbox(env, fn) {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  const realFetch = global.fetch;
  const reset = () => {
    groq.__test.LINES.clear();
    Object.assign(groq.__test.DOWN, { until: 0, reason: '' });
    Object.assign(dahl.__test.DOWN, { until: 0, reason: '' });
    Object.assign(design.__test.TURNS, { times: [], blockedUntil: 0 });
    globalThis.__GB_CARDS_AI_DOWN = { until: 0, reason: '', model: '' };
    delete require.cache[require.resolve('../lib/cards/ai')];
  };
  try {
    KEYS.forEach((k) => delete process.env[k]);
    Object.assign(process.env, env);
    reset();
    await fn(require('../lib/cards/ai'));
  } finally {
    global.fetch = realFetch;
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    reset();
  }
}

test('Gemini day limit → Groq answers; Gemini is not asked again for 10 minutes; buyers\' texts never go to Groq', () => sandbox({ GEMINI_API_KEY: 'g', GROQ_API_KEY: 'gk', AGNES_API_KEY: 'a', DAHL_API_KEY: 'd' }, async (ai) => {
  const asked = [];
  global.fetch = async (url, init) => {
    const host = new URL(url).hostname;
    asked.push(host);
    if (!/groq/.test(host)) return geminiDay;
    assert.equal(init.headers.Authorization, 'Bearer gk');
    assert.ok(!init.body.includes('gk"'));
    return ok('Название книги');
  };
  assert.equal(await ai.rewriteTitle({}, { title: 'x' }), 'Название книги');
  const gemini = asked.filter((h) => /google/.test(h)).length;
  assert.ok(gemini > 0);
  assert.ok(globalThis.__GB_CARDS_AI_DOWN.until > Date.now() + 9 * 60_000);
  await ai.rewriteTitle({}, { title: 'x' });
  assert.equal(asked.filter((h) => /google/.test(h)).length, gemini);
  assert.ok(!asked.some((h) => /agnes|dahl/.test(h)));
  const before = asked.length;
  await assert.rejects(ai.chat(null, 's', 'отзыв покупателя'), /лимит Gemini$/);
  assert.equal(asked.length, before);
}));

test('Groq: a model without quota is skipped, the next one answers; all closed → refused without a request', () => sandbox({ GROQ_API_KEY: 'gk' }, async () => {
  const models = [];
  let second = ok('да');
  const fetchImpl = async (url, init) => { const { model } = JSON.parse(init.body); models.push(model); return /gpt-oss/.test(model) ? no(429, 'Rate limit reached on tokens per day (TPD)', 600) : second; };
  assert.equal(await groq.chat('s', 'u', { fetchImpl }), 'да');
  assert.equal(await groq.chat('s', 'u', { fetchImpl }), 'да');
  assert.equal(models.filter((m) => /gpt-oss/.test(m)).length, 1);
  second = no(429, 'requests per day (RPD)', 900);
  await assert.rejects(groq.chat('s', 'u', { fetchImpl }), /дневной лимит/);
  const n = models.length;
  await assert.rejects(groq.chat('s', 'u', { fetchImpl }), /дневной лимит/);
  assert.equal(models.length, n);
}));

test('Groq: requests keep to the minute limits; cut answer → next model; wrong key → one clear message', () => sandbox({ GROQ_API_KEY: 'gk' }, async () => {
  const { readyAt } = groq.__test;
  const t = Date.now();
  assert.ok(readyAt({ uses: [{ at: t, tokens: 6000 }], until: 0 }, 1000) <= Date.now());
  assert.ok(readyAt({ uses: [{ at: t, tokens: 6000 }], until: 0 }, 3000) >= t + 60_000, 'tokens per minute');
  assert.ok(readyAt({ uses: [{ at: t, tokens: 900, out: 600 }], until: 0 }, 900, 950) >= t + 60_000, 'answer tokens per minute');
  assert.ok(readyAt({ uses: Array.from({ length: 9 }, () => ({ at: t, tokens: 1 })), until: 0 }, 1) >= t + 60_000, 'requests per minute');
  let i = 0;
  assert.equal(await groq.chat('s', 'u', { fetchImpl: async () => { i += 1; return i === 1 ? ok('{"a', 'length') : ok('<think>…</think>готово'); } }), 'готово');
  let calls = 0;
  const bad = async () => { calls += 1; return no(401); };
  await assert.rejects(groq.chat('s', 'u', { fetchImpl: bad }), /неверный GROQ_API_KEY/);
  await assert.rejects(groq.chat('s', 'u', { fetchImpl: bad }), /неверный GROQ_API_KEY/);
  assert.equal(calls, 1);
}));

test('Agnes day quota: a pause of 5 minutes; covers go on without the idea and do not spend Groq', () => sandbox({ AGNES_API_KEY: 'a', GROQ_API_KEY: 'gk' }, async (ai) => {
  let agnes = 0;
  const fetchImpl = async (url) => {
    assert.match(url, /agnes/);
    agnes += 1;
    return no(429, "You have used up today's text quota and are now limited to 1 request every 5 minutes. Try again after 19:22:45.");
  };
  const ask = () => design.planBackground(ai, {}, { template: 't', card: { title: 'Книга' }, fetchImpl });
  assert.equal((await ask()).background, '');
  assert.equal((await ask()).background, '');
  assert.equal(agnes, 1);
  assert.ok(design.__test.TURNS.blockedUntil > Date.now() + 4 * 60_000);
}));

test('Dahl full on every model → not asked again until Retry-After', () => sandbox({ DAHL_API_KEY: 'd' }, async () => {
  let calls = 0;
  global.fetch = async () => { calls += 1; return no(429, 'capacity', 30); };
  await assert.rejects(dahl.chat('s', 'u'), /слишком много запросов/);
  const n = calls;
  await assert.rejects(dahl.chat('s', 'u'), /слишком много запросов/);
  assert.equal(calls, n);
}));

test('paid Gemini key: only after the free limit, only for cards; refused → Groq', () => sandbox({ GEMINI_API_KEY: 'free', GEMINI_API_KEY_PAID: 'paid', GROQ_API_KEY: 'gk' }, async (ai) => {
  const asked = [];
  let freeOk = true;
  let paidOk = true;
  const text = { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Книга' }] } }] }) };
  global.fetch = async (url, init) => {
    if (/groq/.test(url)) { asked.push('groq'); return ok('Книга'); }
    const key = init.headers['x-goog-api-key'];
    asked.push(key);
    return (key === 'free' ? freeOk : paidOk) ? text : geminiDay;
  };
  await ai.rewriteTitle({}, { title: 'x' });
  assert.deepEqual(asked, ['free']);
  freeOk = false;
  await ai.rewriteTitle({}, { title: 'x' });
  assert.equal(asked.at(-1), 'paid');
  assert.equal(asked.filter((x) => x === 'paid').length, 1);
  assert.equal(ai.busyFor(), 0);
  await assert.rejects(ai.chat(null, 's', 'отзыв покупателя'), /лимит Gemini$/);
  assert.equal(asked.filter((x) => x === 'paid').length, 1);
  paidOk = false;
  await ai.rewriteTitle({}, { title: 'x' });
  assert.equal(asked.at(-1), 'groq');
}));
