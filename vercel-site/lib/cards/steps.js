'use strict';

// Timed steps for «Копирование карточек»: every step is logged with its duration and
// fails with a clear message when it exceeds its budget (default 20 s) instead of hanging.

const { AsyncLocalStorage } = require('node:async_hooks');

const STEP_BUDGET_MS = 20_000;
// Общий срок для всех шагов внутри withDeadline(): очередь WB делает несколько шагов в одном запросе,
// и ни один из них не должен пережить запрос (60 с) — бюджет шага урезается до оставшегося времени.
const DEADLINE = new AsyncLocalStorage();

function withDeadline(at, fn) {
  return DEADLINE.run(Number(at) || 0, fn);
}

function remainingMs() {
  const at = DEADLINE.getStore();
  return at ? at - Date.now() : Infinity;
}

class StepTimeout extends Error {
  constructor(label, ms) {
    super(`Шаг «${label}» не уложился в ${Math.round(ms / 1000)} с — попробуйте ещё раз или заполните вручную`);
    this.code = 'step_timeout';
    this.step = label;
  }
}

function log(level, label, ms, extra) {
  const line = `[cards] ${label} ${level === 'ok' ? 'ok' : 'FAIL'} ${ms}ms${extra ? ` ${extra}` : ''}`;
  if (level === 'ok') console.log(line);
  else console.warn(line);
}

// fn receives an AbortSignal that fires when the budget runs out.
async function timed(label, fn, { budget: wanted = STEP_BUDGET_MS, detail } = {}) {
  const started = Date.now();
  const left = remainingMs();
  const budget = Number.isFinite(left) ? Math.max(1000, Math.min(wanted, left)) : wanted;
  const ctrl = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      reject(new StepTimeout(label, budget));
    }, budget);
  });
  try {
    const result = await Promise.race([Promise.resolve().then(() => fn(ctrl.signal)), timeout]);
    log('ok', label, Date.now() - started, typeof detail === 'function' ? detail(result) : detail);
    return result;
  } catch (error) {
    log('fail', label, Date.now() - started, error && error.message ? `— ${error.message}` : '');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { STEP_BUDGET_MS, StepTimeout, timed, withDeadline, remainingMs };
