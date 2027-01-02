(()=>{
'use strict';
// GRANTS BOOK · «📦 Массовое добавление по шаблону» (/mass). Сервер: lib/cards/mass-service.js (ops mass-*).
// Очередь работает на сервере; страница только показывает её и запускает сразу, не дожидаясь cron.
const S={q:null,cols:{},cats:null,mode:'',fix:null,refill:{skus:'',category:'',illustrated:false},pick:new Set(),time:null,timeAt:0,skew:0,sel:new Set(),only:'',add:{cats:[],urls:{}},bulkCat:'',tab:'all',error:'',note:'',busy:'',open:'',draft:{},urls:'',opts:{design:true,autoSend:true,noIsbn:true},stepping:false};
const TABS=[['all','Все'],['active','В работе'],['attention','Нужно дополнить'],['ready','Готовы'],['sent','На проверке'],['published','Опубликованы'],['rejected','Отклонены'],['failed','Ошибки'],['skipped','Пропущены']];
const PILL={ready:'info',sent:'info',published:'good',rejected:'bad',attention:'warn',failed:'bad',skipped:'muted'};
const root=document.getElementById('gbMass');
const $=(s,r=document)=>r.querySelector(s);
const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

async function api(op,body,timeout=60000){
  const ctrl=new AbortController(),t=setTimeout(()=>ctrl.abort(),timeout);
  try{
    const r=await fetch('/api/cards?op='+op,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,cache:'no-store',signal:ctrl.signal});
    let j;try{j=await r.json()}catch{throw new Error(`Сервер вернул HTTP ${r.status}`)}
    if(!r.ok||j.ok===false)throw new Error(j.error||`HTTP ${r.status}`);
    return j;
  }catch(e){throw e.name==='AbortError'?new Error('Сервер не ответил вовремя'):e}
  finally{clearTimeout(t)}
}

const st=document.createElement('style');st.textContent=`
#gbMass{--card:#fff;--line:#e4e7ec;--ink:#101828;--muted:#667085;--fill:#f2f4f7;--accent:#007aff;--good:#248a3d;--goodb:#e7f6ea;--warn:#a04a00;--warnb:#fff1df;--bad:#c4001a;--badb:#ffebee;--info:#0060bd;--infob:#e6f1ff;max-width:1180px;margin:0 auto;padding:78px 18px 80px;color:var(--ink)}
html[data-gb-theme=dark] #gbMass{--card:#1c1c1e;--line:#333336;--ink:#f5f5f7;--muted:#a1a1a6;--fill:#2c2c2e;--accent:#0a84ff;--good:#4cd964;--goodb:#16331d;--warn:#ffb04d;--warnb:#3b2a12;--bad:#ff7a7a;--badb:#3f1c1e;--info:#7fbaff;--infob:#15293f}
#gbMass *{box-sizing:border-box}#gbMass button,#gbMass input,#gbMass select,#gbMass textarea{font:inherit;color:inherit}
#gbMass h1{font-size:25px;letter-spacing:-.02em;margin:0 0 4px;line-height:1.2}#gbMass .sub{color:var(--muted);margin:0 0 16px;max-width:760px}
.gm-box{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:16px}
.gm-box label.t{font-weight:700;display:block;margin-bottom:6px}
.gm-box textarea{width:100%;min-height:150px;resize:vertical;border:1px solid var(--line);background:var(--card);border-radius:10px;padding:10px 12px;line-height:1.5}
.gm-opts{display:flex;flex-wrap:wrap;gap:8px 20px;margin:12px 0}.gm-opts label{display:flex;gap:8px;align-items:center;cursor:pointer}
.gm-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.gm-row .sp{margin-left:auto}
.gm-btn{border:1px solid var(--line);background:var(--card);border-radius:10px;padding:8px 13px;min-height:38px;font-weight:600!important;cursor:pointer;text-decoration:none;color:var(--ink);display:inline-flex;align-items:center}
.gm-btn:hover{background:var(--fill)}.gm-btn:disabled{opacity:.5;cursor:default}.gm-btn.main{background:var(--accent);border-color:var(--accent);color:#fff!important}.gm-btn.sm{min-height:32px;padding:5px 10px;font-size:13px!important}
.gm-msg{border-radius:10px;padding:10px 14px;margin-bottom:12px;background:var(--infob);color:var(--info);white-space:pre-line}.gm-msg.bad{background:var(--badb);color:var(--bad)}
.gm-tabs{display:flex;gap:4px;flex-wrap:wrap;margin:0 0 12px}.gm-tabs button{border:0;background:transparent;border-radius:8px;padding:7px 11px;font-weight:600;cursor:pointer;color:var(--muted)}.gm-tabs button.on{background:var(--card);color:var(--ink);box-shadow:0 0 0 1px var(--line)}
.gm-list{background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden}
.gm-it{display:grid;grid-template-columns:56px minmax(0,1fr) auto;gap:12px;padding:12px 14px;border-top:1px solid var(--line);align-items:start}.gm-it:first-child{border-top:0}
.gm-it img,.gm-it .ph{width:56px;height:56px;border-radius:9px;object-fit:contain;background:#fff;border:1px solid var(--line)}.gm-it .ph{background:var(--fill)}
.gm-it b{display:block;line-height:1.3;overflow-wrap:anywhere}.gm-meta{color:var(--muted);font-size:13px;overflow-wrap:anywhere}.gm-why{font-size:13px;margin-top:4px;overflow-wrap:anywhere}
.gm-pill{display:inline-block;border-radius:7px;padding:3px 9px;font-size:12.5px;font-weight:700;background:var(--fill);color:var(--muted);white-space:nowrap}.gm-pill.good{background:var(--goodb);color:var(--good)}.gm-pill.warn{background:var(--warnb);color:var(--warn)}.gm-pill.bad{background:var(--badb);color:var(--bad)}.gm-pill.info{background:var(--infob);color:var(--info)}
.gm-act{display:flex;flex-direction:column;gap:6px;align-items:flex-end}
.gm-form{grid-column:1/-1;border-top:1px dashed var(--line);padding-top:12px;display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px}.gm-form label{font-size:13px;font-weight:600}.gm-form input,.gm-form select{width:100%;margin-top:4px;border:1px solid var(--line);background:var(--card);border-radius:9px;padding:8px 10px;min-height:38px;font-weight:500}.gm-form select[multiple]{min-height:110px}.gm-form .gm-row{grid-column:1/-1}
.gm-batches{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}.gm-empty{padding:34px 18px;text-align:center;color:var(--muted)}
@media(max-width:640px){#gbMass{padding:66px 12px 60px}.gm-it{grid-template-columns:48px minmax(0,1fr)}.gm-it img,.gm-it .ph{width:48px;height:48px}.gm-act{grid-column:1/-1;flex-direction:row;flex-wrap:wrap;align-items:center}.gm-row .sp{margin-left:0}}
`;document.head.appendChild(st);

root.innerHTML=`<h1>Массовое добавление по шаблону</h1>
<p class="sub">Вставьте ссылки Wildberries на книги и пособия. Сайт сам скачает данные и фото, подберёт категорию каждой книге, сделает обложку, найдёт штрихкод, заполнит поля Kaspi и отправит товары партиями по 7. Страницу можно закрыть.</p>
<div id="gmMsg"></div>
<div class="gm-box"><label class="t" for="gmUrls">Ссылки на товары, до 100</label>
<textarea id="gmUrls" placeholder="https://www.wildberries.ru/catalog/123456789/detail.aspx" spellcheck="false"></textarea>
<div class="gm-opts">
<label><input type="checkbox" data-opt="design" checked> Дизайн обложки (Agnes AI)</label>
<label><input type="checkbox" data-opt="autoSend" checked> Отправлять в Kaspi автоматически</label>
<label><input type="checkbox" data-opt="noIsbn" checked> Если ISBN не найден, писать «Без ISBN»</label>
</div>
<div id="gmCats"></div>
<div class="gm-row"><button class="gm-btn main" data-act="add">Добавить товары</button><span class="gm-meta" id="gmCount"></span></div></div>
<div class="gm-box" id="gmFix"></div>
<div id="gmTime"></div>
<div id="gmQueue"></div>`;

const count=()=>{const n=([$('#gmUrls').value,...addGroups().map(g=>g.urls)].join(' ').match(/\S+/g)||[]).length;$('#gmCount').textContent=n?`Ссылок: ${n}${n>100?', это больше 100':''}`:''};
$('#gmUrls').addEventListener('input',count);

function form(j){
  if(S.mode==='cat')return catForm(j);
  if(!S.cols[j.id])return '<div class="gm-form">Загружаем поля…</div>';
  const cols=S.cols[j.id].filter(c=>j.missing.some(m=>m.code===c.code));
  const d=S.draft[j.id]||{};
  return `<div class="gm-form">${cols.map(c=>{
    const hint=(j.suggest||{})[c.code],v=d[c.code]||hint||[];
    const input=c.kind==='text'?`<input data-f="${esc(c.code)}" value="${esc(v[0]||'')}">`
      :`<select data-f="${esc(c.code)}"${c.kind==='many'&&!/year|language/i.test(c.code)?' multiple':''}><option value="">Выберите</option>${c.values.map(x=>`<option${v.includes(x)?' selected':''}>${esc(x)}</option>`).join('')}</select>`;
    return `<label>${esc(c.title)}${hint?' <span class="gm-meta">предлагает ИИ, проверьте</span>':''}${input}</label>`}).join('')}<div class="gm-row"><button class="gm-btn main sm" data-act="fix" data-id="${j.id}">Сохранить и продолжить</button><button class="gm-btn sm" data-act="form" data-id="${j.id}">Закрыть</button></div></div>`;
}

const catOptions=(v,first='Выберите')=>`<option value="">${S.cats?first:'Загружаем…'}</option>${(S.cats||[]).map(c=>`<option value="${esc(c.code)}"${c.code===v?' selected':''}>${esc(c.title)}</option>`).join('')}`;
const fixMax=()=>S.refill.category?S.fix.maxRefill:S.fix.max;
// Категории новых ссылок. Каждой из нескольких отмеченных — своё поле: такие ссылки ИИ не ждут.
const catTitle=c=>((S.cats||[]).find(x=>x.code===c)||{}).title||c;
const addGroups=()=>S.add.cats.length>1?S.add.cats.map(c=>({category:c,urls:S.add.urls[c]||''})).filter(g=>g.urls.trim()):[];
function saveCats(){try{localStorage.setItem('gb_mass_cats',JSON.stringify(S.add.cats))}catch{/* без сохранения */}}
function renderCats(){
  const A=S.add,n=A.cats.length,open=$('#gmCatPick')?$('#gmCatPick').open:false;
  $('#gmCats').innerHTML=`<details id="gmCatPick"${open?' open':''} style="margin-bottom:12px"><summary style="cursor:pointer"><b>Категории:</b> ${n?esc(A.cats.map(catTitle).join(', ')):'подберёт ИИ из всех книжных'}</summary>
  <div class="gm-opts">${S.cats?S.cats.map(c=>`<label><input type="checkbox" data-addcat="${esc(c.code)}"${A.cats.includes(c.code)?' checked':''}> ${esc(c.title)}</label>`).join(''):'Загружаем…'}</div></details>
  ${n===1?'<p class="gm-meta" style="margin:0 0 12px">Все ссылки получат эту категорию.</p>':''}
  ${n>1?`<p class="gm-meta" style="margin:0 0 12px">Вставьте ссылки в поле нужной категории. Для ссылок из верхнего поля одну из отмеченных категорий выберет ИИ.</p>${A.cats.map(c=>`<label class="t">${esc(catTitle(c))}</label><textarea data-addurls="${esc(c)}" style="min-height:76px;margin-bottom:12px" placeholder="Ссылки Wildberries" spellcheck="false">${esc(A.urls[c]||'')}</textarea>`).join('')}`:''}`;
}
const shownJobs=()=>S.q.jobs.filter(j=>(!S.only||j.category===S.only)&&S.tab==='all'||(S.tab==='active'?j.active:j.stage===S.tab));
async function loadCats(){if(S.cats)return;try{S.cats=(await api('mass-categories')).categories;renderCats();if(S.fix)renderFix();render()}catch{/* список загрузится при следующем открытии */}}
function catForm(j){
  const v=((S.draft[j.id]||{}).__cat||[])[0]||'';
  return `<div class="gm-form"><label>Категория Kaspi<select data-f="__cat"><option value="">${S.cats?'Выберите':'Загружаем…'}</option>${(S.cats||[]).map(c=>`<option value="${esc(c.code)}"${c.code===v?' selected':''}>${esc(c.title)}</option>`).join('')}</select></label><div class="gm-row"><button class="gm-btn main sm" data-act="setcat" data-id="${j.id}">Сменить категорию</button><button class="gm-btn sm" data-act="form" data-id="${j.id}">Закрыть</button></div></div>`;
}

// «Сменить категорию и отправить заново»: отдельный блок, чтобы обновление очереди не сбивало отметки.
function renderFix(){
  const L=S.fix,n=S.pick.size,F=S.refill;
  $('#gmFix').innerHTML=`<label class="t">Сменить категорию и отправить заново</label><div class="gm-meta">Для книг, которые ушли в «Учебники и пособия», а Kaspi их отклонил. Отметьте только отклонённые: сайт не видит решение модерации, сверьтесь с кабинетом. Без вашей кнопки ничего не отправится.</div>
  ${!L?`<div class="gm-row" style="margin-top:12px"><button class="gm-btn" data-act="fixOpen">Показать товары</button></div>`
  :!L.cards.length?'<div class="gm-empty">Таких товаров нет.</div>'
  :`<div class="gm-form" style="border:0;padding-top:12px"><label>Категория Kaspi<select id="gmCat">${catOptions(F.category,'Подберёт ИИ')}</select></label></div>
  <div class="gm-opts"><label><input type="checkbox" id="gmPics"${F.illustrated?' checked':''}> Все эти книги с иллюстрациями</label></div>
  <details${F.skus?' open':''}><summary style="cursor:pointer">Вставить артикулы списком</summary><textarea id="gmSkus" style="min-height:90px;margin-top:8px" placeholder="WBBOOK90538 WBBOOK90539" spellcheck="false">${esc(F.skus)}</textarea></details>
  <div class="gm-row" style="margin:12px 0"><button class="gm-btn main" data-act="fixGo">${F.category?'Заполнить заново':'Подобрать категории'}${n?` (${n})`:''}</button><button class="gm-btn" data-act="fixAll">${n?'Снять отметки':`Отметить ${Math.min(fixMax(),L.cards.length)}`}</button><span class="gm-meta">Всего ${L.cards.length}, за раз до ${fixMax()}. В Kaspi не отправляется, пока вы не нажмёте кнопку отправки.</span></div>
  <div class="gm-list" style="max-height:420px;overflow:auto">${L.cards.map(c=>`<label class="gm-it" style="cursor:pointer;grid-template-columns:48px minmax(0,1fr) auto">${c.photo?`<img src="${esc(c.photo)}" alt="" loading="lazy">`:'<div class="ph"></div>'}<div><b>${esc(c.title)}</b><div class="gm-meta">${esc(c.sku)}</div></div><input type="checkbox" data-pick="${esc(c.id)}"${S.pick.has(c.id)?' checked':''}></label>`).join('')}</div>`}`;
}

function item(j){
  const pill=j.active?(j.waiting?'Ждёт':j.working?j.stageRu:'В очереди'):j.stageRu;
  const fixable=j.stage==='attention'&&j.missing.some(m=>m.code!=='description');
  const hints=Object.entries(j.suggest||{}).map(([k,v])=>`${(j.missing.find(m=>m.code===k)||{}).title}: ${v.join(', ')}`);
  const b=(act,text,extra='')=>`<button class="gm-btn sm" data-act="${act}" data-id="${j.id}"${extra}>${text}</button>`;
  return `<div class="gm-it">${j.photo?`<img src="${esc(j.photo)}" alt="" loading="lazy">`:'<div class="ph"></div>'}
  <div><b>${j.choose?`<input type="checkbox" data-sel="${j.id}" aria-label="Отметить"${S.sel.has(j.id)?' checked':''} style="width:18px;height:18px;vertical-align:-3px;margin:0 7px 0 0">`:''}${esc(j.title||j.url)}</b><div class="gm-meta">${[j.category?`категория: ${j.category}`:'',j.sku,j.batch?`партия ${j.batch}`:'',j.nkt&&j.nkt.ntin?`штрихкод ${j.nkt.ntin}`:'',j.isbn?`ISBN ${j.isbn}`:''].filter(Boolean).map(esc).join(' · ')}</div><div class="gm-why">${esc(j.message)}</div>${itemTime(j)?`<div class="gm-meta" data-time="${j.id}">${esc(itemTime(j))}</div>`:''}${hints.length?`<div class="gm-why gm-meta">ИИ предполагает: ${esc(hints.join('; '))}</div>`:''}</div>
  <div class="gm-act"><span class="gm-pill ${PILL[j.stage]||''}">${esc(pill)}</span><div class="gm-row">
  ${hints.length?b('accept','Принять'):''}${fixable?b('form','Дополнить'):''}${j.askForce?b('retry','Всё равно добавить',' data-mode="force"'):''}${j.askDesign?b('retry','Без дизайна',' data-mode="no-design"'):''}
  ${['attention','failed','rejected'].includes(j.stage)||j.waiting?b('retry','Повторить'):''}
  ${j.cardId&&['attention','ready'].includes(j.stage)?b('cat','Категория'):''}
  ${j.cardId?`<a class="gm-btn sm" href="/cards/${encodeURIComponent(j.cardId)}?step=2" target="_blank" rel="noopener">Карточка</a>`:''}
  ${['attention','failed','skipped','rejected','ready'].includes(j.stage)?b('remove','Убрать'):''}</div></div>
  ${S.open===j.id&&(S.mode==='cat'?['attention','ready'].includes(j.stage):fixable)?form(j):''}</div>`;
}

function render(){
  $('#gmMsg').innerHTML=(S.error?`<div class="gm-msg bad" role="alert">${esc(S.error)}</div>`:'')+(S.note?`<div class="gm-msg" role="status">${esc(S.note)}</div>`:'');
  const add=$('[data-act=add]');add.disabled=S.busy==='add';add.textContent=S.busy==='add'?'Добавляем…':'Добавить товары';
  const q=S.q,box=$('#gmQueue');
  if(!q){box.innerHTML='<div class="gm-empty">Загружаем очередь…</div>';return}
  if(!q.jobs.length){box.innerHTML='<div class="gm-list"><div class="gm-empty">Очередь пуста. Вставьте ссылки выше.</div></div>';return}
  const n=q.counts,shown=shownJobs(),can=shown.filter(j=>j.choose).length;
  const groups=Object.entries(q.jobs.reduce((o,j)=>{if(j.category)o[j.category]=(o[j.category]||0)+1;return o},{}));if(S.only&&!groups.some(([t])=>t===S.only))S.only='';
  const selReady=q.jobs.filter(j=>j.stage==='ready'&&S.sel.has(j.id)).length;
  for(const id of S.sel)if(!q.jobs.some(j=>j.id===id&&j.choose))S.sel.delete(id);
  const batches=[...new Set(q.jobs.map(j=>j.batch).filter(Boolean))].sort((a,b)=>b-a).slice(0,20);
  const dis=S.busy?' disabled':'',short=q.jobs.filter(j=>j.stage==='attention'&&j.cardId&&j.missing.length).length,hinted=q.jobs.filter(j=>Object.keys(j.suggest||{}).length).length;
  box.innerHTML=`<div class="gm-row" style="margin-bottom:12px">
  ${n.active||q.paused?`<button class="gm-btn" data-act="pause"${dis}>${q.paused?'Продолжить':'Остановить'}</button>`:''}
  ${short?`<button class="gm-btn main" data-act="aiFill"${dis}>Дополнить всё с ИИ (${short})</button>`:''}
  ${hinted?`<button class="gm-btn" data-act="acceptAll"${dis}>Принять предложения ИИ (${hinted})</button>`:''}
  ${n.ready>5?`<button class="gm-btn main" data-act="send" data-limit="5"${dis}>Отправить первые 5</button>`:''}
  ${n.ready?`<button class="gm-btn" data-act="send"${dis}>Отправить готовые (${n.ready})</button>`:''}
  <button class="gm-btn" data-act="file" data-kind="xlsm"${dis}>${S.busy==='file'?'Готовим файл…':'Скачать Excel-шаблон'}</button>
  <button class="gm-btn sp" data-act="clear"${dis}>Убрать завершённые</button></div>
  ${q.paused?'<div class="gm-msg">Очередь остановлена.</div>':''}
  ${batches.length?`<div class="gm-batches">${batches.map(b=>`<button class="gm-btn sm" data-act="file" data-kind="zip" data-batch="${b}"${dis}>ZIP партии ${b}</button>`).join('')}</div>`:''}
  <div class="gm-tabs">${TABS.filter(([k])=>k==='all'||n[k]).map(([k,t])=>`<button class="${S.tab===k?'on':''}" data-act="tab" data-tab="${k}">${t} ${n[k]||0}</button>`).join('')}</div>
  ${groups.length>1||S.only?`<div class="gm-row" style="margin-bottom:12px"><select data-f="__only" aria-label="Показать категорию" class="gm-btn sm"><option value="">Все категории</option>${groups.map(([t,k])=>`<option value="${esc(t)}"${t===S.only?' selected':''}>${esc(t)} (${k})</option>`).join('')}</select></div>`:''}
  ${can?`<div class="gm-row" style="margin-bottom:12px"><button class="gm-btn sm" data-act="selAll">${S.sel.size?'Снять отметки':`Отметить все (${can})`}</button>${S.sel.size?`<select data-f="__bulk" aria-label="Категория для отмеченных" class="gm-btn sm">${catOptions(S.bulkCat,'Категория Kaspi')}</select><button class="gm-btn main sm" data-act="bulkCat"${S.bulkCat&&!S.busy?'':' disabled'}>Поставить категорию (${S.sel.size})</button>${selReady?`<button class="gm-btn sm" data-act="sendSel"${dis}>Отправить отмеченные (${selReady})</button>`:''}`:'<span class="gm-meta">Отметьте товары, чтобы сменить категорию или отправить</span>'}</div>`:''}
  <div class="gm-list">${shown.map(item).join('')||'<div class="gm-empty">Здесь пока ничего нет.</div>'}</div>`;
}

// ---------- время ----------
// Часы сервера: у телефона они могут отличаться.
const nowMs=()=>Date.now()+S.skew;
const clock=ms=>{const s=Math.max(0,Math.round(ms/1000)),h=Math.floor(s/3600),m=Math.floor(s%3600/60),p=x=>String(x).padStart(2,'0');return h?`${h}:${p(m)}:${p(s%60)}`:`${m}:${p(s%60)}`};
const words=ms=>{const m=Math.round(ms/60000);if(ms<60000)return `${Math.max(1,Math.round(ms/1000))} с`;const h=Math.floor(m/60);return h?`${h} ч${m%60?` ${m%60} мин`:''}`:`${m} мин`};
const at=ms=>{const d=new Date(Date.now()+ms),t=d.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});return d.toDateString()===new Date().toDateString()?t:`${d.toLocaleDateString('ru-RU',{day:'numeric',month:'long'})}, ${t}`};
function itemTime(j){
  const t=j.time||{};if(!t.from)return '';
  if(j.active){
    const next=t.next>nowMs()?`следующая попытка через ${clock(t.next-nowMs())} · `:j.working&&t.stageAt?`этап ${clock(nowMs()-t.stageAt)} · `:'';
    return `${next}всего ${clock(nowMs()-t.from)}, из них работа ${clock(t.work)}`;
  }
  return t.done?`Обработан за ${clock(t.done-t.from)}, из них работа ${clock(t.work)}`:'';
}
function timeHead(){
  const t=S.time,gone=Date.now()-S.timeAt;
  if(S.q.paused)return ['Очередь остановлена','Нажмите «Продолжить», чтобы увидеть прогноз.'];
  if(t.active&&t.leftMs){const left=Math.max(60000,t.leftMs-gone);return [`Осталось примерно ${words(left)}`,`Закончим около ${at(left)}. В обработке ${t.active}, ждут ИИ ${t.waiting}.`]}
  if(t.active)return ['Срок пока не посчитать',t.waiting?`${t.waiting} из ${t.active} товаров ждут ИИ, за последний час обработано ${t.doneHour}.`:`Нужно хотя бы 3 обработанных товара, сейчас ${t.doneHour}.`];
  if(t.sending)return ['Обработка закончена','Идёт отправка в Kaspi.'];
  return ['Обработка закончена',''];
}
function renderTime(){
  const box=$('#gmTime'),t=S.time;if(!t||!S.q||!S.q.jobs.length){box.innerHTML='';return}
  const open=box.querySelector('details')?box.querySelector('details').open:false,[h,p]=timeHead(),max=Math.max(1,...t.stages.map(x=>x.ms));
  const send=t.sending?`<div class="gm-meta">Отправка в Kaspi: осталось ${t.sending}${t.sendMs?`, примерно ${words(Math.max(60000,t.sendMs-(Date.now()-S.timeAt)))}`:''}.</div>`:'';
  box.innerHTML=`<div class="gm-box"><b id="gmLeft" style="font-size:18px">${esc(h)}</b><div class="gm-meta" id="gmLeftNote">${esc(p)}</div>${send}
  <details${open?' open':''} style="margin-top:10px"><summary style="cursor:pointer">Отчёт по времени</summary>
  <div class="gm-meta" style="margin-top:8px">За последний час: обработано ${t.doneHour}, отправлено в Kaspi ${t.sentHour}.</div>
  ${t.workMs?`<div class="gm-meta">На один товар в среднем: ${words(t.totalMs)}, из них работа ${words(t.workMs)}, остальное ожидание.</div>
  <div style="display:grid;gap:8px;margin-top:10px">${t.stages.map(x=>`<div><div style="display:flex;justify-content:space-between;gap:12px"><span>${esc(x.name)}</span><span>${words(x.ms)}</span></div><div style="height:5px;border-radius:3px;background:var(--line)"><div style="height:5px;border-radius:3px;background:var(--accent);width:${Math.max(2,Math.round(x.ms/max*100))}%"></div></div></div>`).join('')}</div>`:'<div class="gm-meta">Время по этапам появится после первых обработанных товаров.</div>'}</details></div>`;
}
setInterval(()=>{
  if(document.hidden||!S.q)return;
  const by=new Map(S.q.jobs.map(j=>[j.id,j]));
  root.querySelectorAll('[data-time]').forEach(el=>{const j=by.get(el.dataset.time);if(j&&j.active)el.textContent=itemTime(j)});
  if(S.time&&$('#gmLeft')){const [h,p]=timeHead();$('#gmLeft').textContent=h;$('#gmLeftNote').textContent=p}
},1000);

