'use strict';

// «🏷 NTIN / Штрихкоды» сайта: список товаров кабинета Kaspi со штрихкодами.
// В Kaspi Shop API нет списка товаров со штрихкодами, поэтому воркер открывает в кабинете раздел «Товары»
// и перехватывает XHR, которым страница загружает список. В ответе ищется массив товаров: поле артикула
// (sku / merchantSku / masterSku / code …) и поле штрихкода (barcode / ntin / gtin / ean …).
// Нашли — тот же запрос повторяется внутри страницы кабинета (с её куками) для следующих страниц.
// Не нашли поле штрихкода — ответ { field: '' , sample }: какие XHR были и какие у них ключи,
// сайт тогда берёт товары из «Прайс KASPI».
//
// Сначала — файл «Скачать файл с артикулами моих товаров» со страницы «Штрихкоды» (#/barcodes/upload): там все
// товары магазина и их штрихкоды; не вышло — перехват XHR раздела «Товары» (ниже).
// GET /products-barcodes → { field, items:[{ sku, name, barcode|null, kaspiUrl, imageUrl }], pages, source, sample, fileError }

const SKU_KEYS = ['sku', 'merchantSku', 'masterSku', 'merchantProductCode', 'offerSku', 'vendorCode', 'article', 'code'];
const BARCODE_RE = /^(barcode|barCode|barcodes|ntin|gtin|ean|ean13|nctBarcode|nctCode|nkt|nktCode|productBarcode)$/i;
const NAME_KEYS = ['name', 'title', 'productName', 'model', 'masterProductName'];
const URL_KEYS = ['shopLink', 'productUrl', 'url', 'link'];
const IMAGE_KEYS = ['imageUrl', 'image', 'primaryImage', 'img', 'photo', 'previewImage'];
const { barcodeRows, readXlsx } = require('./xlsx-read');

const MAX_PAGES = 200;
const BARCODES_ROUTE = '#/barcodes/upload';
const FILE_BUTTON = /Скачать файл с артикулами/i;
const PAGE_KEYS = ['page', 'p', 'pageNumber', 'page[number]', 'pageNo'];
const OFFSET_KEYS = ['offset', 'from', 'start'];
const SIZE_KEYS = ['l', 'limit', 'size', 'pageSize', 'page[size]', 'count', 'per_page', 'perPage'];
const BIG_PAGE = 100;
const PAGE_WAIT_MS = 25_000;

// Все массивы объектов внутри JSON (до глубины 4).
function arraysIn(value, depth = 0, path = '', out = []) {
  if (depth > 4 || value == null) return out;
  if (Array.isArray(value)) {
    if (value.length && value.every((x) => x && typeof x === 'object' && !Array.isArray(x))) out.push({ path, list: value });
    return out;
  }
  if (typeof value === 'object') for (const [k, v] of Object.entries(value)) arraysIn(v, depth + 1, path ? `${path}.${k}` : k, out);
  return out;
}

// Поля одного объекта, включая вложенные на 1 уровень (offer.sku, product.barcode …).
function flat(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k2, v2] of Object.entries(v)) { if (!(k2 in out) && (v2 == null || typeof v2 !== 'object')) out[k2] = v2; out[`${k}.${k2}`] = v2; }
    else out[k] = v;
  }
  return out;
}

function firstKey(keys, sample, test = () => true) {
  for (const k of keys) if (Object.prototype.hasOwnProperty.call(sample, k) && test(sample[k])) return k;
  return '';
}

function barcodeValue(v) {
  if (v == null || v === '') return null;
  if (Array.isArray(v)) { const first = v.find((x) => x != null && x !== ''); return first == null ? null : barcodeValue(typeof first === 'object' ? (first.barcode || first.code || first.value) : first); }
  if (typeof v === 'object') return barcodeValue(v.barcode || v.code || v.value);
  const s = String(v).trim();
  return /^\d{8,14}$/.test(s) ? s : null;
}

