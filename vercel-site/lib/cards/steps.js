'use strict';

// Timed steps for «Копирование карточек»: every step is logged with its duration and
// fails with a clear message when it exceeds its budget (default 20 s) instead of hanging.

const STEP_BUDGET_MS = 20_000;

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
async function timed(label, fn, { budget = STEP_BUDGET_MS, detail } = {}) {
  const started = Date.now();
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

module.exports = { STEP_BUDGET_MS, StepTimeout, timed };
