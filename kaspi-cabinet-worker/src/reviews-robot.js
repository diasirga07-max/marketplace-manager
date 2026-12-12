'use strict';

// Просьба об отзыве: раз в день покупателям выданных заказов, каждому заказу один раз.
// Очередь, «claim» и отчёт — раздел «Отзывы» сайта (lib/reviews, op=queue/claim/report).
// Текст берётся из шаблона сайта; ссылки заменяются на https://kaspi.kz/shop/p/-<код>/?tab=reviews.
// Если в чате заказа уже есть просьба об отзыве (например, отправленная 12 декабря вручную),
// повторно не пишем и отмечаем заказ на сайте как «пропущен».

const R = require('./chat/rules');
const { kc: defaultKc } = require('./chat/kc');

const reviewLink = (code) => `https://kaspi.kz/shop/p/-${code}/?tab=reviews`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// links: из очереди сайта [{name, productCode, url}]; products: со страницы заказа [{code, name}].
function rewriteLinks(message, links, products) {
  let text = String(message || '');
  const missing = [];
  for (const link of Array.isArray(links) ? links : []) {
    let code = /^\d{5,}$/.test(String(link.productCode || '')) && String(link.productCode) !== '0' ? String(link.productCode) : '';
    if (!code) {
      const name = String(link.name || '').toLowerCase();
      const byName = (products || []).find((p) => p.name && name && (p.name.toLowerCase().includes(name) || name.includes(p.name.toLowerCase())));
      if (byName) code = byName.code;
      else if ((products || []).length === 1 && (links || []).length === 1) code = products[0].code;
    }
    if (!code) { missing.push(link.name || '?'); continue; }
    text = text.split(link.url).join(reviewLink(code));
  }
  return { ok: missing.length === 0 && /tab=reviews/.test(text), text, missing };
}

function alreadyAsked(messages) {
  return (messages || []).some((m) => /productreview|tab=reviews/i.test(`${m.raw || ''} ${m.text || ''}`)
    || (m.from === 'shop' && /(отзыв|пікір)/i.test(m.text || '') && /kaspi\.kz\/shop/i.test(m.raw || '')));
}

function createReviewsRobot({ cfg, state, site, log, kc = defaultKc, now = () => Date.now(), pause = (ms) => sleep(ms) }) {
  let status = { lastRunAt: 0, lastError: '', doneFor: '' };

  async function sendOne(page, item) {
    const claim = await site.reviewsClaim({ code: item.code, testId: item.testId || '' });
    if (!claim.ok) return 'not_claimed';
    let clicked = false;
    try {
      await page.goto(`${cfg.cabinetBase}#/orders/${encodeURIComponent(item.code)}?from=ARCHIVED`, { waitUntil: 'domcontentloaded' });
      const open = await kc(page, 'openOrderChat', { code: item.code, firstName: item.firstName || '' });
      if (!open.ok) throw new Error(open.error || 'чат заказа не открылся');
      const chat = await kc(page, 'readChat');
      if (!chat.ok) throw new Error(chat.error || 'чат не прочитан');
      if (alreadyAsked(chat.messages)) {
        await site.reviewsReport({ code: item.code, status: 'skipped', error: 'Просьба об отзыве уже есть в чате' });
        state.day().reviewsSkipped += 1;
        return 'already';
      }
      const msg = rewriteLinks(item.message, item.links, open.products);
      if (!msg.ok) {
        await site.reviewsReport({ code: item.code, status: 'skipped', error: `Нет кода товара для ссылки: ${msg.missing.join(', ')}` });
        return 'no_code';
      }
      if (cfg.dryRun) {
        await site.reviewsReport({ code: item.code, status: 'dry_run', detail: 'пробный режим воркера' });
        return 'dry';
      }
      const sent = await kc(page, 'sendText', { text: msg.text, needle: 'tab=reviews' });
      clicked = Boolean(sent.clicked);
      if (!sent.ok) throw new Error(sent.error || 'не отправилось');
      await site.reviewsReport({ code: item.code, status: 'sent', sentAt: now() });
      state.day().reviewRequests += 1;
      return 'sent';
    } catch (error) {
      await site.reviewsReport({ code: item.code, status: 'error', error: error.message, beforeSend: !clicked }).catch(() => {});
      state.day().errors += 1;
      state.note(`Отзыв, заказ ${item.code}: ${error.message}`);
      return 'error';
    } finally {
      await kc(page, 'closeChat').catch(() => {});
      state.save();
    }
  }

  // Несколько заказов за проход, чтобы не задерживать ответы в чатах.
  async function run(page) {
    const today = R.almatyNow(now());
    const st = state.raw.reviews;
    status.lastRunAt = now();
    if (!R.inWindow(today.minutes, cfg.reviewsFrom, cfg.reviewsUntil)) return { skipped: 'вне часов' };
    if (st.date !== today.date) Object.assign(st, { date: today.date, done: false });
    if (st.done) return { skipped: 'сегодня уже сделано' };

    let queue = await site.reviewsQueue();
    if (!queue.autoSend && !(queue.items || []).length && !st.autoSendTurnedOn) {
      await site.reviewsSettings({ autoSend: true });
      st.autoSendTurnedOn = true;
      state.note('На сайте включена автоотправка просьб об отзыве (раздел «Отзывы»)');
      queue = await site.reviewsQueue();
    }
    const items = (queue.items || []).filter((i) => !(cfg.skipNames || []).some((n) => R.nameKey(n) === R.nameKey(i.firstName)));
    if (!items.length) {
      st.done = true;
      status.doneFor = today.date;
      state.save();
      return { done: true };
    }
    let handled = 0;
    for (const item of items.slice(0, cfg.reviewsPerRun)) {
      if (handled > 0) await pause(cfg.reviewsPauseMs());
      const result = await sendOne(page, item);
      handled += 1;
      log.info(`Отзыв, заказ ${item.code}: ${result}`);
    }
    await page.goto(cfg.cabinetUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
    return { handled };
  }

  return { run, status: () => ({ ...status }) };
}

module.exports = { createReviewsRobot, rewriteLinks, alreadyAsked, reviewLink };
