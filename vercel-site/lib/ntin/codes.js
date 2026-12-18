'use strict';

// «🏷 NTIN / Штрихкоды»: проверка кодов. Чистые функции, без сети.
//   EAN-13 (GTIN-13, ISBN-13, NTIN): первые 12 цифр × 1 и × 3 по очереди, сумма, (10 − сумма mod 10) mod 10.
//   NTIN — 13 цифр с той же контрольной цифрой (у НКТ начинается с 0200…).

const isbn = require('../cards/isbn');

function digits(value) {
  return String(value == null ? '' : value).replace(/\D/g, '');
}

function checkDigit(d12) {
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += Number(d12[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}

// Ровно 13 цифр с правильной контрольной цифрой.
function validEan13(value) {
  const d = String(value == null ? '' : value).trim();
  return /^\d{13}$/.test(d) && checkDigit(d.slice(0, 12)) === Number(d[12]);
}

// Любая запись кода → 13 цифр (EAN-13) или ''. ISBN-10 переводится в ISBN-13.
function toEan13(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  const d = digits(raw);
  if (d.length === 13 && validEan13(d)) return d;
  const fromIsbn = isbn.normalize(raw);
  return fromIsbn || '';
}

// Сгенерированные разделом «Копирование карточек» ISBN Казахстана (978-601-…, lib/cards/isbn.js generate) — НЕ настоящие:
// их нельзя передавать в НКТ как gtin. Но у настоящих казахстанских книг ISBN тоже 978-601-…, поэтому:
//   generated — множество ISBN, которые выдал раздел карточек (GB_Cards, isbnSource = 'generated'): они отбрасываются всегда;
//   если этот список прочитать не удалось (generated = null), 978-601 с нашей же карточки Kaspi (source = 'kaspi')
//   считается подозрительным и тоже отбрасывается; с WB (оригинальная карточка издателя) — принимается.
function isKzIsbn(code) {
  return /^978601\d{7}$/.test(String(code || ''));
}

function realIsbn(value, { generated = null, source = '' } = {}) {
  const code = toEan13(value);
  if (!code || !/^97[89]/.test(code)) return '';
  if (generated && generated.has(code)) return '';
  if (!generated && isKzIsbn(code) && source === 'kaspi') return '';
  return code;
}

function validNtin(value) {
  return validEan13(value);
}

// Штрихкод для Kaspi: 8–14 символов (иначе Kaspi ответит INCORRECT_BARCODE).
function kaspiBarcodeOk(value) {
  return /^\d{8,14}$/.test(String(value || ''));
}

module.exports = { checkDigit, digits, isKzIsbn, kaspiBarcodeOk, realIsbn, toEan13, validEan13, validNtin };
