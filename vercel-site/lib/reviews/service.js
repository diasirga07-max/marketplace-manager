'use strict';

// «Отзывы»: просьба оставить отзыв после выдачи заказа Kaspi.
//
// Who writes what (one writer per key → no lost updates between the cron and the extension):
//   reviews:orders   — scan (Vercel Cron every 20 min, or «Обновить из Kaspi»): delivered orders
//   reviews:status   — Chrome extension only (claim/report): sending / sent / error / skipped / dry_run
//   reviews:settings — site: autoSend (default OFF), template, greetings
//   reviews:tests    — site: «Отправить тест» requests
//   reviews:robot    — Chrome extension heartbeat: last contact, DRY_RUN, Kaspi login state, log
//
// Duplicate protection, server layer: an order whose status is «sent» or «sending» is never
// queued or claimed again. The extension keeps its own list too (second layer).

const tpl = require('./template');

const DAY_MS = 86_400_000;
const KEYS = {
  orders: 'reviews:orders',
  status: 'reviews:status',
  settings: 'reviews:settings',
  tests: 'reviews:tests',
  robot: 'reviews:robot',
};
const ORDER_RETENTION_DAYS = 30;
const STATUS_RETENTION_DAYS = 45;    // for non-final statuses; «sent»/«sending» are kept forever
const MAX_ATTEMPTS = 3;
const QUEUE_LIMIT = 30;
const ONLINE_MS = 12 * 60_000;       // extension heartbeat every 5 min → «онлайн» if seen within 12 min
const LOG_LINES = 60;

const STATUS_LABELS = {
  pending: 'ожидает',
  sending: 'отправляется',
  sent: 'отправлено',
  error: 'ошибка',
  skipped: 'пропущено',
  dry_run: 'ожидает (DRY_RUN проверен)',
};

function defaultSettings() {
  return {
    autoSend: false,
    template: tpl.DEFAULT_TEMPLATE,
    greetingKz: tpl.DEFAULT_GREETING_KZ,
    greetingRu: tpl.DEFAULT_GREETING_RU,
    updatedAt: 0,
  };
}

function clean(v, max = 200) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
}

function goodsOf(items) {
  return tpl.uniqueProducts(items).map((p) => p.name).join(', ');
}

function robotView(robot, now) {
  const r = robot || {};
  const seen = Number(r.lastSeenAt) || 0;
  let state = 'offline';
  if (seen && now - seen <= ONLINE_MS) {
    if (r.kaspi === 'needs_login') state = 'needs_login';
    else if (r.lastError && Number(r.lastErrorAt) >= (Number(r.lastOkAt) || 0)) state = 'error';
    else state = 'online';
  }
  const labels = { online: 'Онлайн', offline: 'Нет связи', needs_login: 'Нужен вход', error: 'Ошибка' };
  return {
    state,
    label: labels[state],
    lastSeenAt: seen || null,
    lastCycleAt: Number(r.lastCycleAt) || null,
    lastScanAt: null,
    version: r.version || '',
    dryRun: r.dryRun !== false,
    kaspi: r.kaspi || 'unknown',
    quiet: Boolean(r.quiet),
    sentLastHour: Number(r.sentLastHour) || 0,
    nextAllowedAt: Number(r.nextAllowedAt) || null,
    lastError: r.lastError || '',
    lastErrorAt: Number(r.lastErrorAt) || null,
    log: Array.isArray(r.log) ? r.log.slice(-LOG_LINES) : [],
  };
}