// JSON ответа → { items, skuKey, barcodeKey, path } | null, если это не список товаров.
function analyze(json) {
  let best = null;
  for (const { path, list } of arraysIn(json)) {
    const samples = list.slice(0, 20).map(flat);
    const keys = new Set(samples.flatMap((s) => Object.keys(s)));
    const skuKey = SKU_KEYS.find((k) => keys.has(k) || keys.has(`offer.${k}`) || keys.has(`product.${k}`)) || '';
    if (!skuKey) continue;
    const barcodeKey = [...keys].find((k) => BARCODE_RE.test(k.split('.').pop())) || '';
    const score = list.length + (barcodeKey ? 10_000 : 0);
    if (!best || score > best.score) best = { path, list, skuKey, barcodeKey, keys: [...keys].slice(0, 60), score };
  }
  if (!best) return null;
  const items = best.list.map((raw) => {
    const f = flat(raw);
    const sku = String(f[best.skuKey] ?? f[`offer.${best.skuKey}`] ?? f[`product.${best.skuKey}`] ?? '').trim();
    const name = String(f[firstKey(NAME_KEYS, f)] || '');
    const link = String(f[firstKey(URL_KEYS, f)] || '');
    const image = String(f[firstKey(IMAGE_KEYS, f)] || '');
    return {
      sku,
      name,
      barcode: best.barcodeKey ? barcodeValue(f[best.barcodeKey]) : null,
      kaspiUrl: link ? (/^https?:/i.test(link) ? link : `https://kaspi.kz/shop${link.startsWith('/') ? '' : '/'}${link.replace(/^\/shop/, '')}`) : '',
      imageUrl: /^https?:/i.test(image) ? image : '',
    };
  }).filter((x) => x.sku);
  return { items, skuKey: best.skuKey, barcodeKey: best.barcodeKey, path: best.path, keys: best.keys };
}

// Следующая страница того же запроса: номер страницы (page / p / pageNumber / page[number]) + 1, или offset = pageIndex × pageSize.
function nextPageUrl(url, pageIndex, pageSize) {
  const u = new URL(url);
  for (const k of PAGE_KEYS) {
    if (u.searchParams.has(k)) { u.searchParams.set(k, String(Number(u.searchParams.get(k)) + 1)); return u.toString(); }
  }
  for (const k of OFFSET_KEYS) {
    if (u.searchParams.has(k)) { u.searchParams.set(k, String(pageIndex * pageSize)); return u.toString(); }
  }
  return '';
}

// Тот же первый запрос, но с большим размером страницы (l / limit / size …), чтобы страниц было меньше.
// Номер страницы / offset не трогаются. Нет такого параметра — ''.
function biggerPageUrl(url, size = BIG_PAGE) {
  const u = new URL(url);
  const k = SIZE_KEYS.find((x) => u.searchParams.has(x));
  if (!k || Number(u.searchParams.get(k)) >= size) return '';
  u.searchParams.set(k, String(size));
  return u.toString();
}

