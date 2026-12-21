'use strict';

// «🏷 NTIN / Штрихкоды» сайта: запись штрихкодов в Kaspi через кабинет продавца —
// страница «Штрихкоды» (#/barcodes/upload) → Excel «Артикул | Штрихкод» → «Загрузить».
// Это тот же путь, что вручную в кабинете; API Kaspi (/shop/api/v2/nct) не нужен.
//
// POST /barcodes-upload { items: [{ sku, barcode }] } →
//   { uploaded: n, status, responses: ['200 …/upload application/json'], message, result }
// Итог по каждому товару Kaspi сообщает не сразу: сайт сверяет его по следующему файлу артикулов
// (у товара появился этот штрихкод → «Готово»).

const { writeXlsx } = require('./xlsx-write');

const ROUTE = '#/barcodes/upload';
const UPLOAD_BUTTON = /^\s*Загрузить\s*$/i;
const MAX_ITEMS = 5000;
const MESSAGE_RE = /(успешно|загружен|ошибк|не\s+найден|неверн|не\s+удалось|обработ|принят)/i;

const short = (url) => String(url || '').replace(/[?#].*$/, '').slice(0, 120);
// Ответ именно на загрузку файла (страница шлёт и другие POST — аналитика, уведомления).
const UPLOAD_URL = /upload|barcode|import|file|excel/i;
const RETRY_429_MS = 20_000;

// Из всех POST-ответов с JSON — ответ на загрузку; если такого нет — первый.
function pickResult(results) {
  return results.find((r) => UPLOAD_URL.test(r.url)) || results[0] || null;
}

function validItems(items) {
  if (!Array.isArray(items) || !items.length) throw Object.assign(new Error('Нет товаров для загрузки'), { status: 400 });
  if (items.length > MAX_ITEMS) throw Object.assign(new Error(`Не больше ${MAX_ITEMS} товаров за раз`), { status: 400 });
  const out = [];
  const seen = new Set();
  for (const x of items) {
    const sku = String((x && x.sku) || '').trim();
    const barcode = String((x && x.barcode) || '').replace(/\s+/g, '');
    if (!sku || sku.length > 100 || !/^\d{8,14}$/.test(barcode)) throw Object.assign(new Error(`Неверная строка: ${sku.slice(0, 40)} / ${barcode.slice(0, 20)}`), { status: 400 });
    if (seen.has(sku)) continue;
    seen.add(sku);
    out.push({ sku, barcode });
  }
  return out;
}

function createBarcodesUpload({ withCabinetPage, cabinetUrl, log, waitMs = 60_000 }) {
  const base = String(cabinetUrl || 'https://kaspi.kz/mc/').replace(/#.*$/, '');

  async function upload(body) {
    const items = validItems(body && body.items);
    const file = writeXlsx([['Артикул', 'Штрихкод (от 8 до 14 цифр)'], ...items.map((x) => [x.sku, x.barcode])]);
    return withCabinetPage(async (page) => {
      const responses = [];
      const results = [];
      let clicked = false;
      const onResponse = async (response) => {
        try {
          if (!clicked) return;
          const req = response.request();
          if (!['xhr', 'fetch'].includes(req.resourceType())) return;
          const ct = String(response.headers()['content-type'] || '');
          if (responses.length < 10) responses.push(`${response.status()} ${req.method()} ${short(response.url())} ${ct.split(';')[0]}`);
          if (req.method() !== 'GET' && /json/i.test(ct) && results.length < 10) {
            const j = await response.json().catch(() => null);
            if (j != null) results.push({ status: response.status(), url: short(response.url()), body: JSON.stringify(j).slice(0, 1500) });
          }
        } catch { /* ответ недоступен */ }
      };
      page.on('response', onResponse);
      try {
        await page.goto(base + ROUTE, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
        const input = page.locator('input[type="file"]').first();
        await input.waitFor({ state: 'attached', timeout: 25_000 }).catch(() => { throw new Error('на странице «Штрихкоды» нет поля загрузки файла'); });
        await input.setInputFiles({ name: 'barcodes.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: file });
        const button = page.getByRole('button', { name: UPLOAD_BUTTON }).first();
        await button.waitFor({ state: 'visible', timeout: 15_000 });
        for (let i = 0; i < 20 && !(await button.isEnabled().catch(() => false)); i += 1) await page.waitForTimeout(500);
        if (!(await button.isEnabled().catch(() => false))) throw new Error('кнопка «Загрузить» не стала активной после выбора файла');
        const send = async () => {
          results.length = 0;
          clicked = true;
          await button.click();
          for (const until = Date.now() + waitMs; Date.now() < until && !results.some((r) => UPLOAD_URL.test(r.url));) await page.waitForTimeout(500);
          await page.waitForTimeout(1500);
          return pickResult(results);
        };
        let result = await send();
        if (result && result.status === 429) {
          // Kaspi: «Limit exceeded» — одна повторная попытка через 20 с (файл тот же).
          log && log.info && log.info('Кабинет ответил 429 на загрузку штрихкодов — повтор через 20 с');
          clicked = false;
          await page.waitForTimeout(RETRY_429_MS);
          await input.setInputFiles({ name: 'barcodes.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: file }).catch(() => {});
          for (let i = 0; i < 20 && !(await button.isEnabled().catch(() => false)); i += 1) await page.waitForTimeout(500);
          if (await button.isEnabled().catch(() => false)) result = await send();
        }
        const text = await page.locator('body').innerText().catch(() => '');
        const message = String(text || '').split('\n').map((s) => s.trim()).filter((s) => s && s.length < 300 && MESSAGE_RE.test(s)).slice(0, 6).join(' | ');
        const ok = Boolean(result && result.status < 400);
        log && log.info && log.info(`Загрузка штрихкодов в кабинет: ${items.length} строк, ответ ${result ? result.status : 'нет'}${message ? `, «${message.slice(0, 200)}»` : ''}`);
        return { uploaded: items.length, accepted: ok, status: result ? result.status : 0, result: result ? result.body : '', url: result ? result.url : '', responses, message };
      } finally {
        page.off('response', onResponse);
      }
    });
  }
  upload.maxBody = 1024 * 1024;
  return upload;
}

module.exports = { createBarcodesUpload, pickResult, validItems };
