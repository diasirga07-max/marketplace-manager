'use strict';

// Память робота между перезапусками: data/robot-state.json (права 600).
// Здесь нет паролей и кодов. Есть: счётчики дня, что ждёт решения владельца,
// отпечатки обработанных чатов и хэши уже отправленных текстов (не сами тексты).

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { almatyNow, nameKey } = require('./chat/rules');

const hash = (text) => crypto.createHash('sha256').update(String(text || '').toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);

function emptyDay(date) {
  return { date, replies: 0, reviewRequests: 0, reviewsSkipped: 0, errors: 0, needsOwner: [], notes: [] };
}

function createRobotState(file, { now = () => Date.now() } = {}) {
  let data = null;

  function load() {
    if (data) return data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      data = {};
    }
    data.chats = data.chats || {};
    data.held = data.held || {};
    data.history = Array.isArray(data.history) ? data.history : [];
    data.day = data.day || emptyDay(almatyNow(now()).date);
    data.reviews = data.reviews || { date: '', done: false, autoSendTurnedOn: false };
    data.summarySentFor = data.summarySentFor || '';
    rollover();
    return data;
  }

  function save() {
    if (!data) return;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch {}
  }

  // Новый день по Алматы: вчерашний итог уходит в историю.
  function rollover() {
    const today = almatyNow(now()).date;
    if (data.day.date === today) return;
    data.history = [data.day, ...data.history].slice(0, 14);
    data.day = emptyDay(today);
  }

  function day() {
    load();
    rollover();
    return data.day;
  }

  function chat(name) {
    load();
    const key = nameKey(name) || '?';
    data.chats[key] = data.chats[key] || { sent: [], sig: '', at: 0 };
    return data.chats[key];
  }

  function wasSent(name, text) {
    return chat(name).sent.includes(hash(text));
  }

  function markSent(name, text) {
    const c = chat(name);
    c.sent = [...c.sent, hash(text)].slice(-200);
    c.at = now();
  }

  function note(line) {
    const d = day();
    d.notes = [...d.notes, String(line).slice(0, 300)].slice(-50);
  }

  function addNeedsOwner(item) {
    const d = day();
    const key = `${nameKey(item.buyer)}|${item.reason}`;
    if (d.needsOwner.some((x) => `${nameKey(x.buyer)}|${x.reason}` === key)) return false;
    d.needsOwner = [...d.needsOwner, { ...item, at: now() }].slice(-50);
    return true;
  }

  // Чаты, где покупатель просит вернуть деньги или отменить заказ: не отвечаем, пока владелец не снимет.
  function hold(name, info) {
    load();
    const key = nameKey(name);
    if (!key) return false;
    const fresh = !data.held[key];
    data.held[key] = { buyer: name, ...(data.held[key] || {}), ...info, at: (data.held[key] && data.held[key].at) || now() };
    return fresh;
  }

  function isHeld(name) {
    load();
    return Boolean(data.held[nameKey(name)]);
  }

  function release(name) {
    load();
    const key = nameKey(name);
    const had = Boolean(data.held[key]);
    delete data.held[key];
    return had;
  }

  function summary(holdNames = []) {
    const d = day();
    const held = Object.values(load().held).map((h) => ({ buyer: h.buyer, product: h.product || '', reason: h.reason || 'возврат денег или отмена' }));
    for (const name of holdNames) {
      if (!held.some((h) => nameKey(h.buyer) === nameKey(name))) held.push({ buyer: name, product: '', reason: 'ждёт вашего решения (список KASPI_CHAT_HOLD_NAMES)' });
    }
    return {
      date: d.date,
      replies: d.replies,
      reviewRequests: d.reviewRequests,
      reviewsSkipped: d.reviewsSkipped,
      errors: d.errors,
      pending: [...held, ...d.needsOwner.map((x) => ({ buyer: x.buyer, product: x.product || '', reason: x.reason }))],
      notes: d.notes.slice(-15),
      history: load().history.slice(0, 7).map((h) => ({ date: h.date, replies: h.replies, reviewRequests: h.reviewRequests })),
    };
  }

  return { load, save, day, chat, wasSent, markSent, note, addNeedsOwner, hold, isHeld, release, summary, get raw() { return load(); } };
}

module.exports = { createRobotState, hash };
