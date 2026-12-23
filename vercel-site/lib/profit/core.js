'use strict';

// Прибыль: ОДНА формула для «Заказов», «Продаж Kaspi», «Динамики продаж» и «Демпинга» (docs/profit.md).
//   прибыль = сумма − опт − комиссия − налог − доставка Kaspi − упаковка − свои расходы − доп. расходы Kaspi
//   упаковка     — «Расходники», если для заказа известны все их цены, иначе «Расходы на упаковку» из прайса.
//                  Никогда не вместе: одна и та же упаковка не вычитается дважды.
//   свои расходы — «Доставка» + «Цена за рекламу» из «Прайс KASPI» (на 1 шт).
//
// Условия товара (terms) на 1 шт: [опт|null, налог, комиссия, свои расходы, упаковка, примерно?1:0].
// Запись заказа в журнале: { cr: создан, at: зафиксирован, i: { АРТИКУЛ: terms }, f: [выдан, доставка, источник, доп.расходы] | null }.

const consumablesCalc = require('../consumables/calc');
const { normalizeSku } = require('../sales-core');

const DEFAULT_TAX_RATE = 0.03;
const DEFAULT_COMMISSION_RATE = 0.125;
const APPROX_AFTER_MS = 24 * 3_600_000; // заказ увидели позже, чем через сутки: опт мог уже измениться

const n0 = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function profitOf({ sales, cogs, commission, tax, delivery, packaging = 0, own = 0, extra = 0 }) {
  if (cogs == null) return null;
  return n0(sales) - n0(cogs) - n0(commission) - n0(tax) - n0(delivery) - n0(packaging) - n0(own) - n0(extra);
}

const codeKey = (code) => String(code == null ? '' : code).trim().replace(/-1$/, '');

// Сегодняшние условия товара из прайса.
function liveTerms(record, { taxRate = DEFAULT_TAX_RATE, commissionRate = DEFAULT_COMMISSION_RATE } = {}) {
  const r = record || {};
  return {
    wholesale: Number.isFinite(r.wholesale) ? r.wholesale : null,
    tax: r.tax == null ? taxRate : r.tax,
    commission: r.commission == null ? commissionRate : r.commission,
    own: n0(r.own),
    pack: n0(r.pack), // упаковка из прайса; «Расходники» подставляются отдельно
    packFixed: false,
    state: 'live',
  };
}

// Условия строки заказа: зафиксированные, а если их нет — сегодняшние.
function resolveTerms(entry, sku, record, defaults) {
  const live = liveTerms(record, defaults);
  const saved = entry && entry.i && entry.i[normalizeSku(sku)];
  if (!saved) return live;
  return {
    wholesale: saved[0] == null ? live.wholesale : saved[0],
    tax: saved[1],
    commission: saved[2],
    own: saved[3],
    pack: saved[4],
    packFixed: true,
    state: saved[0] == null ? 'live' : saved[5] ? 'approx' : 'fixed',
  };
}

// Упаковка на 1 шт для каждой позиции заказа. cost — результат consumablesCalc.orderCost (или null).
function packagingPerUnit(cost, sheetPacks) {
  const full = Boolean(cost && cost.total > 0 && !cost.missing.length);
  return sheetPacks.map((pack, index) => {
    const item = cost && cost.items[index];
    const consumables = item && item.qty > 0 ? item.total / item.qty : 0;
    if (full) return consumables;
    return n0(pack) > 0 ? n0(pack) : consumables;
  });
}

// ctx: { config, index, monthOrders } | null («Расходники» недоступны).
function orderPackaging(ctx, items, dateIso, sheetPacks) {
  const cost = ctx && ctx.config
    ? consumablesCalc.orderCost(ctx.config, ctx.index, items.map((item) => ({ sku: item.sku, qty: item.qty })), dateIso, { monthOrders: ctx.monthOrders })
    : null;
  return packagingPerUnit(cost, sheetPacks);
}

const catalogRecord = (catalog, sku) => (catalog && catalog.bySku instanceof Map ? catalog.bySku.get(normalizeSku(sku)) || null : null);
const round = (value) => Math.round(value * 10_000) / 10_000;

// Дописывает в запись условия позиций, которых там ещё нет. Уже записанные условия не меняются никогда;
// исключение — пустой опт (товара не было в прайсе): он заполняется один раз, с пометкой «примерно».
function freezeItems(entry, items, { catalog, consumables, dateIso, approx }) {
  const list = items.filter((item) => normalizeSku(item.sku) && n0(item.qty) > 0);
  const live = list.map((item) => liveTerms(catalogRecord(catalog, item.sku)));
  const packs = orderPackaging(consumables, list, dateIso, live.map((t) => t.pack));
  let changed = false;
  list.forEach((item, index) => {
    const key = normalizeSku(item.sku);
    const t = live[index];
    const saved = entry.i[key];
    if (!saved) {
      entry.i[key] = [t.wholesale, t.tax, t.commission, t.own, round(packs[index]), approx ? 1 : 0];
      changed = true;
    } else if (saved[0] == null && t.wholesale != null) {
      saved[0] = t.wholesale;
      saved[5] = 1;
      changed = true;
    }
  });
  return changed;
}

// Прогноз прибыли активного заказа: доставка ещё неизвестна, поэтому по тарифу Kaspi от суммы заказа.
// items: [{ sku, qty, sales }] → [{ profit, wholesale, state }]
function estimateOrder({ entry, items, catalog, consumables, dateIso, deliveryTariff }) {
  const total = items.reduce((sum, item) => sum + n0(item.sales), 0);
  const delivery = total > 0 ? deliveryTariff(total) : 0;
  const terms = items.map((item) => resolveTerms(entry, item.sku, catalogRecord(catalog, item.sku)));
  const packs = orderPackaging(consumables, items, dateIso, terms.map((t) => t.pack));
  return items.map((item, index) => {
    const t = terms[index];
    const sales = n0(item.sales);
    const profit = profitOf({
      sales,
      cogs: t.wholesale == null ? null : t.wholesale * item.qty,
      commission: sales * t.commission,
      tax: sales * t.tax,
      delivery: total > 0 ? (delivery * sales) / total : 0,
      packaging: (t.packFixed ? t.pack : packs[index]) * item.qty,
      own: t.own * item.qty,
    });
    return { profit, wholesale: t.wholesale, state: t.state };
  });
}

module.exports = {
  APPROX_AFTER_MS,
  catalogRecord,
  codeKey,
  estimateOrder,
  freezeItems,
  liveTerms,
  orderPackaging,
  packagingPerUnit,
  profitOf,
  resolveTerms,
};
