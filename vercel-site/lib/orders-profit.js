'use strict';

// «Заказы»: расходы заказа, которые надо вычесть из прибыли строки таблицы.
// Доставка, доп. расходы и расходники считаются на заказ и делятся между
// товарами по сумме. Комиссию и налог считает интерфейс по настройкам
// «Динамики продаж» (public/gb-orders-finance.js).

const { explodeLines, normalizeSettings } = require('./analytics/finance');

// Тарифная сетка Kaspi Доставки указана без НДС, списывается с НДС 16%.
const DELIVERY_VAT = 0.16;

function rowCosts({ total, items, delivery, extra = 0, settings, consumables = null, now = Date.now() }) {
  const { lines } = explodeLines([{
    id: 'order',
    kind: 'sale',
    at: now,
    total,
    delivery: delivery.value,
    deliverySource: delivery.source,
    extra,
    items: items.map((item) => ({ sku: item.sku, name: item.name, qty: item.quantity, price: item.totalPrice })),
  }], null, { ...settings, excludeTenTenge: false }, consumables);
  return lines.map((line) => ({
    delivery: line.deliverySource === 'tariff' ? line.delivery * (1 + DELIVERY_VAT) : line.delivery,
    deliverySource: line.deliverySource,
    extra: line.extra,
    consumables: line.consumables,
  }));
}

function publicSettings(input) {
  const { commissionPct, taxPct, taxBase, deliveryFallback, deliveryPct } = normalizeSettings(input);
  return { commissionPct, taxPct, taxBase, deliveryFallback, deliveryPct };
}

module.exports = { DELIVERY_VAT, publicSettings, rowCosts };
