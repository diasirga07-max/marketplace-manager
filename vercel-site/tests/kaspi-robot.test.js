'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const robot = require('../lib/kaspi-robot/handler');

test('шаблоны: берём активные строки, «технические» пропускаем', () => {
  const rows = [
    ['ШАБЛОН'], [], ['№', 'Категория', 'Ситуация', 'kz', 'ru', 'Готовый', 'Когда', 'Активен'],
    ['1', 'Доставка', 'Техническая задержка отправки', 'Техникалық себептер', 'По техническим причинам', '', 'Когда задерживается', 'Да'],
    ['2', 'Доставка', 'Заказ уже в пути', 'Тапсырысыңыз жолда.', 'Ваш заказ уже в пути.', '', 'Статус', 'Да'],
    [3, 'Доставка', 'Срок в карточке', 'Мерзім', 'Срок', '', '', 'Нет'],
    ['6'],
  ];
  const list = robot.parseTemplates(rows);
  assert.equal(list.length, 1);
  assert.equal(list[0].topic, 'Заказ уже в пути');
});

test('черновик: неизвестное действие → needs_owner, при возврате тексты пустые', () => {
  assert.equal(robot.normalizeDraft({ action: 'oops', kz: 'a', ru: 'b' }).action, 'needs_owner');
  const refund = robot.normalizeDraft({ action: 'refund_or_cancel', kz: 'x', ru: 'y' });
  assert.deepEqual([refund.kz, refund.ru], ['', '']);
});

test('черновик через AI: переписка и карточка уходят в запрос, ответ разбирается', async () => {
  let prompt = '';
  const result = await robot.draft({
    buyerName: 'Жазира К.',
    transcript: [{ from: 'buyer', text: 'Какой переплёт?' }, { from: 'buyer', text: '', media: 'фото' }],
    products: [{ code: '123', name: 'Книга', facts: 'Переплёт: твёрдый' }],
  }, {
    loadTemplates: async () => ({ templates: [] }),
    chat: async (req, system, user) => { prompt = user; return '{"action":"reply","kz":"Мұқабасы қатты.","ru":"Переплёт твёрдый."}'; },
  });
  assert.equal(result.action, 'reply');
  assert.match(prompt, /Переплёт: твёрдый/);
  assert.match(prompt, /\[фото\]/);
});

test('черновик без одного из языков не отправляется', async () => {
  const result = await robot.draft({ transcript: [] }, {
    loadTemplates: async () => ({ templates: [] }),
    chat: async () => '{"action":"reply","kz":"","ru":"Да"}',
  });
  assert.equal(result.action, 'needs_owner');
});

test('строка итога дня', () => {
  const row = robot.reportRow({ date: '2026-12-12', replies: 4, reviewRequests: 2, pending: [{ buyer: 'Татьяна В.', product: 'Книга', reason: 'возврат денег' }] }, new Date('2026-12-12T12:00:00Z'));
  assert.deepEqual(row.slice(0, 4), ['2026-12-12', 4, 2, 'Татьяна В. (Книга): возврат денег']);
});

test('без кода доступа закрыто всё, кроме health', () => {
  assert.equal(robot.isPublic({ query: { op: 'health' } }), true);
  assert.equal(robot.isPublic({ query: { op: 'draft' } }), false);
  assert.equal(robot.isPublic({ query: { op: 'summary' } }), false);
});
