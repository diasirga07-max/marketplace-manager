'use strict';

// «Демпинг»: прибыль товара при цене P по формуле листа «Прайс KASPI».
//   прибыль(P) = P×(1 − налог − комиссия) − (опт + упаковка + доставка + реклама + доставкаKaspi(P))
//   доставкаKaspi(P): ≤1000 → 49; ≤3000 → 149; ≤5000 → 199; ≤10000 → 799; >10000 → 1299.
// Рекомендуемая мин. цена — наименьшая P, кратная 10, при которой прибыль ≥ «мин. прибыль».

const KASPI_DELIVERY_BANDS = Object.freeze([
  { upTo: 1000, fee: 49 },
  { upTo: 3000, fee: 149 },
  { upTo: 5000, fee: 199 },
  { upTo: 10000, fee: 799 },
  { upTo: Infinity, fee: 1299 },
]);
const EPS = 1e-9;

function kaspiDelivery(price) {
  const p = Number(price) || 0;
  return KASPI_DELIVERY_BANDS.find((band) => p <= band.upTo).fee;
}

// Налог и комиссия в листе обычно доли (0,03 и 0,125); «3» или «12,5» читаются как проценты.
function rate(value) {
  const n = num(value);
  if (n == null || n < 0) return 0;
  return n > 1 ? n / 100 : n;
}

function num(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).replace(/[\s ₸%]/g, '').replace(',', '.');
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

// Costs of one product from its «Прайс KASPI» row (fields already picked by header).
function costsOf(product = {}) {
  return {
    cost: num(product.cost) || 0,
    tax: rate(product.tax),
    commission: rate(product.commission),
    pack: num(product.pack) || 0,
    delivery: num(product.delivery) || 0,
    ads: num(product.ads) || 0,
  };
}

function fixedCosts(c) {
  return c.cost + c.pack + c.delivery + c.ads;
}

function profitAt(price, costs) {
  const p = Number(price);
  if (!Number.isFinite(p) || p <= 0) return null;
  const c = costs && 'tax' in costs && 'commission' in costs && 'cost' in costs ? costs : costsOf(costs);
  return p * (1 - c.tax - c.commission) - (fixedCosts(c) + kaspiDelivery(p));
}

// Within one delivery band the profit grows linearly with P, so the smallest
// suitable P of a band is computed directly; bands are checked from the cheapest.
function recommendedMin(costs, minProfit = 0) {
  const c = costs && 'tax' in costs && 'commission' in costs && 'cost' in costs ? costs : costsOf(costs);
  const keep = 1 - c.tax - c.commission;
  if (!(keep > 0)) return null;
  const target = Number(minProfit) || 0;
  let lower = 0;
  for (const band of KASPI_DELIVERY_BANDS) {
    const need = (target + fixedCosts(c) + band.fee) / keep;
    let p = Math.max(10, Math.ceil((Math.max(need, lower + EPS) - EPS) / 10) * 10);
    if (p <= lower) p = Math.floor(lower / 10) * 10 + 10;
    if (p <= band.upTo) {
      // Guard against floating point: step up while the profit is still short.
      while (p <= band.upTo && profitAt(p, c) < target - EPS) p += 10;
      if (p <= band.upTo) return p;
    }
    lower = band.upTo;
  }
  return null;
}

module.exports = { KASPI_DELIVERY_BANDS, costsOf, kaspiDelivery, num, profitAt, rate, recommendedMin };