const take=r=>{S.q={paused:r.paused,jobs:r.jobs,counts:r.counts};if(r.time){S.time=r.time;S.timeAt=Date.now();S.skew=r.time.now-Date.now()}renderTime()};
// Сервер обрабатывает очередь до ~4 минут за запрос; дальше — следующий запрос или cron.
async function kick(){
  if(S.stepping)return;S.stepping=true;
  try{for(let i=0;i<60;i++){const r=await api('mass-step',{},300000);if(!r.more)break}}catch{/* очередь продолжит cron */}
  finally{S.stepping=false}
}
async function refresh(){
  try{take(await api('mass-queue'));if(S.errorFrom==='poll'){S.error='';S.errorFrom=''}}catch(e){S.error=e.message;S.errorFrom='poll'}
  const a=document.activeElement;
  if(!(a&&a.dataset&&a.dataset.f))render(); // не сбивать ввод в форме
}
async function run(name,fn){
  if(S.busy)return;S.busy=name;S.error='';S.note='';render();
  try{await fn()}catch(e){S.error=e.message;S.errorFrom=''}finally{S.busy='';render()}
}

root.addEventListener('input',e=>{
  if(e.target.dataset.addurls){S.add.urls[e.target.dataset.addurls]=e.target.value;return count()}
  if(e.target.id==='gmSkus'){S.refill.skus=e.target.value;return}
  const f=e.target.dataset.f;if(!f||!S.open)return;
  const v=e.target.multiple?[...e.target.selectedOptions].map(o=>o.value).filter(Boolean):[e.target.value];
  (S.draft[S.open]=S.draft[S.open]||{})[f]=v;
});
root.addEventListener('change',e=>{
  const ac=e.target.dataset.addcat;if(ac){S.add.cats=e.target.checked?[...S.add.cats,ac]:S.add.cats.filter(x=>x!==ac);saveCats();renderCats();return count()}
  if(e.target.dataset.f==='__only'){S.only=e.target.value;S.sel.clear();return render()}
  if(e.target.id==='gmCat'){S.refill.category=e.target.value;if(S.pick.size>fixMax())S.pick.clear();return renderFix()}
  const one=e.target.dataset.sel;if(one){S.sel[e.target.checked?'add':'delete'](one);loadCats();return render()}
  if(e.target.dataset.f==='__bulk'){S.bulkCat=e.target.value;return render()}
  if(e.target.id==='gmPics'){S.refill.illustrated=e.target.checked;return}
  const p=e.target.dataset.pick;if(p){S.pick[e.target.checked?'add':'delete'](p);const box=$('#gmFix .gm-list'),y=box.scrollTop;renderFix();$('#gmFix .gm-list').scrollTop=y;return}
  if(e.target.dataset.opt)S.opts[e.target.dataset.opt]=e.target.checked});
