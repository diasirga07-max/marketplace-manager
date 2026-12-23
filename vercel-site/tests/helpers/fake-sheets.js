'use strict';

// In-memory stand-in for lib/google-sheets.js (A1 ranges, trimmed like the real API).
// install() patches the shared module object, so every require('../google-sheets') sees it.

const sheets = require('../../lib/google-sheets');

function colIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseRange(range) {
  const m = /^([A-Z]*)(\d*)(?::([A-Z]*)(\d*))?$/.exec(String(range).trim());
  if (!m) throw new Error(`fake-sheets: bad range ${range}`);
  const [, c0, r0, c1, r1] = m;
  const single = m[3] === undefined;
  return {
    c0: c0 ? colIndex(c0) : 0,
    r0: r0 ? Number(r0) - 1 : 0,
    c1: single ? (c0 ? colIndex(c0) : Infinity) : (c1 ? colIndex(c1) : Infinity),
    r1: single ? (r0 ? Number(r0) - 1 : Infinity) : (r1 ? Number(r1) - 1 : Infinity),
  };
}

function createFake() {
  const tabs = new Map();
  const hidden = new Map();
  const calls = [];
  const maxRows = new Map(); // tab → grid row count, when a test limits it (like a real sheet)
  const grid = (tab) => {
    if (!tabs.has(tab)) throw new Error(`fake-sheets: tab «${tab}» does not exist`);
    return tabs.get(tab);
  };
  const read = (tab, range) => {
    const g = grid(tab);
    const { c0, r0, c1, r1 } = parseRange(range);
    const out = [];
    for (let r = r0; r <= Math.min(r1, g.length - 1); r += 1) {
      const row = g[r] || [];
      const cells = row.slice(c0, c1 === Infinity ? undefined : c1 + 1).map((v) => (v == null ? '' : v));
      while (cells.length && cells[cells.length - 1] === '') cells.pop();
      out.push(cells);
    }
    while (out.length && out[out.length - 1].length === 0) out.pop();
    return out;
  };
  const write = (tab, range, values) => {
    const g = grid(tab);
    const { c0, r0 } = parseRange(range);
    values.forEach((row, i) => {
      const r = r0 + i;
      while (g.length <= r) g.push([]);
      row.forEach((v, j) => { g[r][c0 + j] = v; });
    });
  };
  const api = {
    configured: () => true,
    ensureSheet: async (title, header, { hidden: isHidden = true } = {}) => {
      calls.push(['ensureSheet', title]);
      if (tabs.has(title)) return false;
      tabs.set(title, []);
      hidden.set(title, Boolean(isHidden));
      if (header && header.length) write(title, 'A1', [header]);
      return true;
    },
    getValues: async (tab, range = 'A:Z') => { calls.push(['getValues', tab, range]); return read(tab, range); },
    batchGetValues: async (tab, ranges) => { calls.push(['batchGetValues', tab, ranges.length]); return ranges.map((r) => read(tab, r)); },
    putValues: async (tab, range, values) => {
      calls.push(['putValues', tab, range]);
      const { r0 } = parseRange(range);
      const limit = maxRows.get(tab);
      if (limit && r0 + values.length > limit) {
        throw Object.assign(new Error(`Google Sheets PUT 400: exceeds grid limits. Max rows: ${limit}`), { status: 400 });
      }
      write(tab, range, values);
      return {};
    },
    ensureRows: async (tab, lastRow) => {
      calls.push(['ensureRows', tab, lastRow]);
      const limit = maxRows.get(tab);
      if (!limit || limit >= lastRow) return { added: 0, rowCount: limit || lastRow };
      maxRows.set(tab, lastRow + 200);
      return { added: lastRow + 200 - limit, rowCount: lastRow + 200 };
    },
    batchPutValues: async (tab, data) => { calls.push(['batchPutValues', tab, data.length]); for (const d of data) write(tab, d.range, d.values); return {}; },
    clearValues: async (tab, range = 'A2:Z') => {
      calls.push(['clearValues', tab, range]);
      const g = grid(tab);
      const { c0, r0, c1, r1 } = parseRange(range);
      for (let r = r0; r <= Math.min(r1, g.length - 1); r += 1) {
        for (let c = c0; c <= Math.min(c1, (g[r] || []).length - 1); c += 1) if (g[r]) g[r][c] = '';
      }
      return {};
    },
  };
  return {
    api,
    calls,
    tabs,
    hidden,
    limitRows(tab, n) { maxRows.set(tab, n); },
    seed(tab, rows) { tabs.set(tab, rows.map((row) => row.slice())); hidden.set(tab, false); },
    rows(tab) { return read(tab, 'A1:ZZ'); },
  };
}

function install(fake) {
  const original = {};
  for (const [key, fn] of Object.entries(fake.api)) {
    original[key] = sheets[key];
    sheets[key] = fn;
  }
  return () => { for (const [key, fn] of Object.entries(original)) sheets[key] = fn; };
}

module.exports = { createFake, install, parseRange };
