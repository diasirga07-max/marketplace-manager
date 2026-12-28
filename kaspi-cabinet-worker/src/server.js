'use strict';

// HTTP API воркера для сайта GRANTS BOOK. Все запросы, кроме /health, требуют
// заголовок Authorization: Bearer <KASPI_WORKER_SECRET>.
//   GET  /health            жив ли воркер (без данных)
//   GET  /status            состояние входа (без логина, пароля и кода)
//   POST /code {code}       код подтверждения, который ввели на сайте
//   POST /relogin           «Повторить вход»
//   POST /session {storageState}  сессия после ручного входа (npm run login:manual -- --push)
//   GET  /summary           итог дня робота чатов и отзывов (без текстов переписки)
//   GET  /probe             разметка виджета «Сообщения» для правки селекторов (без текстов)
//   POST /release {name}    снова отвечать покупателю, чей чат был остановлен из-за возврата
//   POST /postpone/dates {codes}           «Приёмка заказов»: на какие даты Kaspi даёт перенести прибытие
//   POST /orders/arrival {codes}           «Планируемая дата прибытия» заказов из кабинета
//   POST /postpone {code, days, date}      перенести «Планируемую дату прибытия» предзаказа
//   POST /kaspi-product {code}             данные товара со страницы витрины (для «Копирования карточек»)

const http = require('node:http');
const crypto = require('node:crypto');
const { isStorageState } = require('./session-store');
const { log, redact } = require('./log');

function sameSecret(given, expected) {
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(value && typeof value === 'object' ? value : {});
      } catch {
        reject(Object.assign(new Error('Неверный JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function createServer({ secret, gate, onRelogin, onSession, routes = {}, now = () => Date.now() }) {
  let codeTries = [];

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://worker');
    const route = `${req.method} ${url.pathname.replace(/\/+$/, '') || '/'}`;
    try {
      if (route === 'GET /health') {
        // Версия без секретов: коммит Railway и список возможностей — по ним сайт видит, обновлён ли воркер.
        const commit = String(process.env.RAILWAY_GIT_COMMIT_SHA || '').slice(0, 7);
        return send(res, 200, { ok: true, commit, features: ['products-barcodes-file', 'barcodes-upload', 'orders-arrival'] });
      }

      if (!secret) return send(res, 503, { ok: false, error: 'На воркере не задан GB_ACCESS_CODE (или KASPI_WORKER_SECRET)' });
      const header = String(req.headers.authorization || '');
      if (!sameSecret(header, `Bearer ${secret}`)) return send(res, 401, { ok: false, error: 'Unauthorized' });

      switch (route) {
        case 'GET /status':
          return send(res, 200, { ok: true, ...gate.snapshot() });
        case 'POST /code': {
          const minuteAgo = now() - 60_000;
          codeTries = codeTries.filter((t) => t > minuteAgo);
          if (codeTries.length >= 10) return send(res, 429, { ok: false, error: 'Слишком много попыток, подождите минуту' });
          codeTries.push(now());
          const body = await readJson(req, 4_096);
          const result = gate.submitCode(body.code);
          return send(res, result.ok ? 200 : 409, { ...result, ...gate.snapshot() });
        }
        case 'POST /relogin':
          await readJson(req, 4_096);
          onRelogin();
          return send(res, 202, { ok: true, ...gate.snapshot() });
        case 'POST /session': {
          const body = await readJson(req, 2_000_000);
          if (!isStorageState(body.storageState)) return send(res, 400, { ok: false, error: 'Нет storageState' });
          await onSession(body.storageState);
          return send(res, 200, { ok: true, ...gate.snapshot() });
        }
        default:
          if (routes[route]) {
            const body = req.method === 'POST' ? await readJson(req, routes[route].maxBody || 16_384) : {};
            return send(res, 200, { ok: true, ...(await routes[route](body)) });
          }
          return send(res, 404, { ok: false, error: 'Not found' });
      }
    } catch (error) {
      log.warn('server', route, error && error.message);
      // Первая строка причины (без логина, пароля и кодов) — чтобы на сайте было видно, что сломалось.
      const reason = redact(String((error && error.message) || error || '').split('\n')[0]).slice(0, 200);
      return send(res, error && error.status ? error.status : 500, { ok: false, error: error && error.status ? error.message : `Ошибка воркера${reason ? `: ${reason}` : ''}` });
    }
  });
}

module.exports = { createServer };
