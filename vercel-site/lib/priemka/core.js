'use strict';

// «Приёмка заказов»: предзаказы Kaspi Доставки, сгруппированные по планируемой
// дате прибытия товара к продавцу. Здесь только чистые функции (без сети).

const DAY_MS = 86_400_000;
const ALMATY_OFFSET_MS = 5 * 3_600_000; // Asia/Almaty: UTC+5 круглый год

function almatyDay(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  return new Date(n + ALMATY_OFFSET_MS).toISOString().slice(0, 10);
}

function todayIso(now = Date.now()) {
  return almatyDay(now);
}

function isIsoDay(value) {
  const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function kaspiDelivery(attributes) {
  const kd = attributes && attributes.kaspiDelivery;
  return kd && typeof kd === 'object' ? kd : {};
}

function plannedTransmission(attributes) {
  const kd = kaspiDelivery(attributes);
  return Number(kd.courierTransmissionPlanningDate || attributes?.courierTransmissionPlanningDate) || 0;
}

// Расчётная дата прибытия: день перед планируемой передачей курьеру. Только запасной вариант:
// перед праздниками Kaspi сдвигает передачу (прибытие 28 дек → передача 12 янв), и расчёт врёт.
// Настоящую «Планируемую дату прибытия» даёт кабинет через воркер (service.js → applyArrivals).
function arrivalDate(attributes) {
  const tx = plannedTransmission(attributes);
  if (tx) return almatyDay(tx - DAY_MS);
  const reservation = Number(attributes?.reservationDate) || 0;
  return reservation ? almatyDay(reservation) : '';
}

// Ждём товар: предзаказ Kaspi Доставки, принят, ещё не «Прибыл» и без накладной.
function isAwaiting(order) {
  const a = order?.attributes || {};
  const kd = kaspiDelivery(a);
  if (a.preOrder !== true) return false;
  if (a.state !== 'KASPI_DELIVERY' || a.status !== 'ACCEPTED_BY_MERCHANT') return false;
  if (a.assembled || kd.waybill || kd.waybillNumber || a.waybill) return false;
  if (Number(kd.courierTransmissionDate || a.courierTransmissionDate) > 0) return false;
  return true;
}

// Без данных покупателя: только город из адреса доставки.
function snapshot(order) {
  const a = order?.attributes || {};
  return {
    id: String(order?.id || ''),
    code: String(a.code || '').trim().replace(/-1$/, ''),
    arrivalDate: arrivalDate(a),
    arrivalExact: false, // true — дата из кабинета Kaspi
    transmissionPlanned: plannedTransmission(a),
    creationDate: Number(a.creationDate) || 0,
    plannedDeliveryDate: Number(a.plannedDeliveryDate) || 0,
    totalPrice: Math.max(0, Number(a.totalPrice) || 0),
    deliveryMode: String(a.deliveryMode || ''),
    city: String(a.deliveryAddress?.town || ''),
  };
}

// Настоящие даты прибытия поверх расчётных. dates: Map(код → 'YYYY-MM-DD').
function applyArrivals(orders, dates) {
  return orders.map((o) => {
    const date = dates.get(o.code);
    return isIsoDay(date) ? { ...o, arrivalDate: date, arrivalExact: true } : o;
  });
}

function byArrival(a, b) {
  return (a.arrivalDate || '9999-99-99').localeCompare(b.arrivalDate || '9999-99-99') ||
    a.code.localeCompare(b.code, 'ru', { numeric: true });
}

// Список дней для полоски вверху раздела.
function summarize(orders, today) {
  const overdue = { count: 0, total: 0 };
  const undated = { count: 0, total: 0 };
  const days = new Map();
  for (const o of orders) {
    const d = o.arrivalDate;
    const bucket = !d ? undated : d < today ? overdue : (days.get(d) || days.set(d, { date: d, count: 0, total: 0 }).get(d));
    bucket.count += 1;
    bucket.total += Number(o.totalPrice) || 0;
  }
  if (!days.has(today)) days.set(today, { date: today, count: 0, total: 0 });
  return {
    today,
    overdue,
    undated,
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}

// day: 'YYYY-MM-DD', 'overdue' (дата прошла, «Прибыл» не отмечен) или 'undated'.
function ordersForDay(orders, day, today) {
  if (day === 'overdue') return orders.filter((o) => o.arrivalDate && o.arrivalDate < today);
  if (day === 'undated') return orders.filter((o) => !o.arrivalDate);
  return orders.filter((o) => o.arrivalDate === day);
}

function supplierGroup(sku) {
  const s = String(sku || '').trim().toUpperCase();
  if (s.startsWith('OPT')) return 'Курдай';
  if (s.startsWith('WB')) return 'WB';
  return 'Алматы';
}

// Сводка «что должно прийти»: товар → сколько штук и в каких заказах.
function aggregateProducts(orders) {
  const map = new Map();
  for (const o of orders) {
    for (const it of o.items || []) {
      const sku = String(it.sku || '').trim();
      const key = sku ? 'sku:' + sku.toUpperCase() : 'name:' + String(it.name || '').trim().toLowerCase();
      let row = map.get(key);
      if (!row) {
        row = { sku, name: String(it.name || sku || 'Товар'), photo: it.photo || '', wbUrl: it.wbUrl || '', group: supplierGroup(sku), quantity: 0, orders: [] };
        map.set(key, row);
      }
      row.quantity += Math.max(0, Number(it.quantity) || 0);
      if (!row.photo && it.photo) row.photo = it.photo;
      if (!row.wbUrl && it.wbUrl) row.wbUrl = it.wbUrl;
      if (!row.orders.includes(o.code)) row.orders.push(o.code);
    }
  }
  return [...map.values()].sort((a, b) =>
    b.quantity - a.quantity || a.name.localeCompare(b.name, 'ru', { numeric: true }));
}

function totals(orders) {
  let units = 0;
  let sum = 0;
  for (const o of orders) {
    sum += Number(o.totalPrice) || 0;
    for (const it of o.items || []) units += Math.max(0, Number(it.quantity) || 0);
  }
  return { orders: orders.length, units, sum };
}

module.exports = {
  DAY_MS,
  aggregateProducts,
  almatyDay,
  applyArrivals,
  arrivalDate,
  byArrival,
  isAwaiting,
  isIsoDay,
  ordersForDay,
  snapshot,
  summarize,
  supplierGroup,
  todayIso,
  totals,
};
