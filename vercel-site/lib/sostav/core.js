'use strict';

// «Состав заказа»: чистые функции без сети — что можно менять, проверка изменения, тело запроса в Kaspi.
// Kaspi Shop API: POST /orderEntryCancelOperation — у позиции заказа остаётся remainedQuantity штук
// (0 — позиция удаляется). Правила Kaspi: менять состав можно только с согласия покупателя,
// а у заказов Kaspi Доставки — только до формирования накладной.

// BUYER_NOT_REACHABLE в справке Kaspi есть, но на удаление товара Kaspi отвечает
// «HTTP 400: Invalid value BUYER_NOT_REACHABLE of field reason» (проверено 21.12.2026):
// эта причина — только для отмены всего заказа.
const REASONS = {
  BUYER_CANCELLATION_BY_MERCHANT: 'Отказ покупателя',
  MERCHANT_OUT_OF_STOCK: 'Нет в наличии',
};

const STATUS_LABELS = {
  APPROVED_BY_BANK: 'Новый',
  ACCEPTED_BY_MERCHANT: 'Принят',
  ASSEMBLE: 'Передача',
  COMPLETED: 'Выдан',
  CANCELLED: 'Отменён',
  CANCELLING: 'Отменяется',
  KASPI_DELIVERY_RETURN_REQUESTED: 'Запрошен возврат',
  RETURN_ACCEPTED_BY_MERCHANT: 'Возврат принят',
  RETURNED: 'Возвращён',
};

const CLOSED_STATUSES = new Set([
  'COMPLETED',
  'CANCELLED',
  'CANCELLING',
  'KASPI_DELIVERY_RETURN_REQUESTED',
  'RETURN_ACCEPTED_BY_MERCHANT',
  'RETURNED',
]);

const MODES = {
  DELIVERY_PICKUP: 'Постомат / ПВЗ',
  DELIVERY_REGIONAL_PICKUP: 'ПВЗ',
  DELIVERY_REGIONAL_TODOOR: 'До двери',
  DELIVERY_LOCAL: 'По городу',
  PICKUP: 'Самовывоз',
};

const NOTES_MAX = 500;

function clean(value) {
  return String(value == null ? '' : value).trim();
}

