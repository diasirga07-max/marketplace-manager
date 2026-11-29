'use strict';
// GRANTS BOOK · «Отзывы»: the review link must use the Kaspi product code — the number at the end of
// the product link in the order card (kaspi.kz/shop/p/istorija-kazahstana-sbornik-testov-160428768
// → 160428768). The seller's article (e.g. 167445435) is NOT it.
// The site builds the message from Kaspi Shop API data; right before sending, the robot reads the
// product links on the order page (the source of truth) and rebuilds every review link from them.
// If a product cannot be matched, nothing is sent.
//
// Loaded in the service worker (importScripts) and in the Kaspi tab (executeScript files) as
// globalThis.GBReviewLinks; pure functions, covered by vercel-site/tests/review-links.test.js.
(function (g) {
  const REVIEW_URL = 'https://kaspi.kz/shop/review/productreview';

  // ".../shop/p/istorija-kazahstana-sbornik-testov-160428768/?c=750000000" → "160428768"
  function productCodeFromHref(href) {
    const m = String(href || '').match(/\/shop\/p\/(?:[^/?#]*-)?(\d{5,})(?:[/?#]|$)/);
    return m ? m[1] : '';
  }

  function reviewUrl(orderCode, productCode) {
    return `${REVIEW_URL}?orderCode=${encodeURIComponent(String(orderCode))}&productCode=${encodeURIComponent(String(productCode))}&rating=5`;
  }

  const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  function sameProduct(a, b) {
    const x = norm(a); const y = norm(b);
    if (!x || !y) return false;
    if (x === y || x.includes(y) || y.includes(x)) return true;
    const head = (s) => s.split(' ').slice(0, 4).join(' ');
    return head(x).length >= 8 && head(x) === head(y);
  }

  // message: text from the site; links: [{name, productCode}] the site used;
  // pageProducts: [{code, name}] read from the order card.
  // → { ok, text, links:[{name, from, to}], error }
  function fixMessage({ message, orderCode, links, pageProducts }) {
    const text = String(message || '');
    const page = (Array.isArray(pageProducts) ? pageProducts : []).filter((p) => /^\d{5,}$/.test(String(p.code || '')));
    const used = (Array.isArray(links) ? links : []).filter((l) => l && l.productCode);
    if (!page.length) return { ok: false, text, links: [], error: 'На странице заказа не найдена ссылка на товар (/shop/p/…) — не знаю код товара для отзыва' };
    if (!used.length) return { ok: false, text, links: [], error: 'В сообщении нет ссылки на отзыв' };
    const uniquePage = [...new Map(page.map((p) => [p.code, p])).values()];
    const mapping = [];
    for (const link of used) {
      let target = uniquePage.find((p) => p.code === String(link.productCode));
      if (!target && used.length === 1 && uniquePage.length === 1) target = uniquePage[0];
      if (!target) {
        const byName = uniquePage.filter((p) => sameProduct(p.name, link.name));
        if (byName.length === 1) target = byName[0];
      }
      if (!target) return { ok: false, text, links: [], error: `Товар «${link.name || link.productCode}» не найден на странице заказа — ссылку на отзыв не собрать` };
      mapping.push({ name: link.name || target.name, from: String(link.productCode), to: target.code });
    }
    // Two passes through placeholders, so codes cannot chain. Links that share the same source code
    // (e.g. several products with the placeholder 0) are replaced in their own «Name»: link line.
    let out = text;
    const token = (i) => `\u0000${i}\u0000`;
    mapping.forEach((m, i) => {
      if (m.from === m.to) return;
      const shared = mapping.filter((x) => x.from === m.from).length > 1;
      if (shared) {
        const line = `«${m.name}»: ${reviewUrl(orderCode, m.from)}`;
        out = out.split(line).join(line.replace(`productCode=${m.from}&`, `productCode=${token(i)}&`));
      }
      else out = out.split(`productCode=${m.from}&`).join(`productCode=${token(i)}&`);
    });
    mapping.forEach((m, i) => { out = out.split(`productCode=${token(i)}&`).join(`productCode=${m.to}&`); });
    // Every link left in the text must point to this order and to a product of this order.
    const codes = new Set(uniquePage.map((p) => p.code));
    for (const m of out.matchAll(/productreview\?orderCode=(\d+)&productCode=(\d+)/g)) {
      if (m[1] !== String(orderCode)) return { ok: false, text, links: [], error: `Ссылка указывает на другой заказ (${m[1]})` };
      if (!codes.has(m[2])) return { ok: false, text, links: [], error: `Код товара ${m[2]} не совпадает со страницей заказа` };
    }
    return { ok: true, text: out, links: mapping };
  }

  g.GBReviewLinks = { productCodeFromHref, reviewUrl, fixMessage, sameProduct };
})(globalThis);
