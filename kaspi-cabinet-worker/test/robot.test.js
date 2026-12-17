'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../src/chat/rules');
const { createRobotState } = require('../src/robot-state');
const { createChatRobot } = require('../src/chat/robot');
const { createReviewsRobot, rewriteLinks, alreadyAsked } = require('../src/reviews-robot');
const { summaryText } = require('../src/summary');

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kr-')), 'state.json');
const quietLog = { info() {}, warn() {}, error() {} };

// ---------- правила ----------
test('просьба вернуть деньги или отменить заказ распознаётся', () => {
  for (const t of ['Верните деньги пожалуйста', 'хочу оформить возврат', 'Отмените заказ', 'Ақшамды қайтарыңыз', 'тапсырыстан бас тартамын', 'как отменить?']) {
    assert.ok(R.isRefundRequest(t), t);
  }
  for (const t of ['Когда доставка?', 'Какой переплёт?', 'Рахмет!']) assert.ok(!R.isRefundRequest(t), t);
});

test('приветствие с именем и подпись — только если их ещё не было', () => {
  const first = R.compose({ kz: 'Тапсырысыңыз жолда.', ru: 'Ваш заказ в пути.', name: 'Жазира К.', greeted: false, introduced: false });
  assert.equal(first[0], 'Сәлеметсіз бе, Жазира К.!\nТапсырысыңыз жолда.\nИнабат жазып тұр');
  assert.equal(first[1], 'Здравствуйте, Жазира К.!\nВаш заказ в пути.\nНа связи Инабат');
  const later = R.compose({ kz: 'Иә.', ru: 'Да.', name: 'Жазира К.', greeted: true, introduced: true });
  assert.deepEqual(later, ['Иә.', 'Да.']);
});

test('запрещённые темы и повторы не проходят проверку', () => {
  assert.match(R.checkTexts(['Можно отменить заказ', 'Можно отменить заказ.'], []), /запрещ/);
  assert.match(R.checkTexts(['Техникалық ақаулық', 'Сбой'], []), /запрещ/);
  assert.match(R.checkTexts(['Иә, жолда.', 'Да, в пути.'], ['Да, в пути.']), /уже отправляли/);
  assert.equal(R.checkTexts(['Жеткізу мерзімін Kaspi белгілейді.', 'Сроки доставки устанавливает Kaspi.'], []), '');
});

test('имя покупателя и окно работы', () => {
  assert.equal(R.buyerName(['Жазира К.', 'Заказ 123']), 'Жазира К.');
  assert.equal(R.buyerName(['Здравствуйте']), '');
  assert.equal(R.inWindow(20 * 60, '', ''), true); // по умолчанию — в любое время
  assert.equal(R.inWindow(17 * 60 + 5, '', '17:00'), false);
  assert.equal(R.almatyNow(Date.UTC(2026, 11, 12, 19, 30)).date, '2026-12-13'); // 00:30 по Алматы
});

// ---------- робот чатов на поддельном кабинете ----------
function fakeCabinet(chats) {
  const sent = [];
  let open = -1;
  const kc = async (page, name, args = {}) => {
    switch (name) {
      case 'openList': return { ok: true, selector: 'fake' };
      case 'listChats': return { ok: true, chats: chats.map((c, index) => ({ index, lines: [c.name, (c.messages.at(-1) || {}).text || ''], unread: false })) };
      case 'openChatAt': open = args.index; return { ok: true };
      case 'readChat': {
        const c = chats[open];
        return { ok: true, header: [c.name], messages: c.messages, productCodes: c.codes || [] };
      }
      case 'sendText': {
        sent.push({ chat: chats[open].name, text: args.text });
        chats[open].messages.push({ from: 'shop', text: args.text, raw: args.text });
        return { ok: true, clicked: true, verified: true };
      }
      case 'back': open = -1; return true;
      case 'probe': return { fake: true };
      default: return {};
    }
  };
  return { kc, sent };
}

function robotSetup(chats, { draft, cfg: extra = {}, wrap, now } = {}) {
  const file = tmp();
  const state = createRobotState(file);
  const notes = [];
  const drafts = [];
  const site = {
    configured: true,
    draft: async (payload) => { drafts.push(payload); return draft ? draft(payload) : { action: 'reply', kz: 'Жеткізу мерзімін Kaspi белгілейді.', ru: 'Сроки доставки устанавливает сам Kaspi.' }; },
  };
  const fake = fakeCabinet(chats);
  const { sent } = fake;
  const kc = wrap ? wrap(fake.kc) : fake.kc;
  const cfg = { chatsPerRun: 10, workFrom: '', workUntil: '', holdNames: [], skipNames: [], dryRun: false, probeFile: path.join(path.dirname(file), 'probe.json'), ...extra };
  const robot = createChatRobot({ cfg, state, site, log: quietLog, kc, notify: async (m) => { notes.push(m); return { sent: true }; }, productInfo: async () => ({ name: 'Книга', facts: 'Переплёт: твёрдый' }), ...(now ? { now } : {}) });
  return { robot, state, sent, notes, drafts };
}

