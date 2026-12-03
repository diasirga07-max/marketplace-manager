/**
 * GRANTS BOOK · ретранслятор цен Kaspi для раздела «Демпинг».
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
 * Ключ задаётся константой в secretMatches (внизу файла) — то же значение, что KASPI_RELAY_SECRET в Vercel.
 */

const MAX_CODES = 50;              // кодов в одном запросе от сайта (сайт присылает по 5)
const PAUSE_MS = 200;              // пауза между запросами к Kaspi
const RETRY_429_MS = 2000;         // после ответа 429 — пауза и один повтор
const DEFAULT_BUDGET_MS = 75000;   // если сайт не прислал budgetMs
const MAX_BUDGET_MS = 300000;      // Apps Script обрывает выполнение через 6 минут
const DEFAULT_CITY = '710000000';  // Астана; Алматы — 750000000
const TEST_CODE = '166628759';     // для testOneCode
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
  const started = Date.now();
  let res = fetchOnce(code, cityId);
  console.log(code, res.status, res.ms);
  let retried = false;
  if (res.status === 429 && Date.now() + RETRY_429_MS < deadline) {
    Utilities.sleep(RETRY_429_MS);
    res = fetchOnce(code, cityId);
    console.log(code, res.status, res.ms, 'повтор после 429');
    retried = true;
  }
  const item = { code, status: res.status, ms: Date.now() - started, body: res.body };
  if (retried) {
    item.retried = true;
    item.firstStatus = 429;
  }
  if (res.error) item.error = res.error;
  return item;
}

function fetchOnce(code, cityId) {
  const req = kaspiRequest(code, cityId);
  const started = Date.now();
  try {
    const response = UrlFetchApp.fetch(req.url, req);
    return { status: response.getResponseCode(), body: response.getContentText(), ms: Date.now() - started };
  } catch (err) {
    return { status: 0, body: '', ms: Date.now() - started, error: String((err && err.message) || err).slice(0, 200) };
  }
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
