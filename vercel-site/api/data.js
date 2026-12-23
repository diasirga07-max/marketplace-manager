'use strict';

const { handler } = require('../lib/grants-data-service');
const analytics = require('../lib/analytics/handler');
const quality = require('../lib/quality/handler');
const consumables = require('../lib/consumables/handler');
const flip = require('../lib/flip/handler');
const reviews = require('../lib/reviews/handler');
const demping = require('../lib/demping/handler');
const kaspiLogin = require('../lib/kaspi-login/handler');
const kaspiRobot = require('../lib/kaspi-robot/handler');
const priemka = require('../lib/priemka/handler');
const ntin = require('../lib/ntin/handler');
const sostav = require('../lib/sostav/handler');
const profit = require('../lib/profit/handler');
const { protect } = require('../lib/access-guard');

// /api/analytics is rewritten here (vercel.json) as module=analytics:
// the Hobby plan allows at most 12 serverless functions per deployment.
function isAnalytics(req) {
  return Boolean(req.query && req.query.module === 'analytics');
}

// /api/quality is rewritten here as module=quality («Показатели качества»).
function isQuality(req) {
  return Boolean(req.query && req.query.module === 'quality');
}

// module=consumables — раздел «Расходники».
function isConsumables(req) {
  return Boolean(req.query && req.query.module === 'consumables');
}

// module=flip — раздел «Flip» (/api/flip and /api/flip/poll-orders are rewritten here).
function isFlip(req) {
  return Boolean(req.query && req.query.module === 'flip');
}

// module=reviews — раздел «Отзывы» (/api/reviews is rewritten here).
function isReviews(req) {
  return Boolean(req.query && req.query.module === 'reviews');
}

// module=demping — раздел «Демпинг» (/api/demping is rewritten here).
function isDemping(req) {
  return Boolean(req.query && req.query.module === 'demping');
}

// module=kaspi-login — баннер «Нужен код» для воркера входа в кабинет Kaspi.
function isKaspiLogin(req) {
  return Boolean(req.query && req.query.module === 'kaspi-login');
}

// module=kaspi-robot — шаблоны, черновики ответов и итог дня для робота чатов Kaspi.
function isKaspiRobot(req) {
  return Boolean(req.query && req.query.module === 'kaspi-robot');
}

// module=priemka — раздел «Приёмка заказов» (предзаказы по дате прибытия).
function isPriemka(req) {
  return Boolean(req.query && req.query.module === 'priemka');
}

// module=ntin — раздел «🏷 NTIN / Штрихкоды» (/api/ntin и /api/ntin/ping переписываются сюда).
function isNtin(req) {
  return Boolean(req.query && req.query.module === 'ntin');
}

// module=sostav — раздел «✂️ Состав заказа» (убрать товар или уменьшить количество в заказе Kaspi).
function isSostav(req) {
  return Boolean(req.query && req.query.module === 'sostav');
}

// module=profit — журнал прибыли: условия заказа фиксируются при его появлении (docs/profit.md).
function isProfit(req) {
  return Boolean(req.query && req.query.module === 'profit');
}

module.exports = protect((req, res) => {
  if (isProfit(req)) return profit.handler(req, res);
  if (isSostav(req)) return sostav.handler(req, res);
  if (isNtin(req)) return ntin.handler(req, res);
  if (isPriemka(req)) return priemka.handler(req, res);
  if (isKaspiRobot(req)) return kaspiRobot.handler(req, res);
  if (isKaspiLogin(req)) return kaspiLogin.handler(req, res);
  if (isDemping(req)) return demping.handler(req, res);
  if (isReviews(req)) return reviews.handler(req, res);
  if (isFlip(req)) return flip.handler(req, res);
  if (isQuality(req)) return quality.handler(req, res);
  if (isConsumables(req)) return consumables.handler(req, res);
  return isAnalytics(req) ? analytics.handler(req, res) : handler(req, res);
}, {
  isPublic: (req) => {
    if (isProfit(req)) return profit.isPublic(req);
    if (isSostav(req)) return sostav.isPublic(req);
    if (isNtin(req)) return ntin.isPublic(req);
    if (isPriemka(req)) return priemka.isPublic(req);
    if (isKaspiRobot(req)) return kaspiRobot.isPublic(req);
    if (isKaspiLogin(req)) return kaspiLogin.isPublic(req);
    if (isDemping(req)) return demping.isPublic(req);
    if (isQuality(req)) return quality.isPublic(req);
    if (isConsumables(req)) return consumables.isPublic(req);
    if (isFlip(req)) return flip.isPublic(req);
    if (isReviews(req)) return reviews.isPublic(req);
    return isAnalytics(req)
      ? analytics.isPublic(req)
      : !req.query || !req.query.op || req.query.op === 'health';
  },
});