test('отвечает, где последнее от покупателя: казахский, потом русский, с приветствием', async () => {
  const chats = [
    { name: 'Жазира К.', messages: [{ from: 'buyer', text: 'Когда привезут?' }], codes: ['111111'] },
    { name: 'Али Б.', messages: [{ from: 'buyer', text: 'Где заказ?' }, { from: 'shop', text: 'Здравствуйте! В пути. На связи Инабат' }] },
  ];
  const t = robotSetup(chats);
  await t.robot.run({});
  assert.equal(t.sent.length, 2);
  assert.equal(t.sent[0].chat, 'Жазира К.');
  assert.match(t.sent[0].text, /^Сәлеметсіз бе, Жазира К\.!/);
  assert.match(t.sent[1].text, /^Здравствуйте, Жазира К\.!/);
  assert.match(t.sent[1].text, /На связи Инабат$/);
  assert.equal(t.state.day().replies, 1);
  assert.match(t.drafts[0].products[0].facts, /Переплёт/);
  // повторный проход: последнее уже от магазина — ничего не отправляется
  await t.robot.run({});
  assert.equal(t.sent.length, 2);
});

test('в чате уже здоровались и представлялись — без повторного приветствия и подписи', async () => {
  const chats = [{ name: 'Айгерим С.', messages: [
    { from: 'buyer', text: 'Сәлем' },
    { from: 'shop', text: 'Сәлеметсіз бе, Айгерим С.! ... Инабат жазып тұр' },
    { from: 'buyer', text: 'А какой язык?' },
  ] }];
  const t = robotSetup(chats, { draft: () => ({ action: 'reply', kz: 'Кітап орыс тілінде.', ru: 'Книга на русском языке.' }) });
  await t.robot.run({});
  assert.deepEqual(t.sent.map((s) => s.text), ['Кітап орыс тілінде.', 'Книга на русском языке.']);
});

test('возврат денег: не отвечаем, пишем владельцу, чат на паузе', async () => {
  const chats = [{ name: 'Светлана Ч.', messages: [{ from: 'buyer', text: 'Верните деньги за заказ' }], codes: ['222222'] }];
  const t = robotSetup(chats);
  await t.robot.run({});
  assert.equal(t.sent.length, 0);
  assert.equal(t.drafts.length, 0);
  assert.equal(t.notes.length, 1);
  assert.match(t.notes[0].text, /Светлана Ч\./);
  assert.ok(t.state.isHeld('Светлана Ч.'));
  chats[0].messages.push({ from: 'buyer', text: 'Ау?' });
  await t.robot.run({});
  assert.equal(t.sent.length, 0);
});

test('покупатель из KASPI_CHAT_HOLD_NAMES не получает ответ и есть в итоге', async () => {
  const chats = [{ name: 'Татьяна В.', messages: [{ from: 'buyer', text: 'Здравствуйте, когда ответите?' }] }];
  const t = robotSetup(chats, { cfg: { holdNames: ['Татьяна В.'] } });
  await t.robot.run({});
  assert.equal(t.sent.length, 0);
  const s = t.state.summary(['Татьяна В.']);
  assert.equal(s.pending[0].buyer, 'Татьяна В.');
});

test('AI предложил запрещённое дважды — не отправляем, ждёт решения', async () => {
  const chats = [{ name: 'Максут И.', messages: [{ from: 'buyer', text: 'Нет в наличии?' }] }];
  const t = robotSetup(chats, { draft: () => ({ action: 'reply', kz: 'Басқа тауар алыңыз.', ru: 'Возьмите аналог.' }) });
  await t.robot.run({});
  assert.equal(t.sent.length, 0);
  assert.equal(t.drafts.length, 2);
  assert.match(t.state.summary().pending[0].reason, /запрещ/);
});

test('нет факта в карточке — needs_owner, без ответа', async () => {
  const chats = [{ name: 'Дана М.', messages: [{ from: 'buyer', text: 'Сколько страниц?' }] }];
  const t = robotSetup(chats, { draft: () => ({ action: 'needs_owner', reason: 'в карточке нет числа страниц' }) });
  await t.robot.run({});
  assert.equal(t.sent.length, 0);
  assert.equal(t.state.summary().pending[0].reason, 'в карточке нет числа страниц');
});

