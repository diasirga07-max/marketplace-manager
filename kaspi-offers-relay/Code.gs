/**
 * GRANTS BOOK · ретранслятор Kaspi: цены для «Демпинга» и карточки товаров для «Kaspi → Flip».
 *
 * Витрина Kaspi не отвечает на запросы с серверов Vercel (AWS): POST → 405, GET → 429.
 * С серверов Google ответ приходит, поэтому сайт отправляет сюда пачку кодов товаров,
 * а скрипт сам спрашивает Kaspi и возвращает ответы как есть.
 *
 * Запрос (POST, JSON):  {"secret":"…","codes":["166628759", …],"cityId":"710000000","budgetMs":80000}
 * Ответ:                {"ok":true,"cityId":"…","ms":1234,"results":[{"code":"…","status":200,"ms":255,"body":"…"}]}
 *                       ms у кода — сколько он занял (с паузой и повтором после 429);
 *                       retried:true, firstStatus:429 — был повтор; skipped:true — не успели запросить.
 * Ошибка:               {"ok":false,"error":"forbidden"}  (веб-приложение всегда отвечает HTTP 200)
 *
 * Скорость: несколько запросов разом (fetchAll) Kaspi обслуживает по 40–60 с на 5 кодов, а один
 * запрос — за доли секунды. Поэтому коды запрашиваются по одному, с паузой 200 мс между ними.
 * Ответ 429 (слишком часто) — пауза 2 с и один повтор. Каждый запрос пишется в журнал:
 * console.log(код, HTTP-статус, мс) — «Выполнения» → строка запуска.
 * Таймаут UrlFetchApp задать нельзя, поэтому сайт присылает budgetMs (на 10 с меньше своего
 * таймаута): когда время выходит, оставшиеся коды не запрашиваются и возвращаются со skipped:true —
 * сайт получает то, что успели, а не обрывает запрос целиком.
 *
 * Проверка без сайта: выберите функцию testOneCode вверху редактора и нажмите «Выполнить» —
 * в журнале будет время и ответ Kaspi по коду 166628759.
 *
 * Режимы (поле action; без него — цены, как раньше):
 *   {"secret":"…","action":"product","codes":["166628759"],"budgetMs":25000}
 *       → GET страницы товара https://kaspi.kz/shop/p/-{код}/ (до 5 кодов); body — HTML как есть,
 *         разбирает его сайт (vercel-site/lib/cards/kaspi-card.js). Проверка: функция testProduct.
 *   {"secret":"…","action":"image","urls":["https://resources.cdn-kaspi.kz/img/m/p/…jpg"]}
 *       → фото с CDN Kaspi (до 10 ссылок, только resources.cdn-kaspi.kz, до 8 МБ каждое):
 *         results: [{url, status, ms, contentType, base64}] — если CDN не пускает серверы Vercel.
 *   Ответ 429 — пауза 2 с и один повтор, пауза 200 мс между запросами, budgetMs — как у цен.
 *
 * Ключ задаётся константой в secretMatches (внизу файла) — то же значение, что KASPI_RELAY_SECRET в Vercel.
 */

const MAX_CODES = 50;              // кодов в одном запросе от сайта (сайт присылает по 5)
const PAUSE_MS = 200;              // пауза между запросами к Kaspi
const RETRY_429_MS = 2000;         // после ответа 429 — пауза и один повтор
const DEFAULT_BUDGET_MS = 75000;   // если сайт не прислал budgetMs
const MAX_BUDGET_MS = 300000;      // Apps Script обрывает выполнение через 6 минут
const DEFAULT_CITY = '710000000';  // Астана; Алматы — 750000000
const TEST_CODE = '166628759';     // для testOneCode и testProduct
const MAX_PRODUCT_CODES = 5;       // режим product: страниц товара за один вызов
const MAX_IMAGE_URLS = 10;         // режим image: фото за один вызов
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_URL_RE = /^https:\/\/resources\.cdn-kaspi\.kz\/[^\s"'<>]+$/;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function doPost(e) {
  const started = Date.now();
  let input;
  try {
    input = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return reply({ ok: false, error: 'bad json' });
  }
  if (!secretMatches(input && input.secret)) return reply({ ok: false, error: 'forbidden' });

  const action = String((input && input.action) || '').trim();
  if (action === 'product') return reply(productMode(input, started));
  if (action === 'image') return reply(imageMode(input, started));
  if (action && action !== 'offers') return reply({ ok: false, error: 'unknown action' });

  const cityId = /^\d{6,12}$/.test(String(input.cityId || '')) ? String(input.cityId) : DEFAULT_CITY;
  const codes = (Array.isArray(input.codes) ? input.codes : [])
    .map((code) => String(code).trim())
    .filter((code, i, all) => /^\d{3,15}$/.test(code) && all.indexOf(code) === i);
  if (!codes.length) return reply({ ok: false, error: 'no codes' });
  if (codes.length > MAX_CODES) return reply({ ok: false, error: `too many codes (max ${MAX_CODES})` });

  const deadline = started + budgetOf(input.budgetMs);
  const results = [];
  for (let i = 0; i < codes.length; i += 1) {
    if (i > 0) {
      if (Date.now() + PAUSE_MS >= deadline) {
        // Время вышло: остальные коды не запрашиваем, сайт решит, что с ними делать.
        const left = codes.slice(i);
        console.log(`не успели: ${left.length} кодов (${left.join(', ')})`);
        left.forEach((code) => results.push({ code, status: 0, ms: 0, body: '', skipped: true, error: `не успел за ${Math.round((deadline - started) / 1000)} с` }));
        break;
      }
      Utilities.sleep(PAUSE_MS);
    }
    results.push(fetchCode(codes[i], cityId, deadline));
  }
  return reply({ ok: true, cityId, ms: Date.now() - started, results });
}

