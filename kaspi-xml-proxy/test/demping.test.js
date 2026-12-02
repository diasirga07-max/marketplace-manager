import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  applyDempingFeed,
  runDemping,
  verifyIntegrity,
} from '../lib/demping.js';

const XML = `<?xml version="1.0" encoding="utf-8"?>
<kaspi_catalog date="2026-12-02 00:02:00" xmlns="kaspiShopping" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="kaspiShopping http://kaspi.kz/kaspishopping.xsd">
  <company>GRANTS BOOK</company>
  <merchantid>30418106</merchantid>
  <offers>
    <offer sku="BOOK-A">
      <model>Книга A &amp; Ко</model>
      <brand>Без бренда</brand>
      <availabilities>
        <availability available="yes" storeId="PP1" preOrder="2" stockCount="30"/>
      </availabilities>
      <price>1000</price>
    </offer>
    <offer sku="BOOK-A1">
      <model>Книга A1 (артикул-префикс)</model>
      <brand>Без бренда</brand>
      <availabilities>
        <availability available="yes" storeId="PP1" stockCount="3"/>
      </availabilities>
      <price>1000</price>
    </offer>
    <offer sku="BOOK-B">
      <model>Книга B</model>
      <brand>Без бренда</brand>
      <availabilities>
        <availability available="yes" storeId="PP1" stockCount="1"/>
      </availabilities>
      <price>2000</price>
    </offer>
    <offer sku="BOOK-C">
      <model>Книга C</model>
      <brand>Без бренда</brand>
      <availabilities>
        <availability available="yes" storeId="PP1" stockCount="7"/>
      </availabilities>
      <cityprices>
        <cityprice cityId="750000000">3000</cityprice>
        <cityprice cityId="710000000">3200</cityprice>
      </cityprices>
      <price>3000</price>
    </offer>
  </offers>
</kaspi_catalog>`;

const live = (prices) => ({ mode: 'live', prices });

// XML, в котором внутри оффера sku заменены цены from → to (только в этом оффере).
function expectedWith(xml, sku, replacements) {
  const start = xml.indexOf(`<offer sku="${sku}">`);
  const end = xml.indexOf('</offer>', start);
  let block = xml.slice(start, end);
  for (const [from, to] of replacements) block = block.split(from).join(to);
  return xml.slice(0, start) + block + xml.slice(end);
}

const changedLines = (a, b) => {
  const la = a.split('\n');
  const lb = b.split('\n');
  assert.equal(la.length, lb.length);
  return la.map((l, i) => [l, lb[i]]).filter(([x, y]) => x !== y);
};

// ---------- подмена ----------

test('подмена: меняется только <price> нужного артикула, остальное байт в байт', () => {
  const r = applyDempingFeed(XML, live({ 'BOOK-A': 900 }));
  assert.equal(r.status, 'ok');
  assert.equal(r.applied, 1);
  assert.equal(r.xml, expectedWith(XML, 'BOOK-A', [['<price>1000</price>', '<price>900</price>']]));
  assert.deepEqual(changedLines(XML, r.xml), [['      <price>1000</price>', '      <price>900</price>']]);
});

test('подмена нескольких артикулов, prices в виде массива [{sku, price}]', () => {
  const r = applyDempingFeed(XML, live([{ sku: 'BOOK-A', price: 950 }, { sku: 'BOOK-B', price: '1890' }]));
  assert.equal(r.status, 'ok');
  assert.equal(r.applied, 2);
  let exp = expectedWith(XML, 'BOOK-A', [['<price>1000</price>', '<price>950</price>']]);
  exp = expectedWith(exp, 'BOOK-B', [['<price>2000</price>', '<price>1890</price>']]);
  assert.equal(r.xml, exp);
});

test('cityprices заменяются вместе с price', () => {
  const r = applyDempingFeed(XML, live({ 'BOOK-C': 3100 }));
  assert.equal(r.status, 'ok');
  assert.equal(r.applied, 1);
  assert.equal(r.xml, expectedWith(XML, 'BOOK-C', [
    ['<price>3000</price>', '<price>3100</price>'],
    ['>3000</cityprice>', '>3100</cityprice>'],
    ['>3200</cityprice>', '>3100</cityprice>'],
  ]));
  assert.equal(changedLines(XML, r.xml).length, 3);
});

// ---------- чужие офферы ----------

