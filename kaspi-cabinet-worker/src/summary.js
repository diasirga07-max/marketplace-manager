'use strict';

// Итог дня в KASPI_SUMMARY_AT (17:00 по Алматы): письмо владельцу и строка на листе
// «Kaspi робот: итоги» в таблице GRANTS BOOK (через сайт, op=report).

const R = require('./chat/rules');

function summaryText(s) {
  const lines = [
    `Итог робота Kaspi за ${s.date}`,
    `Ответов покупателям: ${s.replies}`,
    `Просьб об отзыве: ${s.reviewRequests}${s.reviewsSkipped ? ` (ещё ${s.reviewsSkipped} пропущено: просьба уже была в чате)` : ''}`,
  ];
  if (s.pending.length) {
    lines.push('', 'Ждёт вашего решения:');
    for (const p of s.pending) lines.push(`- ${p.buyer}${p.product ? ` («${p.product}»)` : ''}: ${p.reason}`);
  } else {
    lines.push('', 'Вашего решения ничего не ждёт.');
  }
  if (s.errors) lines.push('', `Ошибок за день: ${s.errors}.`);
  if (s.login && s.login !== 'ok') lines.push('', `Вход в кабинет сейчас: ${s.login}.`);
  return lines.join('\n');
}

function createSummary({ cfg, state, site, notify, gate, log, now = () => Date.now() }) {
  function current() {
    return { ...state.summary(cfg.holdNames), login: gate.snapshot().status };
  }

  async function maybeSend() {
    const clock = R.almatyNow(now());
    const at = R.parseHm(cfg.summaryAt);
    if (at == null || clock.minutes < at) return false;
    const raw = state.raw;
    if (raw.summarySentFor === clock.date) return false;
    const s = current();
    raw.summarySentFor = clock.date;
    state.save();
    await notify({ key: `summary:${clock.date}`, subject: `Kaspi: итог за ${clock.date}`, text: summaryText(s), force: true });
    if (site.configured) {
      await site.report({
        date: s.date,
        replies: s.replies,
        reviewRequests: s.reviewRequests,
        pending: s.pending,
        notes: [s.errors ? `ошибок: ${s.errors}` : '', s.login !== 'ok' ? `вход: ${s.login}` : '', ...s.notes.slice(-5)].filter(Boolean).join('; '),
      }).catch((e) => log.warn('Итог на сайт не записан:', e.message));
    }
    return true;
  }

  return { current, maybeSend, summaryText };
}

module.exports = { createSummary, summaryText };
