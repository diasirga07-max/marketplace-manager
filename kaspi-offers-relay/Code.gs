/**
 * GRANTS BOOK · ретранслятор цен Kaspi для раздела «Демпинг».
 *
 * Витрина Kaspi не отвечает на запросы с серверов Vercel (AWS): POST → 405, GET → 429.
 * С серверов Google ответ приходит, поэтому сайт отправляет сюда пачку кодов товаров,
 * а скрипт сам спрашивает Kaspi и возвращает ответы как есть.
 *
 * Запрос (POST, JSON):  {"secret":"…","codes":["166628759", …],"cityId":"710000000"}
 * Ответ:                {"ok":true,"cityId":"…","ms":1234,"results":[{"code":"…","status":200,"body":"…"}]}
 * Ошибка:               {"ok":false,"error":"forbidden"}  (веб-приложение всегда отвечает HTTP 200)
 *
 * Скорость: таймаут UrlFetchApp задать нельзя, поэтому сайт присылает по 5 кодов (3 таких запроса
 * параллельно, ждёт каждый до 25 с), а скрипт делает один fetchAll на 5 кодов без пауз.
 *
 * Проверка без сайта: выберите функцию testOneCode вверху редактора и нажмите «Выполнить» —
 * в журнале будет время и ответ Kaspi по коду 166628759.
 *
 * Ключ задаётся константой в secretMatches (внизу файла) — то же значение, что KASPI_RELAY_SECRET в Vercel.
 */

const MAX_CODES = 50;   // кодов в одном запросе от сайта (сайт присылает по 5)
const CHUNK = 5;        // кодов в одном fetchAll; 5 кодов от сайта — ровно один fetchAll, без пауз
const DEFAULT_CITY = '710000000'; // Астана; Алматы — 750000000
const TEST_CODE = '166628759';    // для testOneCode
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

  let results = [];
  for (let i = 0; i < codes.length; i += CHUNK) {
    results = results.concat(fetchChunk(codes.slice(i, i + CHUNK), cityId));
  }
  return reply({ ok: true, cityId, ms: Date.now() - started, results });
}

// Запуск из редактора: выберите testOneCode → «Выполнить», результат — в «Журнале выполнения».
// Показывает, сколько Kaspi отвечает серверам Google и что именно отвечает. Секрет не нужен.
function testOneCode() {
  const code = TEST_CODE;
  const req = kaspiRequest(code, DEFAULT_CITY);
  const started = Date.now();
  let status = 0;
  let text = '';
  try {
    const response = UrlFetchApp.fetch(req.url, req);
    status = response.getResponseCode();
    text = response.getContentText();
  } catch (err) {
    Logger.log(`Kaspi ${code}: ошибка сети за ${Date.now() - started} мс — ${(err && err.message) || err}`);
    return;
  }
  const ms = Date.now() - started;
  let summary;
  try {
    const json = JSON.parse(text);
    const offers = Array.isArray(json.offers) ? json.offers : [];
    const total = json.total != null ? json.total : json.offersCount != null ? json.offersCount : offers.length;
    summary = `предложений в ответе: ${offers.length}, продавцов всего: ${total}`
      + (offers.length ? `; 1 место: ${offers[0].merchantName} — ${offers[0].price} ₸` : '');
  } catch (err) {
    summary = `ответ не JSON: ${text.slice(0, 200).replace(/\s+/g, ' ')}`;
  }
  Logger.log(`Kaspi ${code}: HTTP ${status} за ${ms} мс; ${summary}`);
  return { code, status, ms };
}

// Проверка, что веб-приложение развёрнуто и доступно (без секрета ничего не делает).
function doGet() {
  return reply({ ok: true, service: 'grants-book-kaspi-offers-relay' });
}

function fetchChunk(codes, cityId) {
  try {
    return UrlFetchApp.fetchAll(codes.map((code) => kaspiRequest(code, cityId)))
      .map((response, i) => ({ code: codes[i], status: response.getResponseCode(), body: response.getContentText() }));
  } catch (err) {
    // Сбой сети на одном запросе роняет весь fetchAll — тогда по одному.
    return codes.map((code) => {
      try {
        const req = kaspiRequest(code, cityId);
        const response = UrlFetchApp.fetch(req.url, req);
        return { code, status: response.getResponseCode(), body: response.getContentText() };
      } catch (e2) {
        return { code, status: 0, body: '', error: String((e2 && e2.message) || e2).slice(0, 200) };
      }
    });
  }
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
