'use strict';

// «Заказы конкурентов» — подраздел «Показателей качества».
// Заказ попадает в список, если:
//   1. имя покупателя («Имя Ф») есть в списке конкурентов, или
//   2. в заказе больше minQty книг (по умолчанию больше 2, т.е. от 3 штук).
// Совпадение имени и инициала — подсказка, а не доказательство: бывают тёзки.
// Чистые функции: ни Kaspi, ни хранилища здесь нет.

const DAY_MS = 86_400_000;

const DEFAULTS = Object.freeze({
  names: [], // вводятся на сайте: репозиторий публичный, имён покупателей здесь быть не должно
  minQty: 2, // «больше 2»
  booksOnly: true,
});

const LETTERS = { ё: 'е', й: 'и', і: 'и', ү: 'у', ұ: 'у', қ: 'к', ғ: 'г', ә: 'а', ө: 'о', ң: 'н', һ: 'х', ь: '', ъ: '' };

// «Айгүл Н.» → «аигул н»: казахские буквы, ё, мягкий знак и точки не мешают.
function nameKey(value) {
  const words = String(value || '').toLowerCase().replace(/[ёйіүұқғәөңһьъ]/g, (c) => LETTERS[c])
    .split(/[^a-zа-я]+/).filter(Boolean);
  return words.length < 2 ? '' : `${words[0]} ${words[1][0]}`;
}

// Из данных покупателя хранится только «Имя Ф» — без полной фамилии и телефона.
function buyerLabel(customer) {
  const c = customer && typeof customer === 'object' ? customer : {};
  const parts = String(c.name || '').trim().split(/\s+/).filter(Boolean);
  const first = String(c.firstName || '').trim() || parts[0] || '';
  const last = String(c.lastName || '').trim() || parts[1] || '';
  return [first.slice(0, 40), last.replace(/[^\p{L}]/gu, '').charAt(0).toUpperCase()].filter(Boolean).join(' ');
}

