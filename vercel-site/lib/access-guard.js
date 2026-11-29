'use strict';

const crypto = require('node:crypto');

let hasWarnedAboutDisabledGuard = false;

// HTTP headers can carry only ISO-8859-1, so the browser sends the code
// encodeURIComponent()-encoded (a Cyrillic code would otherwise fail to be set
// at all). The server decodes it; a plain, unencoded code is still accepted.
function decodeCode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value; // not percent-encoded (or a stray '%'): use as is
  }
}

function sameSecret(given, expected) {
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function codeMatches(supplied, expected) {
  if (supplied == null || supplied === '') return false;
  const raw = String(supplied);
  const decoded = decodeCode(raw);
  // Evaluate both comparisons so timing does not depend on which form matched.
  const plain = sameSecret(raw, expected);
  const viaDecode = sameSecret(decoded, expected);
  return plain || viaDecode;
}

function protect(handler, { isPublic } = {}) {
  return function guardedHandler(req, res) {
    const expected = String(process.env.GB_ACCESS_CODE || '').trim();
    if (!expected) {
      if (!hasWarnedAboutDisabledGuard) {
        hasWarnedAboutDisabledGuard = true;
        console.warn('GB_ACCESS_CODE is not configured; API access guard is disabled');
      }
      return handler(req, res);
    }

    if (req.method === 'OPTIONS' || (typeof isPublic === 'function' && isPublic(req))) {
      return handler(req, res);
    }

    const headers = req.headers || {};
    const headerValue = headers['x-gb-access'] ?? headers['X-GB-Access'];
    const supplied = headerValue == null ? req.query?.access : headerValue;
    const code = Array.isArray(supplied) ? supplied[0] : supplied;

    if (codeMatches(code, expected)) {
      return handler(req, res);
    }

    res.statusCode = 401;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.end(JSON.stringify({
      ok: false,
      code: 'access_required',
      error: 'Требуется код доступа',
    }));
  };
}

module.exports = { protect, __test: { codeMatches, decodeCode } };