// «1167905152», «1167905152-1», «№ 1167905152» → варианты для поиска в Kaspi.
function codeCandidates(raw) {
  const value = clean(raw).replace(/^[#№\s]+/, '').replace(/[\s'"`,;]+/g, '');
  if (!/^[0-9A-Za-z-]{4,40}$/.test(value)) return [];
  const out = [value];
  if (/-\d+$/.test(value)) out.push(value.replace(/-\d+$/, ''));
  return [...new Set(out)];
}

function hasWaybill(attributes) {
  const a = attributes || {};
  const kd = a.kaspiDelivery && typeof a.kaspiDelivery === 'object' ? a.kaspiDelivery : {};
  return Boolean(
    kd.waybill || kd.waybillNumber || a.waybill || a.waybillNumber ||
      a.assembled === true || a.status === 'ASSEMBLE' || a.status === 'ASSEMBLED' ||
      Number(kd.courierTransmissionDate || a.courierTransmissionDate || 0) > 0,
  );
}

// Можно ли менять состав. Окончательно решает Kaspi — его отказ показываем как есть.
function editability(attributes) {
  const a = attributes || {};
  const status = clean(a.status);
  if (clean(a.state) === 'ARCHIVE' || CLOSED_STATUSES.has(status)) {
    return { editable: false, why: `Заказ уже ${(STATUS_LABELS[status] || 'в архиве').toLowerCase()} — состав не меняется` };
  }
  if (hasWaybill(a)) {
    return { editable: false, why: 'Накладная уже сформирована — после неё Kaspi не даёт менять состав' };
  }
  return { editable: true, why: '' };
}

function statusLabel(attributes) {
  const a = attributes || {};
  if (hasWaybill(a) && !CLOSED_STATUSES.has(clean(a.status))) return 'Передача';
  return STATUS_LABELS[clean(a.status)] || clean(a.status) || clean(a.state) || '—';
}

// Без данных покупателя: только то, что нужно, чтобы узнать заказ.
function snapshot(order) {
  const a = (order && order.attributes) || {};
  const addr = a.deliveryAddress && typeof a.deliveryAddress === 'object' ? a.deliveryAddress : {};
  const edit = editability(a);
  return {
    id: clean(order && order.id),
    code: clean(a.code).replace(/-\d+$/, ''),
    status: clean(a.status),
    state: clean(a.state),
    statusLabel: statusLabel(a),
    preorder: a.preOrder === true,
    totalPrice: Math.max(0, Number(a.totalPrice) || 0),
    deliveryMode: MODES[clean(a.deliveryMode)] || clean(a.deliveryMode),
    city: clean(addr.town),
    creationDate: Number(a.creationDate) || 0,
    editable: edit.editable,
    why: edit.why,
  };
}

function pickOrder(orders, candidates) {
  const list = Array.isArray(orders) ? orders : [];
  for (const c of candidates) {
    const exact = list.find((o) => clean(o && o.attributes && o.attributes.code) === c);
    if (exact) return exact;
  }
  return list.find((o) => {
    const code = clean(o && o.attributes && o.attributes.code).replace(/-\d+$/, '');
    return candidates.some((c) => c.replace(/-\d+$/, '') === code);
  }) || null;
}

// Проверка одного изменения против свежего состава заказа из Kaspi.
// items: [{entryId, quantity}], change: {entryId, remainedQuantity, reason, notes, consent}
function validateChange(items, change) {
  const c = change || {};
  if (c.consent !== true) {
    return { ok: false, error: 'Отметьте, что покупатель согласен: без согласия Kaspi запрещает менять состав' };
  }
  if (c.reason === 'BUYER_NOT_REACHABLE') {
    return { ok: false, error: 'Kaspi не принимает причину «Не удалось связаться с покупателем» при удалении товара — выберите «Отказ покупателя» или «Нет в наличии»' };
  }
  if (!Object.prototype.hasOwnProperty.call(REASONS, c.reason)) {
    return { ok: false, error: 'Выберите причину изменения' };
  }
  const entryId = clean(c.entryId);
  const list = Array.isArray(items) ? items : [];
  const item = list.find((it) => clean(it.entryId) === entryId);
  if (!entryId || !item) return { ok: false, error: 'Этого товара уже нет в заказе — обновите заказ' };
  const remained = Number(c.remainedQuantity);
  if (!Number.isInteger(remained) || remained < 0) return { ok: false, error: 'Количество должно быть целым числом от 0' };
  const current = Math.max(0, Number(item.quantity) || 0);
  if (remained >= current) {
    return { ok: false, error: `В заказе уже ${current} шт. — можно только уменьшить` };
  }
  const left = list.reduce((sum, it) => sum + (clean(it.entryId) === entryId ? remained : Math.max(0, Number(it.quantity) || 0)), 0);
  if (left <= 0) {
    return { ok: false, error: 'Нельзя убрать все товары: чтобы отказаться от всего заказа, отмените его целиком в кабинете Kaspi' };
  }
  return {
    ok: true,
    entryId,
    remainedQuantity: remained,
    removed: current - remained,
    reason: c.reason,
    notes: clean(c.notes).slice(0, NOTES_MAX) || REASONS[c.reason],
  };
}

// ---------- «Заказы с отслеживаемыми товарами» ----------

// Список по умолчанию — ручки за 10 ₸; меняется в разделе (хранится в GB_Sostav).
const DEFAULT_WATCH_SKUS = [
  'KITAPENT23132149', 'KITAPENT23132150', 'KITAPENT23132151', 'KITAPENT23132152',
  'KITAPENT23132153', 'KITAPENT23132154', 'KITAPENT23132155', 'KITAPENT23132156',
  'KITAPENT23132157', '117155763_322446166', '131632153_852180517',
  '117084019_902332516', '143939533_807949210',
];
const WATCH_MAX = 200;

function normSku(value) {
  return String(value == null ? '' : value).replace(/[\s\u00A0]+/g, '').toUpperCase();
}

// Текст или массив → артикулы без повторов (регистр не важен), только допустимые символы.
function parseSkuList(value) {
  const raw = Array.isArray(value) ? value : String(value == null ? '' : value).split(/[\s,;]+/);
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const sku = String(item == null ? '' : item).replace(/[\s\u00A0]+/g, '').replace(/^['"`]+|['"`,;]+$/g, '');
    if (!/^[A-Za-z0-9_-]{2,40}$/.test(sku)) continue;
    const key = sku.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sku);
    if (out.length >= WATCH_MAX) break;
  }
  return out;
}

// orders: [{code, stage, editable, why, items:[{sku, quantity, …}]}] → только заказы с этими артикулами.
// Сначала те, что можно менять, затем новые заказы выше старых.
function watchedOrders(orders, skus) {
  const set = new Set((skus || []).map(normSku));
  const out = [];
  for (const order of orders || []) {
    // Позиции с 0 шт. Kaspi оставляет после удаления товара — их не показываем.
    const items = (order.items || [])
      .filter((it) => Math.max(0, Number(it.quantity) || 0) > 0)
      .map((it) => ({ ...it, watched: set.has(normSku(it.sku)) }));
    const watched = items.filter((it) => it.watched);
    if (!watched.length) continue;
    const watchedQty = watched.reduce((sum, it) => sum + Math.max(0, Number(it.quantity) || 0), 0);
    const otherQty = items.filter((it) => !it.watched).reduce((sum, it) => sum + Math.max(0, Number(it.quantity) || 0), 0);
    out.push({ ...order, items, watchedQty, onlyWatched: otherQty === 0 });
  }
  return out.sort((a, b) => (Number(b.editable) - Number(a.editable)) ||
    String(b.code).localeCompare(String(a.code), 'ru', { numeric: true }));
}

function cancelBody({ entryId, remainedQuantity, reason, notes }) {
  return {
    data: {
      type: 'orderEntryCancelOperation',
      attributes: { notes, remainedQuantity, reason },
      relationships: { entry: { data: { type: 'orderentries', id: String(entryId) } } },
    },
  };
}

module.exports = {
  DEFAULT_WATCH_SKUS,
  REASONS,
  STATUS_LABELS,
  cancelBody,
  codeCandidates,
  editability,
  hasWaybill,
  normSku,
  parseSkuList,
  pickOrder,
  snapshot,
  statusLabel,
  validateChange,
  watchedOrders,
};
