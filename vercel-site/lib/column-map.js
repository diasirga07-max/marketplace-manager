'use strict';

// Single source of truth for spreadsheet/Excel column names.
// Every lookup goes through normalizeHeader(), so headers are matched
// regardless of case, extra spaces, invisible characters, currency signs,
// brackets or other punctuation ("Цена оптовая (₸)" === "цена оптовая").

const COLUMN_MAP = Object.freeze({
  // Google Sheet «Прайс KASPI» (себестоимость)
  catalog: Object.freeze({
    sku: ['Артикул', 'Артикул Kaspi', 'Артикул WB', 'SKU', 'Код товара', 'Код', 'Артикул продавца'],
    name: ['Название', 'Наименование', 'Товар', 'Название товара'],
    cost: ['Цена оптовая', 'Оптовая цена', 'Закупочная цена', 'Закупка', 'Себестоимость', 'Опт'],
    price: ['Цена Kaspi', 'Цена продажи', 'Цена', 'Цена KASPI'],
    category: ['Категория', 'Категория Kaspi'],
    photo: ['_PHOTO_URL_FOR_PRINT', 'Фото', 'Ссылка на фото', 'Фото URL'],
    wbUrl: ['ВБ ссылка', 'WB ссылка', 'Ссылка WB', 'Wildberries ссылка'],
  }),
  // Google Sheet «Прайс KASPI» — поля, которые читает раздел «Демпинг» (только чтение).
  kaspiPrice: Object.freeze({
    sku: ['Артикул'],
    name: ['Название', 'Наименование'],
    cost: ['Цена оптовая', 'Оптовая цена'],
    tax: ['Налог'],
    commission: ['Комиссия Kaspi', 'Комиссия'],
    pack: ['Расходы на упаковку', 'Упаковка'],
    delivery: ['Доставка'],
    ads: ['Цена за рекламу', 'Реклама'],
    basePrice: ['Цена Kaspi округл. до 10', 'Цена Kaspi округл до 10', 'Цена Kaspi округленная до 10'],
    quantity: ['Количество'],
    deliveryDays: ['Дни доставки', 'Дней доставки'],
    kaspiUrl: ['Ссылка товара KASPI', 'Ссылка на товар KASPI', 'Ссылка KASPI'],
    kaspiCode: ['Код товара Kaspi', 'Код Kaspi'],
    photo: ['_PHOTO_URL_FOR_PRINT'],
    category: ['Категория', 'Категория Kaspi', 'Категория товара'],
    lowPrice: ['Низкая цена Kaspi', 'Низкая цена Kaspi ₸'], // «Низкая цена Kaspi (₸)»: скобки отбрасываются
    place: ['Место GRANTS BOOK по цене'], // заголовок встречается дважды — берётся первый
  }),
  // Google Sheet «ДЕМПИНГ» — настройки демпинга по товарам (пишет раздел «Демпинг»).
  demping: Object.freeze({
    sku: ['Артикул'],
    enabled: ['Включён', 'Включен'],
    min: ['Мин. цена', 'Мин цена', 'Минимальная цена'],
    max: ['Макс. цена', 'Макс цена', 'Максимальная цена'],
    step: ['Шаг'],
    lower: ['Снижение'],
    raise: ['Поднятие'],
    price: ['Цена демпинга'],
    place: ['Моё место', 'Мое место'],
    total: ['Всего продавцов'],
    leaderPrice: ['Цена 1 места'],
    leaderName: ['Кто на 1 месте'],
    checkedAt: ['Проверено'],
    status: ['Статус'],
    kaspiCode: ['Код товара Kaspi'],
  }),
  // Excel ActiveOrders (выгрузка активных заказов Kaspi)
  activeOrders: Object.freeze({
    orderCode: ['Номер заказа', '№ заказа', 'Заказ'],
    sku: ['Артикул', 'SKU', 'Код товара'],
    name: ['Название в системе продавца', 'Название товара', 'Товар', 'Наименование'],
    quantity: ['Количество', 'Кол-во', 'Шт'],
    price: ['Сумма', 'Стоимость', 'Цена'],
    status: ['Статус'],
    warehouse: ['Склад передачи', 'Склад', 'Пункт выдачи'],
    date: ['Дата поступления заказа', 'Дата заказа', 'Дата'],
  }),
});

function normalizeHeader(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f​-‏⁠﻿]/g, ' ')
    .toLocaleLowerCase('ru-RU')
    .replace(/ё/g, 'е')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Cyrillic letters that look like Latin ones (А/A, К/K, С/C …). Headers typed with
// a mixed keyboard layout («Ссылка товара КASPI» with a Cyrillic «К») are matched
// by folding both sides to Latin. Used only as a fallback after the exact passes.
const HOMOGLYPHS = Object.freeze({ а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x' });

function foldScripts(normalized) {
  return String(normalized ?? '').replace(/[авекмнорстух]/g, (ch) => HOMOGLYPHS[ch]);
}

const NORMALIZED = Object.freeze(Object.fromEntries(
  Object.entries(COLUMN_MAP).map(([group, fields]) => [
    group,
    Object.freeze(Object.fromEntries(
      Object.entries(fields).map(([field, aliases]) => [field, new Set(aliases.map(normalizeHeader))]),
    )),
  ]),
));

function matchIndex(normalized, aliases, skip) {
  // Exact alias first, then "header starts with alias" (e.g. «Цена оптовая, ₸ (июль)»).
  let index = normalized.findIndex((header, i) => !skip.has(i) && aliases.has(header));
  if (index >= 0) return index;
  index = normalized.findIndex((header, i) =>
    !skip.has(i) && header && [...aliases].some((alias) => alias.length >= 4 && header.startsWith(`${alias} `)),
  );
  return index;
}

function findColumn(headers, group, field, exclude = []) {
  const aliases = NORMALIZED[group] && NORMALIZED[group][field];
  if (!aliases) throw new Error(`Неизвестная колонка ${group}.${field}`);
  const normalized = (Array.isArray(headers) ? headers : []).map(normalizeHeader);
  const skip = new Set(exclude.filter((index) => index >= 0));
  const index = matchIndex(normalized, aliases, skip);
  if (index >= 0) return index;
  // Fallback: the same passes with Cyrillic/Latin look-alike letters folded.
  return matchIndex(normalized.map(foldScripts), new Set([...aliases].map(foldScripts)), skip);
}

function resolveColumns(headers, group) {
  const fields = Object.keys(COLUMN_MAP[group] || {});
  const result = {};
  const used = [];
  for (const field of fields) {
    result[field] = findColumn(headers, group, field, used);
    if (result[field] >= 0) used.push(result[field]);
  }
  return result;
}

module.exports = {
  COLUMN_MAP,
  findColumn,
  foldScripts,
  normalizeHeader,
  resolveColumns,
};
