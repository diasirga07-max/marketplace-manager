(()=>{
'use strict';
// GRANTS BOOK · «🏷 NTIN / Штрихкоды»: штрихкоды Национального каталога товаров (NTIN/GTIN) для всех товаров Kaspi.
// Сервер: /api/data?module=ntin (lib/ntin/). Поиск в НКТ → запись NTIN в Kaspi → заявки НКТ для ненайденных; cron доводит.
if(window.GB_NTIN_LOADED)return;
window.GB_NTIN_LOADED=true;

const API='/api/data';
const PAGE=100;
const TABS=[['todo','Без штрихкода'],['choice','Нужен выбор'],['auto','Привязано автоматически'],['moderation','На модерации НКТ'],['data','Нужны данные / категория'],['errors','Отклонено / Ошибки'],['done','Готово']];
const PILL={no_barcode:'muted',found:'info',need_choice:'warn',not_in_nkt:'muted',need_data:'warn',need_category:'warn',nkt_draft:'info',nkt_moderation:'info',nkt_revision:'warn',nkt_duplicates:'warn',nkt_rejected:'bad',nkt_cancelled:'bad',kaspi_pending:'info',kaspi_error:'bad',sku_error:'bad',error:'bad',done:'good',cabinet:'good'};
const SRC={isbn:'ISBN',name:'название',ai:'ИИ',best:'самый похожий',manual:'вручную',created:'создан'};
const S={open:false,data:null,loading:false,error:'',tab:'todo',q:'',shown:PAGE,sel:new Set(),openSku:'',busy:'',running:false,stop:false,progress:'',overflow:'',timer:null};

const $=(s,r=document)=>r.querySelector(s);
const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const nf=new Intl.NumberFormat('ru-RU');
const fmt=ms=>ms?new Date(ms).toLocaleString('ru-RU',{timeZone:'Asia/Almaty',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
const plural=(n,a,b,c)=>{const x=Math.abs(n)%100,y=x%10;if(x>10&&x<20)return c;if(y>1&&y<5)return b;if(y===1)return a;return c};
function toast(msg,kind='info',title){if(window.GBToast)return window.GBToast(msg,kind,title||'NTIN');if(kind==='err')alert(msg)}

async function api(op,{body,timeout=120000}={}){
  const ctrl=new AbortController(),t=setTimeout(()=>ctrl.abort(),timeout);
  try{
    const r=await fetch(API+'?module=ntin&op='+encodeURIComponent(op),{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,cache:'no-store',signal:ctrl.signal});
    let j={};try{j=await r.json()}catch{throw new Error(`Сервер вернул HTTP ${r.status} без данных`)}
    // «Проверить связь»: ok=false значит «часть проверок не прошла» — это результат с таблицей, а не ошибка запроса
    if(r.ok&&Array.isArray(j.checks))return j;
    if(!r.ok||j.ok===false){if(r.status===401&&j.code==='access_required')throw new Error('Нужен код доступа GRANTS BOOK');const e=new Error(j.error||`HTTP ${r.status}`);e.status=r.status;throw e}
    return j;
  }catch(e){if(e.name==='AbortError')throw new Error('Сервер не ответил вовремя');throw e}
  finally{clearTimeout(t)}
}

// ---------- styles ----------
function addStyle(){
  if($('#gbNtinStyle'))return;
  const st=document.createElement('style');st.id='gbNtinStyle';st.textContent=`
#gbNtin{--bg:var(--gb-bg,#f5f5f7);--card:var(--gb-surface,#fff);--card2:var(--gb-surface-2,#fafafc);--card3:var(--gb-surface-3,#f2f2f5);--line:var(--gb-line,rgba(0,0,0,.08));--line2:var(--gb-line-2,rgba(0,0,0,.14));--ink:var(--gb-text,#1d1d1f);--muted:var(--gb-text-2,#6e6e73);--muted2:var(--gb-text-3,#8e8e93);--fill:var(--gb-fill,rgba(120,120,128,.1));--fill2:var(--gb-fill-2,rgba(120,120,128,.18));--accent:var(--gb-accent,#007aff);--accent-soft:var(--gb-accent-soft,rgba(0,122,255,.1));--accent-text:var(--gb-accent-text,#0066cc);--good:var(--gb-green-text,#248a3d);--good-bg:var(--gb-green-soft,rgba(52,199,89,.13));--warn:var(--gb-orange-text,#b25000);--warn-bg:var(--gb-orange-soft,rgba(255,149,0,.13));--bad:var(--gb-red-text,#d70015);--bad-bg:var(--gb-red-soft,rgba(255,59,48,.1));--r:var(--gb-radius-md,14px);--shadow:var(--gb-shadow,0 1px 2px rgba(0,0,0,.04),0 6px 20px rgba(0,0,0,.04));--pop:var(--gb-shadow-pop,0 12px 48px rgba(0,0,0,.16));position:fixed;top:var(--gb-topbar,58px);left:var(--gb-sb,0px);right:0;bottom:0;z-index:2147483250;background:var(--bg);display:none;flex-direction:column;font:14px/1.45 var(--gb-font,Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif);color:var(--ink);overflow:auto;-webkit-overflow-scrolling:touch}
#gbNtin *{box-sizing:border-box}
:where(#gbNtin) :where(button,input,select,textarea){font:inherit;color:inherit}
.gnt-head{position:sticky;top:0;z-index:30;background:var(--card);border-bottom:1px solid var(--line);padding:12px 20px 10px;display:flex;flex-direction:column;gap:8px}
.gnt-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.gnt-title{font-size:24px;font-weight:700;letter-spacing:-.02em;margin-right:auto;line-height:1.15}.gnt-sub{display:block;color:var(--muted);font-size:12px;font-weight:500;letter-spacing:0;margin-top:2px}
.gnt-btn{border:1px solid var(--line2);background:var(--card);border-radius:10px;padding:7px 12px;font-weight:600;font-size:13px;cursor:pointer;min-height:36px;white-space:nowrap;display:inline-flex;align-items:center;gap:6px;text-decoration:none;color:var(--ink)}
.gnt-btn:hover{background:var(--fill)}.gnt-btn:disabled{opacity:.5;cursor:default}
.gnt-btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}.gnt-btn.primary:hover{filter:brightness(1.05);background:var(--accent)}
.gnt-btn.stop{background:var(--bad-bg);border-color:transparent;color:var(--bad)}
.gnt-btn.sm{min-height:30px;padding:4px 10px;font-size:12.5px}
.gnt-btn.ghost{border-color:transparent;background:var(--fill)}
.gnt-body{padding:16px 20px 80px;max-width:1500px;width:100%;margin:0 auto}
.gnt-msg{border-radius:12px;padding:10px 14px;margin:0 0 12px;font-size:13.5px;line-height:1.45}
.gnt-msg.error{background:var(--bad-bg);color:var(--bad)}.gnt-msg.warn{background:var(--warn-bg);color:var(--warn)}.gnt-msg.info{background:var(--accent-soft);color:var(--accent-text)}
.gnt-dry{background:#fff4c2;color:#7a5600;border:1px solid #f5d76e;font-weight:600}
html[data-gb-theme=dark] .gnt-dry{background:rgba(255,204,0,.15);color:#ffd60a;border-color:rgba(255,214,10,.35)}
.gnt-countdown{display:flex;align-items:baseline;gap:8px;margin-bottom:12px}.gnt-countdown b{font-size:30px;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums}.gnt-countdown span{color:var(--muted);font-weight:600}
.gnt-countdown.hot b{color:var(--bad)}
.gnt-kpis{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:10px;margin-bottom:14px}
.gnt-kpi{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:12px 14px;text-align:left;box-shadow:var(--shadow);display:flex;flex-direction:column;gap:2px;cursor:pointer}
.gnt-kpi span{color:var(--muted);font-size:12.5px;font-weight:600;line-height:1.25}.gnt-kpi b{font-size:24px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.gnt-kpi.k-good b{color:var(--good)}.gnt-kpi.k-warn b{color:var(--warn)}.gnt-kpi.k-bad b{color:var(--bad)}.gnt-kpi.k-info b{color:var(--accent-text)}
.gnt-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
.gnt-search{flex:1 1 220px;min-width:160px;border:1px solid var(--line2);background:var(--card);border-radius:10px;padding:8px 12px;min-height:36px}
.gnt-tabs{display:flex;gap:2px;flex-wrap:wrap;background:var(--fill);padding:2px;border-radius:10px;margin-bottom:10px}
.gnt-tab{border:0;background:transparent;border-radius:8px;padding:6px 10px;font-weight:600;font-size:12.5px;cursor:pointer;color:var(--muted)}.gnt-tab.on{background:var(--card);color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.12)}
.gnt-tab em{font-style:normal;color:var(--muted2);margin-left:4px;font-variant-numeric:tabular-nums}
.gnt-list{border:1px solid var(--line);border-radius:var(--r);background:var(--card);box-shadow:var(--shadow);overflow:hidden}
.gnt-th,.gnt-tr{display:grid;grid-template-columns:26px 48px minmax(200px,2.4fr) 120px minmax(150px,1.2fr) 150px 90px 150px;gap:0 10px;align-items:center;padding:10px 12px}
.gnt-th{background:var(--card2);border-bottom:1px solid var(--line);font-size:11.5px;font-weight:700;color:var(--muted)}
.gnt-tr{border-bottom:1px solid var(--line);cursor:pointer}.gnt-tr:hover{background:var(--card2)}.gnt-tr.sel{background:var(--accent-soft)}.gnt-tr.open{background:var(--card2)}
.gnt-ph{width:44px;height:44px;border-radius:10px;object-fit:contain;background:var(--gb-photo-bg,#fff);border:1px solid var(--line)}
.gnt-ph.none{display:grid;place-items:center;color:var(--muted2);font-size:18px}
.gnt-name{min-width:0}.gnt-name .n{font-weight:600;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.gnt-name .s{color:var(--muted);font-size:12px;display:flex;gap:8px;flex-wrap:wrap}.gnt-name code,.gnt-code{font:12px var(--gb-mono,ui-monospace,Menlo,monospace)}
.gnt-name a,.gnt-link{color:var(--accent-text);text-decoration:none}.gnt-name a:hover,.gnt-link:hover{text-decoration:underline}
.gnt-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:700;white-space:nowrap}
.gnt-pill.good{background:var(--good-bg);color:var(--good)}.gnt-pill.warn{background:var(--warn-bg);color:var(--warn)}.gnt-pill.bad{background:var(--bad-bg);color:var(--bad)}.gnt-pill.info{background:var(--accent-soft);color:var(--accent-text)}.gnt-pill.muted{background:var(--fill);color:var(--muted)}
.gnt-st small{display:block;color:var(--muted);font-size:11.5px;line-height:1.3;margin-top:3px}.gnt-st small.err{color:var(--bad)}
.gnt-lab{display:none}
.gnt-det{grid-column:1/-1;padding:4px 0 6px;cursor:default}
.gnt-panel{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px;display:grid;gap:12px}
.gnt-panel h4{margin:0 0 6px;font-size:13px}
.gnt-cand{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 10px;align-items:center;padding:8px 0;border-top:1px solid var(--line)}
.gnt-cand:first-of-type{border-top:0}.gnt-cand .m{color:var(--muted);font-size:12px}
.gnt-form{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px 12px}
.gnt-form label{display:flex;flex-direction:column;gap:3px;font-size:12px;color:var(--muted);font-weight:600}
.gnt-in{border:1px solid var(--line2);background:var(--card);border-radius:8px;padding:7px 9px;min-height:34px;width:100%}
.gnt-in:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.gnt-pre{background:var(--card3);border-radius:10px;padding:10px;font:11.5px/1.5 var(--gb-mono,ui-monospace,Menlo,monospace);white-space:pre-wrap;word-break:break-word;max-height:260px;overflow:auto;margin:0}
.gnt-acts{display:flex;gap:6px;flex-wrap:wrap}
.gnt-more{display:flex;justify-content:center;padding:12px}
.gnt-empty{color:var(--muted);text-align:center;padding:40px 16px}
.gnt-modal{position:fixed;inset:0;z-index:2147483450;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;padding:16px}
.gnt-dlg{background:var(--card);color:var(--ink);border-radius:18px;box-shadow:var(--pop);width:min(860px,100%);max-height:min(88vh,900px);display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--line)}
.gnt-dlg-h{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--line)}.gnt-dlg-h h3{margin:0;font-size:17px;margin-right:auto}
.gnt-dlg-b{padding:14px 18px;overflow:auto;flex:1}
.gnt-log{width:100%;border-collapse:collapse;font-size:12.5px}.gnt-log td,.gnt-log th{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}.gnt-log th{color:var(--muted);font-size:11.5px}
.gnt-log td.r{max-width:360px;word-break:break-word;color:var(--muted)}
.gnt-switch .gnt-num{width:58px;height:30px;padding:4px 6px;border-radius:8px;border:1px solid var(--line,rgba(127,127,127,.35));background:transparent;color:inherit;font:inherit;font-weight:700}
.gnt-vs{font-size:12.5px;margin-top:3px;color:var(--muted)}.gnt-vs b{color:inherit;font-weight:600}
.gnt-switch{display:inline-flex;align-items:center;gap:8px;font-weight:600;font-size:13px;cursor:pointer}
.gnt-switch input[type=checkbox]{width:18px;height:18px;accent-color:var(--accent)}
.gnt-progress{font-size:12.5px;color:var(--accent-text);font-weight:600}
.gnt-top{flex-wrap:nowrap}.gnt-top .gnt-title{min-width:0}.gnt-tools2{justify-content:flex-end}
@media(max-width:1180px){.gnt-kpis{grid-template-columns:repeat(4,minmax(0,1fr))}}
@media(max-width:820px){
  #gbNtin{top:var(--gb-topbar,52px)}
  .gnt-head{padding:8px 12px;gap:6px}.gnt-title{font-size:18px}.gnt-body{padding:10px 10px 90px}
  .gnt-sub{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.gnt-hide-m{display:none}
  .gnt-tools2{justify-content:flex-start;flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none}.gnt-tools2::-webkit-scrollbar{display:none}
  .gnt-head .gnt-btn{min-height:36px}.gnt-head .gnt-btn.sm{min-height:32px}
  .gnt-kpis{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.gnt-kpi{padding:10px 12px}.gnt-kpi b{font-size:20px}
  .gnt-tabs{flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch}.gnt-tab{white-space:nowrap}
  .gnt-th{display:none}
  .gnt-list{background:transparent;border:0;box-shadow:none;display:grid;gap:8px}
  .gnt-tr{grid-template-columns:24px 48px minmax(0,1fr);gap:6px 10px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px}
  .gnt-tr>.c-isbn,.gnt-tr>.c-st,.gnt-tr>.c-ntin,.gnt-tr>.c-src,.gnt-tr>.c-act{grid-column:3/-1}
  .gnt-lab{display:inline;color:var(--muted);font-size:11.5px;font-weight:600;margin-right:6px}
  .gnt-det{grid-column:1/-1}
  .gnt-form{grid-template-columns:1fr}
  .gnt-btn{min-height:40px}.gnt-btn.sm{min-height:34px}
  .gnt-dlg{max-height:92vh;border-radius:14px}
}
`;document.head.appendChild(st);
}

// ---------- data helpers ----------
function rowsOf(d){
  if(!d)return [];
  const recs=d.records||{};
  return d.rows.map(r=>{const [sku,name,photo,kaspiUrl,barcode]=r;const rec=recs[sku]||null;return {sku,name,photo,kaspiUrl,barcode,rec}});
}
function statusOf(x){if(x.rec&&x.rec.status)return x.rec.status;if(x.barcode)return 'cabinet';return 'no_barcode'}
function tabOf(x){
  const s=statusOf(x);
  if(s==='done'||s==='cabinet')return 'done';
  if(s==='need_choice'||s==='nkt_duplicates')return 'choice';
  if(s==='nkt_draft'||s==='nkt_moderation')return 'moderation';
  if(s==='need_data'||s==='need_category'||s==='nkt_revision')return 'data';
  if(['nkt_rejected','nkt_cancelled','kaspi_error','sku_error','error'].includes(s))return 'errors';
  return 'todo';
}
// «Привязано автоматически» — отдельный взгляд поверх статусов: по названию / ИИ (и исправленные из них).
function isAuto(x){const r=x.rec;return Boolean(r&&r.ntin&&(r.matchSource==='name'||r.matchSource==='ai'||r.matchSource==='best'||r.autoFixed))}
const pct=v=>v==null||v===''?'':Math.round(Number(v)*100)+'%';
function label(s){if(s==='cabinet')return 'Со штрихкодом';return (S.data&&S.data.statuses&&S.data.statuses[s])||s}
function filtered(){
  const q=S.q.trim().toLowerCase();
  if(S.tab==='auto'){
    const score=x=>x.rec&&x.rec.matchScore!=null?Number(x.rec.matchScore):2;
    return rowsOf(S.data).filter(x=>isAuto(x)&&(!q||x.sku.toLowerCase().includes(q)||String(x.name).toLowerCase().includes(q)||String(x.rec.ntinName||'').toLowerCase().includes(q)||(x.rec.ntin||'').includes(q))).sort((a,b)=>score(a)-score(b));
  }
  return rowsOf(S.data).filter(x=>tabOf(x)===S.tab&&(!q||x.sku.toLowerCase().includes(q)||String(x.name).toLowerCase().includes(q)||(x.rec&&((x.rec.ntin||'').includes(q)||(x.rec.isbn||'').includes(q)))));
}
// Готовы к записи в Kaspi: найден NTIN (13 цифр), в кабинете штрихкода нет. sel — только из выбранных.
function sendable(sel){return rowsOf(S.data).filter(x=>(!x.barcode||(x.rec&&x.rec.prevNtin&&x.barcode===x.rec.prevNtin))&&x.rec&&/^\d{13}$/.test(x.rec.ntin||'')&&['found','kaspi_error'].includes(x.rec.status)&&(!sel||!sel.size||sel.has(x.sku)))}
function bestQueue(sel){return rowsOf(S.data).filter(x=>x.rec&&x.rec.status==='need_choice'&&Array.isArray(x.rec.candidates)&&x.rec.candidates.some(c=>/^\d{13}$/.test(c.ntin||''))&&(!sel||!sel.size||sel.has(x.sku)))}
function aiQueue(){return rowsOf(S.data).filter(x=>x.rec&&x.rec.status==='need_choice'&&!x.rec.aiCheckedAt)}
function tabCounts(){const c={};for(const x of rowsOf(S.data)){const t=tabOf(x);c[t]=(c[t]||0)+1;if(isAuto(x))c.auto=(c.auto||0)+1}return c}

// ---------- render ----------
function build(){
  let root=$('#gbNtin');if(root)return root;
  root=document.createElement('div');root.id='gbNtin';document.body.appendChild(root);
  root.addEventListener('click',onClick);
  root.addEventListener('input',e=>{if(e.target.id==='gntQ'){S.q=e.target.value;S.shown=PAGE;renderList()}});
  root.addEventListener('change',onChange);
  return root;
}

function head(d){
  const auto=d&&d.settings&&d.settings.autoAll;
  return `<div class="gnt-head"><div class="gnt-row gnt-top"><div class="gnt-title">🏷 NTIN / Штрихкоды<span class="gnt-sub">${d?esc('Товары: '+d.source):'Национальный каталог товаров → Kaspi'}</span></div>
    <button class="gnt-btn" data-act="reload" ${S.loading?'disabled':''} aria-label="Обновить">↻<span class="gnt-hide-m"> Обновить</span></button>
    <button class="gnt-btn" id="gntClose" data-act="close" aria-label="Закрыть">✕</button></div>
    <div class="gnt-row">
      ${S.running?`<button class="gnt-btn stop" data-act="stop-run">■ Остановить</button><span class="gnt-progress">${esc(S.progress)}</span>`:`<button class="gnt-btn primary" data-act="run" ${!d||S.busy?'disabled':''}>▶ Запустить автоматически${S.sel.size?` (${S.sel.size})`:''}</button>`}
      ${auto&&!S.running?'<span class="gnt-pill info" title="Cron продолжает поиск каждые 30 минут">авто: cron продолжает</span><button class="gnt-btn sm" data-act="auto-off">Выключить авто</button>':''}
      <label class="gnt-switch" title="Привязывать автоматически и сразу отправлять в Kaspi, если лучшая карточка НКТ похожа по названию выше порога. Несколько выше порога — выбор: схожесть → автор → издательство → язык → есть GTIN → самая свежая"><input type="checkbox" data-act="autoname" ${!d||d.settings.autoName!==false?'checked':''}><span>Автопривязка<span class="gnt-hide-m"> по названию</span></span></label>
      <label class="gnt-switch" title="ИИ (Gemini, как в «Копировании карточек») выбирает среди карточек, которые вернул НКТ. Сам привязывает только при уверенности 80%+, схожести 60%+ и совпавшем авторе; NTIN не придумывает"><input type="checkbox" data-act="ai" ${!d||d.settings.ai!==false?'checked':''}><span>🤖 ИИ-выбор</span></label>
      <label class="gnt-switch" title="Порог автопривязки: выше — NTIN привязывается и уходит в Kaspi сам; 60% … порог — «Нужен выбор»; ниже 60% — «Нет в НКТ» (заявка). Тот же порог — для дублей при создании заявки">Порог<span class="gnt-hide-m"> автопривязки</span>, % <input type="number" class="gnt-num" min="60" max="99" step="1" data-act="threshold" value="${esc(d&&d.settings&&d.settings.autoThreshold||80)}"></label>
    </div>
    ${d?sendRow(d):''}
    <div class="gnt-row gnt-tools2">
      <button class="gnt-btn sm ghost" data-act="ping">Проверить связь</button>
      <button class="gnt-btn sm ghost" data-act="cabinet">Обновить из кабинета</button>
      <button class="gnt-btn sm ghost" data-act="log">Журнал</button>
      <button class="gnt-btn sm ghost" data-act="csv">⬇ CSV</button>
    </div></div>`;
}

function sendRow(d){
  const all=sendable(null).length,sel=S.sel.size?sendable(S.sel).length:0,ai=aiQueue().length,aiOn=d.settings.ai!==false;
  const best=bestQueue(null).length,bestSel=S.sel.size?bestQueue(S.sel).length:0;
  const bestBtn=best?`<button class="gnt-btn" data-act="choose-best" ${S.busy?'disabled':''} title="У каждого товара «Нужен выбор» берётся кандидат НКТ с наибольшей схожестью, NTIN уходит в Kaspi. Проверить и исправить — вкладка «Привязано автоматически».">⭐ Привязать самого похожего (${nf.format(bestSel||best)}${bestSel?' выбранных':''})</button>`:'';
  if(!all&&!(ai&&aiOn)&&!best)return '';
  return `<div class="gnt-row">${all?`<button class="gnt-btn primary" data-act="kaspi-all" ${S.busy?'disabled':''}>📤 Отправить ${sel?`выбранные (${nf.format(sel)})`:`все найденные (${nf.format(all)})`} в Kaspi</button>`:''}${ai&&aiOn?`<button class="gnt-btn" data-act="ai-choice" ${S.busy?'disabled':''}>🤖 ИИ: разобрать «Нужен выбор» (${nf.format(ai)})</button>`:''}</div>`;
}

function kpis(d){
  const c=d.counts;
  const tiles=[['Всего товаров',c.total,'',''],['Со штрихкодом',c.withBarcode,'k-good','done'],['Без штрихкода',c.without,'k-warn','todo'],['Найдено в НКТ',c.found,'k-info','todo'],['На модерации НКТ',c.moderation,'k-info','moderation'],['Нужен выбор',c.choice,'k-warn','choice'],['Ошибки',c.errors,'k-bad','errors']];
  return `<div class="gnt-kpis">${tiles.map(([t,v,k,tab])=>`<button class="gnt-kpi ${k}" ${tab?`data-tab="${tab}"`:''}><span>${t}</span><b>${nf.format(v||0)}</b></button>`).join('')}</div>`;
}

function render(){
  const root=build();const d=S.data;
  let html=head(d)+'<div class="gnt-body">';
  if(d&&d.dryRun)html+='<div class="gnt-msg gnt-dry">⚠ Пробный режим — ничего не отправляется ни в НКТ, ни в Kaspi. У каждого товара видно, какое тело ушло бы. Выключается переменной NTIN_DRY_RUN=false в Vercel.</div>';
  if(S.error)html+=`<div class="gnt-msg error">${esc(S.error)}</div>`;
  if(d){
    const warn=[];if(!d.configured.nkt)warn.push('NKT_API_KEY не задан в Vercel — поиск по ISBN идёт через публичный поиск, создание заявок недоступно.');if(!d.configured.kaspi)warn.push('Токен Kaspi API не задан — записать штрихкод в Kaspi нельзя.');
    if(warn.length)html+=`<div class="gnt-msg warn">${warn.map(esc).join('<br>')}</div>`;
    html+=`<div class="gnt-countdown ${d.daysLeft<=14?'hot':''}"><b>${d.daysLeft}</b><span>${plural(d.daysLeft,'день','дня','дней')} до 1 января — к этому дню у всех товаров Kaspi должен быть штрихкод НКТ</span></div>`;
    html+=kpis(d);
    const tc=tabCounts();
    html+=`<div class="gnt-tabs" role="tablist">${TABS.map(([k,t])=>`<button class="gnt-tab ${S.tab===k?'on':''}" data-tab="${k}">${t}<em>${nf.format(tc[k]||0)}</em></button>`).join('')}</div>`;
    html+=`<div class="gnt-tools"><input id="gntQ" class="gnt-search" type="search" placeholder="Поиск: артикул, название, ISBN, NTIN" value="${esc(S.q)}">${S.sel.size?`<span class="gnt-pill info">Выбрано: ${S.sel.size}</span><button class="gnt-btn sm" data-act="sel-clear">Снять выбор</button>`:''}<button class="gnt-btn sm" data-act="sel-all">Выбрать все (${nf.format(filtered().length)})</button><button class="gnt-btn sm ghost gnt-hide-m" data-act="sel-page">Выбрать видимые</button></div>`;
    html+='<div id="gntList"></div>';
  }else if(S.loading)html+='<div class="gnt-empty">Загружаю товары и статусы…</div>';
  html+='</div>';
  root.innerHTML=html;
  if(d)renderList();
}

function rowHtml(x){
  const r=x.rec||{};const s=statusOf(x);const open=S.openSku===x.sku;
  const photo=x.photo?`<img class="gnt-ph" loading="lazy" src="${esc(x.photo)}" alt="">`:'<div class="gnt-ph none">📦</div>';
  const ntin=r.ntin?(r.ntinUrl?`<a class="gnt-link gnt-code" href="${esc(r.ntinUrl)}" target="_blank" rel="noopener">${esc(r.ntin)}</a>`:`<span class="gnt-code">${esc(r.ntin)}</span>`):x.barcode?`<span class="gnt-code">${esc(x.barcode)}</span>`:'—';
  const sub=r.lastError?`<small class="err">${esc(r.lastError)}</small>`:r.note?`<small>${esc(r.note)}</small>`:'';
  return `<div class="gnt-tr ${S.sel.has(x.sku)?'sel':''} ${open?'open':''}" data-row="${esc(x.sku)}">
    <input type="checkbox" data-pick="${esc(x.sku)}" ${S.sel.has(x.sku)?'checked':''} aria-label="Выбрать">
    ${photo}
    <div class="gnt-name"><div class="n">${esc(x.name||r.title||x.sku)}</div>${S.tab==='auto'?`<div class="gnt-vs">НКТ: <b>${esc(r.ntinName||'—')}</b>${r.prevNtin?` · было ${esc(r.prevNtin)}`:''}</div>`:''}<div class="s"><code>${esc(x.sku)}</code>${x.kaspiUrl?`<a href="${esc(x.kaspiUrl)}" target="_blank" rel="noopener">Kaspi ↗</a>`:''}</div></div>
    <div class="c-isbn"><span class="gnt-lab">ISBN</span><span class="gnt-code">${esc(r.isbn||'—')}</span></div>
    <div class="c-st gnt-st"><span class="gnt-pill ${PILL[s]||'muted'}">${esc(label(s))}</span>${sub}</div>
    <div class="c-ntin"><span class="gnt-lab">NTIN</span>${ntin}</div>
    <div class="c-src"><span class="gnt-lab">${S.tab==='auto'?'Схожесть':'Источник'}</span>${S.tab==='auto'?`<span class="gnt-pill ${r.matchScore==null?'muted':r.matchScore<0.85?'warn':'good'}">${esc(pct(r.matchScore)||'—')}</span> ${r.autoFixed?'<span class="gnt-pill info">исправлено</span>':esc(SRC[r.matchSource]||'')}`:esc(SRC[r.matchSource]||(x.barcode?'кабинет':'—'))}</div>
    <div class="c-act gnt-acts">${quickActs(x,s)}</div>
    ${open?`<div class="gnt-det">${detail(x)}</div>`:''}
  </div>`;
}

function quickActs(x,s){
  const b=(act,t,cls='')=>`<button class="gnt-btn sm ${cls}" data-act="${act}" data-sku="${esc(x.sku)}" ${S.busy?'disabled':''}>${t}</button>`;
  if(S.tab==='auto')return b('toggle','Исправить');
  if(s==='no_barcode'||s==='error')return b('search','Найти в НКТ');
  if(s==='need_choice'||s==='nkt_duplicates')return b('toggle','Выбрать кандидата','primary');
  if(s==='found'||s==='kaspi_pending')return b('kaspi','Отправить в Kaspi','primary');
  if(s==='not_in_nkt')return b('create','Создать NTIN','primary');
  if(s==='need_data'||s==='need_category'||s==='nkt_revision')return b('toggle','Заполнить');
  if(s==='nkt_draft'||s==='nkt_moderation'||s==='nkt_rejected')return b('nkt-status','Открыть заявку НКТ');
  if(s==='kaspi_error'||s==='sku_error')return b('kaspi','Повторить в Kaspi');
  return b('toggle','Подробнее');
}

const FIELD_LABELS={oktru:'ОКТРУ (категория)',tnved:'ТН ВЭД',country:'Страна (ISO: RU, KZ, CN)',measure_unit:'Ед. изм. ОКЕИ (796 шт, 839 компл.)',name_ru:'Название (рус)',name_kk:'Название (каз)',short_name_ru:'Краткое (рус)',short_name_kk:'Краткое (каз)',brand:'Бренд / издательство',manufacturer:'Производитель',gtin:'Настоящий ISBN-13 (если есть)'};

function detail(x){
  const r=x.rec||{};const s=statusOf(x);const sku=esc(x.sku);
  const parts=[];
  if(S.tab==='auto'){
    const alts=(r.autoCandidates||[]).filter(c=>c.ntin!==r.ntin);
    parts.push(`<div><h4>Исправить привязку</h4><div class="gnt-cand"><div><div>Наше: <b>${esc(x.name||r.title||x.sku)}</b></div><div class="m">Сейчас НКТ: <b>${esc(r.ntinName||'—')}</b> · NTIN <span class="gnt-code">${esc(r.ntin)}</span>${r.matchScore!=null?` · схожесть ${pct(r.matchScore)}`:''}${r.ntinUrl?` · <a class="gnt-link" href="${esc(r.ntinUrl)}" target="_blank" rel="noopener">карточка ↗</a>`:''}</div></div></div>
      ${alts.length?alts.map(c=>`<div class="gnt-cand"><div><div><b>${esc(c.name)}</b></div><div class="m">NTIN <span class="gnt-code">${esc(c.ntin)}</span>${c.gtin?` · GTIN <span class="gnt-code">${esc(c.gtin)}</span>`:''}${c.score!=null?` · схожесть ${pct(c.score)}`:''}${c.url?` · <a class="gnt-link" href="${esc(c.url)}" target="_blank" rel="noopener">карточка ↗</a>`:''}</div></div><button class="gnt-btn sm primary" data-act="refix" data-sku="${sku}" data-ntin="${esc(c.ntin)}" data-name="${esc(c.name)}" ${S.busy?'disabled':''}>Выбрать и отправить</button></div>`).join(''):'<div class="m" style="font-size:12.5px;color:var(--muted)">Других кандидатов не было — введите NTIN вручную или найдите заново.</div>'}
      <div class="gnt-acts" style="margin-top:8px"><button class="gnt-btn sm" data-act="manual" data-sku="${sku}">Ввести NTIN вручную</button><button class="gnt-btn sm ghost" data-act="search" data-sku="${sku}">Найти в НКТ заново</button></div></div>`);
  }
  const facts=[['ISBN',r.isbn?r.isbn+(r.isbnSource?` (${r.isbnSource})`:''):r.isbnRaw?`${r.isbnRaw} — не используется (сгенерирован разделом карточек)`:'нет'],['Автор',r.author],['Издательство',r.publisher],['Язык',r.language],['Страна',r.country],['Данные взяты',r.enrichVia],['Заявка НКТ',r.nktRequestId?`№ ${r.nktRequestId} · ${r.nktStatus||''} ${r.nktStatusText||''}`:''],['Ответ Kaspi',r.kaspiStatus?`${r.kaspiStatus}${r.kaspiTries?` · попыток ${r.kaspiTries}`:''}`:''],['Похожий товар НКТ',r.similar?`${r.similar.name||''} · ${r.similar.categoryCode||''} · ТН ВЭД ${r.similar.tnved||'—'}`:''],['Обновлено',r.updatedAt?fmt(r.updatedAt):'']].filter(f=>f[1]);
  if(facts.length)parts.push(`<div class="gnt-row" style="gap:4px 16px;font-size:12.5px">${facts.map(([k,v])=>`<span><span style="color:var(--muted)">${k}:</span> ${esc(v)}</span>`).join('')}</div>`);
  if(r.enrichError)parts.push(`<div class="gnt-msg warn" style="margin:0">${esc(r.enrichError)}</div>`);
  if(r.nktComment||(r.revision&&r.revision.length)){
    parts.push(`<div><h4>Замечания НКТ</h4>${r.nktComment?`<div>${esc(r.nktComment)}</div>`:''}${(r.revision||[]).map(d=>`<div style="font-size:12.5px">• <b>${esc(d.attributeCode)}</b>${d.value?` = «${esc(d.value)}»`:''}: ${esc(d.comment)}</div>`).join('')}${r.photoModeration?`<div style="font-size:12.5px">Фото: ${esc(typeof r.photoModeration==='string'?r.photoModeration:JSON.stringify(r.photoModeration))}</div>`:''}</div>`);
  }
  if(s==='need_choice'&&r.candidates&&r.candidates.length){
    const ai=r.aiPick||null;
    if(ai)parts.push(`<div class="gnt-msg ${ai.ntin?'info':'warn'}" style="margin:0">🤖 ${ai.ntin?`ИИ советует <b>${esc(ai.name||ai.ntin)}</b> (уверенность ${Math.round((ai.confidence||0)*100)}%)`:'ИИ: подходящей карточки нет'}${ai.reason?` — ${esc(ai.reason)}`:''}</div>`);
    parts.push(`<div><h4>Кандидаты в НКТ</h4>${r.candidates.map(c=>`<div class="gnt-cand"><div><div>${ai&&ai.ntin===c.ntin?'<span class="gnt-pill info">🤖 ИИ советует</span> ':''}<b>${esc(c.name)}</b></div><div class="m">NTIN <span class="gnt-code">${esc(c.ntin)}</span>${c.gtin?` · GTIN <span class="gnt-code">${esc(c.gtin)}</span>`:''}${c.category?` · ${esc(c.category)}`:''}${c.score!=null?` · схожесть ${Math.round(c.score*100)}%`:''}${c.url?` · <a class="gnt-link" href="${esc(c.url)}" target="_blank" rel="noopener">карточка ↗</a>`:''}</div></div><button class="gnt-btn sm primary" data-act="choose" data-sku="${sku}" data-ntin="${esc(c.ntin)}">Это мой товар</button></div>`).join('')}
      <div class="gnt-acts" style="margin-top:8px"><button class="gnt-btn sm" data-act="create" data-sku="${sku}">Нет в списке — создать NTIN</button></div></div>`);
  }
  if(s==='nkt_duplicates'&&r.duplicates&&r.duplicates.length){
    parts.push(`<div><h4>НКТ нашёл похожие карточки</h4>${r.duplicates.map(c=>`<div class="gnt-cand"><div><div><b>${esc(c.name)}</b></div><div class="m">NTIN <span class="gnt-code">${esc(c.ntin)}</span>${c.gtin?` · GTIN ${esc(c.gtin)}`:''}${c.brand?` · ${esc(c.brand)}`:''} · схожесть ${esc(c.similarity)}%</div></div><button class="gnt-btn sm primary" data-act="dup-use" data-sku="${sku}" data-ntin="${esc(c.ntin)}">Это мой товар</button></div>`).join('')}
      <div class="gnt-acts" style="margin-top:8px"><button class="gnt-btn sm" data-act="dup-new" data-sku="${sku}">Создать новый</button></div></div>`);
  }
  if(['not_in_nkt','need_data','need_category','nkt_revision','nkt_rejected','error'].includes(s)){
    const f=Object.assign({},r.nktFields||{},r.overrides||{});const miss=new Set((r.missing||[]).map(m=>m.code));
    const keys=['oktru','tnved','country','measure_unit','name_ru','name_kk','short_name_ru','short_name_kk','brand','manufacturer','gtin'];
    parts.push(`<div><h4>${s==='nkt_revision'?'Исправить заявку и отправить снова':'Данные для заявки НКТ'}</h4>${miss.size?`<div class="gnt-msg warn" style="margin:0 0 8px">Не хватает: ${esc((r.missing||[]).map(m=>m.label).join(', '))}</div>`:''}
      <div class="gnt-form">${keys.map(k=>`<label>${FIELD_LABELS[k]}${miss.has(k)?' *':''}<input class="gnt-in" data-field="${k}" value="${esc(f[k]||'')}" ${k==='oktru'?'placeholder="1028-0001-0001-100008367"':''}></label>`).join('')}</div>
      <div class="gnt-acts" style="margin-top:8px"><button class="gnt-btn sm primary" data-act="fix" data-sku="${sku}">${s==='nkt_revision'?'Исправить и отправить на модерацию':'Сохранить и создать NTIN'}</button></div></div>`);
  }
  if(r.preview&&(r.preview.nkt||r.preview.kaspi)){
    parts.push(`<div><h4>Что ушло бы (пробный режим)</h4>${r.preview.nkt?`<div style="font-size:12px;color:var(--muted)">НКТ: ${esc(r.preview.nkt.method)} ${esc(r.preview.nkt.path)}${r.preview.nkt.photo?` · фото ${esc(r.preview.nkt.photo)}`:''}</div><pre class="gnt-pre">${esc(JSON.stringify(r.preview.nkt.body,null,2))}</pre>`:''}${r.preview.kaspi?`<div style="font-size:12px;color:var(--muted);margin-top:6px">Kaspi: ${esc(r.preview.kaspi.method)} ${esc(r.preview.kaspi.path)}</div><pre class="gnt-pre">${esc(JSON.stringify(r.preview.kaspi.body,null,2))}</pre>`:''}</div>`);
  }
  const b=(act,t,cls='')=>`<button class="gnt-btn sm ${cls}" data-act="${act}" data-sku="${sku}" ${S.busy?'disabled':''}>${t}</button>`;
  const acts=[b('search','Найти в НКТ'),b('manual','Ввести NTIN вручную')];
  if(['not_in_nkt','need_choice','error'].includes(s))acts.push(b('create','Создать NTIN'));
  if(r.ntin&&s!=='done')acts.push(b('kaspi','Отправить в Kaspi','primary'));
  if(r.nktRequestId)acts.push(b('nkt-status','Открыть заявку НКТ'));
  if(r.enrichedAt||r.enrichVia)acts.push(b('reload-card','Перечитать карточку'));
  if(x.rec)acts.push(b('reset','Сбросить'));
  parts.push(`<div class="gnt-acts">${acts.join('')}</div>`);
  return `<div class="gnt-panel">${parts.join('')}</div>`;
}

function renderList(){
  const box=$('#gntList');if(!box)return;
  const list=filtered();
  if(!list.length){box.innerHTML=`<div class="gnt-empty">${S.q?'Ничего не найдено':'В этой вкладке пусто'}</div>`;return}
  const head='<div class="gnt-th"><span></span><span></span><span>Товар</span><span>ISBN</span><span>Статус</span><span>NTIN</span><span>Источник</span><span>Действие</span></div>';
  box.innerHTML=`<div class="gnt-list">${head}${list.slice(0,S.shown).map(rowHtml).join('')}</div>${list.length>S.shown?`<div class="gnt-more"><button class="gnt-btn" data-act="more">Показать ещё (${nf.format(list.length-S.shown)})</button></div>`:''}`;
}

// ---------- actions ----------
async function load({silent=false}={}){
  if(S.loading)return;S.loading=true;if(!silent){S.error='';if(!S.data)render()}
  try{S.data=await api('state',{timeout:90000});S.error=''}
  catch(e){S.error='Не удалось загрузить: '+e.message}
  finally{S.loading=false;if(S.open)render()}
}

function mergeRecord(rec){if(!rec||!S.data)return;S.data.records=S.data.records||{};S.data.records[rec.sku]=rec}

async function rowAction(op,sku,body={}){
  if(S.busy)return;S.busy=op+':'+sku;renderList();
  try{
    const r=await api(op,{body:{sku,...body},timeout:120000});
    mergeRecord(r.record);
    const st=r.record&&r.record.status;
    toast(`${sku}: ${label(st)}${r.dryRun?' (пробный режим)':''}`,st==='error'||/error|rejected/.test(st||'')?'err':'ok');
    if(r.record&&r.record.lastError&&/касс/i.test(r.record.lastError))toast(r.record.lastError,'err','Kaspi');
  }catch(e){toast(`${sku}: ${e.message}`,'err')}
  finally{S.busy='';render();load({silent:true})}
}

function fieldsOf(sku){
  const row=[...document.querySelectorAll('#gbNtin .gnt-tr')].find(el=>el.dataset.row===sku);const out={};
  if(row)row.querySelectorAll('[data-field]').forEach(i=>{const v=i.value.trim();if(v)out[i.dataset.field]=v});
  return out;
}

async function runAuto(){
  const d=S.data;if(!d)return;
  const picked=[...S.sel];
  const total=picked.length||d.counts.without;
  const text=picked.length?`Запустить для ${picked.length} выбранных товаров?`:`Запустить для всех товаров без штрихкода (${nf.format(d.counts.without)})?\n\nПоиск в НКТ → запись найденных NTIN в Kaspi → заявки в НКТ для ненайденных → отправка на модерацию. Если закрыть страницу, cron продолжит каждые 30 минут.`;
  if(!confirm(text+(d.dryRun?'\n\nПробный режим: ничего не отправится.':'')))return;
  S.running=true;S.stop=false;let processed=0;S.progress='Начинаю…';render();
  try{
    if(picked.length){
      for(let i=0;i<picked.length&&!S.stop;i+=8){
        const part=picked.slice(i,i+8);S.progress=`Обработано ${processed} из ${picked.length}…`;render();
        const r=await runCall({skus:part});processed+=part.length;(r.results||[]).forEach(mergeRecord);
      }
    }else{
      for(let guard=0;guard<500&&!S.stop;guard++){
        S.progress=`Обработано ${processed}, осталось ~${nf.format(Math.max(0,total-processed))}…`;render();
        const r=await runCall({all:true});processed+=r.processed||0;(r.results||[]).forEach(mergeRecord);
        if(!r.remaining||!r.processed)break;
      }
    }
    toast(`Готово: обработано ${processed}`+(S.stop?' (остановлено)':''),'ok');
  }catch(e){toast(e.message,'err')}
  finally{S.running=false;S.progress='';S.sel.clear();render();load({silent:true})}
}

async function runCall(body){
  for(let i=0;i<6;i++){
    try{return await api('run',{body,timeout:295000})}
    catch(e){if(e.status!==409||S.stop)throw e;S.progress='Сейчас работает cron — жду 30 с…';render();await new Promise(r=>setTimeout(r,30000))}
  }
  throw new Error('Сервер занят — попробуйте позже');
}

function modal(title,html){
  const m=document.createElement('div');m.className='gnt-modal';m.innerHTML=`<div class="gnt-dlg" role="dialog" aria-label="${esc(title)}"><div class="gnt-dlg-h"><h3>${esc(title)}</h3><button class="gnt-btn sm" data-close>✕</button></div><div class="gnt-dlg-b">${html}</div></div>`;
  m.addEventListener('click',e=>{if(e.target===m||e.target.closest('[data-close]'))m.remove()});
  build().appendChild(m);return m;
}

async function showPing(){
  const m=modal('Проверка связи','Проверяю НКТ и Kaspi с серверов Vercel…');
  try{
    const p=await api('ping',{timeout:120000});
    m.querySelector('.gnt-dlg-b').innerHTML=`${p.hint?`<div class="gnt-msg warn">${esc(p.hint)}</div>`:''}<table class="gnt-log"><tr><th></th><th>Проверка</th><th>Время</th><th>Результат</th></tr>${p.checks.map(c=>`<tr><td>${c.ok?'🟢':'🔴'}</td><td>${esc(c.name)}</td><td>${c.ms} мс</td><td class="r">${esc(c.note)}</td></tr>`).join('')}</table><div style="margin-top:10px;font-size:12px;color:var(--muted)">Регион Vercel: ${esc(p.region||'—')} · пробный режим: ${p.dryRun?'да':'нет'} · НКТ через воркер: ${p.nktViaWorker?'да':'нет'}</div>`;
  }catch(e){m.querySelector('.gnt-dlg-b').innerHTML=`<div class="gnt-msg error">${esc(e.message)}</div>`}
}

async function showLog(){
  const m=modal('Журнал (последние 200 действий)','Загружаю…');
  try{
    const {log}=await api('log');
    m.querySelector('.gnt-dlg-b').innerHTML=log.length?`<table class="gnt-log"><tr><th>Когда</th><th>Товар</th><th>Что</th><th>Запрос</th><th>Ответ</th></tr>${log.map(x=>`<tr><td>${fmt(x.at)}${x.source==='cron'?'<br><small>cron</small>':''}</td><td class="gnt-code">${esc(x.sku||'')}</td><td>${x.ok?'':'🔴 '}${esc(x.action)}${x.dry?' <small>(пробно)</small>':''}<br><small style="color:var(--muted)">${esc(x.target||'')}</small></td><td class="r gnt-code">${esc(x.request||'')}</td><td class="r">${esc(x.response||'')}</td></tr>`).join('')}</table>`:'<div class="gnt-empty">Журнал пуст</div>';
  }catch(e){m.querySelector('.gnt-dlg-b').innerHTML=`<div class="gnt-msg error">${esc(e.message)}</div>`}
}

async function downloadCsv(){
  try{
    const r=await fetch(API+'?module=ntin&op=csv',{cache:'no-store'});if(!r.ok)throw new Error('HTTP '+r.status);
    const blob=await r.blob();const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`ntin-${new Date().toISOString().slice(0,10)}.csv`;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},1000);
  }catch(e){toast('CSV: '+e.message,'err')}
}

async function onClick(e){
  const pick=e.target.closest('[data-pick]');
  if(pick){e.stopPropagation();const sku=pick.dataset.pick;if(pick.checked)S.sel.add(sku);else S.sel.delete(sku);render();return}
  const tab=e.target.closest('[data-tab]');if(tab){S.tab=tab.dataset.tab;S.shown=PAGE;S.openSku='';render();return}
  const b=e.target.closest('[data-act]');
  if(!b){
    if(e.target.closest('.gnt-det,a,input,textarea,select'))return;
    const row=e.target.closest('[data-row]');if(row){S.openSku=S.openSku===row.dataset.row?'':row.dataset.row;renderList()}
    return;
  }
  const act=b.dataset.act,sku=b.dataset.sku;
  if(act==='autoname'||act==='ai'||act==='threshold')return;
  e.stopPropagation();
  if(act==='close')return close();
  if(act==='reload')return load();
  if(act==='more'){S.shown+=PAGE;renderList();return}
  if(act==='sel-clear'){S.sel.clear();render();return}
  if(act==='sel-all'){filtered().forEach(x=>S.sel.add(x.sku));render();return}
  if(act==='kaspi-all')return sendAllKaspi();
  if(act==='ai-choice')return aiChoice();
  if(act==='choose-best')return chooseBest();
  if(act==='sel-page'){filtered().slice(0,S.shown).forEach(x=>S.sel.add(x.sku));render();return}
  if(act==='toggle'){S.openSku=S.openSku===sku?'':sku;renderList();return}
  if(act==='run')return runAuto();
  if(act==='stop-run'){S.stop=true;S.progress='Останавливаю после текущей пачки…';render();api('stop',{body:{}}).catch(()=>{});return}
  if(act==='auto-off'){try{await api('stop',{body:{}});toast('Автоматический режим выключен','ok')}catch(err){toast(err.message,'err')}return load({silent:true})}
  if(act==='ping')return showPing();
  if(act==='log')return showLog();
  if(act==='csv')return downloadCsv();
  if(act==='cabinet'){
    if(!confirm('Обновить список товаров из кабинета Kaspi? Воркер откроет раздел «Товары» — это может занять 1–3 минуты.'))return;
    b.disabled=true;
    try{const r=await api('cabinet',{body:{},timeout:200000});if(r.ok&&r.complete)toast(`Из кабинета: ${r.total} товаров, без штрихкода ${r.withoutBarcode!=null?r.withoutBarcode:r.total-r.withBarcode}`,'ok');else if(r.ok)toast(`Файл штрихкодов не получен${r.fileError?': '+r.fileError:''}. Из раздела «Товары»: ${r.total} товаров`,'err');else toast(r.error||'Кабинет не ответил','err')}catch(err){toast(err.message,'err')}
    return load({silent:true});
  }
  if(act==='search')return rowAction('search',sku);
  if(act==='reload-card')return rowAction('search',sku,{reload:true});
  if(act==='choose')return rowAction('choose',sku,{ntin:b.dataset.ntin});
  if(act==='refix'){if(!confirm(`Привязать ${sku} к «${b.dataset.name||b.dataset.ntin}» (NTIN ${b.dataset.ntin}) и отправить новый штрихкод в Kaspi?${S.data&&S.data.dryRun?'\n\nПробный режим: ничего не отправится.':''}`))return;return rowAction('choose',sku,{ntin:b.dataset.ntin})}
  if(act==='manual'){const v=prompt('NTIN товара (13 цифр, из карточки на nationalcatalog.kz):');if(!v)return;return rowAction('manual',sku,{ntin:v.replace(/\D/g,'')})}
  if(act==='create'){if(!confirm(`Создать заявку на NTIN в НКТ для ${sku} и отправить на модерацию?${S.data&&S.data.dryRun?'\n\nПробный режим: заявка не уйдёт, будет видно тело.':''}`))return;return rowAction('create',sku)}
  if(act==='fix')return rowAction('fix',sku,{overrides:fieldsOf(sku)});
  if(act==='kaspi')return rowAction('kaspi',sku);
  if(act==='nkt-status')return rowAction('nkt-status',sku).then(()=>{S.openSku=sku;renderList()});
  if(act==='dup-use'){if(!confirm(`Использовать существующую карточку НКТ ${b.dataset.ntin}?`))return;return rowAction('duplicate',sku,{decision:'USE_EXISTING',ntin:b.dataset.ntin})}
  if(act==='dup-new'){if(!confirm('Продолжить создание нового товара в НКТ?'))return;return rowAction('duplicate',sku,{decision:'CONTINUE'})}
  if(act==='reset'){if(!confirm(`Сбросить всё, что раздел знает о ${sku}?`))return;return rowAction('reset',sku)}
}

async function sendAllKaspi(){
  const d=S.data;if(!d||S.busy)return;
  const sel=S.sel.size?sendable(S.sel):null,list=sel||sendable(null);if(!list.length)return toast('Нет найденных товаров для отправки','err');
  if(!confirm(`Записать штрихкоды (NTIN) в Kaspi для ${list.length} товаров${sel?' из выбранных':''}?\n\nВоркер загрузит один Excel-файл в кабинет Kaspi → «Штрихкоды». Через 1–2 часа штрихкоды появятся у товаров — раздел сам отметит «Готово».`+(d.dryRun?'\n\nПробный режим: ничего не отправится.':'')))return;
  S.busy='kaspi-all';render();
  try{
    const r=await api('kaspi-all',{body:sel?{skus:sel.map(x=>x.sku)}:{},timeout:300000});
    if(r.limited)toast(r.error,'info','Kaspi');
    else if(r.error)toast(`Kaspi: ${r.error}`,'err');
    else if(r.dryRun)toast(`Пробный режим: ушло бы ${r.dry||r.total} штрихкодов`,'ok');
    else toast(r.total?`Загружено в кабинет Kaspi: ${r.sent} из ${r.total}`:(r.message||'Нечего отправлять'),r.sent||!r.total?'ok':'err');
    S.sel.clear();
  }catch(e){toast(e.message,'err')}
  finally{S.busy='';load({silent:true})}
}

async function chooseBest(){
  const d=S.data;if(!d||S.busy)return;
  const sel=S.sel.size?bestQueue(S.sel):null,list=sel&&sel.length?sel:bestQueue(null);if(!list.length)return toast('Нет товаров «Нужен выбор» с кандидатами','err');
  if(!confirm(`Привязать ${list.length} товаров «Нужен выбор»${sel&&sel.length?' из выбранных':''} к кандидату НКТ с наибольшей схожестью и записать NTIN в Kaspi?\n\nПроверить и исправить можно во вкладке «Привязано автоматически» (сортировка от низкой схожести).`+(d.dryRun?'\n\nПробный режим: в Kaspi ничего не отправится.':'')))return;
  S.busy='choose-best';render();
  try{
    const r=await api('choose-best',{body:sel&&sel.length?{skus:list.map(x=>x.sku)}:{},timeout:300000});
    const k=r.kaspi;
    const kt=!k?'':k.later?' В Kaspi уйдут со следующим cron (идёт другая загрузка).':k.error?` Kaspi: ${k.error}`:r.dryRun?` Пробный режим: в Kaspi ушло бы ${k.dry||r.chosen}.`:` В Kaspi загружено: ${k.sent}.`;
    toast(`Привязано: ${r.chosen}${r.skipped?`, без годных кандидатов: ${r.skipped}`:''}.${kt}`,k&&k.error&&!k.limited?'err':'ok');
    S.sel.clear();
  }catch(e){toast(e.message,'err')}
  finally{S.busy='';load({silent:true})}
}

async function aiChoice(){
  if(S.busy)return;S.busy='ai-choice';render();toast('ИИ разбирает «Нужен выбор»… до 4 минут','ok');
  try{const r=await api('ai-choice',{body:{},timeout:300000});toast(`ИИ проверил ${r.checked}: привязал ${r.found}${r.left?`, осталось ${r.left} — нажмите ещё раз`:''}`,'ok')}
  catch(e){toast(e.message,'err')}
  finally{S.busy='';load({silent:true})}
}

async function onChange(e){
  if(e.target.dataset.act==='threshold'){
    const v=Math.round(Number(e.target.value));const before=S.data&&S.data.settings&&S.data.settings.autoThreshold||80;
    if(!(v>=60&&v<=99)){e.target.value=before;return toast('Порог автопривязки — от 60 до 99 %','err')}
    try{const r=await api('settings',{body:{autoThreshold:v}});if(S.data)S.data.settings=r.settings;toast(`Порог автопривязки: выше ${v}% — сразу в Kaspi`,'ok')}
    catch(err){e.target.value=before;toast(err.message,'err')}
    return;
  }
  if(e.target.dataset.act==='ai'){
    const on=e.target.checked;
    try{const r=await api('settings',{body:{ai:on}});if(S.data)S.data.settings=r.settings;toast(on?'ИИ-выбор включён':'ИИ-выбор выключен','ok');render()}
    catch(err){e.target.checked=!on;toast(err.message,'err')}
    return;
  }
  if(e.target.dataset.act!=='autoname')return;
  const on=e.target.checked;
  try{const r=await api('settings',{body:{autoName:on}});if(S.data)S.data.settings=r.settings;toast(on?'Автопривязка по названию включена':'Автопривязка по названию выключена','ok')}
  catch(err){e.target.checked=!on;toast(err.message,'err')}
}

// ---------- nav ----------
function ensureNav(){
  if($('#gbNtinNav'))return true;
  const all=[...document.querySelectorAll('button,a')];
  const ref=$('#gbDempingNav')||$('#gbPriceNav')||all.find(el=>/Прайс Kaspi/i.test(el.textContent||''))||all.find(el=>/Настройки/i.test(el.textContent||''));
  if(!ref||!ref.parentElement)return false;
  const b=document.createElement('button');b.id='gbNtinNav';b.type='button';b.className=ref.className.replace(/\b(on|gbx-active)\b/g,'').trim();b.textContent='🏷 NTIN / Штрихкоды';b.onclick=open;
  ref.parentElement.insertBefore(b,ref.nextSibling);return true;
}
function writeUrl(){try{const q=new URLSearchParams(location.search);if(S.open)q.set('ntin','1');else q.delete('ntin');const s=q.toString();history.replaceState(history.state,'',location.pathname+(s?'?'+s:'')+location.hash)}catch{}}
function open(){
  const root=build();if(!S.open)S.overflow=document.body.style.overflow;
  S.open=true;document.body.style.overflow='hidden';root.style.display='flex';writeUrl();render();load();
  clearInterval(S.timer);S.timer=setInterval(()=>{if(S.open&&!document.hidden&&!S.busy&&!S.running&&!document.querySelector('.gnt-modal')&&!(document.activeElement&&document.activeElement.closest&&document.activeElement.closest('#gbNtin input.gnt-in')))load({silent:true})},120000);
}
function close(){S.open=false;clearInterval(S.timer);const root=$('#gbNtin');if(root)root.style.display='none';document.body.style.overflow=S.overflow;writeUrl()}

addStyle();
const autoOpen=new URLSearchParams(location.search).get('ntin');
let tries=0;const boot=setInterval(()=>{if(ensureNav()||++tries>120){clearInterval(boot);if(autoOpen)open()}},300);
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&S.open&&!document.querySelector('.gnt-modal'))close()});
window.GBNtin={open,close};
})();
