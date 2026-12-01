'use strict';

// «Копирование карточек с МП» — own function (not api/data.js), so a long card step can never be
// cut off together with the background sales refresh of the dashboard. maxDuration: vercel.json.

const cards = require('../lib/cards/handler');
const { protect } = require('../lib/access-guard');

module.exports = protect((req, res) => cards.handler(req, res), { isPublic: cards.isPublic });
