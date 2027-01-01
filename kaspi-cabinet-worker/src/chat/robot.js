'use strict';

// Робот чатов: раз в KASPI_CHAT_EVERY_MINUTES (2 мин) открывает виджет «Сообщения»
// в кабинете и отвечает во всех чатах, где последнее сообщение от покупателя.
// Черновик пишет Gemini на сайте (op=draft), правила владельца проверяются здесь (rules.js).
// Просьба вернуть деньги или отменить заказ: не отвечаем, пишем владельцу письмо.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const R = require('./rules');
const { kc: defaultKc } = require('./kc');

const sig = (lines) => crypto.createHash('sha256').update((lines || []).join('|')).digest('hex').slice(0, 16);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createChatRobot({ cfg, state, site, notify, log, kc = defaultKc, productInfo, now = () => Date.now() }) {
  let lastProbeAt = 0;
  let pausedUntil = 0; // после сбоя открытия чатов не долбим тот же список каждые 2 минуты
  let status = { lastRunAt: 0, listFound: null, listSelector: '', lastError: '', checked: 0 };

  async function saveProbe(page, why) {
    if (now() - lastProbeAt < 30 * 60_000) return;
    lastProbeAt = now();
    try {
      const probe = await kc(page, 'probe');
      fs.mkdirSync(path.dirname(cfg.probeFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(cfg.probeFile, JSON.stringify({ at: new Date(now()).toISOString(), why, probe }, null, 1), { mode: 0o600 });
    } catch (error) {
      log.warn('probe не сохранён:', error.message);
    }
  }

  function pendingFor(name, product, reason) {
    const fresh = state.addNeedsOwner({ buyer: name || 'покупатель без имени', product, reason });
    return fresh;
  }

  async function holdChat(name, product, reason) {
    const fresh = state.hold(name, { product, reason });
    if (fresh) {
      await notify({
        key: `hold:${R.nameKey(name)}`,
        subject: `Kaspi: ${name || 'покупатель'} просит ${reason}`,
        text: `${name || 'Покупатель'} в чате Kaspi просит ${reason}${product ? ` по товару «${product}»` : ''}.\n\nРобот ничего не отменял и не отвечал этому покупателю. Ответьте сами в кабинете Kaspi или скажите Claude, что делать.`,
        force: true,
      });
    }
  }

  async function productsFor(page, read) {
    const codes = [...new Set(read.productCodes || [])].slice(0, 3);
    const out = [];
    for (const code of codes) {
      try {
        out.push({ code, ...(await productInfo(code)) });
      } catch (error) {
        out.push({ code, name: '', facts: '' });
      }
    }
    return out;
  }

  // Один чат уже открыт. → 'replied' | 'skip' | 'held' | 'owner' | 'error' | 'unknown_side'
  async function handleOpenChat(page, listName) {
    const read = await kc(page, 'readChat');
    if (!read.ok) return { result: 'error', note: read.error };
    const name = R.buyerName(read.header) || listName;
    if (listName && name && R.nameKey(listName) !== R.nameKey(name)
      && !R.nameKey(name).includes(R.nameKey(listName)) && !R.nameKey(listName).includes(R.nameKey(name))) {
      return { result: 'error', note: 'открылся не тот чат' };
    }
    const messages = read.messages.filter((m) => m.text || m.media);
    const last = R.lastSide(messages);
    if (last === 'none' || last === 'shop') return { result: 'skip', name };
    if (last === 'unknown') {
      await saveProbe(page, 'не удалось понять, чьё последнее сообщение');
      return { result: 'unknown_side', name };
    }
    if (R.inList(name, cfg.skipNames)) return { result: 'skip', name };
    if (R.inList(name, cfg.holdNames) || state.isHeld(name)) return { result: 'held', name };

    const turn = R.lastBuyerTurn(messages);
    const buyerText = turn.map((m) => m.text).join('\n');
    const products = await productsFor(page, read);
    const productName = (products[0] && products[0].name) || '';
    if (R.isRefundRequest(buyerText)) {
      await holdChat(name, productName, 'вернуть деньги или отменить заказ');
      return { result: 'held', name };
    }

    const facts = R.chatFacts(messages);
    const previousTexts = facts.shopTexts.slice(-20);
    let attempt = 0;
    let texts = null;
    let problem = '';
    while (attempt < 2) {
      attempt += 1;
      const draft = await site.draft({
        buyerName: name,
        transcript: messages.slice(-40).map((m) => ({ from: m.from === 'shop' ? 'shop' : 'buyer', text: m.text, media: m.media })),
        products: products.map((p) => ({ code: p.code, name: p.name, facts: p.facts })),
        previousTexts: attempt > 1 ? [...previousTexts, `(не подошло: ${problem})`] : previousTexts,
        greeted: facts.greeted,
      });
      if (draft.action === 'refund_or_cancel') {
        await holdChat(name, productName, 'вернуть деньги или отменить заказ');
        return { result: 'held', name };
      }
      if (draft.action !== 'reply') {
        pendingFor(name, productName, draft.reason || 'нужен ваш ответ');
        return { result: 'owner', name };
      }
      const candidate = R.compose({ kz: draft.kz, ru: draft.ru, name, greeted: facts.greeted, introduced: facts.introduced });
      problem = R.checkTexts(candidate, previousTexts) || (candidate.some((t) => state.wasSent(name, t)) ? 'такой текст уже отправляли' : '');
      if (!problem) { texts = candidate; break; }
    }
    if (!texts) {
      pendingFor(name, productName, `ответ не прошёл проверку: ${problem}`);
      return { result: 'owner', name };
    }
    if (cfg.dryRun) {
      state.note(`Пробный режим: ответ для ${name || 'покупателя'} не отправлен`);
      return { result: 'skip', name, dry: true };
    }

    // Перед отправкой ещё раз: тот же чат и последнее всё ещё от покупателя.
    const again = await kc(page, 'readChat');
    const againName = R.buyerName(again.header) || listName;
    if (!again.ok || R.nameKey(againName) !== R.nameKey(name) || R.lastSide(again.messages.filter((m) => m.text || m.media)) !== 'buyer') {
      return { result: 'error', name, note: 'чат изменился перед отправкой' };
    }

    for (const [i, text] of texts.entries()) {
      const needle = text.split('\n').map((l) => l.trim()).filter(Boolean).sort((a, b) => b.length - a.length)[0].slice(0, 30);
      const sent = await kc(page, 'sendText', { text, needle });
      if (!sent.ok) {
        if (sent.clicked) {
          state.markSent(name, text);
          pendingFor(name, productName, 'отправка ответа не подтвердилась, проверьте чат');
          return { result: 'owner', name };
        }
        return { result: 'error', name, note: sent.error };
      }
      state.markSent(name, text);
      if (i === 0) await sleep(1500);
    }
    return { result: 'replied', name };
  }

  async function run(page) {
    const day = state.day();
    status = { ...status, lastRunAt: now(), lastError: '' };
    const clock = R.almatyNow(now());
    if (!R.inWindow(clock.minutes, cfg.workFrom, cfg.workUntil)) return { skipped: 'вне часов работы' };
    if (now() < pausedUntil) return { skipped: 'пауза после сбоя открытия чатов' };

    const opened = await kc(page, 'openList');
    status.listFound = Boolean(opened.ok);
    status.listSelector = opened.selector || '';
    if (!opened.ok) {
      status.lastError = `Список чатов не найден (${opened.step || '?'})`;
      await saveProbe(page, status.lastError);
      return { error: status.lastError };
    }

    const done = new Set();
    let checked = 0;
    let failedOpens = 0;
    for (let round = 0; round < cfg.chatsPerRun; round += 1) {
      const list = await kc(page, 'listChats');
      if (!list.ok) break;
      const chats = list.chats.filter((c) => !R.isCabinetTab(c.lines));
      if (round === 0 && list.chats.length && !chats.length) {
        status.listFound = false;
        status.lastError = 'Вместо списка чатов найдены вкладки кабинета';
        await saveProbe(page, status.lastError);
        return { error: status.lastError };
      }
      const next = chats.find((c) => {
        const s = sig(c.lines);
        if (done.has(s)) return false;
        const name = R.buyerName(c.lines);
        const known = state.chat(name || s);
        return c.unread || known.sig !== s;
      });
      if (!next) break;
      const s = sig(next.lines);
      done.add(s);
      const listName = R.buyerName(next.lines);
      checked += 1;
      let outcome;
      let openFailed = false;
      try {
        const open = await kc(page, 'openChatAt', { index: next.index });
        openFailed = !open.ok;
        outcome = open.ok ? await handleOpenChat(page, listName) : { result: 'error', note: open.error };
      } catch (error) {
        openFailed = /Execution context was destroyed|navigation|Target (page|closed)/i.test(error.message);
        outcome = { result: 'error', note: error.message };
      }
      if (openFailed) {
        // Клик не открыл чат (или увёл страницу): список, скорее всего, не тот.
        // Одна запись об ошибке, снимок разметки и пауза, а не ошибка на каждый пункт каждые 2 минуты.
        failedOpens += 1;
        const navigated = /Execution context was destroyed|navigation/i.test(outcome.note || '');
        if (navigated || failedOpens >= 2) {
          day.errors += 1;
          status.lastError = `Чаты не открываются (${outcome.note || 'ошибка'}), пауза ${cfg.pauseAfterOpenFailMinutes || 30} мин`;
          state.note(status.lastError);
          pausedUntil = now() + (cfg.pauseAfterOpenFailMinutes || 30) * 60_000;
          await saveProbe(page, status.lastError);
          state.save();
          await kc(page, 'back').catch(() => false);
          status.checked = checked;
          return { checked, error: status.lastError };
        }
      }
      const name = outcome.name || listName;
      const memo = state.chat(listName || name || s);
      if (outcome.result === 'replied') day.replies += 1;
      if (outcome.result === 'error') {
        day.errors += 1;
        memo.errors = (memo.errors || 0) + 1;
        state.note(`Чат ${name || '?'}: ${outcome.note || 'ошибка'}`);
        if (memo.errors >= 3) { memo.sig = s; memo.errors = 0; pendingFor(name, '', `не удалось ответить: ${outcome.note || 'ошибка'}`); }
      } else if (outcome.result !== 'unknown_side') {
        memo.sig = s; // этот вид чата в списке уже разобран
        memo.errors = 0;
      }
      state.save();
      await kc(page, 'back').catch(() => false);
      await sleep(800);
    }
    status.checked = checked;
    return { checked };
  }

  return { run, status: () => ({ ...status }) };
}

module.exports = { createChatRobot, sig };