root.addEventListener('click',e=>{
  const t=e.target.closest('[data-act]');if(!t)return;const {act,id}=t.dataset;
  if(act==='tab'){S.tab=t.dataset.tab;return render()}
  if(act==='form'){S.open=S.open===id?'':id;S.mode='';render();if(S.open)api('mass-fields&id='+encodeURIComponent(id)).then(r=>{S.cols[id]=r.columns;render()}).catch(e=>{S.error=e.message;render()});return}
  if(act==='cat'){S.open=id;S.mode='cat';render();if(!S.cats)api('mass-categories').then(r=>{S.cats=r.categories;render()}).catch(e=>{S.error=e.message;render()});return}
  if(act==='setcat')return run('cat',async()=>{take(await api('mass-category',{id,category:((S.draft[id]||{}).__cat||[])[0]||''}));delete S.draft[id];S.open='';S.mode='';kick()});
  if(act==='fixOpen')return run('fixOpen',async()=>{S.fix=await api('mass-resend-list');S.pick.clear();renderFix();await loadCats()});
  if(act==='fixAll'){if(S.pick.size)S.pick.clear();else S.fix.cards.slice(0,fixMax()).forEach(c=>S.pick.add(c.id));return renderFix()}
  if(act==='fixGo')return run('fixGo',async()=>{
    const F=S.refill,r=await api('mass-resend',{ids:[...S.pick],...F});take(r);S.fix=null;S.pick.clear();F.skus=(r.notFound||[]).join(' ');renderFix();S.tab='all';
    S.note=[`В работе: ${r.added}. Когда товары станут «Готово к отправке», проверьте категории и нажмите «Отправить первые 5».`,F.skus?`Не найдены среди отправленных в «Учебники и пособия»: ${r.notFound.length}. Они остались в поле артикулов.`:''].filter(Boolean).join('\n');kick();
  });
  if(act==='selAll'){const ids=shownJobs().filter(j=>j.choose).map(j=>j.id);if(S.sel.size)S.sel.clear();else ids.forEach(x=>S.sel.add(x));if(S.sel.size)loadCats();return render()}
  if(act==='sendSel')return run('send',async()=>{const ids=S.q.jobs.filter(j=>j.stage==='ready'&&S.sel.has(j.id)).map(j=>j.id);take(await api('mass-send',{ids}));S.sel.clear();S.note=`Отправляем отмеченные: ${ids.length}`;kick()});
  if(act==='bulkCat')return run('cat',async()=>{const r=await api('mass-category',{ids:[...S.sel],category:S.bulkCat});take(r);S.sel.clear();S.note=`Категория изменена у товаров: ${r.changed}`;kick()});
  if(act==='add')return run('add',async()=>{
    const r=await api('mass-enqueue',{urls:$('#gmUrls').value,categories:S.add.cats,groups:addGroups(),...S.opts});take(r);S.tab='all';
    S.note=[`Добавлено товаров: ${r.added}`,r.repeated.length?`Уже в очереди: ${r.repeated.length}`:'',r.invalid.length?`Не похоже на ссылку WB: ${r.invalid.slice(0,5).join(', ')}`:''].filter(Boolean).join('\n');
    $('#gmUrls').value=r.invalid.join('\n');S.add.urls={};renderCats();count();kick();
  });
  if(act==='pause')return run('pause',async()=>{const on=!S.q.paused;take(await api('mass-pause',{paused:on}));if(!on)kick()});
  if(act==='aiFill')return run('aiFill',async()=>{take(await api('mass-ai-fill',{}));S.open='';kick()});
  if(act==='accept'||act==='acceptAll')return run('accept',async()=>{take(await api('mass-accept',act==='accept'?{id}:{},280000));S.open='';kick()});
  if(act==='send')return run('send',async()=>{take(await api('mass-send',{limit:Number(t.dataset.limit)||0}));kick()});
  if(act==='clear')return run('clear',async()=>take(await api('mass-clear',{})));
  if(act==='remove')return run('remove',async()=>take(await api('mass-remove',{id})));
  if(act==='retry')return run('retry',async()=>{take(await api('mass-retry',{id,mode:t.dataset.mode||''}));kick()});
  if(act==='fix')return run('fix',async()=>{take(await api('mass-fix',{id,values:{...((S.q.jobs.find(j=>j.id===id)||{}).suggest||{}),...(S.draft[id]||{})}}));delete S.draft[id];S.open='';kick()});
  if(act==='file')return run('file',async()=>{
    const r=await api('mass-file',{kind:t.dataset.kind,batch:Number(t.dataset.batch)||0},280000);
    const a=document.createElement('a');a.href=r.url+'?download=1';a.rel='noopener';document.body.appendChild(a);a.click();a.remove();
    S.note=`Файл готов, товаров: ${r.count}`;
  });
});

try{const v=JSON.parse(localStorage.getItem('gb_mass_cats')||'[]');if(Array.isArray(v))S.add.cats=v.filter(x=>typeof x==='string')}catch{/* выбор не сохранён */}
render();renderFix();renderCats();loadCats();
refresh().then(()=>{if(S.q&&S.q.counts.active&&!S.q.paused)kick()});
setInterval(()=>{if(!document.hidden&&!S.busy)refresh()},5000);
})();
