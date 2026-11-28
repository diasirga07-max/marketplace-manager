'use strict';

const $ = (id) => document.getElementById(id);
const fmt = (ms) => (ms ? new Date(ms).toLocaleString('ru-RU', { timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const pill = (text, cls) => `<span class="pill ${cls}">${text}</span>`;
const msg = (text) => { $('msg').textContent = text; };

function send(message) {
  return new Promise((resolve) => chrome.runtime.sendMessage(message, (r) => resolve(chrome.runtime.lastError ? { ok: false, error: chrome.runtime.lastError.message } : r)));
}

async function refresh() {
  const s = await send({ type: 'REVIEWS_STATUS' });
  if (!s || !s.ok) { msg(s && s.error || 'Нет ответа от расширения'); return; }
  $('ver').textContent = `v${s.version}`;
  $('mode').innerHTML = s.dryRun ? pill('DRY_RUN', 'warn') : pill('боевой', 'ok');
  $('dry').checked = s.dryRun;
  $('kaspi').innerHTML = s.kaspi === 'ok' ? pill('вход выполнен', 'ok') : s.kaspi === 'needs_login' ? pill('нужен вход', 'err') : pill('ещё не проверен', 'warn');
  $('last').textContent = `${fmt(s.lastCycleAt)}${s.running ? ' (идёт сейчас)' : ''}${s.quiet ? ' · ночь' : ''}`;
  $('hour').textContent = `${s.sentLastHour} / 30`;
  $('site').innerHTML = s.hasAccessCode ? pill('подключён', 'ok') : pill('нет кода доступа', 'warn');
  $('origin').value = s.origin;
  $('log').textContent = (s.log || []).join('\n') || '—';
  $('log').scrollTop = $('log').scrollHeight;
  if (s.lastError) msg(`Последняя ошибка: ${s.lastError}`);
}

$('dry').addEventListener('change', async (e) => {
  const on = e.target.checked;
  if (!on && !confirm('Выключить DRY_RUN? Робот начнёт отправлять сообщения покупателям, если на сайте включена автоотправка.')) { e.target.checked = true; return; }
  await chrome.storage.local.set({ gbReviewsDryRun: on });
  refresh();
});

$('run').addEventListener('click', async () => {
  $('run').disabled = true;
  msg('Проверяю очередь… окно можно закрыть, робот продолжит сам.');
  const r = await send({ type: 'REVIEWS_RUN_NOW' });
  $('run').disabled = false;
  msg(r && r.ok ? `Готово${r.processed != null ? `: обработано ${r.processed}, отправлено ${r.sent || 0}` : ''}${r.skipped ? ` (${r.skipped})` : ''}` : `Ошибка: ${r && r.error || 'неизвестно'}`);
  refresh();
});

$('wb').addEventListener('click', async () => {
  msg('WB цены обновляются…');
  const r = await send({ type: 'WB_SYNC_NOW' });
  msg(r && r.ok !== false ? 'WB цены обновлены' : `WB: ${r && r.error || 'ошибка'}`);
});

$('save').addEventListener('click', async () => {
  const origin = $('origin').value.trim().replace(/\/$/, '');
  const patch = {};
  if (origin) {
    if (!/^https:\/\/grants-book-kaspi-assistant(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(origin)) { msg('Адрес сайта должен быть https://grants-book-kaspi-assistant….vercel.app'); return; }
    patch.gbSiteOrigin = origin;
  }
  if ($('code').value.trim()) patch.gbAccessCode = $('code').value.trim();
  await chrome.storage.local.set(patch);
  $('code').value = '';
  msg('Сохранено');
  refresh();
});

function download(name, blob) {
  const url = URL.createObjectURL(blob);
  return chrome.downloads.download({ url, filename: `grants-book-chat/${name}`, saveAs: false, conflictAction: 'uniquify' })
    .finally(() => setTimeout(() => URL.revokeObjectURL(url), 60_000));
}

$('snap').addEventListener('click', async () => {
  $('snap').disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !/^https:\/\/kaspi\.kz\//.test(tab.url || '')) throw new Error('Откройте вкладку kaspi.kz/mc с чатом и нажмите кнопку там');
    const { gbReviewsSelectors } = await chrome.storage.local.get(['gbReviewsSelectors']);
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['kaspi-review.js'] });
    const frames = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: (cfg) => window.__GB_REVIEW__.snapshot({ cfg }),
      args: [gbReviewsSelectors || {}],
    });
    const png = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const results = frames.map((f) => f.result).filter(Boolean);
    const meta = {
      extensionVersion: chrome.runtime.getManifest().version,
      takenAt: new Date().toISOString(),
      frames: results.map(({ html, ...rest }) => ({ ...rest, htmlLength: html.length })),
    };
    await download(`chat-${stamp}.json`, new Blob([JSON.stringify(meta, null, 2)], { type: 'application/json' }));
    for (const [i, r] of results.entries()) {
      await download(`chat-${stamp}${i ? `-frame${i}` : ''}.html`, new Blob([r.html], { type: 'text/html' }));
    }
    await download(`chat-${stamp}.png`, await (await fetch(png)).blob());
    const top = results[0] && results[0].probe;
    msg(`Сохранено в «Загрузки/grants-book-chat/»: chat-${stamp}.json, .html, .png\n`
      + `Поле ввода: ${top && top.chosenInput ? 'найдено' : 'не найдено'} · кнопка «Отправить»: ${top && top.sendButton ? 'найдена' : 'не найдена'}`);
  } catch (error) {
    msg(`Не удалось снять структуру: ${error.message || error}`);
  } finally {
    $('snap').disabled = false;
  }
});

refresh();