function normalizeSettings(input) {
  const src = input && typeof input === 'object' ? input : {};
  const seen = new Set();
  const names = (Array.isArray(src.names) ? src.names : DEFAULTS.names)
    .map((x) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 60))
    .filter((x) => { const k = nameKey(x); if (!k || seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, 200);
  const qty = Number(src.minQty);
  return {
    names,
    minQty: src.minQty != null && src.minQty !== '' && Number.isFinite(qty) ? Math.max(1, Math.min(100, Math.round(qty))) : DEFAULTS.minQty,
    booksOnly: src.booksOnly !== false,
  };
}

const BOOK = /книг|кітап|книж|литератур|роман|повест|рассказ|сказк|учебник|энциклопед|комикс|манга|словар|пособи|раскраск/i;
const NOT_BOOK = /ручк|карандаш|фломастер|маркер|ластик|тетрад|блокнот|скотч|пакет|держател|мел(а|ок|ки)?(?![а-яё])|пенал|линейк|кле[йя](?![а-яё])|канц|игрушк|пазл|наклейк|стикер|закладк|обложк[аи] для|подставк/i;

// Товар считается книгой, если это не явная канцелярия или игрушка: в магазине
// в основном книги, и лучше показать лишний заказ, чем пропустить.
function isBook(item) {
  const category = `${item.catTitle || ''}`;
  if (BOOK.test(category)) return true;
  if (NOT_BOOK.test(category)) return false;
  const name = String(item.name || '');
  return BOOK.test(name) || !NOT_BOOK.test(name);
}

function outcome(order) {
  const status = String(order.status || '').toUpperCase();
  if (status === 'CANCELLED' || status === 'CANCELLING') return 'cancelled';
  if (status === 'RETURNED' || status === 'KASPI_DELIVERY_RETURN_REQUESTED') return 'returned';
  if (status === 'COMPLETED') return 'done';
  return 'active';
}

function computeCompetitors({ orders, settings, sellerFaultReasons = [], orderUrlTemplate = '', from, to }) {
  const cfg = normalizeSettings(settings);
  const byKey = new Map(cfg.names.map((n) => [nameKey(n), n]));
  const names = new Map(cfg.names.map((n) => [n, { name: n, orders: 0, active: 0, cancelled: 0, sum: 0 }]));
  const totals = { orders: 0, active: 0, done: 0, cancelled: 0, returned: 0, sellerFault: 0, sum: 0, byName: 0, byQty: 0 };
  const coverage = { orders: 0, withoutBuyer: 0, withoutInitial: 0, withoutItems: 0 };
  const list = [];
  for (const o of orders) {
    if (!(o.createdAt >= from && o.createdAt <= to)) continue;
    coverage.orders += 1;
    const buyer = String(o.buyer || '');
    if (!buyer) coverage.withoutBuyer += 1;
    else if (!nameKey(buyer)) coverage.withoutInitial += 1;
    const items = Array.isArray(o.items) ? o.items : null;
    if (!items) coverage.withoutItems += 1;
    const qty = (items || []).reduce((s, i) => s + (cfg.booksOnly && !isBook(i) ? 0 : Number(i.qty) || 0), 0);
    const competitor = byKey.get(nameKey(buyer)) || '';
    const many = qty > cfg.minQty;
    if (!competitor && !many) continue;
    const result = outcome(o);
    const sellerFault = result === 'cancelled' && sellerFaultReasons.includes(String(o.reason || '').toUpperCase());
    totals.orders += 1;
    totals[result] += 1;
    totals.sum += o.total || 0;
    if (sellerFault) totals.sellerFault += 1;
    if (many) totals.byQty += 1;
    if (competitor) {
      totals.byName += 1;
      const row = names.get(competitor);
      row.orders += 1;
      row.sum += o.total || 0;
      if (result === 'active' || result === 'cancelled') row[result] += 1;
    }
    list.push({
      code: o.code,
      createdAt: o.createdAt,
      buyer,
      competitor,
      many,
      qty,
      total: o.total || 0,
      outcome: result,
      status: o.status,
      reason: o.reason || '',
      sellerFault,
      planTransfer: o.planTransfer || 0,
      itemsLoaded: Boolean(items),
      items: (items || []).map((i) => ({ sku: i.sku, name: i.name, qty: i.qty })),
      url: String(orderUrlTemplate).replace('{code}', encodeURIComponent(o.code)),
    });
  }
  list.sort((a, b) => b.createdAt - a.createdAt);
  return { settings: cfg, totals, names: [...names.values()], coverage, orders: list };
}

// «Передать курьеру»: заказы Kaspi Доставки без даты передачи, у которых план
// уже прошёл или наступает сегодня/завтра. Это будущие задержки и отмены.
function transferRisk(orders, { now, endOfToday, orderUrlTemplate = '', limit = 100 }) {
  const out = { overdue: 0, today: 0, tomorrow: 0, orders: [] };
  for (const o of orders) {
    if (!o.kd || o.transfer || !o.planTransfer || String(o.state).toUpperCase() !== 'KASPI_DELIVERY' || outcome(o) !== 'active') continue;
    if (o.planTransfer > endOfToday + DAY_MS) continue;
    const when = o.planTransfer < now ? 'overdue' : o.planTransfer <= endOfToday ? 'today' : 'tomorrow';
    out[when] += 1;
    out.orders.push({
      code: o.code,
      when,
      planTransfer: o.planTransfer,
      items: (o.items || []).map((i) => ({ sku: i.sku, name: i.name, qty: i.qty })),
      url: String(orderUrlTemplate).replace('{code}', encodeURIComponent(o.code)),
    });
  }
  out.orders = out.orders.sort((a, b) => a.planTransfer - b.planTransfer).slice(0, limit);
  return out;
}

module.exports = { DEFAULTS, buyerLabel, computeCompetitors, isBook, nameKey, normalizeSettings, transferRisk };