// Заголовки исходного XHR для повтора из Node: без тех, что браузер / Playwright ставят сам.
function replayHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (/^(cookie|host|content-length|connection|accept-encoding|:.*)$/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

// Выполняется в странице кабинета: тот же запрос с куками страницы (запасной путь).
async function pageFetch([url, method, body, headers]) {
  const r = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json, text/plain, */*', ...(headers || {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body || undefined });
  return { status: r.status, text: await r.text() };
}

// Повтор XHR кабинета: сначала из Node через context.request (куки кабинета + заголовки исходного запроса,
// в том числе X-Auth-Version — без него mc.shop.kaspi.kz отвечает 401), потом внутри страницы.
async function replay(page, { url, method, body, headers }) {
  const h = replayHeaders(headers);
  let first = null;
  try {
    const ctx = page.context();
    if (ctx && ctx.request && typeof ctx.request.fetch === 'function') {
      const res = await ctx.request.fetch(url, { method, headers: h, data: method === 'GET' ? undefined : body, timeout: 30_000, failOnStatusCode: false });
      first = { status: res.status(), text: await res.text() };
      if (first.status === 200) return first;
    }
  } catch (error) { first = { status: 0, text: '', error: String((error && error.message) || error).split('\n')[0] }; }
  const inPage = await page.evaluate(pageFetch, [url, method, method === 'GET' ? '' : body, h]).catch((error) => ({ status: 0, text: '', error: String((error && error.message) || error).split('\n')[0] }));
  return inPage.status === 200 || !first ? inPage : first;
}

// Основной способ: «Штрихкоды» кабинета (#/barcodes/upload) → «Скачать файл с артикулами моих товаров» —
// Excel со всеми товарами магазина: «Артикул» и «Штрихкод» (пусто — штрихкода нет).
// Файл ловится любым из путей: download на этой странице или в новой вкладке; ответ XHR/перехода с xlsx;
// JSON со ссылкой на файл (скачивается с куками кабинета). Не поймали — в ошибке перечислены ответы
// после нажатия (адрес без параметров, статус, тип), чтобы было видно, как кабинет отдаёт файл.
const FILE_CT = /spreadsheet|excel|octet-stream|application\/zip/i;

function fileLinkIn(value, depth = 0) {
  if (depth > 4 || value == null) return '';
  if (typeof value === 'string') return /^https?:\/\//i.test(value) && /xlsx|xls|download|file|export|report/i.test(value) ? value : '';
  if (typeof value === 'object') for (const v of Object.values(value)) { const f = fileLinkIn(v, depth + 1); if (f) return f; }
  return '';
}

const short = (url) => String(url || '').replace(/[?#].*$/, '').slice(0, 120);

async function fromBarcodesFile(page, base) {
  const ctx = typeof page.context === 'function' ? page.context() : null;
  let clickedAt = 0;
  let file = null;
  let link = '';
  const after = [];
  const downloads = [];
  const onResponse = async (response) => {
    try {
      const ct = String(response.headers()['content-type'] || '');
      if (clickedAt && after.length < 12) after.push(`${response.status()} ${short(response.url())} ${ct.split(';')[0]}`);
      if (FILE_CT.test(ct) || /\.xlsx?(\?|$)/i.test(response.url())) { const b = await response.body(); if (b && b.length > 100) file = b; }
      else if (clickedAt && /json/i.test(ct) && !link) link = fileLinkIn(await response.json().catch(() => null));
    } catch { /* ответ недоступен */ }
  };
  const onDownload = (d) => downloads.push(d);
  const onPage = (p) => { p.on('response', onResponse); p.on('download', onDownload); };
  page.on('response', onResponse);
  page.on('download', onDownload);
  if (ctx && typeof ctx.on === 'function') ctx.on('page', onPage);
  try {
    await page.goto(base + BARCODES_ROUTE, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
    const button = page.getByText(FILE_BUTTON).first();
    await button.waitFor({ state: 'visible', timeout: PAGE_WAIT_MS }).catch(() => { throw new Error('на странице «Штрихкоды» нет кнопки «Скачать файл с артикулами моих товаров»'); });
    const download = page.waitForEvent('download', { timeout: 45_000 }).catch(() => null);
    clickedAt = Date.now();
    await button.click();
    // Ждём download здесь или в новой вкладке, xlsx в ответах или ссылку на файл.
    let d = null;
    for (const until = Date.now() + 45_000; Date.now() < until;) {
      d = downloads[0] || null;
      if (d || file || link) break;
      d = await Promise.race([download, new Promise((r) => setTimeout(() => r(null), 500))]);
      if (d) break;
    }
    let buffer = file;
    if (!buffer && d) {
      const stream = await d.createReadStream();
      if (stream) { const parts = []; for await (const chunk of stream) parts.push(chunk); buffer = Buffer.concat(parts); }
    }
    if (!buffer && link && ctx && ctx.request) {
      const res = await ctx.request.get(link, { timeout: 60_000, failOnStatusCode: false });
      if (res.status() === 200) buffer = await res.body();
      else after.push(`ссылка на файл: HTTP ${res.status()} ${short(link)}`);
    }
    if (!buffer) throw new Error(`файл с артикулами не скачался; ответы после нажатия: ${after.join('; ') || 'нет'}`);
    const items = barcodeRows(readXlsx(buffer)).map((x) => ({ sku: x.sku, name: '', barcode: x.barcode, kaspiUrl: '', imageUrl: '' }));
    if (!items.length) throw new Error('в файле нет товаров');
    return items;
  } finally {
    page.off('response', onResponse);
    page.off('download', onDownload);
    if (ctx && typeof ctx.off === 'function') ctx.off('page', onPage);
  }
}

