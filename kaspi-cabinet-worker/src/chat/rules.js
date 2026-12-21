'use strict';

// Правила владельца для ответов покупателям — чистые функции, без браузера и сети.
//  • два сообщения: сначала казахский, потом русский;
//  • приветствие с именем и подпись «Инабат жазып тұр» / «На связи Инабат» — только если в этом
//    чате ещё не здоровались и не представлялись;
//  • не предлагать отмену, «передумать», аналог; не писать про технические ошибки;
//  • один и тот же текст одному покупателю дважды не отправлять;
//  • просьба вернуть деньги или отменить заказ — не отвечать, сообщить владельцу.

const TZ = 'Asia/Almaty';

const L = '[\\p{L}]*';
const REFUND = [
  `верн${L}\\s+(мне\\s+)?(деньг|средств|оплат|сумм)`,
  `возврат${L}\\s+(денег|средств|оплаты|суммы)`,
  `(оформ|сдела)${L}\\s+возврат`,
  'хочу\\s+(сделать\\s+)?возврат',
  'отмен(ите|ить|яю|у)?.{0,20}(заказ|покупк)',
  `(заказ|покупк)${L}.{0,20}отмен`,
  `отказ${L}\\s+от\\s+(заказа|покупки|товара)`,
  'отменит[ье]',
  'ақша(ны|мды|сын)?\\s+қайтар',
  'қайтарып\\s+бер',
  `тапсырыс${L}\\s+(жою|болдырма|тоқтат|бас\\s+тарт)`,
  'бас\\s+тарт',
].map((s) => new RegExp(s, 'iu'));

const FORBIDDEN = [
  /отмен/i, /аналог/i, /передума/i, /техническ/i, /сбо[йея]/i, /ошибк/i, /неполадк/i,
  /возврат/i, /вернуть\s+товар/i, /другой\s+товар/i, /заменить\s+на/i,
  /бас\s+тарт/i, /техникалық/i, /ақаулық/i, /қате/i, /басқа\s+тауар/i, /ұқсас\s+тауар/i, /болдырма/i,
];

const GREETING = /сәлеметсіз|здравствуйте|добрый\s+(день|вечер)|доброе\s+утро|қайырлы/i;
const SIGNATURE = /инабат/i;

function isRefundRequest(text) {
  const t = String(text || '');
  return REFUND.some((re) => re.test(t));
}

function forbiddenHit(text) {
  const t = String(text || '');
  const hit = FORBIDDEN.find((re) => re.test(t));
  return hit ? hit.source : '';
}

const normText = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Последние сообщения покупателя после последнего ответа магазина.
function lastBuyerTurn(messages) {
  const out = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].from === 'shop') break;
    out.unshift(messages[i]);
  }
  return out;
}

// Последнее сообщение с известной стороной.
function lastSide(messages) {
  const list = Array.isArray(messages) ? messages : [];
  return list.length ? list[list.length - 1].from : 'none';
}

function chatFacts(messages) {
  const shop = messages.filter((m) => m.from === 'shop').map((m) => `${m.text} ${m.raw || ''}`);
  return {
    greeted: shop.some((t) => GREETING.test(t)),
    introduced: shop.some((t) => SIGNATURE.test(t)),
    shopTexts: messages.filter((m) => m.from === 'shop').map((m) => m.text).filter(Boolean),
  };
}

// «Жазира К.» из шапки чата или строки списка; если не похоже на имя — пусто (тогда без имени).
const NAME_WITH_INITIAL = /^[\p{Lu}][\p{Ll}'’-]{1,30}(\s[\p{Lu}][\p{Ll}'’-]{1,30})?\s[\p{Lu}]\.?$/u;
const NAME_PLAIN = /^[\p{Lu}][\p{Ll}'’-]{1,30}(\s[\p{Lu}][\p{Ll}'’-]{1,30})?$/u;
const NOT_NAMES = /^(покупатель|сообщения|заказ|чат|здравствуйте|спасибо|рахмет|сәлеметсіз|сәлем|привет|добрый|хорошо|да|нет|жақсы|иә|жоқ|фото|видео|голосовое|сегодня|вчера|бүгін|кеше)$/i;

