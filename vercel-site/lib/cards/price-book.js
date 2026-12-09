'use strict';

// «Прайс KASPI» для «Kaspi → Flip»: артикул и цена Kaspi (колонка N «Цена Kaspi округл. до 10») по артикулу
// или по коду товара Kaspi (колонка «Код товара Kaspi» или число в конце ссылки Kaspi).
// Источник — общий кэш каталога «Демпинга» (lib/demping/catalog.js: память → Runtime Cache → Google Sheets,
// столбцы ищутся по заголовкам). Если каталог недоступен — цена по артикулу читается прямо из A:N (price.priceForSku).

const price = require('./price');

const norm = (s) => String(s == null ? '' : s).trim().toUpperCase();

function catalogModule() {
  return require('../demping/catalog'); // lazy: тянет Google Sheets только когда нужен
}

// → [{ sku, name, basePrice, kaspiCode }]
async function products() {
  const catalog = catalogModule();
  const { entry } = await catalog.get();
  return catalog.view(entry).products;
}

// { sku } или { kaspiCode } → { sku, name, basePrice, kaspiCode } | null
async function find({ sku = '', kaspiCode = '' } = {}) {
  const wantSku = norm(sku);
  const wantCode = String(kaspiCode || '').trim();
  if (!wantSku && !wantCode) return null;
  let list = null;
  try {
    list = await products();
  } catch (error) {
    if (!wantSku) throw error;
    const basePrice = await price.priceForSku(wantSku);
    return basePrice ? { sku: wantSku, name: '', basePrice, kaspiCode: '' } : null;
  }
  const hit = (wantSku && list.find((p) => norm(p.sku) === wantSku)) || (wantCode && list.find((p) => String(p.kaspiCode) === wantCode)) || null;
  return hit ? { sku: hit.sku, name: hit.name || '', basePrice: Number(hit.basePrice) || null, kaspiCode: hit.kaspiCode || '' } : null;
}

module.exports = { find };