// Один код: запрос, при 429 — пауза 2 с и один повтор (если успеваем).
function fetchCode(code, cityId, deadline) {
  return withRetry(code, () => fetchOnce(code, cityId), deadline, (res) => ({ code, body: res.body }));
}

// label — что писать в журнал; once() → {status, ms, …}; shape(res) — поля ответа сайту.
function withRetry(label, once, deadline, shape) {
  const started = Date.now();
  let res = once();
  console.log(label, res.status, res.ms);
  let retried = false;
  if (res.status === 429 && Date.now() + RETRY_429_MS < deadline) {
    Utilities.sleep(RETRY_429_MS);
    res = once();
    console.log(label, res.status, res.ms, 'повтор после 429');
    retried = true;
  }
  const item = shape(res);
  item.status = res.status;
  item.ms = Date.now() - started;
  if (retried) {
    item.retried = true;
    item.firstStatus = 429;
  }
  if (res.error) item.error = res.error;
  return item;
}

function fetchOnce(code, cityId) {
  return fetchText(kaspiRequest(code, cityId));
}

function fetchText(req) {
  const started = Date.now();
  try {
    const response = UrlFetchApp.fetch(req.url, req);
    return { status: response.getResponseCode(), body: response.getContentText(), ms: Date.now() - started };
  } catch (err) {
    return { status: 0, body: '', ms: Date.now() - started, error: String((err && err.message) || err).slice(0, 200) };
  }
}

// Общий цикл режимов: по одному, пауза между запросами, остаток после дедлайна — skipped.
function eachUntil(items, deadline, started, run, skip) {
  const results = [];
  for (let i = 0; i < items.length; i += 1) {
    if (i > 0) {
      if (Date.now() + PAUSE_MS >= deadline) {
        const left = items.slice(i);
        console.log(`не успели: ${left.length}`);
        left.forEach((x) => results.push(skip(x, `не успел за ${Math.round((deadline - started) / 1000)} с`)));
        break;
      }
      Utilities.sleep(PAUSE_MS);
    }
    results.push(run(items[i]));
  }
  return results;
}

// ===== режим product: страницы товаров Kaspi для «Kaspi → Flip» =====
function productMode(input, started) {
  const codes = cleanCodes(input.codes);
  if (!codes.length) return { ok: false, error: 'no codes' };
  if (codes.length > MAX_PRODUCT_CODES) return { ok: false, error: `too many codes (max ${MAX_PRODUCT_CODES})` };
  const deadline = started + budgetOf(input.budgetMs);
  const results = eachUntil(codes, deadline, started,
    (code) => withRetry(code, () => fetchText(productRequest(code)), deadline, (res) => ({ code, body: res.body })),
    (code, error) => ({ code, status: 0, ms: 0, body: '', skipped: true, error }));
  return { ok: true, action: 'product', ms: Date.now() - started, results };
}

function productRequest(code) {
  return {
    url: `https://kaspi.kz/shop/p/-${code}/`,
    method: 'get',
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'ru-RU,ru;q=0.9',
      'User-Agent': USER_AGENT,
    },
    muteHttpExceptions: true,
    followRedirects: true,
  };
}

// ===== режим image: фото с CDN Kaspi (base64) =====
function imageMode(input, started) {
  const urls = (Array.isArray(input.urls) ? input.urls : [])
    .map((url) => String(url).trim())
    .filter((url, i, all) => IMAGE_URL_RE.test(url) && all.indexOf(url) === i);
  if (!urls.length) return { ok: false, error: 'no urls' };
  if (urls.length > MAX_IMAGE_URLS) return { ok: false, error: `too many urls (max ${MAX_IMAGE_URLS})` };
  const deadline = started + budgetOf(input.budgetMs);
  const results = eachUntil(urls, deadline, started,
    (url) => withRetry(url.split('/').pop(), () => fetchImage(url), deadline, (res) => {
      const item = { url, contentType: res.contentType || '', base64: '' };
      if (res.status === 200 && res.bytes) {
        if (res.bytes.length > MAX_IMAGE_BYTES) item.error = 'too large';
        else item.base64 = Utilities.base64Encode(res.bytes);
      }
      return item;
    }),
    (url, error) => ({ url, status: 0, ms: 0, contentType: '', base64: '', skipped: true, error }));
  return { ok: true, action: 'image', ms: Date.now() - started, results };
}