function createService({ store, kaspi, now = () => Date.now() }) {
  async function settings() {
    return { ...defaultSettings(), ...(await store.getValue(KEYS.settings, {}, { fresh: true })) };
  }

  async function saveSettings(patch = {}) {
    const current = await settings();
    const next = { ...current };
    if (patch.autoSend !== undefined) next.autoSend = patch.autoSend === true;
    if (patch.template !== undefined) {
      const t = String(patch.template || '').replace(/\r\n?/g, '\n');
      const bad = tpl.validateTemplate(t);
      if (bad) throw Object.assign(new Error(bad), { code: 'bad_request' });
      next.template = t;
    }
    if (patch.greetingKz !== undefined) next.greetingKz = clean(patch.greetingKz, 60) || tpl.DEFAULT_GREETING_KZ;
    if (patch.greetingRu !== undefined) next.greetingRu = clean(patch.greetingRu, 60) || tpl.DEFAULT_GREETING_RU;
    if (patch.resetTemplate === true) {
      next.template = tpl.DEFAULT_TEMPLATE;
      next.greetingKz = tpl.DEFAULT_GREETING_KZ;
      next.greetingRu = tpl.DEFAULT_GREETING_RU;
    }
    next.updatedAt = now();
    const saved = await store.set(KEYS.settings, next);
    return { settings: next, persisted: saved.persisted !== false, reason: saved.reason || '' };
  }

  // ---------- scan (Kaspi Shop API → reviews:orders) ----------
  async function scan() {
    if (await store.hasLock('scan')) return { ok: true, skipped: 'Проверка уже выполняется' };
    await store.setLock('scan', 4 * 60_000);
    try {
      const t = now();
      const prev = await store.getValue(KEYS.orders, { orders: {} }, { fresh: true });
      const orders = { ...(prev.orders || {}) };
      const known = new Set(Object.keys(orders).filter((code) => Array.isArray(orders[code].items) && orders[code].items.length));
      let result;
      try {
        result = await kaspi.deliveredOrders({ now: t, known });
      } catch (error) {
        await store.set(KEYS.orders, { ...prev, orders, scanError: error.message, scanErrorAt: t });
        throw error;
      }
      let added = 0;
      const seen = new Set();
      for (const o of result.orders) {
        seen.add(o.code);
        const old = orders[o.code];
        const merged = {
          ...(old || {}),
          code: o.code,
          orderId: o.orderId,
          createdAt: o.createdAt,
          completedAt: o.completedAt,
          firstName: o.firstName,
          skip: o.skip || '',
          firstSeenAt: (old && old.firstSeenAt) || t,
        };
        if (!o.known) {
          merged.items = o.items || [];
          merged.itemsError = o.itemsError || '';
        }
        if (!old) added += 1;
        orders[o.code] = merged;
      }
      // Delivered in the window but no longer listed as COMPLETED → its status changed (return?).
      const windowStart = t - kaspi.DELIVERED_WINDOW_DAYS * DAY_MS;
      for (const [code, o] of Object.entries(orders)) {
        if (!seen.has(code) && Number(o.completedAt) >= windowStart && !o.skip) o.skip = 'больше не «выдан» в Kaspi (возврат или отмена)';
        if (Number(o.completedAt) < t - ORDER_RETENTION_DAYS * DAY_MS) delete orders[code];
      }
      const saved = await store.set(KEYS.orders, { scannedAt: t, scanError: '', listed: result.listed, orders });
      return { ok: true, scannedAt: t, listed: result.listed, delivered: result.orders.length, added, persisted: saved.persisted !== false, reason: saved.reason || '' };
    } finally {
      await store.releaseLock('scan');
    }
  }

  // ---------- merged view ----------
  async function load() {
    const [ordersValue, statusMap, set, tests, robot] = await Promise.all([
      store.getValue(KEYS.orders, { orders: {} }, { fresh: true }),
      store.getValue(KEYS.status, {}, { fresh: true }),
      settings(),
      store.getValue(KEYS.tests, [], { fresh: true }),
      store.getValue(KEYS.robot, {}, { fresh: true }),
    ]);
    return { ordersValue, statusMap: statusMap || {}, settings: set, tests: Array.isArray(tests) ? tests : [], robot };
  }

  function render(order, set) {
    return tpl.renderMessage({
      template: set.template,
      greetingKz: set.greetingKz,
      greetingRu: set.greetingRu,
      firstName: order.firstName,
      items: order.items,
      orderCode: order.code,
    });
  }

  function rowOf(order, st, set) {
    const msg = render(order, set);
    let status = 'pending';
    let error = '';
    if (st && st.status) {
      status = st.status;
      error = st.error || '';
    } else if (order.skip) {
      status = 'skipped';
      error = order.skip;
    } else if (order.itemsError) {
      status = 'error';
      error = `Товары не загружены: ${order.itemsError}`;
    } else if (!msg.ok) {
      status = 'skipped';
      error = msg.error;
    }
    return {
      code: order.code,
      completedAt: order.completedAt || null,
      firstName: order.firstName || '',
      goods: goodsOf(order.items),
      items: (order.items || []).map((i) => ({ name: i.name, productCode: i.productCode, codeSource: i.codeSource })),
      status,
      statusLabel: STATUS_LABELS[status] || status,
      error,
      at: (st && st.at) || null,
      attempts: (st && st.attempts) || 0,
      uncertain: Boolean(st && st.uncertain),
      test: Boolean(st && st.test),
      renderable: msg.ok,
      _msg: msg,
    };
  }

  function rowsOf(data) {
    const orders = (data.ordersValue && data.ordersValue.orders) || {};
    return Object.values(orders)
      .map((o) => rowOf(o, data.statusMap[o.code], data.settings))
      .sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
  }

  const publicRow = ({ _msg, ...row }) => row;

  async function list() {
    const data = await load();
    const rows = rowsOf(data);
    const counts = {};
    for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;
    const robot = robotView(data.robot, now());
    robot.lastScanAt = (data.ordersValue && data.ordersValue.scannedAt) || null;
    const pendingTests = pendingTestsOf(data, rows).map((t) => ({ id: t.id, code: t.code, at: t.at }));
    return {
      settings: data.settings,
      robot,
      scanError: (data.ordersValue && data.ordersValue.scanError) || '',
      scanErrorAt: (data.ordersValue && data.ordersValue.scanErrorAt) || null,
      counts,
      pendingTests,
      rows: rows.map(publicRow),
      storage: store.status(),
    };
  }

  async function preview({ code } = {}) {
    const data = await load();
    const rows = rowsOf(data).filter((r) => (code ? r.code === String(code) : ['pending', 'dry_run', 'error'].includes(r.status)));
    return {
      autoSend: data.settings.autoSend,
      messages: rows.slice(0, 50).map((r) => ({
        code: r.code,
        firstName: r.firstName,
        goods: r.goods,
        status: r.status,
        statusLabel: r.statusLabel,
        ok: r._msg.ok,
        error: r._msg.ok ? '' : r._msg.error,
        text: r._msg.text,
        links: r._msg.links,
      })),
    };
  }

  // ---------- tests ----------
  const TESTABLE = new Set(['pending', 'dry_run', 'error']);

  function pendingTestsOf(data, rows) {
    const byCode = new Map(rows.map((r) => [r.code, r]));
    return data.tests.filter((t) => {
      const row = byCode.get(t.code);
      const st = data.statusMap[t.code];
      if (!row || !TESTABLE.has(row.status) || !row.renderable) return false;
      return !(st && st.testId === t.id);
    });
  }

  async function requestTest({ code } = {}) {
    const c = clean(code, 40);
    if (!c) throw Object.assign(new Error('Выберите заказ'), { code: 'bad_request' });
    const data = await load();
    const row = rowsOf(data).find((r) => r.code === c);
    if (!row) throw Object.assign(new Error(`Заказ ${c} не найден среди выданных за последние дни`), { code: 'bad_request' });
    if (!row.renderable) throw Object.assign(new Error(row._msg.error), { code: 'bad_request' });
    if (!TESTABLE.has(row.status)) throw Object.assign(new Error(`Заказу ${c} отправить нельзя: ${row.statusLabel}${row.error ? ` (${row.error})` : ''}`), { code: 'bad_request' });
    const test = { id: `t${now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, code: c, at: now() };
    const tests = [...data.tests, test].slice(-30);
    await store.set(KEYS.tests, tests);
    return { test };
  }

  // ---------- extension API ----------
  async function queue({ dryRun = true } = {}) {
    const data = await load();
    const rows = rowsOf(data);
    const byCode = new Map(rows.map((r) => [r.code, r]));
    const items = [];
    const taken = new Set();
    const item = (r, test) => ({
      code: r.code,
      firstName: r.firstName,
      goods: r.goods,
      test: Boolean(test),
      testId: test ? test.id : '',
      message: r._msg.text,
      links: r._msg.links,
      marker: tpl.REVIEW_LINK_MARKER,
    });
    for (const t of pendingTestsOf(data, rows)) {
      const r = byCode.get(t.code);
      if (r && !taken.has(r.code)) { items.push(item(r, t)); taken.add(r.code); }
    }
    if (data.settings.autoSend || dryRun) {
      const auto = rows
        .filter((r) => r.renderable && !taken.has(r.code))
        .filter((r) => r.status === 'pending'
          || (r.status === 'error' && !r.uncertain && r.attempts < MAX_ATTEMPTS)
          || (r.status === 'dry_run' && !dryRun))
        .sort((a, b) => (a.completedAt || 0) - (b.completedAt || 0));
      for (const r of auto) items.push(item(r, null));
    }
    return {
      autoSend: data.settings.autoSend,
      dryRun: Boolean(dryRun),
      serverTime: now(),
      items: items.slice(0, QUEUE_LIMIT),
    };
  }

  async function writeStatus(code, entry) {
    const map = { ...(await store.getValue(KEYS.status, {}, { fresh: true })) };
    map[code] = entry;
    const limit = now() - STATUS_RETENTION_DAYS * DAY_MS;
    for (const [k, v] of Object.entries(map)) {
      if (v && !['sent', 'sending'].includes(v.status) && Number(v.at) < limit) delete map[k];
    }
    const saved = await store.set(KEYS.status, map);
    if (saved.persisted === false && store.durable()) throw new Error(`Статус не сохранён: ${saved.reason}`);
    return entry;
  }

  // Right before typing: re-check Kaspi and mark «sending». Never twice for one order.
  async function claim({ code, testId = '' } = {}) {
    const c = clean(code, 40);
    if (!c) throw Object.assign(new Error('Нет номера заказа'), { code: 'bad_request' });
    if (!store.durable()) return { ok: false, reason: 'no_storage', error: 'Нет постоянного хранилища (GOOGLE_SERVICE_ACCOUNT_JSON) — отправка запрещена, иначе нельзя гарантировать отсутствие дублей' };
    const map = await store.getValue(KEYS.status, {}, { fresh: true });
    const cur = map && map[c];
    if (cur && ['sent', 'sending', 'skipped'].includes(cur.status)) return { ok: false, reason: 'already', status: cur.status };
    let state;
    try {
      state = await kaspi.currentState(c);
    } catch (error) {
      return { ok: false, reason: 'kaspi_unavailable', retry: true, error: error.message };
    }
    if (state.skip) {
      await writeStatus(c, { status: 'skipped', at: now(), error: state.skip, testId: testId || (cur && cur.testId) || '' });
      return { ok: false, reason: 'skipped', error: state.skip };
    }
    await writeStatus(c, { status: 'sending', at: now(), attempts: (cur && cur.attempts) || 0, test: Boolean(testId), testId: testId || '' });
    return { ok: true };
  }

  async function report(body = {}) {
    const c = clean(body.code, 40);
    const status = String(body.status || '');
    if (!c || !['sent', 'error', 'skipped', 'dry_run'].includes(status)) throw Object.assign(new Error('Неверный отчёт'), { code: 'bad_request' });
    const map = await store.getValue(KEYS.status, {}, { fresh: true });
    const cur = (map && map[c]) || null;
    if (cur && cur.status === 'sent' && status !== 'sent') return { ok: true, ignored: 'уже отправлено' };
    if (status === 'dry_run' && cur && ['sending', 'sent', 'skipped'].includes(cur.status)) return { ok: true, ignored: cur.status };
    const testId = clean(body.testId, 40) || (cur && cur.testId) || '';
    const entry = { status, at: now(), error: clean(body.error, 500), testId, test: Boolean(body.testId) || Boolean(cur && cur.test) };
    if (status === 'sent') entry.sentAt = Number(body.sentAt) || now();
    if (status === 'error') {
      entry.attempts = ((cur && cur.attempts) || 0) + 1;
      // An error after the send button was pressed may mean «sent but not confirmed» → never retried.
      entry.uncertain = body.beforeSend === false;
      if (entry.uncertain) entry.error = `${entry.error} — не удалось подтвердить отправку, проверьте чат вручную`.trim();
    }
    if (status === 'dry_run') entry.dryRunText = clean(body.detail, 300);
    await writeStatus(c, entry);
    return { ok: true, status };
  }

  async function heartbeat(body = {}) {
    const prev = await store.getValue(KEYS.robot, {}, { fresh: true });
    const t = now();
    const next = { ...prev, lastSeenAt: t };
    if (body.version !== undefined) next.version = clean(body.version, 20);
    if (body.dryRun !== undefined) next.dryRun = body.dryRun !== false;
    if (body.kaspi !== undefined) next.kaspi = ['ok', 'needs_login', 'unknown'].includes(body.kaspi) ? body.kaspi : 'unknown';
    if (body.quiet !== undefined) next.quiet = Boolean(body.quiet);
    if (body.sentLastHour !== undefined) next.sentLastHour = Number(body.sentLastHour) || 0;
    if (body.nextAllowedAt !== undefined) next.nextAllowedAt = Number(body.nextAllowedAt) || 0;
    if (body.cycle === 'end') next.lastCycleAt = t;
    if (body.error) { next.lastError = clean(body.error, 500); next.lastErrorAt = t; }
    if (body.ok) next.lastOkAt = t;
    const lines = (Array.isArray(body.log) ? body.log : []).map((l) => clean(l, 300)).filter(Boolean);
    if (lines.length) next.log = [...(Array.isArray(prev.log) ? prev.log : []), ...lines].slice(-LOG_LINES);
    await store.set(KEYS.robot, next);
    return { robot: robotView(next, t) };
  }

  return { claim, heartbeat, list, preview, queue, report, requestTest, saveSettings, scan, settings };
}

module.exports = { KEYS, MAX_ATTEMPTS, ONLINE_MS, STATUS_LABELS, createService, robotView };
