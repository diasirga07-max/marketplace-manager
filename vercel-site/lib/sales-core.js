'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;
const ALMATY_OFFSET_MS = 5 * 60 * 60 * 1000;
const DEFAULT_TAX_RATE = 0.03;
const DEFAULT_KASPI_RATE = 0.125;
const EXCLUDED_REPORT_ORDER_TOTAL = 10;

const { normalizeHeader, resolveColumns } = require('./column-map');

function normalizeSku(value) {
  if (value == null) return '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number.isInteger(value) ? String(value) : String(value).toUpperCase();
  }

  return String(value)
    .normalize('NFKC')
    .replace(/[\u0009-\u000d]/g, ' ')
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function parseMoneyKz(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;

  let text = String(value)
    .normalize('NFKC')
    .trim()
    .replace(/[\s\u00a0\u202f']/g, '')
    .replace(/(?:KZT|₸|ТГ)/giu, '')
    .replace(/[^0-9.,+\-]/g, '');

  if (!text || !/[0-9]/.test(text)) return null;

  const sign = text.startsWith('-') ? '-' : '';
  text = text.replace(/[+\-]/g, '');
  if (!text) return null;

  const comma = text.lastIndexOf(',');
  const dot = text.lastIndexOf('.');

  if (comma >= 0 && dot >= 0) {
    const decimalSeparator = comma > dot ? ',' : '.';
    const groupingSeparator = decimalSeparator === ',' ? '.' : ',';
    text = text.split(groupingSeparator).join('');
    const decimalIndex = text.lastIndexOf(decimalSeparator);
    text = `${text.slice(0, decimalIndex).split(decimalSeparator).join('')}.${text.slice(decimalIndex + 1)}`;
  } else if (comma >= 0) {
    if (/^\d{1,3}(,\d{3})+$/.test(text)) text = text.replace(/,/g, '');
    else {
      const decimalIndex = text.lastIndexOf(',');
      text = `${text.slice(0, decimalIndex).replace(/,/g, '')}.${text.slice(decimalIndex + 1)}`;
    }
  } else if (dot >= 0) {
    // In the Kazakhstan/de_DE-formatted sheet, 1.500 means 1 500.
    if (/^\d{1,3}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, '');
    else {
      const decimalIndex = text.lastIndexOf('.');
      text = `${text.slice(0, decimalIndex).replace(/\./g, '')}.${text.slice(decimalIndex + 1)}`;
    }
  }

  const number = Number(sign + text);
  return Number.isFinite(number) ? number : null;
}

const SKU_VALUE_RE = /^[A-ZА-ЯЁ0-9][A-ZА-ЯЁ0-9\-_.\/ ]{1,59}$/u;

function skuColumnScore(sampleRows, index) {
  if (!Array.isArray(sampleRows) || index < 0) return 0;
  const samples = sampleRows
    .slice(0, 200)
    .map((row) => normalizeSku(Array.isArray(row) ? row[index] : ''))
    .filter(Boolean);
  if (samples.length < 5) return 0;
  const uniqueRatio = new Set(samples).size / samples.length;
  const skuLike = samples.filter((value) => SKU_VALUE_RE.test(value)).length / samples.length;
  const withDigits = samples.filter((value) => /\d/.test(value)).length / samples.length;
  if (uniqueRatio < 0.8 || skuLike < 0.85 || withDigits < 0.5) return 0;
  return uniqueRatio + skuLike + withDigits;
}

function detectSkuColumn(headers, sampleRows, exclude) {
  const skip = new Set(exclude.filter((index) => index >= 0));
  let best = -1;
  let bestScore = 0;
  const width = Math.max(headers.length, ...sampleRows.slice(0, 50).map((row) => (Array.isArray(row) ? row.length : 0)));
  for (let index = 0; index < width; index += 1) {
    if (skip.has(index)) continue;
    const score = skuColumnScore(sampleRows, index);
    if (score > bestScore) {
      best = index;
      bestScore = score;
    }
  }
  return best;
}

function resolveCatalogColumns(headers, sampleRows = []) {
  const originalHeaders = Array.isArray(headers) ? headers.map((value) => String(value ?? '').trim()) : [];
  const columns = resolveColumns(originalHeaders, 'catalog');
  const expense = resolveColumns(originalHeaders, 'kaspiPrice'); // те же колонки, что у «Демпинга»
  const notes = [];

  if (columns.cost < 0) {
    throw new Error('В листе «Прайс KASPI» не найден заголовок «Цена оптовая»');
  }

  let skuIndex = columns.sku;
  let skuFallback = false;
  if (skuIndex < 0) {
    // Header is missing or damaged (e.g. a stray «ч» in A1): find the column by its content.
    skuIndex = detectSkuColumn(
      originalHeaders,
      Array.isArray(sampleRows) ? sampleRows : [],
      [columns.cost, columns.name, columns.price, columns.photo, columns.wbUrl, columns.category],
    );
    if (skuIndex < 0) {
      throw new Error('В листе «Прайс KASPI» не найден заголовок артикула и нет столбца, похожего на SKU');
    }
    skuFallback = true;
    notes.push(`Столбец артикула определён по содержимому (заголовок «${originalHeaders[skuIndex] || '—'}»)`);
  }

  return {
    skuIndex,
    costIndex: columns.cost,
    nameIndex: columns.name,
    photoIndex: columns.photo,
    wbUrlIndex: columns.wbUrl,
    categoryIndex: columns.category,
    expenseIndex: { tax: expense.tax, commission: expense.commission, pack: expense.pack, delivery: expense.delivery, ads: expense.ads },
    skuHeader: originalHeaders[skuIndex] || '',
    costHeader: originalHeaders[columns.cost] || '',
    skuFallback,
    notes,
    // Kept for API compatibility; detection by content is not an error anymore.
    warnings: [],
  };
}

// Доля из «3,0%», 0.03 или 3. Пусто — null (действует ставка по умолчанию).
function parseRate(value) {
  const n = parseMoneyKz(value);
  if (n == null || n < 0) return null;
  return n > 1 || String(value).includes('%') ? n / 100 : n;
}

function buildCatalog(inputRows) {
  if (!Array.isArray(inputRows) || inputRows.length === 0) {
    throw new Error('Лист «Прайс KASPI» пуст');
  }

  const [headers, ...rows] = inputRows;
  const schema = resolveCatalogColumns(headers, rows);
  const bySku = new Map();
  const duplicateKeys = new Set();
  const duplicates = [];
  let missingCosts = 0;
  let invalidCosts = 0;
  let sourceRows = 0;

  rows.forEach((row, offset) => {
    if (!Array.isArray(row)) return;
    const rawSku = row[schema.skuIndex];
    const normalizedSku = normalizeSku(rawSku);
    if (!normalizedSku) return;
    sourceRows += 1;

    const rawCost = row[schema.costIndex];
    const cost = parseMoneyKz(rawCost);
    if (rawCost == null || String(rawCost).trim() === '') missingCosts += 1;
    else if (cost == null || cost < 0) invalidCosts += 1;

    const expense = (field) => (schema.expenseIndex[field] >= 0 ? row[schema.expenseIndex[field]] : null);
    const money = (field) => Math.max(0, parseMoneyKz(expense(field)) || 0);
    const record = {
      sku: String(rawSku ?? '').trim(),
      normalizedSku,
      name: schema.nameIndex >= 0 ? String(row[schema.nameIndex] ?? '').trim() : '',
      wholesale: cost != null && cost >= 0 ? cost : null,
      cost: cost != null && cost >= 0 ? cost : null,
      photo: schema.photoIndex >= 0 ? String(row[schema.photoIndex] ?? '').trim() : '',
      wbUrl: schema.wbUrlIndex >= 0 ? String(row[schema.wbUrlIndex] ?? '').trim() : '',
      category: schema.categoryIndex >= 0 ? String(row[schema.categoryIndex] ?? '').trim() : '',
      tax: parseRate(expense('tax')),
      commission: parseRate(expense('commission')),
      pack: money('pack'),
      own: money('delivery') + money('ads'), // свои расходы на 1 шт: доставка до Kaspi + реклама
      sourceRow: offset + 2,
    };

    if (bySku.has(normalizedSku)) {
      const first = bySku.get(normalizedSku);
      duplicateKeys.add(normalizedSku);
      duplicates.push({
        sku: normalizedSku,
        rows: [first.sourceRow, record.sourceRow],
        conflictingCost: first.wholesale !== record.wholesale,
      });
      return;
    }
    bySku.set(normalizedSku, record);
  });

  // A normalized duplicate is ambiguous even if both rows currently have the same cost.
  // Excluding it avoids silently combining distinct products after normalization.
  for (const key of duplicateKeys) bySku.delete(key);

  return {
    bySku,
    rows: bySku.size,
    sourceRows,
    duplicates,
    duplicateCount: duplicateKeys.size,
    missingCosts,
    invalidCosts,
    schema,
    warnings: [...schema.warnings],
  };
}

function datePartsInAlmaty(ms) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Almaty',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(new Date(ms))
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
}

function almatyDateIso(ms = Date.now()) {
  const parts = datePartsInAlmaty(ms);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function almatyDayStart(iso) {
  const match = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const localUtc = Date.UTC(year, month - 1, day);
  const check = new Date(localUtc);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return localUtc - ALMATY_OFFSET_MS;
}

function salesRange(from = '', to = '', now = Date.now()) {
  const today = almatyDateIso(now);
  const normalizedFrom = from || today;
  const normalizedTo = to || normalizedFrom;
  const start = almatyDayStart(normalizedFrom);
  const endStart = almatyDayStart(normalizedTo);
  if (start == null || endStart == null) throw new Error('Неверный формат даты');
  if (endStart < start) throw new Error('Дата «С» не может быть позже даты «По»');

  const days = Math.floor((endStart - start) / DAY_MS) + 1;
  if (days > 366) throw new Error('Максимальный период — 366 дней');

  return {
    from: normalizedFrom,
    to: normalizedTo,
    days,
    ge: start,
    le: Math.min(endStart + DAY_MS - 1, now),
    queryFrom: start - 45 * DAY_MS,
    queryTo: Math.min(endStart + DAY_MS - 1, now),
  };
}

function clampNonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function allocationWeights(items) {
  const revenueTotal = items.reduce((sum, item) => sum + clampNonNegative(item.totalPrice), 0);
  if (revenueTotal > 0) {
    return items.map((item) => clampNonNegative(item.totalPrice) / revenueTotal);
  }
  const quantityTotal = items.reduce((sum, item) => sum + clampNonNegative(item.quantity), 0);
  if (quantityTotal > 0) {
    return items.map((item) => clampNonNegative(item.quantity) / quantityTotal);
  }
  return items.map(() => (items.length ? 1 / items.length : 0));
}

function catalogLookup(catalog, sku) {
  const map = catalog instanceof Map ? catalog : catalog && catalog.bySku;
  if (!(map instanceof Map)) return null;
  return map.get(normalizeSku(sku)) || null;
}

function completionDateIso(ms) {
  return almatyDateIso(ms);
}

// options.ledger — журнал зафиксированных условий (lib/profit/ledger.js). Упаковка вычитается позже,
// в consumables/calc.applyToSales (поля pack / packFixed позиции).
function aggregateSales(orders, catalog, options = {}) {
  const { profitOf, resolveTerms } = require('./profit/core'); // lazy: core → sales-core
  const ledger = options.ledger || null;
  const taxRate = Number.isFinite(options.taxRate) ? options.taxRate : DEFAULT_TAX_RATE;
  const kaspiRate = Number.isFinite(options.kaspiRate) ? options.kaspiRate : DEFAULT_KASPI_RATE;
  const uniqueOrders = new Map();
  let duplicateOrders = 0;
  let excludedOrders = 0;
  let unresolvedOrders = 0;

  for (const order of Array.isArray(orders) ? orders : []) {
    const status = String(order && order.status ? order.status : 'COMPLETED').toUpperCase();
    if (status !== 'COMPLETED') {
      excludedOrders += 1;
      continue;
    }
    const completionDate = Number(order && order.completionDate);
    if (!Number.isFinite(completionDate) || completionDate <= 0) {
      unresolvedOrders += 1;
      continue;
    }
    const code = String(order.code || '').trim();
    const id = String(order.id || '').trim();
    const key = code ? `code:${code}` : id ? `id:${id}` : '';
    if (!key) {
      unresolvedOrders += 1;
      continue;
    }
    if (uniqueOrders.has(key)) {
      duplicateOrders += 1;
      continue;
    }
    uniqueOrders.set(key, order);
  }

  const summary = {
    orders: 0,
    units: 0,
    sales: 0,
    cogs: 0,
    knownCostUnits: 0,
    missingCostUnits: 0,
    missingProfit: 0,
    delivery: 0,
    tax: 0,
    kaspi: 0,
    extraExpenses: 0,
    ownExpenses: 0,
    approxCostOrders: 0, // опт взят позже, чем появился заказ
    liveCostOrders: 0, // ещё не в журнале: опт сегодняшний
    confirmedProfit: 0,
    profit: null,
    profitComplete: false,
    taxRate,
    kaspiRate,
    duplicateOrders,
    excludedOrders,
    excludedTenTengeOrders: 0,
    unresolvedOrders,
  };

  const topMap = new Map();
  const dailyMap = new Map();
  const processedOrders = [];

  for (const order of uniqueOrders.values()) {
    const sourceItems = Array.isArray(order.items) ? order.items : [];
    const weights = allocationWeights(sourceItems);
    const orderSales = clampNonNegative(order.totalPrice) ||
      sourceItems.reduce((sum, item) => sum + clampNonNegative(item.totalPrice), 0);
    if (orderSales === EXCLUDED_REPORT_ORDER_TOTAL) {
      summary.excludedOrders += 1;
      summary.excludedTenTengeOrders += 1;
      continue;
    }
    const saved = ledger ? ledger.get(order.code || order.id) : null;
    const final = saved && saved.f;
    const delivery = clampNonNegative(final ? final[1] : order.delivery);
    const extraExpenses = clampNonNegative(
      final ? final[3] : order.extraExpenses == null ? order.additionalExpenses : order.extraExpenses,
    );
    const processedItems = [];

    if (sourceItems.length === 0) {
      const date = completionDateIso(Number(order.completionDate));
      const tax = orderSales * taxRate;
      const kaspi = orderSales * kaspiRate;
      summary.orders += 1;
      summary.sales += orderSales;
      summary.delivery += delivery;
      summary.tax += tax;
      summary.kaspi += kaspi;
      summary.extraExpenses += extraExpenses;
      summary.unresolvedOrders += 1;

      const daily = dailyMap.get(date) || {
        date,
        orders: 0,
        units: 0,
        sales: 0,
        cogs: 0,
        delivery: 0,
        tax: 0,
        kaspi: 0,
        extraExpenses: 0,
        knownCostUnits: 0,
        missingCostUnits: 0,
        missingProfit: 0,
        confirmedProfit: 0,
        profit: null,
        profitComplete: false,
        unresolvedOrders: 0,
      };
      daily.orders += 1;
      daily.sales += orderSales;
      daily.delivery += delivery;
      daily.tax += tax;
      daily.kaspi += kaspi;
      daily.extraExpenses += extraExpenses;
      daily.unresolvedOrders = (daily.unresolvedOrders || 0) + 1;
      daily.profit = null;
      daily.profitComplete = false;
      dailyMap.set(date, daily);
      processedOrders.push({
        ...order,
        status: 'COMPLETED',
        totalPrice: orderSales,
        delivery,
        extraExpenses,
        items: [],
        unresolved: true,
      });
      continue;
    }

    sourceItems.forEach((item, index) => {
      const quantity = clampNonNegative(item.quantity);
      const rawLineSales = clampNonNegative(item.totalPrice);
      const lineSales = orderSales > 0 ? orderSales * weights[index] : rawLineSales;
      const record = catalogLookup(catalog, item.sku);
      const terms = resolveTerms(saved, item.sku, record, { taxRate, commissionRate: kaspiRate });
      const wholesale = terms.wholesale;
      const ownExpenses = terms.own * quantity;
      const cogs = wholesale == null ? null : wholesale * quantity;
      const itemDelivery = delivery * weights[index];
      const itemExtraExpenses = extraExpenses * weights[index];
      const tax = lineSales * terms.tax;
      const kaspi = lineSales * terms.commission;
      const profit = profitOf({
        sales: lineSales, cogs, commission: kaspi, tax, delivery: itemDelivery, own: ownExpenses, extra: itemExtraExpenses,
      });

      const normalizedSku = normalizeSku(item.sku);
      const outputItem = {
        ...item,
        sku: String(item.sku || record?.sku || '').trim(),
        name: record?.name || String(item.name || '').trim(),
        quantity,
        totalPrice: lineSales,
        wholesale,
        cogs,
        delivery: itemDelivery,
        tax,
        kaspi,
        extraExpenses: itemExtraExpenses,
        ownExpenses,
        pack: terms.pack,
        packFixed: terms.packFixed,
        costState: terms.state,
        profit,
        confirmedProfit: profit == null ? 0 : profit,
        missingCostUnits: profit == null ? quantity : 0,
        missingProfit: profit == null ? quantity : 0,
      };
      processedItems.push(outputItem);

      summary.units += quantity;
      summary.tax += tax;
      summary.kaspi += kaspi;
      summary.ownExpenses += ownExpenses;
      if (cogs == null) {
        summary.missingCostUnits += quantity;
      } else {
        summary.cogs += cogs;
        summary.knownCostUnits += quantity;
        summary.confirmedProfit += profit;
      }

      const topKey = normalizedSku || `name:${String(outputItem.name).toUpperCase()}`;
      const top = topMap.get(topKey) || {
        sku: outputItem.sku,
        name: outputItem.name,
        quantity: 0,
        sales: 0,
        cogs: 0,
        delivery: 0,
        tax: 0,
        kaspi: 0,
        extraExpenses: 0,
        confirmedProfit: 0,
        profit: null,
        missingCostUnits: 0,
        missingProfit: 0,
      };
      top.quantity += quantity;
      top.sales += lineSales;
      top.delivery += itemDelivery;
      top.tax += tax;
      top.kaspi += kaspi;
      top.extraExpenses += itemExtraExpenses;
      if (cogs == null) {
        top.missingCostUnits += quantity;
        top.missingProfit += quantity;
      } else {
        top.cogs += cogs;
        top.confirmedProfit += profit;
      }
      top.profit = top.missingCostUnits > 0 ? null : top.confirmedProfit;
      topMap.set(topKey, top);
    });

    summary.orders += 1;
    const states = processedItems.filter((item) => item.cogs != null).map((item) => item.costState);
    if (states.includes('live')) summary.liveCostOrders += 1;
    else if (states.includes('approx')) summary.approxCostOrders += 1;
    summary.sales += orderSales;
    summary.delivery += delivery;
    summary.extraExpenses += extraExpenses;

    const date = completionDateIso(Number(order.completionDate));
    const daily = dailyMap.get(date) || {
      date,
      orders: 0,
      units: 0,
      sales: 0,
      cogs: 0,
      delivery: 0,
      tax: 0,
      kaspi: 0,
      extraExpenses: 0,
      knownCostUnits: 0,
      missingCostUnits: 0,
      missingProfit: 0,
      confirmedProfit: 0,
      profit: null,
      profitComplete: false,
      unresolvedOrders: 0,
    };
    daily.orders += 1;
    daily.sales += orderSales;
    daily.delivery += delivery;
    daily.extraExpenses += extraExpenses;
    for (const item of processedItems) {
      daily.units += item.quantity;
      daily.tax += item.tax;
      daily.kaspi += item.kaspi;
      if (item.cogs == null) {
        daily.missingCostUnits += item.quantity;
        daily.missingProfit += item.quantity;
      } else {
        daily.cogs += item.cogs;
        daily.knownCostUnits += item.quantity;
        daily.confirmedProfit += item.profit;
      }
    }
    daily.profitComplete = daily.missingCostUnits === 0 && (daily.unresolvedOrders || 0) === 0;
    daily.profit = daily.profitComplete ? daily.confirmedProfit : null;
    dailyMap.set(date, daily);

    processedOrders.push({
      ...order,
      status: 'COMPLETED',
      totalPrice: orderSales,
      delivery,
      extraExpenses,
      items: processedItems,
    });
  }

  summary.missingProfit = summary.missingCostUnits;
  summary.profitComplete = summary.missingCostUnits === 0 && summary.unresolvedOrders === 0;
  summary.profit = summary.profitComplete ? summary.confirmedProfit : null;

  return {
    summary,
    top: [...topMap.values()]
      // Keep larger orders in totals, but omit exact-10-KZT and empty artifact rows.
      .filter((item) =>
        item.quantity > 0 &&
        item.sales > 0 &&
        item.sales !== EXCLUDED_REPORT_ORDER_TOTAL
      )
      .sort((a, b) => b.quantity - a.quantity || b.sales - a.sales)
      .slice(0, 100),
    daily: [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    orders: processedOrders,
  };
}

module.exports = {
  ALMATY_OFFSET_MS,
  DAY_MS,
  DEFAULT_KASPI_RATE,
  DEFAULT_TAX_RATE,
  EXCLUDED_REPORT_ORDER_TOTAL,
  aggregateSales,
  almatyDateIso,
  almatyDayStart,
  buildCatalog,
  normalizeHeader,
  normalizeSku,
  parseMoneyKz,
  resolveCatalogColumns,
  detectSkuColumn,
  salesRange,
};
