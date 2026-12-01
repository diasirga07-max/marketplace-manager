'use strict';

// 24h cache for Kaspi classification data: memory → Vercel Runtime Cache.

const MEM = globalThis.__GB_CARDS_CACHE || (globalThis.__GB_CARDS_CACHE = new Map());
let fnsPromise = null;

async function runtimeCache() {
  if (!fnsPromise) fnsPromise = import('@vercel/functions').catch(() => null);
  const fns = await fnsPromise;
  if (!fns || typeof fns.getCache !== 'function') return null;
  try { return fns.getCache({ namespace: 'grants-book-cards-cache-v1' }); } catch { return null; }
}

async function cached(key, ttlSec, load) {
  const mem = MEM.get(key);
  if (mem && mem.exp > Date.now()) return mem.value;
  const rc = await runtimeCache();
  if (rc) {
    try {
      const hit = await rc.get(key);
      if (hit && hit.exp > Date.now()) {
        MEM.set(key, hit);
        return hit.value;
      }
    } catch { /* ignore */ }
  }
  const value = await load();
  const entry = { value, exp: Date.now() + ttlSec * 1000 };
  MEM.set(key, entry);
  if (rc) { try { await rc.set(key, entry, { ttl: ttlSec, tags: ['grants-book-cards'] }); } catch { /* ignore */ } }
  return value;
}

module.exports = { cached };
