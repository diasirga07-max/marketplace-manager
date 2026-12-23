'use strict';

// «Демпинг»: чистые функции (без сети и хранилища).
//   market()   — разбор офферов: мой оффер, конкуренты, лидер, моё место «N из M»
//   decide()   — новая цена демпинга по правилам снижения/поднятия с зажимом в [мин; макс]
//   validate() — проверка настроек товара (мин/макс/шаг/включение)

const OWN_NAME_HINT = 'GRANTS BOOK';
const DEFAULT_STEP = 10;

const STATUS = Object.freeze({
  first: 'На 1 месте',
  notFirst: 'Не на 1 месте',
  atMin: 'Упёрлись в мин. цену',
  atBreakEven: 'Ниже нельзя — будет убыток',
  lossAtMax: 'Макс. цена ниже безубыточной',
  noOffer: 'Моего предложения нет в выдаче',
  noCompetitors: 'Конкурентов нет',
  kaspiError: 'Kaspi не отдал цены',
  kaspiTimeout: 'Kaspi не ответил вовремя',
  noCode: 'Нет кода товара Kaspi',
  noBase: 'Нет базовой цены в прайсе',
  noMin: 'Не задана мин. цена',
  invalid: 'Ошибка в настройках',
  notInPrice: 'Нет в «Прайс KASPI»',
});

// Status codes the UI counts as errors.
const ERROR_CODES = new Set(['kaspiError', 'kaspiTimeout', 'noCode', 'noBase', 'noMin', 'invalid', 'notInPrice']);

const NF = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const tg = (n) => `${NF.format(n)} ₸`;