function fetchImage(url) {
  const started = Date.now();
  try {
    const response = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: { Accept: 'image/*', 'User-Agent': USER_AGENT },
      muteHttpExceptions: true,
      followRedirects: true,
    });
    const status = response.getResponseCode();
    const headers = response.getHeaders ? response.getHeaders() : {};
    return {
      status,
      ms: Date.now() - started,
      contentType: String(headers['Content-Type'] || headers['content-type'] || ''),
      bytes: status === 200 ? response.getContent() : null,
    };
  } catch (err) {
    return { status: 0, ms: Date.now() - started, error: String((err && err.message) || err).slice(0, 200) };
  }
}

function cleanCodes(value) {
  return (Array.isArray(value) ? value : [])
    .map((code) => String(code).trim())
    .filter((code, i, all) => /^\d{3,15}$/.test(code) && all.indexOf(code) === i);
}

function budgetOf(value) {
  const ms = Math.floor(Number(value));
  return ms > 0 ? Math.min(MAX_BUDGET_MS, Math.max(1000, ms)) : DEFAULT_BUDGET_MS;
}

// Запуск из редактора: выберите testOneCode → «Выполнить», результат — в «Журнале выполнения».
// Показывает, сколько Kaspi отвечает серверам Google и что именно отвечает. Секрет не нужен.
function testOneCode() {
  const code = TEST_CODE;
  const res = fetchOnce(code, DEFAULT_CITY);
  if (res.error) {
    Logger.log(`Kaspi ${code}: ошибка сети за ${res.ms} мс — ${res.error}`);
    return { code, status: 0, ms: res.ms };
  }
  let summary;
  try {
    const json = JSON.parse(res.body);
    const offers = Array.isArray(json.offers) ? json.offers : [];
    const total = json.total != null ? json.total : json.offersCount != null ? json.offersCount : offers.length;
    summary = `предложений в ответе: ${offers.length}, продавцов всего: ${total}`
      + (offers.length ? `; 1 место: ${offers[0].merchantName} — ${offers[0].price} ₸` : '');
  } catch (err) {
    summary = `ответ не JSON: ${res.body.slice(0, 200).replace(/\s+/g, ' ')}`;
  }
  Logger.log(`Kaspi ${code}: HTTP ${res.status} за ${res.ms} мс; ${summary}`);
  return { code, status: res.status, ms: res.ms };
}

// Запуск из редактора: выберите testProduct → «Выполнить». Страница товара Kaspi для «Kaspi → Flip».
function testProduct() {
  const res = fetchText(productRequest(TEST_CODE));
  const hasItem = res.body.indexOf('BACKEND.components.item') >= 0;
  const title = (res.body.match(/<title>([^<]*)/) || [])[1] || '';
  Logger.log(`Kaspi ${TEST_CODE}: HTTP ${res.status} за ${res.ms} мс; ${res.body.length} символов; данные товара ${hasItem ? 'есть' : 'НЕ найдены'}; ${title.trim().slice(0, 120)}${res.error ? `; ошибка: ${res.error}` : ''}`);
  return { code: TEST_CODE, status: res.status, ms: res.ms, hasItem };
}

// Проверка, что веб-приложение развёрнуто и доступно (без секрета ничего не делает).
function doGet() {
  return reply({ ok: true, service: 'grants-book-kaspi-offers-relay' });
}

// Тот же запрос, что делает сайт (vercel-site/lib/demping/offers.js).
function kaspiRequest(code, cityId) {
  return {
    url: `https://kaspi.kz/yml/offer-view/offers/${code}`,
    method: 'post',
    contentType: 'application/json; charset=UTF-8',
    headers: {
      Accept: 'application/json',
      'Accept-Language': 'ru-RU,ru;q=0.9',
      Referer: `https://kaspi.kz/shop/p/-${code}/?c=${cityId}`,
      'X-KS-City': cityId,
      Cookie: 'ks.tg=15', // без неё Kaspi сортирует только по цене, а не как видит покупатель
      'User-Agent': USER_AGENT,
    },
    payload: JSON.stringify({
      cityId,
      id: code,
      merchantUID: [],
      limit: 64,
      page: 0,
      sortOption: 'PRICE',
      highRating: null,
      searchText: null,
      zoneId: ['Magnum_ZONE1'],
      installationId: '-1',
    }),
    muteHttpExceptions: true,
    followRedirects: true,
  };
}

function reply(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

// ===== secretMatches: ключ задан константой — при обновлении кода оставьте свою строку с ключом =====
// Сравнение SHA-256 от обеих строк: время не зависит от того, сколько символов совпало.
function secretMatches(given) {
  let expected = 'ВСТАВЬТЕ_СЮДА_КЛЮЧ'; // ← тот же ключ, что KASPI_RELAY_SECRET в Vercel, одной строкой
  if (expected === 'ВСТАВЬТЕ_СЮДА_КЛЮЧ') expected = PropertiesService.getScriptProperties().getProperty('RELAY_SECRET');
  if (!expected || typeof given !== 'string' || !given.trim()) return false;
  const a = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, given.trim(), Utilities.Charset.UTF_8);
  const b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(expected).trim(), Utilities.Charset.UTF_8);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length && i < b.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}
