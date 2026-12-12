'use strict';

// Письмо владельцу, когда вход сорвался или есть что решить (возврат денег и т.п.).
// Отправляем с GMAIL_USER на KASPI_NOTIFY_TO (по умолчанию тот же GMAIL_USER)
// через SMTP Gmail с паролем приложения. В письме нет паролей и кодов: текст
// проходит через redact(). Одно и то же событие (key) не чаще раза в repeatMs.

const { log, redact } = require('./log');

function createNotifier({ user, password, to, transport, now = () => Date.now(), repeatMs = 6 * 3_600_000 } = {}) {
  const enabled = Boolean(transport || (user && password));
  const recipient = to || user;
  const sentAt = new Map();
  let mailer = transport || null;

  function getMailer() {
    if (!mailer) {
      const nodemailer = require('nodemailer');
      mailer = nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: { user, pass: password },
        logger: false,
        debug: false,
      });
    }
    return mailer;
  }

  // key: одинаковые события склеиваются. force: отправить даже если недавно отправляли.
  async function notify({ key, subject, text, force = false }) {
    if (!enabled || !recipient) return { sent: false, reason: 'off' };
    if (!force && key && sentAt.has(key) && now() - sentAt.get(key) < repeatMs) return { sent: false, reason: 'recent' };
    try {
      await getMailer().sendMail({
        from: `GRANTS BOOK робот <${user || recipient}>`,
        to: recipient,
        subject: redact(subject),
        text: redact(text),
      });
      if (key) sentAt.set(key, now());
      return { sent: true };
    } catch (error) {
      log.warn('Письмо владельцу не ушло:', error && error.message);
      return { sent: false, reason: 'error' };
    }
  }

  return { enabled, notify };
}

module.exports = { createNotifier };