test('чужие офферы не тронуты: артикул-префикс, другие SKU, SKU которого нет в XML', () => {
  const r = applyDempingFeed(XML, live({ 'BOOK-A': 900, NOPE: 500 }));
  assert.equal(r.applied, 1);
  assert.deepEqual(r.notFound, ['NOPE']);
  for (const sku of ['BOOK-A1', 'BOOK-B', 'BOOK-C']) {
    const re = new RegExp(`<offer sku="${sku}">[\\s\\S]*?</offer>`);
    assert.equal(r.xml.match(re)[0], XML.match(re)[0], sku);
  }
  // шапка и хвост документа не изменились
  assert.equal(r.xml.slice(0, XML.indexOf('<offers>')), XML.slice(0, XML.indexOf('<offers>')));
  assert.ok(r.xml.endsWith('  </offers>\n</kaspi_catalog>'));
});

test('пустой prices → XML без изменений, status ok, applied 0', () => {
  const r = applyDempingFeed(XML, live({}));
  assert.equal(r.status, 'ok');
  assert.equal(r.applied, 0);
  assert.equal(r.xml, XML);
});

// ---------- защита 50–150% и валидация цены ----------

test('границы 50% и 150% включительно применяются', () => {
  assert.equal(applyDempingFeed(XML, live({ 'BOOK-A': 500 })).applied, 1);
  assert.equal(applyDempingFeed(XML, live({ 'BOOK-A': 1500 })).applied, 1);
});

test('выход за 50–150% → артикул пропущен и записан в skipped, XML не изменён', () => {
  for (const price of [499, 1501, 1, 100000]) {
    const r = applyDempingFeed(XML, live({ 'BOOK-A': price }));
    assert.equal(r.status, 'ok');
    assert.equal(r.applied, 0, String(price));
    assert.equal(r.xml, XML, String(price));
    assert.equal(r.skipped.length, 1);
    assert.equal(r.skipped[0].sku, 'BOOK-A');
    assert.match(r.skipped[0].reason, /outside 50-150%/);
  }
});

test('выход за диапазон пропускает только этот артикул, остальные применяются', () => {
  const r = applyDempingFeed(XML, live({ 'BOOK-A': 100, 'BOOK-B': 1900 }));
  assert.equal(r.applied, 1);
  assert.equal(r.xml, expectedWith(XML, 'BOOK-B', [['<price>2000</price>', '<price>1900</price>']]));
  assert.deepEqual(r.skipped.map((s) => s.sku), ['BOOK-A']);
});

test('cityprice вне диапазона → весь оффер пропущен (4600 > 150% от 3000)', () => {
  const r = applyDempingFeed(XML, live({ 'BOOK-C': 4600 }));
  assert.equal(r.applied, 0);
  assert.equal(r.xml, XML);
  assert.equal(r.skipped[0].sku, 'BOOK-C');
});

test('цена не целое > 0 → артикул пропущен', () => {
  for (const bad of [0, -900, 999.5, '9 00', 'abc', '', null, true, {}, [900]]) {
    const r = applyDempingFeed(XML, live({ 'BOOK-A': bad }));
    assert.equal(r.applied, 0, JSON.stringify(bad));
    assert.equal(r.xml, XML, JSON.stringify(bad));
    assert.match(r.skipped[0].reason, /invalid price/);
  }
});

// ---------- неверный фид → исходный XML ----------

test('mode не "live" → skipped, XML без изменений', () => {
  for (const mode of ['dry_run', 'off', 'LIVE', undefined]) {
    const r = applyDempingFeed(XML, { mode, prices: { 'BOOK-A': 900 } });
    assert.equal(r.status, 'skipped');
    assert.equal(r.applied, 0);
    assert.equal(r.xml, XML);
  }
});

test('битая структура фида → error, XML без изменений', () => {
  for (const feed of [null, 'live', 42, [], { mode: 'live' }, { mode: 'live', prices: 'x' }]) {
    const r = applyDempingFeed(XML, feed);
    assert.equal(r.status, 'error', JSON.stringify(feed));
    assert.equal(r.xml, XML);
  }
});

test('verifyIntegrity: число офферов и </kaspi_catalog> должны совпасть', () => {
  assert.equal(verifyIntegrity(XML, XML), null);
  assert.match(verifyIntegrity(XML, XML.replace('</kaspi_catalog>', '')), /kaspi_catalog/);
  const minusOffer = XML.replace(/<offer sku="BOOK-B">[\s\S]*?<\/offer>\n\s*/, '');
  assert.match(verifyIntegrity(XML, minusOffer), /offer count changed: 4 -> 3/);
});

// ---------- runDemping с настоящим fetch против локального сервера ----------

const SECRET = 'test-secret';
let server;
let base;
const silent = { log() {}, warn() {}, error() {} };