function createProductsBarcodes({ withCabinetPage, cabinetUrl, log, maxPages = MAX_PAGES }) {
  const base = String(cabinetUrl || 'https://kaspi.kz/mc/').replace(/#.*$/, '');
  const routes = ['#/products/active/1', '#/products/ACTIVE/1', '#/products', '#/offers'];

  return function productsBarcodes() {
    return withCabinetPage(async (page) => {
      let fileError = '';
      try {
        const items = await fromBarcodesFile(page, base);
        log && log.info && log.info(`Товары кабинета (файл штрихкодов): ${items.length}, без штрихкода ${items.filter((x) => !x.barcode).length}`);
        return { field: 'barcode', items, pages: 1, stop: 'файл', source: BARCODES_ROUTE };
      } catch (error) {
        fileError = String((error && error.message) || error).split('\n')[0].slice(0, 900);
        log && log.warn && log.warn(`Файл штрихкодов не получен: ${fileError} — пробую раздел «Товары»`);
      }
      const seen = [];
      const handler = async (response) => {
        try {
          const req = response.request();
          if (!['xhr', 'fetch'].includes(req.resourceType())) return;
          const ct = String(response.headers()['content-type'] || '');
          if (!/json/i.test(ct)) return;
          const json = await response.json().catch(() => null);
          if (!json) return;
          seen.push({ url: response.url(), method: req.method(), body: req.postData() || '', headers: req.headers(), json, status: response.status() });
        } catch { /* ответ уже недоступен */ }
      };
      page.on('response', handler);
      let found = null;
      try {
        for (const route of routes) {
          seen.length = 0;
          await page.goto(base + route, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
          await page.waitForLoadState('networkidle', { timeout: PAGE_WAIT_MS }).catch(() => {});
          await page.waitForTimeout(1500);
          const hits = seen.map((s) => ({ ...s, a: analyze(s.json) })).filter((s) => s.a && s.a.items.length);
          hits.sort((x, y) => (y.a.barcodeKey ? 1 : 0) - (x.a.barcodeKey ? 1 : 0) || y.a.items.length - x.a.items.length);
          if (hits.length) { found = hits[0]; break; }
        }
      } finally {
        page.off('response', handler);
      }
      const sample = seen.slice(0, 12).map((s) => { const a = analyze(s.json); return { url: s.url.replace(/([?&](?:_m|m|merchantUid)=)[^&]+/g, '$1…'), method: s.method, status: s.status, path: a ? a.path : '', keys: a ? a.keys.slice(0, 30) : Object.keys(s.json || {}).slice(0, 30) }; });
      if (!found) return { field: '', items: [], pages: 0, sample, fileError, error: `Не найден список товаров в кабинете (файл штрихкодов: ${fileError})` };
      let first = found.a;
      let stop = '';
      // Первая страница крупнее (l=100 …), если Kaspi это принимает; нет — остаётся исходная.
      if (found.method === 'GET') {
        const big = biggerPageUrl(found.url);
        if (big) {
          const res = await replay(page, { url: big, method: 'GET', headers: found.headers });
          let a = null;
          try { a = res.status === 200 ? analyze(JSON.parse(res.text)) : null; } catch { a = null; }
          if (a && a.items.length > first.items.length) { first = a; found.url = big; }
        }
      }
      const items = [...first.items];
      const pageSize = first.items.length;
      let pages = 1;
      // Остальные страницы — тем же запросом.
      for (let i = 1; i < maxPages && pageSize > 0; i += 1) {
        let url = '';
        let body = found.body;
        if (found.method === 'GET') url = nextPageUrl(found.url, i, pageSize);
        else if (body) {
          try {
            const j = JSON.parse(body);
            const k = PAGE_KEYS.find((x) => x in j);
            if (k) { j[k] = Number(j[k]) + 1; body = JSON.stringify(j); found.body = body; url = found.url; }
            else if ('offset' in j) { j.offset = i * pageSize; body = JSON.stringify(j); url = found.url; }
          } catch { url = ''; }
        }
        if (!url) { stop = 'нет параметра страницы в запросе'; break; }
        const res = await replay(page, { url, method: found.method, body, headers: found.headers });
        if (res.status !== 200) { stop = `страница ${i + 1}: HTTP ${res.status}${res.error ? ` ${res.error}` : ''}`; break; }
        let json = null;
        try { json = JSON.parse(res.text); } catch { stop = `страница ${i + 1}: не JSON`; break; }
        const a = analyze(json);
        if (!a || !a.items.length) { stop = 'конец списка'; break; }
        const before = items.length;
        const known = new Set(items.map((x) => x.sku));
        for (const it of a.items) if (!known.has(it.sku)) items.push(it);
        pages += 1;
        if (items.length === before) { stop = 'страница повторилась'; break; }
        if (a.items.length < pageSize) { stop = 'конец списка'; break; }
        if (found.method === 'GET') found.url = url;
      }
      const source = found.url.replace(/([?&](?:_m|m|merchantUid)=)[^&]+/g, '$1…');
      log && log.info && log.info(`Товары кабинета: ${items.length} (страниц ${pages}, ${stop || 'лимит страниц'}), поле штрихкода: ${first.barcodeKey || 'нет'}`);
      return { field: first.barcodeKey, items, pages, stop, source, fileError, sample: first.barcodeKey ? undefined : sample };
    });
  };
}

module.exports = { analyze, barcodeValue, biggerPageUrl, createProductsBarcodes, nextPageUrl, pageFetch, replayHeaders };