function buyerName(lines) {
  const list = (Array.isArray(lines) ? lines : []).map((l) => String(l || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const withInitial = list.find((s) => NAME_WITH_INITIAL.test(s));
  if (withInitial) return withInitial;
  const first = list[0] || '';
  return NAME_PLAIN.test(first) && !NOT_NAMES.test(first.split(' ')[0]) ? first : '';
}

// Тексты для отправки: [казахский, русский] с приветствием и подписью, если их ещё не было.
function compose({ kz, ru, name, greeted, introduced }) {
  const n = String(name || '').trim();
  const kzParts = [];
  const ruParts = [];
  if (!greeted) {
    kzParts.push(n ? `Сәлеметсіз бе, ${n}!` : 'Сәлеметсіз бе!');
    ruParts.push(n ? `Здравствуйте, ${n}!` : 'Здравствуйте!');
  }
  kzParts.push(String(kz || '').trim());
  ruParts.push(String(ru || '').trim());
  if (!introduced) {
    kzParts.push('Инабат жазып тұр');
    ruParts.push('На связи Инабат');
  }
  return [kzParts.join('\n'), ruParts.join('\n')];
}

// Проверка готовых текстов перед отправкой. → '' или причина, почему нельзя.
function checkTexts(texts, previousTexts) {
  const prev = new Set((previousTexts || []).map(normText).filter(Boolean));
  for (const t of texts) {
    if (!String(t || '').trim()) return 'пустой текст';
    const hit = forbiddenHit(t);
    if (hit) return `запрещённая тема (${hit})`;
    if (prev.has(normText(t))) return 'такой текст уже отправляли';
  }
  if (normText(texts[0]) === normText(texts[1])) return 'казахский и русский тексты совпадают';
  return '';
}

function nameKey(name) {
  return normText(name).replace(/\s+/g, ' ');
}

function inList(name, list) {
  const key = nameKey(name);
  return Boolean(key) && (list || []).some((n) => nameKey(n) === key);
}

// Время в Алматы: { date: 'YYYY-MM-DD', minutes: минуты от полуночи }.
function almatyNow(ms = Date.now()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

function parseHm(value) {
  const m = String(value || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// Окно работы из KASPI_WORK_FROM / KASPI_WORK_UNTIL. Пусто — круглосуточно.
function inWindow(minutes, from, until) {
  const a = parseHm(from);
  const b = parseHm(until);
  if (a == null && b == null) return true;
  if (a != null && minutes < a) return false;
  if (b != null && minutes >= b) return false;
  return true;
}

// Вкладки и разделы самого кабинета (статусы заказов, меню). Это не чаты покупателей:
// 14 декабря робот принял их за список чатов, кликал и уводил страницу со страницы.
// Тот же шаблон стоит в page-script.js (CABINET_TAB), тест следит, чтобы они совпадали.
const CABINET_TAB = /^(kaspi\s*доставка|предзаказ|упаковка|передача|возвраты?|новые|архив|выданные|отмен[её]нные|на доставке|в пути|заказы|товары|склад|настройки|аналитика|финансы|отзывы|продажи|главная)(\s*\(?\d+\)?)?$/i;

function isCabinetTab(lines) {
  const first = String((lines || []).find((l) => String(l || '').trim()) || '').replace(/\s+/g, ' ').trim();
  return Boolean(first) && CABINET_TAB.test(first);
}

module.exports = {
  CABINET_TAB, isCabinetTab, REFUND, FORBIDDEN, isRefundRequest, forbiddenHit, lastBuyerTurn, lastSide, chatFacts, buyerName,
  compose, checkTexts, normText, nameKey, inList, almatyNow, parseHm, inWindow,
};