test('непонятно, чьё последнее сообщение — не отвечаем', async () => {
  const chats = [{ name: 'Ерлан Т.', messages: [{ from: 'unknown', text: '?' }] }];
  const t = robotSetup(chats);
  await t.robot.run({});
  assert.equal(t.sent.length, 0);
});

// ---------- список чатов: вкладки кабинета и сбои открытия (14 декабря) ----------
test('вкладки статусов заказов не считаются чатами', () => {
  for (const t of ['Kaspi Доставка', 'Предзаказ', 'Упаковка 3', 'Передача (2)', 'Возвраты', 'Новые', 'Архив', 'Выданные']) {
    assert.ok(R.isCabinetTab([t]), t);
  }
  for (const t of ['Жазира К.', 'Kaspi Доставка Алматы ответила', 'Передача книги в подарок?']) assert.ok(!R.isCabinetTab([t]), t);
});

test('шаблон вкладок в page-script.js совпадает с rules.js', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'chat', 'page-script.js'), 'utf8');
  assert.ok(src.includes(`const CABINET_TAB = ${R.CABINET_TAB.toString()};`));
});

test('список из одних вкладок кабинета — ничего не открываем, ошибка одна', async () => {
  const chats = ['Kaspi Доставка', 'Предзаказ', 'Упаковка', 'Передача', 'Возвраты'].map((name) => ({ name, messages: [{ from: 'buyer', text: '5' }] }));
  const opened = [];
  const t = robotSetup(chats, { wrap: (kc) => async (page, name, args) => { if (name === 'openChatAt') opened.push(args.index); return kc(page, name, args); } });
  const r = await t.robot.run({});
  assert.match(r.error, /вкладки кабинета/);
  assert.equal(opened.length, 0);
  assert.equal(t.state.summary().pending.length, 0);
});

test('вкладки среди чатов пропускаются, покупателю отвечаем', async () => {
  const chats = [
    { name: 'Kaspi Доставка', messages: [{ from: 'buyer', text: '12' }] },
    { name: 'Жазира К.', messages: [{ from: 'buyer', text: 'Когда привезут?' }] },
  ];
  const t = robotSetup(chats);
  await t.robot.run({});
  assert.deepEqual([...new Set(t.sent.map((x) => x.chat))], ['Жазира К.']);
});

test('клик увёл страницу — одна ошибка, пауза 30 минут вместо ошибки на каждый пункт', async () => {
  const chats = ['Жазира К.', 'Али Б.', 'Дана М.'].map((name) => ({ name, messages: [{ from: 'buyer', text: 'Где заказ?' }] }));
  let clock = Date.UTC(2026, 11, 17, 6, 0);
  let opens = 0;
  const t = robotSetup(chats, {
    now: () => clock,
    wrap: (kc) => async (page, name, args) => {
      if (name === 'openChatAt') { opens += 1; throw new Error('page.evaluate: Execution context was destroyed, most likely because of a navigation.'); }
      return kc(page, name, args);
    },
  });
  const r = await t.robot.run({});
  assert.match(r.error, /не открываются/);
  assert.equal(opens, 1);
  assert.equal(t.state.day().errors, 1);
  assert.equal(t.state.summary().pending.length, 0);
  clock += 10 * 60_000;
  assert.match((await t.robot.run({})).skipped, /пауза/);
  assert.equal(opens, 1);
  clock += 25 * 60_000;
  await t.robot.run({});
  assert.equal(opens, 2);
});

test('два чата подряд без поля ввода — проход останавливается', async () => {
  const chats = ['Жазира К.', 'Али Б.', 'Дана М.', 'Ерлан Т.'].map((name) => ({ name, messages: [{ from: 'buyer', text: 'Где заказ?' }] }));
  let opens = 0;
  const t = robotSetup(chats, { wrap: (kc) => async (page, name, args) => {
    if (name === 'openChatAt') { opens += 1; return { ok: false, error: 'Чат не открылся: нет поля ввода' }; }
    return kc(page, name, args);
  } });
  const r = await t.robot.run({});
  assert.equal(opens, 2);
  assert.match(r.error, /нет поля ввода/);
  assert.equal(t.sent.length, 0);
});

