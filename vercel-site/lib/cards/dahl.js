'use strict';

// Reserve text AI for product cards: Dahl Inference (OpenAI-compatible, key: DAHL_API_KEY).
// Asked only when Gemini, Groq and Agnes AI are unavailable. Text only — it cannot draw pictures.
// Prompts are processed by third-party GPU operators: never send buyers' data here.

const URL_CHAT = 'https://inference.dahl.global/v1/chat/completions';
// First available wins; DAHL_MODEL overrides. Live list: GET https://inference.dahl.global/v1/models
const MODELS = ['deepseek-ai/DeepSeek-V4-Flash-0731', 'zai-org/GLM-5.3-Flash', 'MiniMaxAI/MiniMax-M2.7'];
const REASONING_TOKENS = 4000; // the models think first, and thinking counts toward max_tokens
const DOWN = { until: 0, reason: '' };

function key() {
  return String(process.env.DAHL_API_KEY || '').trim();
}

function configured() {
  return Boolean(key());
}

function cleanAnswer(text) {
  return String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();
}

async function chat(system, user, { maxTokens = 2000, timeout = 20000, signal } = {}) {
  if (!configured()) throw new Error('Dahl: нет ключа DAHL_API_KEY');
  if (DOWN.until > Date.now()) throw new Error(DOWN.reason);
  const deadline = Date.now() + timeout;
  const models = [...new Set([String(process.env.DAHL_MODEL || '').trim(), ...MODELS].filter(Boolean))];
  let last = 'Dahl не ответил вовремя';
  let full = 0;
  let waitMs = 0;
  for (const model of models) {
    const left = deadline - Date.now();
    if (left < 3000 || (signal && signal.aborted)) break;
    let r;
    let body;
    try {
      const limit = AbortSignal.timeout(left);
      r = await fetch(URL_CHAT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key()}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], max_tokens: Math.min(16000, maxTokens + REASONING_TOKENS), temperature: 0.2 }),
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
      body = await r.json().catch(() => ({}));
    } catch (error) {
      last = error && /^(Timeout|Abort)Error$/.test(error.name) ? 'Dahl не ответил вовремя' : 'нет связи с Dahl';
      continue;
    }
    if (!r.ok) {
      console.warn(`[cards] Dahl ${model} ${r.status}: ${String((body.error && (body.error.message || body.error)) || '').slice(0, 200)}`);
      if (r.status === 401 || r.status === 403 || r.status === 402) {
        const reason = r.status === 402 ? 'Dahl: закончились токены на ключе' : 'Dahl: неверный DAHL_API_KEY';
        Object.assign(DOWN, { until: Date.now() + 5 * 60_000, reason });
        throw new Error(reason);
      }
      if (r.status === 429) { full += 1; waitMs = Math.max(waitMs, Number(r.headers && r.headers.get && r.headers.get('retry-after')) * 1000 || 20_000); }
      last = r.status === 429 ? 'Dahl: слишком много запросов' : `Dahl: ошибка ${r.status}`;
      continue;
    }
    const choice = (body.choices && body.choices[0]) || {};
    const text = cleanAnswer(choice.message && choice.message.content);
    if (!text || choice.finish_reason === 'length') { last = 'Dahl: неполный ответ'; continue; }
    console.log(`[cards] ответил Dahl ${model} за ${timeout - (deadline - Date.now())}ms`);
    return text;
  }
  // every model is full: do not knock again with each next product
  if (full === models.length) Object.assign(DOWN, { until: Date.now() + Math.min(waitMs, 2 * 60_000), reason: last });
  throw new Error(last);
}

module.exports = { chat, configured, __test: { DOWN, cleanAnswer } };
