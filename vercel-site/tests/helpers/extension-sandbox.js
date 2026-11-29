'use strict';

// Test helpers for the Chrome extension code (chrome-extension/kaspi-date):
//   serve(request, accessCode)  — a WHATWG Request → the real api/data.js (access guard + modules)
//   createStorage()             — chrome.storage.local that outlives a service worker
//   startWorker({ storage, ... }) — a fresh "service worker": new vm context, empty memory,
//                                  site-config.js + reviews-robot.js loaded like background.js does.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '../../../chrome-extension/kaspi-date');

async function serve(request, accessCode) {
  const url = new URL(request.url);
  const headers = Object.fromEntries(request.headers.entries());
  const text = request.method === 'GET' ? '' : await request.text();
  const req = { method: request.method, url: url.pathname + url.search, query: Object.fromEntries(url.searchParams), headers, body: text ? JSON.parse(text) : {} };
  const out = { statusCode: 200, body: '' };
  const res = { get statusCode() { return out.statusCode; }, set statusCode(v) { out.statusCode = v; }, setHeader() {}, end(v = '') { out.body = String(v); } };
  const previous = process.env.GB_ACCESS_CODE;
  process.env.GB_ACCESS_CODE = accessCode;
  try {
    await require('../../api/data')(req, res);
  } finally {
    if (previous === undefined) delete process.env.GB_ACCESS_CODE; else process.env.GB_ACCESS_CODE = previous;
  }
  return { request: { url: request.url, headers, text }, response: new Response(out.body, { status: out.statusCode, headers: { 'content-type': 'application/json' } }) };
}

function createStorage(initial = {}) {
  const data = new Map(Object.entries(structuredClone(initial)));
  const pick = (keys) => {
    if (keys == null) return Object.fromEntries([...data].map(([k, v]) => [k, structuredClone(v)]));
    const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys);
    const out = {};
    for (const k of list) if (data.has(k)) out[k] = structuredClone(data.get(k));
    return out;
  };
  return {
    data,
    local: {
      get: async (keys) => pick(keys),
      set: async (obj) => { for (const [k, v] of Object.entries(obj)) data.set(k, structuredClone(v)); },
      remove: async (keys) => { for (const k of [].concat(keys)) data.delete(k); },
    },
  };
}

function startWorker({ storage, accessCode, version = '1.5.3', fetchImpl } = {}) {
  const listeners = [];
  const sent = [];
  const noop = { addListener() {} };
  const chrome = {
    runtime: { getManifest: () => ({ version }), onInstalled: noop, onStartup: noop, onMessage: { addListener: (fn) => listeners.push(fn) }, getPlatformInfo: async () => ({}) },
    alarms: { get: (name, cb) => cb({ name }), create() {}, onAlarm: noop },
    storage: { local: storage.local },
  };
  const context = vm.createContext({
    chrome, console, URL, URLSearchParams, Headers, Request, Response, setTimeout, clearTimeout, Intl, Date, Math, JSON, encodeURIComponent, structuredClone,
    fetch: fetchImpl || (async (url, init) => {
      const request = new Request(url, init); // throws on a non-ISO-8859-1 header, like Chrome
      const r = await serve(request, accessCode);
      sent.push(r.request);
      return r.response;
    }),
  });
  for (const file of ['site-config.js', 'reviews-robot.js']) vm.runInContext(fs.readFileSync(path.join(EXT, file), 'utf8'), context, { filename: file });
  // chrome.runtime.sendMessage from the popup / bridge → this worker's onMessage listeners.
  const message = (msg) => new Promise((resolve) => {
    let async = false;
    for (const fn of listeners) if (fn(msg, {}, resolve) === true) async = true;
    if (!async) resolve(undefined);
  });
  return { context, sent, message };
}

module.exports = { EXT, createStorage, serve, startWorker };