test.before(async () => {
  server = http.createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (req.headers.authorization !== 'Bearer ' + SECRET) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end('{"ok":false}');
    }
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(body); };
    switch (path) {
      case '/live': return send(200, JSON.stringify({ mode: 'live', prices: { 'BOOK-A': 900, 'BOOK-C': 3100 } }));
      case '/off': return send(200, JSON.stringify({ mode: 'off', prices: { 'BOOK-A': 900 } }));
      case '/500': return send(500, '{"error":"boom"}');
      case '/503': return send(503, 'Service Unavailable');
      case '/bad-json': return send(200, '{"mode":"live","prices":{"BOOK-A":9');
      case '/html': return send(200, '<!doctype html><html></html>');
      case '/hang': return; // не отвечаем вообще
      case '/hang-body': // заголовки есть, тело не приходит
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.write('{"mode":"live",');
      default: return send(404, '{}');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server.closeAllConnections();
  server.close();
});

const env = (path, secret = SECRET) => ({ DEMPING_FEED_URL: base + path, DEMPING_FEED_SECRET: secret });

test('runDemping: live-фид с Bearer-секретом → цены подменены', async () => {
  const r = await runDemping(XML, { env: env('/live'), logger: silent });
  assert.equal(r.status, 'ok');
  assert.equal(r.applied, 2);
  assert.match(r.xml, /<offer sku="BOOK-A">[\s\S]*?<price>900<\/price>/);
  assert.match(r.xml, /<offer sku="BOOK-C">[\s\S]*?<price>3100<\/price>/);
});

for (const [name, path, secret, status] of [
  ['неверный секрет (401)', '/live', 'wrong', 'error'],
  ['HTTP 500', '/500', SECRET, 'error'],
  ['HTTP 503', '/503', SECRET, 'error'],
  ['HTTP 404', '/nope', SECRET, 'error'],
  ['битый JSON', '/bad-json', SECRET, 'error'],
  ['HTML вместо JSON', '/html', SECRET, 'error'],
  ['mode=off', '/off', SECRET, 'skipped'],
]) {
  test(`runDemping: ${name} → исходный XML`, async () => {
    const r = await runDemping(XML, { env: env(path, secret), logger: silent });
    assert.equal(r.status, status);
    assert.equal(r.applied, 0);
    assert.equal(r.xml, XML);
  });
}

test('runDemping: нет DEMPING_FEED_SECRET → фид не запрашивается, error, исходный XML', async () => {
  let called = false;
  const r = await runDemping(XML, {
    env: { DEMPING_FEED_URL: base + '/live' },
    fetchImpl: async () => { called = true; throw new Error('must not be called'); },
    logger: silent,
  });
  assert.equal(called, false);
  assert.equal(r.status, 'error');
  assert.equal(r.xml, XML);
});

test('runDemping: секрет с переносом строки → error без запроса, значение секрета не попадает в лог', async () => {
  const bad = 'abcdef0123456789abcdef0123456789\nuser@host';
  let called = false;
  const lines = [];
  const logger = { log: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) };
  const r = await runDemping(XML, {
    env: { DEMPING_FEED_URL: base + '/live', DEMPING_FEED_SECRET: bad },
    fetchImpl: async () => { called = true; throw new Error('must not be called'); },
    logger,
  });
  assert.equal(called, false);
  assert.equal(r.status, 'error');
  assert.equal(r.xml, XML);
  assert.match(r.error, /line breaks/);
  const all = lines.join('\n') + r.error;
  assert.ok(!all.includes('abcdef0123456789'), all);
  assert.ok(!all.includes('user@host'), all);
});

test('runDemping: пробелы и перенос по краям секрета обрезаются, запрос проходит', async () => {
  const r = await runDemping(XML, { env: env('/live', `  ${SECRET}\n`), logger: silent });
  assert.equal(r.status, 'ok');
  assert.equal(r.applied, 2);
});

test('runDemping: секрет вычищается из текста любой ошибки', async () => {
  const secret = 'S3cr3tValue0123456789';
  const lines = [];
  const logger = { log: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) };
  const r = await runDemping(XML, {
    env: { DEMPING_FEED_URL: 'https://feed.test/x', DEMPING_FEED_SECRET: secret },
    fetchImpl: async (_url, opts) => { throw new TypeError(`bad header "${opts.headers.Authorization}"`); },
    logger,
  });
  assert.equal(r.status, 'error');
  assert.equal(r.xml, XML);
  assert.ok(!r.error.includes(secret), r.error);
  assert.ok(!lines.join('\n').includes(secret), lines.join('\n'));
  assert.match(r.error, /Bearer \*\*\*/);
});