// ---------- отзывы ----------
test('ссылки на отзыв переписываются в формат /shop/p/-код/?tab=reviews', () => {
  const url = 'https://kaspi.kz/shop/review/productreview?orderCode=1&productCode=0&rating=5';
  const r = rewriteLinks(`Оставьте отзыв: ${url}`, [{ name: 'Книга', productCode: '0', url }], [{ code: '123456', name: 'Книга' }]);
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Оставьте отзыв: https://kaspi.kz/shop/p/-123456/?tab=reviews');
  assert.equal(rewriteLinks(`x ${url}`, [{ name: 'A', productCode: '0', url }], [{ code: '1', name: 'B' }, { code: '2', name: 'C' }]).ok, false);
});

test('просьба об отзыве уже есть в чате (в том числе отправленная 12 декабря)', () => {
  assert.ok(alreadyAsked([{ from: 'shop', text: 'Оставьте отзыв', raw: 'https://kaspi.kz/shop/p/-1/?tab=reviews' }]));
  assert.ok(alreadyAsked([{ from: 'shop', text: '', raw: 'productreview?orderCode=1' }]));
  assert.ok(!alreadyAsked([{ from: 'buyer', text: 'оставлю отзыв', raw: '' }]));
});

test('отзывы: раз в день, пропуск, если уже просили, и отправка остальным', async () => {
  const file = tmp();
  const state = createRobotState(file);
  const reports = [];
  const url = (c) => `https://kaspi.kz/shop/review/productreview?orderCode=${c}&productCode=0&rating=5`;
  let queueCalls = 0;
  const items = [
    { code: '1001', firstName: 'Али', message: `Спасибо! ${url(1001)}`, links: [{ name: 'Книга', productCode: '0', url: url(1001) }] },
    { code: '1002', firstName: 'Айгерим', message: `Спасибо! ${url(1002)}`, links: [{ name: 'Книга', productCode: '0', url: url(1002) }] },
  ];
  const site = {
    reviewsQueue: async () => { queueCalls += 1; return { autoSend: true, items: queueCalls === 1 ? items : [] }; },
    reviewsClaim: async () => ({ ok: true }),
    reviewsReport: async (b) => { reports.push(b); return { ok: true }; },
    reviewsSettings: async () => ({ ok: true }),
  };
  let current = '';
  const sent = [];
  const kc = async (page, name, args) => {
    if (name === 'openOrderChat') { current = args.code; return { ok: true, products: [{ code: '555555', name: 'Книга' }] }; }
    if (name === 'readChat') return { ok: true, messages: current === '1001' ? [{ from: 'shop', text: 'отзыв', raw: 'https://kaspi.kz/shop/p/-555555/?tab=reviews' }] : [] };
    if (name === 'sendText') { sent.push(args.text); return { ok: true, clicked: true, verified: true }; }
    return { ok: true };
  };
  const page = { goto: async () => {} };
  const cfg = { cabinetBase: 'https://kaspi.kz/mc/', cabinetUrl: 'https://kaspi.kz/mc/', reviewsFrom: '', reviewsUntil: '', reviewsPerRun: 5, reviewsPauseMs: () => 0, skipNames: [], dryRun: false };
  const robot = createReviewsRobot({ cfg, state, site, log: quietLog, kc, pause: async () => {} });
  await robot.run(page);
  assert.deepEqual(reports.map((r) => [r.code, r.status]), [['1001', 'skipped'], ['1002', 'sent']]);
  assert.deepEqual(sent, ['Спасибо! https://kaspi.kz/shop/p/-555555/?tab=reviews']);
  await robot.run(page); // очередь пуста → день закрыт
  assert.equal(state.raw.reviews.done, true);
  await robot.run(page);
  assert.equal(queueCalls, 2); // в этот день больше не спрашиваем
  assert.equal(state.day().reviewRequests, 1);
});

test('итог дня: счётчики и что ждёт решения', () => {
  const text = summaryText({ date: '2026-12-12', replies: 3, reviewRequests: 2, reviewsSkipped: 1, errors: 0, pending: [{ buyer: 'Татьяна В.', product: '', reason: 'возврат денег' }], login: 'ok' });
  assert.match(text, /Ответов покупателям: 3/);
  assert.match(text, /Просьб об отзыве: 2/);
  assert.match(text, /Татьяна В\.: возврат денег/);
});

test('файл состояния робота: права 600 и новый день по Алматы', () => {
  const file = tmp();
  let now = Date.UTC(2026, 11, 12, 10, 0);
  const state = createRobotState(file, { now: () => now });
  state.day().replies = 5;
  state.save();
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  now = Date.UTC(2026, 11, 12, 20, 0); // 01:00 13 декабря в Алматы
  assert.equal(state.day().date, '2026-12-13');
  assert.equal(state.day().replies, 0);
  assert.equal(state.raw.history[0].replies, 5);
});
