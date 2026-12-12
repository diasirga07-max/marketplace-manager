'use strict';

// Код подтверждения Kaspi из почты Gmail (IMAP).
//
// Берём только письма от noreply@kaspi.kz, которые пришли ПОСЛЕ запроса кода,
// самое новое первым, и достаём из текста 6 цифр («Ваш код подтверждения: 123456»).
// Код возвращается только в шаг ввода: он не пишется в журнал, файл или ответ API
// и сразу добавляется в список секретов, которые журнал заменяет на ***.
// Доступ к почте: GMAIL_USER и GMAIL_APP_PASSWORD (пароль приложения Google).

const { addSecret, redact } = require('./log');

const KASPI_SENDER = 'noreply@kaspi.kz';

// Текст письма → код или ''. HTML-теги и лишние пробелы убираем заранее.
function extractKaspiCode(raw) {
  const text = String(raw || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ');
  const labelled = text.match(/(?:код\w*\s+подтверждени\w*|растау\s+код\w*|верификаци\w*\s+код\w*|код\w*)[^0-9]{0,40}(\d{6})(?!\d)/i);
  if (labelled) return labelled[1];
  const all = [...new Set((text.match(/(?<!\d)\d{6}(?!\d)/g) || []))];
  return all.length === 1 ? all[0] : '';
}

function senderOf(message) {
  const from = message && message.envelope && message.envelope.from;
  const first = Array.isArray(from) ? from[0] : null;
  return String((first && first.address) || '').trim().toLowerCase();
}

function abortError() {
  return Object.assign(new Error('Ожидание письма отменено'), { code: 'cancelled' });
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const timer = setTimeout(done, ms);
    function done() {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function defaultConnect({ user, password }) {
  const { ImapFlow } = require('imapflow');
  return async () => {
    const client = new ImapFlow({
      host: 'imap.gmail.com',
      port: 993,
      secure: true,
      auth: { user, pass: password },
      logger: false, // журнал imapflow не включаем вовсе
    });
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    return {
      async search(sinceMs) {
        await client.noop().catch(() => {});
        const since = new Date(sinceMs - 24 * 3_600_000); // IMAP SINCE считает по дням
        const uids = await client.search({ from: KASPI_SENDER, since }, { uid: true });
        return Array.isArray(uids) ? uids : [];
      },
      async fetch(uid) {
        return client.fetchOne(String(uid), { envelope: true, internalDate: true, source: true }, { uid: true });
      },
      async close() {
        try { lock.release(); } catch {}
        await client.logout().catch(() => {});
      },
    };
  };
}

async function messageText(message) {
  if (!message || !message.source) return '';
  try {
    const { simpleParser } = require('mailparser');
    const parsed = await simpleParser(message.source);
    return `${parsed.subject || ''}\n${parsed.text || ''}\n${typeof parsed.html === 'string' ? parsed.html : ''}`;
  } catch {
    return message.source.toString('utf8');
  }
}

// user / password: GMAIL_USER / GMAIL_APP_PASSWORD. connect и parse подменяются в тестах.
function createGmailCodeReader({ user, password, connect, parse = messageText, now = () => Date.now() } = {}) {
  const configured = Boolean(user && password);
  const open = connect || (configured ? defaultConnect({ user, password }) : null);
  const used = new Set(); // письма, чей код уже вводили (храним только номер письма)

  // since: время запроса кода (мс). Возвращает код или бросает ошибку с code:
  // 'code_timeout' (письма нет), 'cancelled' (код ввели на сайте раньше), 'mail_error'.
  async function waitForCode({ since, timeoutMs = 3 * 60_000, pollMs = 5_000, skewMs = 60_000, signal } = {}) {
    if (!open) throw Object.assign(new Error('Не заданы GMAIL_USER и GMAIL_APP_PASSWORD'), { code: 'mail_off' });
    const deadline = now() + timeoutMs;
    let box = null;
    let lastError = null;
    try {
      while (now() < deadline) {
        if (signal && signal.aborted) throw abortError();
        try {
          if (!box) box = await open();
          const uids = (await box.search(since)).map(Number).filter((n) => !used.has(n)).sort((a, b) => b - a);
          for (const uid of uids) {
            const message = await box.fetch(uid);
            if (!message || senderOf(message) !== KASPI_SENDER) continue;
            const at = new Date(message.internalDate || 0).getTime();
            if (!(at >= since - skewMs)) continue; // письмо до запроса кода — старое
            const code = extractKaspiCode(await parse(message));
            if (!code) continue;
            used.add(uid);
            addSecret(code);
            return code;
          }
          lastError = null;
        } catch (error) {
          if (error && error.code === 'cancelled') throw error;
          lastError = error;
          if (box) await box.close().catch(() => {});
          box = null;
        }
        await sleep(Math.max(0, Math.min(pollMs, deadline - now())), signal);
      }
    } finally {
      if (box) await box.close().catch(() => {});
    }
    if (lastError) {
      throw Object.assign(new Error(`Почта Gmail недоступна: ${redact(lastError.message || String(lastError))}`), { code: 'mail_error' });
    }
    throw Object.assign(new Error('Письмо с кодом от Kaspi не пришло'), { code: 'code_timeout' });
  }

  return { configured, waitForCode };
}

module.exports = { createGmailCodeReader, extractKaspiCode, KASPI_SENDER };