test('runDemping: сетевая ошибка → error, исходный XML', async () => {
  const r = await runDemping(XML, { env: { DEMPING_FEED_URL: 'http://127.0.0.1:1/feed', DEMPING_FEED_SECRET: SECRET }, logger: silent });
  assert.equal(r.status, 'error');
  assert.equal(r.xml, XML);
});

for (const path of ['/hang', '/hang-body']) {
  test(`runDemping: таймаут 3 с (${path}) → error, исходный XML`, async () => {
    const t0 = Date.now();
    const r = await runDemping(XML, { env: env(path), logger: silent });
    const ms = Date.now() - t0;
    assert.equal(r.status, 'error');
    assert.equal(r.error, 'feed timeout');
    assert.equal(r.xml, XML);
    assert.ok(ms >= 2900 && ms < 4500, `took ${ms} ms`);
  });
}

test('runDemping: пропуски пишутся в лог', async () => {
  const lines = [];
  const logger = { log: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) };
  await runDemping(XML, {
    env: env('/x'),
    fetchImpl: async () => new Response(JSON.stringify(live({ 'BOOK-A': 10, 'BOOK-B': 1900 }))),
    logger,
  });
  assert.ok(lines.some((l) => /skip BOOK-A: new price 10 outside 50-150% of 1000/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /status=ok applied=1 skipped=1/.test(l)), lines.join('\n'));
});

// ---------- обработчик api/kaspi.js целиком ----------

function bigXml(n) {
  let s = '<?xml version="1.0" encoding="utf-8"?>\n<kaspi_catalog date="x" xmlns="kaspiShopping">\n  <offers>\n';
  for (let i = 0; i < n; i++) {
    s += `    <offer sku="SKU${i}">\n      <model>M${i}</model>\n      <price>${1000 + i}</price>\n    </offer>\n`;
  }
  return s + '  </offers>\n</kaspi_catalog>';
}

function fakeRes() {
  return {
    statusCode: 0, headers: {}, body: undefined,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    send(b) { this.body = b; return this; },
    json(o) { this.body = o; return this; },
  };
}

test('handler: подмена, заголовки и исходный XML при ошибке фида', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  process.env.APPS_SCRIPT_URL = 'https://apps-script.test/exec';
  process.env.DEMPING_FEED_URL = 'https://feed.test/api/demping?op=feed';
  process.env.DEMPING_FEED_SECRET = SECRET;
  const { default: handler } = await import('../api/kaspi.js');

  let xml = bigXml(4000);
  let feed = () => new Response(JSON.stringify(live({ SKU0: 900, SKU1: 1001, SKU2: 1 })));
  const feedCalls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url === process.env.APPS_SCRIPT_URL) return new Response(xml);
    if (url === process.env.DEMPING_FEED_URL) { feedCalls.push(opts); return feed(); }
    throw new Error('unexpected url ' + url);
  });

  await t.test('live → ok, подменены 2 из 3 (третий вне 50–150%)', async () => {
    const res = fakeRes();
    await handler({}, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['x-kaspi-offers'], '4000');
    assert.equal(res.headers['x-demping-status'], 'ok');
    assert.equal(res.headers['x-demping-applied'], '2');
    assert.equal(res.headers['content-type'], 'application/xml; charset=utf-8');
    assert.equal(feedCalls.at(-1).headers.Authorization, 'Bearer ' + SECRET);
    const exp = xml
      .replace('<offer sku="SKU0">\n      <model>M0</model>\n      <price>1000</price>', '<offer sku="SKU0">\n      <model>M0</model>\n      <price>900</price>');
    assert.equal(res.body, exp); // SKU1 = 1001 = исходной, SKU2 пропущен
  });

  await t.test('фид 500 → исходный XML, status error, applied 0', async () => {
    feed = () => new Response('oops', { status: 500 });
    const res = fakeRes();
    await handler({}, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, xml);
    assert.equal(res.headers['x-demping-status'], 'error');
    assert.equal(res.headers['x-demping-applied'], '0');
    assert.equal(res.headers['x-kaspi-offers'], '4000');
  });

  await t.test('фид бросает исключение → исходный XML', async () => {
    feed = () => { throw new TypeError('fetch failed'); };
    const res = fakeRes();
    await handler({}, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, xml);
    assert.equal(res.headers['x-demping-status'], 'error');
  });

  await t.test('Apps Script отдал < 4000 офферов → 503 как раньше, фид не запрашивается', async () => {
    xml = bigXml(3999);
    const before = feedCalls.length;
    const res = fakeRes();
    await handler({}, res);
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.body, { ok: false, error: 'Cannot build complete feed' });
    assert.equal(feedCalls.length, before);
  });
});
