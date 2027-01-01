'use strict';

// First reserve text AI for product cards: Groq (OpenAI-compatible, key: GROQ_API_KEY). Asked when Gemini is unavailable.
// Text only. Like the other reserves, it must never receive buyers' data.
//
// The free plan counts requests and tokens per minute and per day, separately for every model
// (https://console.groq.com/docs/rate-limits). Requests wait here for their turn instead of being refused.

const URL_CHAT = 'https://api.groq.com/openai/v1/chat/completions';
const MODELS = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']; // GROQ_MODEL goes first
const OUT_PER_MIN = { 'qwen/qwen3.8-27b': 950 }; // a separate limit for the answers: 1000 tokens a minute
const OUT_GUESS = 500; // the usual answer, until its real size is known
const WINDOW_MS = 60_000;
const WORK_MS = 8000; // time the answer itself needs
const MAX_OUT = 2500; // a KZ + RU description takes about 1000 tokens; the rest is for thinking
const MAX_BLOCK_MS = 30 * 60_000; // ask again at least this often, even if the day limit is over
const LINES = new Map(); // model → { uses: [{ at, tokens }], until, reason }
const DOWN = { until: 0, reason: '' };

const key = () => String(process.env.GROQ_API_KEY || '').trim();
const configured = () => Boolean(key());
const rpm = () => Math.max(1, Number(process.env.GROQ_RPM) || 9); // the free plan allows 10
const tpm = () => Math.max(1000, Number(process.env.GROQ_TPM) || 7600); // the free plan allows 8000
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function line(model) {
  if (!LINES.has(model)) LINES.set(model, { uses: [], until: 0, reason: '' });
  return LINES.get(model);
}

// The moment when this request fits into the minute limits.
function readyAt(l, tokens, outLimit = Infinity) {
  l.uses = l.uses.filter((u) => u.at > Date.now() - WINDOW_MS);
  let at = Math.max(Date.now(), l.until);
  for (;;) {
    const active = l.uses.filter((u) => u.at > at - WINDOW_MS);
    const sum = active.reduce((n, u) => n + u.tokens, 0);
    const answers = active.reduce((n, u) => n + (u.out || 0), 0);
    if (!active.length || (active.length < rpm() && sum + tokens <= tpm() && answers + OUT_GUESS <= outLimit)) return at;
    at = Math.min(...active.map((u) => u.at)) + WINDOW_MS;
  }
}

const clean = (text) => String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();

async function chat(system, user, { maxTokens = 2000, timeout = 20000, signal, fetchImpl = fetch } = {}) {
  if (!configured()) throw new Error('Groq: нет ключа GROQ_API_KEY');
  if (DOWN.until > Date.now()) throw new Error(DOWN.reason);
  const deadline = Date.now() + timeout;
  const input = Math.ceil((system.length + user.length) / 2.5); // Cyrillic: about 2.5 characters per token
  const out = Math.min(MAX_OUT, maxTokens + 600, tpm() - input);
  if (out < 500) throw new Error('Groq: слишком длинный запрос');
  const tokens = input + out;
  const left = new Set([String(process.env.GROQ_MODEL || '').trim(), ...MODELS].filter(Boolean));
  let last = '';
  while (left.size) {
    const [model, at] = [...left].map((m) => [m, readyAt(line(m), tokens, process.env.GROQ_TPM ? Infinity : OUT_PER_MIN[m])]).sort((a, b) => a[1] - b[1])[0];
    const l = line(model);
    if (at > deadline - WORK_MS || (signal && signal.aborted)) { last = last || l.reason || 'Groq: очередь занята, подождите минуту'; break; }
    left.delete(model);
    const use = { at, tokens, out: OUT_GUESS };
    l.uses.push(use);
    if (at > Date.now()) await sleep(at - Date.now());
    let r;
    let body;
    try {
      const limit = AbortSignal.timeout(Math.max(1000, deadline - Date.now()));
      r = await fetchImpl(URL_CHAT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key()}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], max_completion_tokens: out, temperature: 0.2,
          ...(/gpt-oss/.test(model) ? { reasoning_effort: 'low' } : {}),
        }),
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
      body = await r.json().catch(() => ({}));
    } catch (error) {
      last = error && /^(Timeout|Abort)Error$/.test(error.name) ? 'Groq не ответил вовремя' : 'нет связи с Groq';
      continue;
    }
    if (!r.ok) {
      const message = String((body.error && body.error.message) || '');
      console.warn(`[cards] Groq ${model} ${r.status}: ${message.slice(0, 200)}`);
      if (r.status === 401 || r.status === 403) {
        Object.assign(DOWN, { until: Date.now() + 5 * 60_000, reason: 'Groq: неверный GROQ_API_KEY' });
        throw new Error(DOWN.reason);
      }
      if (r.status === 429) {
        const day = /per day|\b[RT]PD\b/i.test(message);
        const wait = Number(r.headers && r.headers.get && r.headers.get('retry-after')) * 1000 || (day ? MAX_BLOCK_MS : 20_000);
        l.reason = day ? 'Groq: исчерпан дневной лимит' : 'Groq: слишком много запросов';
        l.until = Date.now() + Math.min(MAX_BLOCK_MS, Math.max(2000, wait));
        last = l.reason;
      } else {
        if (r.status === 404) Object.assign(l, { until: Date.now() + MAX_BLOCK_MS, reason: 'Groq: модель недоступна' });
        last = `Groq: ошибка ${r.status}`;
      }
      continue;
    }
    if (body.usage && body.usage.total_tokens) Object.assign(use, { tokens: body.usage.total_tokens, out: body.usage.completion_tokens || OUT_GUESS });
    const choice = (body.choices && body.choices[0]) || {};
    const text = clean(choice.message && choice.message.content);
    if (!text || choice.finish_reason === 'length') { last = 'Groq: неполный ответ'; continue; }
    console.log(`[cards] ответил Groq ${model} за ${timeout - (deadline - Date.now())}ms`);
    return text;
  }
  throw new Error(last);
}

// How long until a usual request (about 3000 tokens) can go out; Infinity — there is no key.
function waitMs() {
  if (!configured()) return Infinity;
  if (DOWN.until > Date.now()) return DOWN.until - Date.now();
  const models = [...new Set([String(process.env.GROQ_MODEL || '').trim(), ...MODELS].filter(Boolean))];
  return Math.max(0, Math.min(...models.map((m) => readyAt(line(m), 3000, process.env.GROQ_TPM ? Infinity : OUT_PER_MIN[m]))) - Date.now());
}

module.exports = { chat, configured, waitMs, __test: { DOWN, LINES, readyAt } };
