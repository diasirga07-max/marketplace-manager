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
  renderSite(s.site);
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

// «Сайт» — only what the server confirmed: «подключён» means a real request with this code succeeded.
function renderSite(site) {
  if (!site) return;
  const when = site.verifiedAt ? ` · проверено ${fmt(site.verifiedAt)}` : '';
  if (!site.hasCode) $('site').innerHTML = pill('нет кода доступа', 'warn');
  else if (site.status === 'ok') $('site').innerHTML = pill('подключён', 'ok') + `<span class="hint">${when}</span>`;
  else if (site.status === 'rejected') $('site').innerHTML = pill('код отклонён', 'err');
  else $('site').innerHTML = pill('не проверен', 'warn');
  $('siteErr').textContent = site.status === 'ok' ? '' : (site.lastError || '');
}

// Opening the popup re-checks the saved code with the server.
async function verifySite() {
  $('site').innerHTML = pill('проверяю…', 'warn');
  const r = await send({ type: 'REVIEWS_VERIFY_SITE' });
  if (r && r.ok) renderSite({ ...r.site, hasCode: Boolean(r.site.accessCode) });
}

$('save').addEventListener('click', async () => {
  const origin = $('origin').value.trim().replace(/\/+$/, '');
  const accessCode = $('code').value.trim();
  if (origin && !/^https:\/\/grants-book-kaspi-assistant(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(origin)) { msg('Адрес сайта должен быть https://grants-book-kaspi-assistant….vercel.app'); return; }
  if (!accessCode && !origin) { msg('Введите код доступа'); return; }
  $('save').disabled = true;
  msg('Проверяю код на сервере…');
  const r = await send({ type: 'REVIEWS_SAVE_SITE', origin, accessCode });
  $('save').disabled = false;
  if (!r || !r.ok) { msg(`Ошибка: ${r && r.error || 'нет ответа от расширения'}`); return; }
  if (r.result && r.result.ok) { $('code').value = ''; msg(r.unchanged ? 'Этот код уже сохранён и работает' : 'Код принят сервером и сохранён'); }
  else if (r.saved) msg(`Код сохранён, но не проверен: ${r.result.error}`);
  else msg(`Не сохранено: ${r.result && r.result.error || 'сервер не принял код'}`);
  renderSite({ ...r.site, hasCode: Boolean(r.site.accessCode) });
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
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['review-links.js', 'kaspi-review.js'] });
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
      + `Поле ввода: ${top && top.input ? 'найдено' : 'не найдено'} · кнопка отправки: ${top && top.send ? 'найдена' : 'не найдена'} · товаров в карточке: ${top && top.products ? top.products.length : 0}`);
  } catch (error) {
    msg(`Не удалось снять структуру: ${error.message || error}`);
  } finally {
    $('snap').disabled = false;
  }
});

refresh().then(verifySite);