function toPrice(value) {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').replace(/[\s ₸]/g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function cleanText(value) {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}

// My offer: by merchantId from the settings; fallback — the seller name contains «GRANTS BOOK».
function isMine(offer, { merchantId = '', ownName = OWN_NAME_HINT } = {}) {
  const id = cleanText(offer && offer.merchantId);
  const mine = cleanText(merchantId);
  if (mine && id) return id === mine;
  const hint = cleanText(ownName).toLocaleUpperCase('ru-RU');
  return Boolean(hint) && cleanText(offer && offer.merchantName).toLocaleUpperCase('ru-RU').includes(hint);
}

// offers: [{ merchantId, merchantName, price }] as returned by lib/demping/offers.js.
function market(offers, options = {}) {
  const list = (Array.isArray(offers) ? offers : [])
    .map((offer) => ({ ...offer, price: toPrice(offer && offer.price) }))
    .filter((offer) => offer.price != null);
  let mine = null;
  const competitors = [];
  for (const offer of list) {
    if (!mine && isMine(offer, options)) mine = offer;
    else if (!isMine(offer, options)) competitors.push(offer);
  }
  competitors.sort((a, b) => a.price - b.price);
  const leader = competitors[0] || null;
  // Place among all offers by price; equal prices share a place (dense ranking).
  let place = null;
  if (mine) {
    const cheaper = new Set(list.filter((offer) => offer.price < mine.price).map((offer) => offer.price));
    place = cheaper.size + 1;
  }
  const first = list.length ? list.reduce((best, offer) => (offer.price < best.price ? offer : best)) : null;
  return {
    mine,
    myKaspiPrice: mine ? mine.price : null,
    competitors,
    leader,
    leaderPrice: leader ? leader.price : null,
    leaderName: leader ? cleanText(leader.merchantName) : '',
    first,
    firstPrice: first ? first.price : null,
    firstName: first ? cleanText(first.merchantName) : '',
    firstIsMine: Boolean(mine && (!leader || mine.price <= leader.price)),
    place,
    total: list.length,
  };
}

// New demping price. All prices are whole tenge.
//   Снижение ВКЛ и лидер ≤ моя цена      → лидер − шаг
//   Поднятие ВКЛ и лидер − шаг > моя цена → лидер − шаг
//   конкурентов нет: Поднятие ВКЛ → макс. цена, иначе без изменений
//   итог всегда зажат в [мин; макс]
function decide({ myPrice, leaderPrice, min, max, step = DEFAULT_STEP, lower = true, raise = true }) {
  const lo = toPrice(min);
  const hi = toPrice(max);
  const s = toPrice(step) || DEFAULT_STEP;
  const current = toPrice(myPrice) || hi || lo;
  const leader = toPrice(leaderPrice);
  let desired = current;
  let reason = '';
  if (leader == null) {
    if (raise && hi != null) { desired = hi; reason = 'Конкурентов нет — подняли до макс. цены'; }
    else reason = 'Конкурентов нет';
  } else if (lower && leader <= current) {
    desired = leader - s;
    reason = `Лидер ${tg(leader)} ≤ моей цены — снижаем до лидер − шаг`;
  } else if (raise && leader - s > current) {
    desired = leader - s;
    reason = `Лидер ${tg(leader)} дороже — поднимаем до лидер − шаг`;
  } else {
    reason = leader > current ? 'Мы дешевле лидера' : 'Без изменений';
  }
  const followed = desired !== current;
  let price = desired;
  if (lo != null && price < lo) {
    reason = `${reason}; ${followed ? 'упёрлись в мин. цену' : 'цена поднята до мин. цены'} ${tg(lo)}`;
    price = lo;
  }
  if (hi != null && price > hi) {
    reason = `${reason}; ограничили макс. ценой ${tg(hi)}`;
    price = hi;
  }
  // «Упёрлись в мин. цену»: we sit on the minimum and still cannot get below the leader.
  const atMin = Boolean(lower && lo != null && price === lo && leader != null && leader <= lo);
  const atMax = hi != null && price === hi;
  return { price, changed: price !== current, from: current, reason, atMin, atMax };
}

// Status of a checked product (code + Russian text).
function statusOf({ market: m, decision, error }) {
  if (error) return { code: 'kaspiError', text: STATUS.kaspiError };
  if (!m || !m.mine) return { code: 'noOffer', text: STATUS.noOffer };
  if (decision && decision.loss) return { code: 'lossAtMax', text: STATUS.lossAtMax };
  if (decision && decision.guarded && m.place !== 1) return { code: 'atBreakEven', text: STATUS.atBreakEven };
  if (decision && decision.atMin) return { code: 'atMin', text: STATUS.atMin };
  if (!m.competitors.length) return { code: 'noCompetitors', text: STATUS.noCompetitors };
  return m.place === 1 ? { code: 'first', text: STATUS.first } : { code: 'notFirst', text: STATUS.notFirst };
}

// Min and max must stay within 50–150 % of the base price: the XML proxy
// (kaspi-xml-proxy) ignores feed prices outside that range.
function bounds(basePrice) {
  const base = toPrice(basePrice);
  if (base == null) return null;
  return { lo: Math.ceil(base / 2), hi: Math.floor((base * 3) / 2), base };
}

function parseInteger(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isInteger(value) ? value : NaN;
  const text = String(value).replace(/[\s ₸]/g, '');
  return /^-?\d+$/.test(text) ? Number(text) : NaN;
}

// Validates the settings of one product. Returns { ok, errors: {field: text}, value }.
function validate(input, { basePrice } = {}) {
  const errors = {};
  const b = bounds(basePrice);
  const value = { ...input };
  for (const field of ['min', 'max', 'step']) {
    if (!(field in input)) continue;
    const n = parseInteger(input[field]);
    if (n === null) { value[field] = null; continue; }
    if (Number.isNaN(n)) { errors[field] = 'Целое число ₸'; continue; }
    if (n <= 0) { errors[field] = 'Больше 0'; continue; }
    value[field] = n;
  }
  if (value.step == null && 'step' in input) value.step = DEFAULT_STEP;
  if (!errors.max && value.max == null && 'max' in input && b) value.max = b.base;
  if (b) {
    for (const field of ['min', 'max']) {
      const n = value[field];
      if (errors[field] || n == null) continue;
      if (n < b.lo || n > b.hi) errors[field] = `В пределах 50–150% базовой цены: ${NF.format(b.lo)}–${tg(b.hi)}`;
    }
  } else if (value.min != null || value.max != null) {
    errors.min = errors.min || 'Нет базовой цены в прайсе';
  }
  if (!errors.min && !errors.max && value.min != null && value.max != null && value.min > value.max) {
    errors.min = 'Мин. цена больше макс.';
  }
  if (!errors.step && value.step != null && b && value.step >= b.base) errors.step = 'Шаг больше цены';
  if (value.enabled && value.min == null && !errors.min) errors.enabled = 'Сначала задайте мин. цену';
  return { ok: Object.keys(errors).length === 0, errors, value };
}

module.exports = {
  DEFAULT_STEP,
  ERROR_CODES,
  OWN_NAME_HINT,
  STATUS,
  bounds,
  cleanText,
  decide,
  isMine,
  market,
  parseInteger,
  statusOf,
  toPrice,
  validate,
};
