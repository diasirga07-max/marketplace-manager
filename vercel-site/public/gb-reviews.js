(()=>{
'use strict';
// GRANTS BOOK · «Отзывы»: просьба оставить отзыв в чат Kaspi после выдачи заказа.
// Сайт только показывает и настраивает. Заказы читает сервер (/api/data?module=reviews),
// а отправляет Chrome-расширение GRANTS BOOK во вкладке kaspi.kz/mc.
if(window.GB_REVIEWS_LOADED)return;
window.GB_REVIEWS_LOADED=true;

const API='/api/data';
const FILTERS=[['all','Все'],['pending','Ожидают'],['dry_run','DRY_RUN'],['sending','Отправляются'],['sent','Отправлено'],['error','Ошибки'],['skipped','Пропущено']];
const ROBOT_CLS={online:'ok',offline:'muted',needs_login:'warn',error:'err'};
const STATUS_CLS={pending:'muted',dry_run:'info',sending:'warn',sent:'ok',error:'err',skipped:'muted'};
const state={open:false,data:null,loading:false,error:'',filter:'all',selected:'',busy:'',overflow:'',showTemplate:false,timer:null,notice:null,resetTpl:false};

const $=(s,r=document)=>r.querySelector(s);
const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=ms=>ms?new Date(ms).toLocaleString('ru-RU',{timeZone:'Asia/Almaty',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
const ago=ms=>{if(!ms)return '';const m=Math.round((Date.now()-ms)/60000);return m<1?'только что':m<60?`${m} мин назад`:m<1440?`${Math.round(m/60)} ч назад`:`${Math.round(m/1440)} дн назад`};

async function api(op,{params={},body,timeout=120000}={}){
  const q=new URLSearchParams({module:'reviews',op,...params});
  const ctrl=new AbortController(),t=setTimeout(()=>ctrl.abort(),timeout);
  try{
    const r=await fetch(API+'?'+q,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,cache:'no-store',signal:ctrl.signal});
    let j={};try{j=await r.json()}catch{throw new Error(`Сервер вернул HTTP ${r.status} без данных`)}
    if(!r.ok||j.ok===false){if(r.status===401&&j.code==='access_required')throw new Error('Нужен код доступа GRANTS BOOK');throw new Error(j.error||`HTTP ${r.status}`)}
    return j;
  }catch(e){if(e.name==='AbortError')throw new Error('Сервер не ответил вовремя');throw e}
  finally{clearTimeout(t)}
}

// ---------- extension channel (see chrome-extension/kaspi-date/grants-bridge.js) ----------
const extVersion=()=>document.documentElement.getAttribute('data-gb-extension')||'';
function runRobotNow(){
  return new Promise(resolve=>{
    if(!extVersion())return resolve({ok:false,error:'Расширение GRANTS BOOK не найдено в этом браузере — робот проверит очередь сам в течение 20 минут'});
    const id='r'+Date.now();const root=document.documentElement;root.setAttribute('data-gb-reviews-run',id);
    const started=Date.now();
    const poll=setInterval(()=>{
      let res=null;try{res=JSON.parse(root.getAttribute('data-gb-reviews-result')||'null')}catch{}
      if(res&&res.id===id){clearInterval(poll);resolve(res)}
      else if(Date.now()-started>40*60000){clearInterval(poll);resolve({ok:false,error:'Робот не ответил'})}
    },1500);
  });
}

// ---------- styles ----------
function addStyle(){
  if($('#gbReviewsStyle'))return;
  const st=document.createElement('style');st.id='gbReviewsStyle';st.textContent=`
#gbReviews{--bg:#f5f7fa;--card:#fff;--line:#e4e7ec;--ink:#101828;--muted:#667085;--soft:#f2f4f7;position:fixed;inset:58px 0 0;z-index:2147483250;background:var(--bg);display:none;flex-direction:column;font-family:Inter,Arial,sans-serif;color:var(--ink);overflow:auto}
#gbReviews *{box-sizing:border-box}
.gr-head{background:var(--card);border-bottom:1px solid var(--line);padding:12px 18px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;position:sticky;top:0;z-index:2}
.gr-title{font-size:24px;font-weight:900;margin-right:auto}.gr-sub{font-size:12px;color:var(--muted);font-weight:500}
.gr-btn{border:1px solid var(--line);background:var(--card);border-radius:10px;padding:8px 12px;font-weight:800;cursor:pointer;color:var(--ink);font-size:13px;font-family:inherit}
.gr-btn.dark{background:var(--ink);color:var(--card);border-color:var(--ink)}.gr-btn.green{background:#067647;color:#fff;border-color:#067647}.gr-btn:disabled{opacity:.5;cursor:not-allowed}
.gr-body{padding:16px 18px;display:grid;gap:14px;max-width:1300px;width:100%;margin:0 auto}
.gr-card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:14px 16px}
.gr-row{display:flex;flex-wrap:wrap;gap:10px 18px;align-items:center}
.gr-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:800;white-space:nowrap}
.gr-pill.ok{background:rgba(18,183,106,.14);color:#12a05c}.gr-pill.warn{background:rgba(247,144,9,.15);color:#c4690b}.gr-pill.err{background:rgba(240,68,56,.14);color:#e0352b}.gr-pill.muted{background:var(--soft);color:var(--muted)}.gr-pill.info{background:rgba(46,144,250,.14);color:#2e7fe0}
.gr-k{font-size:11px;color:var(--muted);text-transform:uppercase;font-weight:800;letter-spacing:.03em}.gr-v{font-size:14px;font-weight:700}
.gr-switch{display:inline-flex;align-items:center;gap:10px;cursor:pointer;font-weight:800;font-size:15px}
.gr-switch input{appearance:none;width:44px;height:24px;border-radius:999px;background:var(--line);position:relative;cursor:pointer;transition:.15s;margin:0}
.gr-switch input:checked{background:#067647}.gr-switch input::after{content:'';position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;transition:.15s}.gr-switch input:checked::after{left:23px}
.gr-note{font-size:12px;color:var(--muted);margin-top:6px;line-height:1.45}
.gr-alert{padding:10px 12px;border-radius:10px;font-size:13px;line-height:1.4}.gr-alert.err{background:rgba(240,68,56,.12);color:#e0352b}.gr-alert.warn{background:rgba(247,144,9,.13);color:#c4690b}.gr-alert.ok{background:rgba(18,183,106,.12);color:#12a05c}
.gr-chips{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px}
.gr-chip{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:999px;padding:5px 10px;font-size:12px;font-weight:800;cursor:pointer}.gr-chip.on{background:var(--ink);color:var(--card);border-color:var(--ink)}
.gr-tablewrap{overflow:auto}
.gr-table{width:100%;border-collapse:collapse;font-size:13px}
.gr-table th{text-align:left;font-size:11px;color:var(--muted);text-transform:uppercase;padding:8px;border-bottom:1px solid var(--line);white-space:nowrap}
.gr-table td{padding:8px;border-bottom:1px solid var(--soft);vertical-align:top}
.gr-table tr.sel td{background:rgba(46,144,250,.10)}.gr-table tr{cursor:pointer}
.gr-code{font-family:ui-monospace,monospace;font-weight:800}.gr-err{color:#e0352b;font-size:12px;max-width:360px}.gr-goods{max-width:380px}
textarea.gr-tpl{width:100%;min-height:280px;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:12px;padding:12px;font:14px/1.45 Inter,Arial,sans-serif;resize:vertical}
input.gr-in{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:9px;padding:7px 9px;font:inherit;min-width:200px}
.gr-log{font:12px/1.4 ui-monospace,monospace;background:var(--soft);border-radius:10px;padding:10px;max-height:240px;overflow:auto;white-space:pre-wrap}
.gr-modal{position:fixed;inset:0;background:rgba(16,24,40,.45);z-index:2147483300;display:flex;align-items:flex-start;justify-content:center;padding:40px 14px;overflow:auto}
.gr-dialog{background:var(--card);color:var(--ink);border-radius:16px;max-width:820px;width:100%;padding:16px 18px}
.gr-msg{border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin-top:10px}
.gr-msg pre{white-space:pre-wrap;word-break:break-word;font:13px/1.45 Inter,Arial,sans-serif;margin:8px 0 0;background:var(--soft);padding:10px;border-radius:9px}
.gr-empty{padding:30px;text-align:center;color:var(--muted)}
@media(max-width:820px){#gbReviews{inset:52px 0 0}.gr-title{font-size:20px}.gr-body{padding:10px}}
`;document.head.appendChild(st);
}

// ---------- render ----------
function build(){
  let root=$('#gbReviews');if(root)return root;
  root=document.createElement('div');root.id='gbReviews';document.body.appendChild(root);
  root.addEventListener('click',onClick);root.addEventListener('change',onChange);
  return root;
}

function robotBlock(d){
  const r=d.robot||{};const cls=ROBOT_CLS[r.state]||'muted';
  const ext=extVersion();
  let hint='';
  if(r.state==='offline')hint='Расширение давно не выходило на связь: Chrome закрыт, компьютер спит или расширение не установлено. Сообщения подождут, пока Chrome снова откроется.';
  else if(r.state==='needs_login')hint='Kaspi разлогинил кабинет. Откройте kaspi.kz/mc в том Chrome, где стоит расширение, и войдите (при необходимости по SMS).';
  else if(r.state==='error')hint='Последняя проверка закончилась ошибкой: '+r.lastError;
  return `<div class="gr-card"><div class="gr-row">
    <div><div class="gr-k">Робот</div><div class="gr-v"><span class="gr-pill ${cls}">● ${esc(r.label||'—')}</span></div></div>
    <div><div class="gr-k">На связи</div><div class="gr-v">${r.lastSeenAt?esc(fmt(r.lastSeenAt))+' · '+esc(ago(r.lastSeenAt)):'никогда'}</div></div>
    <div><div class="gr-k">Последняя проверка очереди</div><div class="gr-v">${esc(fmt(r.lastCycleAt))}</div></div>
    <div><div class="gr-k">Заказы из Kaspi</div><div class="gr-v">${esc(fmt(r.lastScanAt))}</div></div>
    <div><div class="gr-k">Режим</div><div class="gr-v">${r.lastSeenAt?(r.dryRun?'<span class="gr-pill info">DRY_RUN — без отправки</span>':'<span class="gr-pill ok">боевой</span>'):'—'}</div></div>
    <div><div class="gr-k">За час</div><div class="gr-v">${Number(r.sentLastHour)||0} / 30${r.quiet?' · ночь':''}</div></div>
    <div><div class="gr-k">Этот браузер</div><div class="gr-v">${ext?`<span class="gr-pill ok">расширение ${esc(ext)}</span>`:'<span class="gr-pill muted">без расширения</span>'}</div></div>
  </div>${hint?`<div class="gr-alert ${r.state==='offline'?'warn':'err'}" style="margin-top:10px">${esc(hint)}</div>`:''}
  ${d.scanError?`<div class="gr-alert err" style="margin-top:10px">Не удалось получить заказы из Kaspi (${esc(fmt(d.scanErrorAt))}): ${esc(d.scanError)}</div>`:''}</div>`;
}

function settingsBlock(d){
  const s=d.settings||{};
  return `<div class="gr-card">
    <label class="gr-switch"><input type="checkbox" data-act="auto" ${s.autoSend?'checked':''} ${state.busy?'disabled':''}> Автоотправка ${s.autoSend?'включена':'выключена'}</label>
    <div class="gr-note">Когда автоотправка включена, робот сам пишет каждому покупателю после выдачи заказа: раз в 20 минут, с паузой 20–60 секунд, не больше 30 сообщений в час, кроме ночи 22:00–9:00 по Алматы.
    Пока в расширении включён DRY_RUN, робот только проверяет чаты и ничего не отправляет. «Отправить тест» отправляет по-настоящему, в том числе ночью.</div>
    <div style="margin-top:10px"><button class="gr-btn" data-act="tpl-toggle">${state.showTemplate?'Скрыть шаблон':'✏️ Шаблон сообщения'}</button></div>
    ${state.showTemplate?`<div style="margin-top:10px">
      <textarea class="gr-tpl" id="grTpl">${esc(s.template||'')}</textarea>
      <div class="gr-note">Подстановки: <b>{Имя}</b> — имя покупателя, <b>{Товар}</b> — названия товаров, <b>{ссылка}</b> — ссылка на отзыв (если товаров несколько, по строке на каждый), <b>{Заказ}</b> — номер заказа.
      Если имени нет, строка «{Имя}, …» начинается с приветствия ниже.</div>
      <div class="gr-row" style="margin-top:8px">
        <label>Приветствие KZ <input class="gr-in" id="grGkz" value="${esc(s.greetingKz||'')}"></label>
        <label>Приветствие RU <input class="gr-in" id="grGru" value="${esc(s.greetingRu||'')}"></label>
      </div>
      <div class="gr-row" style="margin-top:10px"><button class="gr-btn dark" data-act="tpl-save">Сохранить шаблон</button><button class="gr-btn" data-act="tpl-reset">Вернуть исходный</button><button class="gr-btn" data-act="probe">Проверить коды товаров</button></div>
    </div>`:''}
  </div>`;
}

function tableBlock(d){
  const rows=(d.rows||[]).filter(r=>state.filter==='all'||r.status===state.filter);
  const counts=d.counts||{};const total=(d.rows||[]).length;
  const chips=FILTERS.map(([k,l])=>`<button class="gr-chip ${state.filter===k?'on':''}" data-filter="${k}">${l} ${k==='all'?total:(counts[k]||0)}</button>`).join('');
  const pending=new Set((d.pendingTests||[]).map(t=>t.code));
  const body=rows.length?rows.map(r=>`<tr class="${state.selected===r.code?'sel':''}" data-row="${esc(r.code)}">
      <td><input type="radio" name="grSel" ${state.selected===r.code?'checked':''}></td>
      <td>${esc(fmt(r.completedAt))}</td>
      <td class="gr-code">${esc(r.code)}</td>
      <td>${esc(r.firstName||'—')}</td>
      <td class="gr-goods">${esc(r.goods||'—')}</td>
      <td><span class="gr-pill ${STATUS_CLS[r.status]||'muted'}">${esc(r.statusLabel)}</span>${r.test?' <span class="gr-pill info">тест</span>':''}${pending.has(r.code)?' <span class="gr-pill warn">тест в очереди</span>':''}${r.at?`<div class="gr-note" style="margin:3px 0 0">${esc(fmt(r.at))}</div>`:''}</td>
      <td class="gr-err">${esc(r.error||'')}</td></tr>`).join(''):`<tr><td colspan="7" class="gr-empty">${total?'Нет заказов с таким статусом':'Пока нет выданных заказов за последние 3 дня. Нажмите «Обновить из Kaspi».'}</td></tr>`;
  return `<div class="gr-card"><div class="gr-chips">${chips}</div><div class="gr-tablewrap"><table class="gr-table"><thead><tr><th></th><th>Выдан</th><th>Заказ</th><th>Имя</th><th>Товар</th><th>Статус</th><th>Ошибка / причина</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
}

function logBlock(d){
  const log=(d.robot&&d.robot.log)||[];
  return `<div class="gr-card"><details><summary class="gr-k" style="cursor:pointer">Журнал робота (${log.length})</summary><div class="gr-log" style="margin-top:8px">${log.length?esc(log.slice().reverse().join('\n')):'Пусто'}</div></details>
  <div class="gr-note">Хранилище: ${esc(d.storage&&d.storage.storage||'—')}${d.storage&&d.storage.lastError?' · '+esc(d.storage.lastError):''}</div></div>`;
}

function render(){
  const root=build();
  const d=state.data;
  const head=`<div class="gr-head"><div class="gr-title">⭐ Отзывы <div class="gr-sub">Просьба оставить отзыв в чат Kaspi после выдачи заказа</div></div>
    <button class="gr-btn" data-act="scan" ${state.busy?'disabled':''}>${state.busy==='scan'?'Обновляю…':'↻ Обновить из Kaspi'}</button>
    <button class="gr-btn" data-act="preview" ${state.busy?'disabled':''}>👁 Предпросмотр</button>
    <button class="gr-btn green" data-act="test" ${state.busy||!state.selected?'disabled':''} title="Выберите заказ в таблице">✉️ Отправить тест${state.selected?' · '+esc(state.selected):''}</button>
    <button class="gr-btn dark" id="grClose" data-act="close">Закрыть</button></div>`;
  let body;
  if(!d)body=`<div class="gr-body"><div class="gr-card gr-empty">${state.error?`<div class="gr-alert err">${esc(state.error)}</div>`:'Загрузка…'}</div></div>`;
  else body=`<div class="gr-body">${state.error?`<div class="gr-alert err">${esc(state.error)}</div>`:''}${state.notice?`<div class="gr-alert ${state.notice.cls}">${esc(state.notice.text)}</div>`:''}${robotBlock(d)}${settingsBlock(d)}${tableBlock(d)}${logBlock(d)}</div>`;
  const keep=$('#grTpl')?{tpl:$('#grTpl').value,gkz:$('#grGkz').value,gru:$('#grGru').value}:null;
  root.innerHTML=head+body;
  if(keep&&$('#grTpl')&&!state.resetTpl){$('#grTpl').value=keep.tpl;$('#grGkz').value=keep.gkz;$('#grGru').value=keep.gru}
  state.resetTpl=false;
}

function notice(text,cls='ok'){state.notice={text,cls};render()}

async function load(){
  if(state.loading)return;state.loading=true;
  try{state.data=await api('list');state.error='';if(state.selected&&!state.data.rows.some(r=>r.code===state.selected))state.selected=''}
  catch(e){state.error=e.message}
  finally{state.loading=false;render()}
}

function modal(html){
  const m=document.createElement('div');m.className='gr-modal';m.innerHTML=`<div class="gr-dialog">${html}<div style="margin-top:14px;text-align:right"><button class="gr-btn dark" data-close>Закрыть</button></div></div>`;
  m.addEventListener('click',e=>{if(e.target===m||e.target.closest('[data-close]'))m.remove()});
  build().appendChild(m);return m;
}

async function showPreview(){
  const m=modal('<b>Предпросмотр</b><div class="gr-note">Загрузка…</div>');
  try{
    const p=await api('preview',{params:state.selected?{code:state.selected}:{}});
    const items=p.messages||[];
    m.querySelector('.gr-dialog').innerHTML=`<b style="font-size:18px">Предпросмотр${state.selected?' · заказ '+esc(state.selected):''}</b>
      <div class="gr-note">${state.selected?'Сообщение для выбранного заказа.':`Эти сообщения уйдут, когда робот возьмёт очередь (${p.autoSend?'автоотправка включена':'автоотправка выключена — сейчас ничего не уйдёт'}).`} Сейчас ничего не отправляется.</div>
      ${items.length?items.map(x=>`<div class="gr-msg"><div class="gr-row"><span class="gr-code">${esc(x.code)}</span><span>${esc(x.firstName||'без имени')}</span><span class="gr-pill ${STATUS_CLS[x.status]||'muted'}">${esc(x.statusLabel)}</span></div>${x.ok?`${(x.links||[]).some(l=>l.pending)?'<div class="gr-note">productCode=0 — код товара робот возьмёт со страницы заказа перед отправкой.</div>':''}<pre>${esc(x.text)}</pre>`:`<div class="gr-alert err" style="margin-top:8px">${esc(x.error)}</div>`}</div>`).join(''):'<div class="gr-empty">Нет сообщений в очереди</div>'}
      <div style="margin-top:14px;text-align:right"><button class="gr-btn dark" data-close>Закрыть</button></div>`;
  }catch(e){m.querySelector('.gr-note').textContent=e.message}
}

async function showProbe(){
  const m=modal('<b>Коды товаров Kaspi</b><div class="gr-note">Читаю 2 последних выданных заказа…</div>');
  try{
    const p=await api('probe',{timeout:200000});
    const html=(p.orders||[]).map(o=>`<div class="gr-msg"><div class="gr-row"><span class="gr-code">${esc(o.code)}</span><span>Имя: ${esc(o.firstName||'— (поле не пришло)')}</span><span class="gr-note">поля customer: ${esc((o.customerFields||[]).join(', ')||'нет')}</span></div>
      ${(o.items||[]).map(i=>`<div style="margin-top:8px"><b>${esc(i.name||'—')}</b><div class="gr-note">Выбран код: <b>${esc(i.chosen.productCode||'—')}</b> (${esc(i.chosen.codeSource||'не найден')})</div>
        <div class="gr-note">${Object.entries(i.openToCheck||{}).map(([f,u])=>`${esc(f)}: <a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a>`).join('<br>')||'Числовых кодов нет'}</div></div>`).join('')}</div>`).join('');
    m.querySelector('.gr-dialog').innerHTML=`<b style="font-size:18px">Коды товаров Kaspi</b><div class="gr-note">${esc(p.note||'')}</div>${html||'<div class="gr-empty">Нет выданных заказов за 7 дней</div>'}<div style="margin-top:14px;text-align:right"><button class="gr-btn dark" data-close>Закрыть</button></div>`;
  }catch(e){m.querySelector('.gr-note').textContent=e.message}
}

async function onClick(e){
  const f=e.target.closest('[data-filter]');if(f){state.filter=f.dataset.filter;render();return}
  const row=e.target.closest('[data-row]');if(row){state.selected=state.selected===row.dataset.row?'':row.dataset.row;render();return}
  const b=e.target.closest('[data-act]');if(!b)return;
  const act=b.dataset.act;
  if(act==='close')return close();
  if(act==='preview')return showPreview();
  if(act==='probe')return showProbe();
  if(act==='tpl-toggle'){state.showTemplate=!state.showTemplate;render();return}
  if(act==='scan'){
    state.busy='scan';render();
    try{const r=await api('scan',{body:{},timeout:280000});notice(r.skipped?r.skipped:`Из Kaspi: выдано за 3 дня — ${r.delivered}, новых — ${r.added}${r.persisted===false?'. Внимание: не сохранено в Google Sheets — '+r.reason:''}`,r.persisted===false?'warn':'ok')}
    catch(e2){notice(e2.message,'err')}
    finally{state.busy='';await load()}
    return;
  }
  if(act==='tpl-save'||act==='tpl-reset'){
    const body=act==='tpl-reset'?{resetTemplate:true}:{template:$('#grTpl').value,greetingKz:$('#grGkz').value,greetingRu:$('#grGru').value};
    if(act==='tpl-reset'&&!confirm('Вернуть исходный шаблон? Ваш текст будет заменён.'))return;
    try{const r=await api('settings',{body});state.resetTpl=true;notice(r.persisted?'Шаблон сохранён':'Сохранено только во временный кэш: '+r.reason,r.persisted?'ok':'warn')}catch(e2){notice(e2.message,'err');return}
    await load();return;
  }
  if(act==='test'){
    const row=(state.data&&state.data.rows||[]).find(r=>r.code===state.selected);if(!row)return;
    if(!confirm(`Отправить настоящее сообщение покупателю ${row.firstName||''} по заказу ${row.code}?\n\nТест отправляется сразу: даже при включённом DRY_RUN и даже ночью (22:00–9:00). Автоотправка ночью по-прежнему не работает.`))return;
    state.busy='test';render();
    try{
      await api('test',{body:{code:row.code}});
      notice(`Тест по заказу ${row.code} поставлен в очередь. ${extVersion()?'Расширение запускает проверку…':'Робот возьмёт его в течение 20 минут.'}`,'ok');
      if(extVersion())runRobotNow().then(r=>{notice(r.ok?`Робот закончил: обработано ${r.processed||0}, отправлено ${r.sent||0}`:`Робот: ${r.error||'ошибка'}`,r.ok?'ok':'err');load()});
    }catch(e2){notice(e2.message,'err')}
    finally{state.busy='';await load()}
  }
}

async function onChange(e){
  const t=e.target;if(t.dataset.act!=='auto')return;
  const on=t.checked;
  if(on&&!confirm('Включить автоотправку?\n\nРобот начнёт писать каждому покупателю после выдачи заказа. Если в расширении включён DRY_RUN, отправки не будет, пока вы его не выключите.')){t.checked=false;return}
  state.busy='auto';render();
  try{await api('settings',{body:{autoSend:on}});notice(on?'Автоотправка включена':'Автоотправка выключена','ok')}catch(e2){notice(e2.message,'err')}
  finally{state.busy='';await load()}
}

// ---------- nav ----------
function ensureNav(){
  if($('#gbReviewsNav'))return true;
  const all=[...document.querySelectorAll('button,a')];
  const ref=$('#gbFlipNav')||$('#gbQualityNav2')||$('#gbDynNav')||all.find(el=>/Прайс Kaspi/i.test(el.textContent||''))||all.find(el=>/Настройки/i.test(el.textContent||''));
  if(!ref||!ref.parentElement)return false;
  const b=document.createElement('button');b.id='gbReviewsNav';b.type='button';b.className=ref.className;b.textContent='⭐ Отзывы';b.onclick=open;
  ref.parentElement.insertBefore(b,ref.nextSibling);return true;
}
function writeUrl(){try{const q=new URLSearchParams(location.search);if(state.open)q.set('reviews','1');else q.delete('reviews');const s=q.toString();history.replaceState(history.state,'',location.pathname+(s?'?'+s:'')+location.hash)}catch{}}
function open(){
  const root=build();if(!state.open)state.overflow=document.body.style.overflow;
  state.open=true;document.body.style.overflow='hidden';root.style.display='flex';writeUrl();render();load();
  clearInterval(state.timer);state.timer=setInterval(()=>{if(state.open&&!state.busy&&!document.hidden&&!document.querySelector('.gr-modal')&&!(document.activeElement&&document.activeElement.closest&&document.activeElement.closest('#gbReviews textarea, #gbReviews input.gr-in')))load()},60000);
}
function close(){state.open=false;clearInterval(state.timer);const root=$('#gbReviews');if(root)root.style.display='none';document.body.style.overflow=state.overflow;writeUrl()}

addStyle();
const autoOpen=new URLSearchParams(location.search).get('reviews');
let tries=0;const boot=setInterval(()=>{if(ensureNav()||++tries>120){clearInterval(boot);if(autoOpen)open()}},300);
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&state.open&&!document.querySelector('.gr-modal'))close()});
window.GBReviews={open,close};
})();
