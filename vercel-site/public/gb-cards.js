(()=>{
'use strict';
// GRANTS BOOK · «Копирование карточек с МП»: ссылка WB → черновик → проверка → публикация в Kaspi (Shop API).
// Все запросы к WB/Kaspi/AI делает сервер (/api/data?module=cards); токен Kaspi в браузер не попадает.
if(window.GB_CARDS_LOADED)return;
window.GB_CARDS_LOADED=true;

const API='/api/cards';
const STANDALONE=Boolean(window.GB_CARDS_STANDALONE);
const TABS=[['all','Все'],['draft','Черновик'],['review','На проверке Kaspi'],['published','Опубликован'],['error','Ошибка']];
const ST={draft:['Черновик','muted'],pending:['На проверке Kaspi','warn'],review:['На проверке Kaspi','warn'],published:['Опубликован','ok'],error:['Ошибка','err']};
const S={settings:null,sel:new Set(),pending:[],working:new Set(),results:[],batch:null,photoMenu:'',designStyle:null,open:false,view:'list',section:'kaspi',flip:{data:null,error:'',loading:false,selected:new Set(),draft:null,probe:null},tab:'all',page:1,q:'',list:null,loading:false,error:'',id:'',step:1,card:null,orig:'',cats:null,attrs:null,attrsFor:'',busy:'',errors:null,payload:null,overflow:'',menu:''};

const $=(s,r=document)=>r.querySelector(s);
const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=ms=>ms?new Date(ms).toLocaleString('ru-RU',{timeZone:'Asia/Almaty',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'—';
const money=n=>n==null||n===''?'—':Number(n).toLocaleString('ru-RU')+' ₸';

async function api(op,{params={},body,timeout=60000,label=''}={}){
  const q=new URLSearchParams({op,...params});
  const ctrl=new AbortController(),t=setTimeout(()=>ctrl.abort(),timeout);
  try{
    const r=await fetch(API+'?'+q,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,cache:'no-store',signal:ctrl.signal});
    let j={};try{j=await r.json()}catch{throw new Error(`Сервер вернул HTTP ${r.status} без данных`)}
    if(!r.ok||j.ok===false){if(r.status===401&&j.code==='access_required')throw new Error('Нужен код доступа GRANTS BOOK');const e=new Error(j.error||`HTTP ${r.status}`);e.code=j.code;e.data=j;throw e}
    return j;
  }catch(e){if(e.name==='AbortError')throw new Error(`${label?'«'+label+'»: ':''}сервер не ответил за ${Math.round(timeout/1000)} с — попробуйте ещё раз`);if(e instanceof TypeError&&/fetch/i.test(e.message))throw new Error('Нет связи с сервером (Failed to fetch) — проверьте интернет и обновите страницу');throw e}
  finally{clearTimeout(t)}
}

// ---------- styles ----------
function addStyle(){
  if($('#gbCardsStyle'))return;
  const st=document.createElement('style');st.id='gbCardsStyle';st.textContent=`
#gbCards,#gcBar,.gc-modal,#gcToast{--bg:#f5f7fa;--card:#fff;--line:#e4e7ec;--ink:#101828;--muted:#667085;--soft:#f2f4f7;--green:#12b76a;--green2:#039855;--violet:#7a5af8;--red:#f04438;font-family:Inter,Arial,sans-serif}
#gbCards{position:fixed;inset:58px 0 0;z-index:2147483250;background:var(--bg);display:none;flex-direction:column;font-family:Inter,Arial,sans-serif;color:var(--ink);overflow:auto}
html[data-gb-theme=dark] #gbCards,html[data-gb-theme=dark] #gcBar,html[data-gb-theme=dark] .gc-modal,html[data-gb-theme=dark] #gcToast{--bg:#0b0b0c;--card:#1c1c1e;--line:#2c2c2e;--ink:#f5f5f7;--muted:#98989d;--soft:#2c2c2e}
#gbCards *,#gcBar *,.gc-modal *{box-sizing:border-box}
.gc-head{background:var(--card);border-bottom:1px solid var(--line);padding:12px 18px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;position:sticky;top:0;z-index:3}
.gc-title{font-size:22px;font-weight:900;margin-right:auto;display:flex;align-items:center;gap:10px}
.gc-btn{border:1px solid var(--line);background:var(--card);border-radius:10px;padding:8px 13px;font-weight:700;cursor:pointer;color:var(--ink);font-size:13px;font-family:inherit;display:inline-flex;align-items:center;gap:6px;text-decoration:none}
.gc-btn:hover{border-color:#98a2b3}.gc-btn:disabled{opacity:.45;cursor:not-allowed}
.gc-btn.green{background:var(--green);border-color:var(--green);color:#fff}.gc-btn.green:hover{background:var(--green2)}
.gc-btn.red{background:#fff;border-color:var(--red);color:var(--red)}.gc-btn.red:hover{background:#fef3f2}
.gc-btn.violet{background:var(--violet);border-color:var(--violet);color:#fff}.gc-btn.sm{padding:5px 9px;font-size:12px;border-radius:8px}
.gc-btn.danger{color:var(--red)}
.gc-body{padding:16px 18px 110px;display:grid;gap:14px;max-width:1200px;width:100%;margin:0 auto}
.gc-card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px}
.gc-tabs{display:flex;gap:6px;overflow-x:auto;padding-bottom:2px}.gc-tab{white-space:nowrap}.gc-tab{border:1px solid var(--line);background:var(--card);border-radius:999px;padding:6px 12px;font-weight:700;font-size:13px;cursor:pointer;color:var(--ink)}
.gc-tab.on{background:var(--ink);color:var(--card);border-color:var(--ink)}.gc-tab small{opacity:.65;margin-left:4px}
.gc-table{width:100%;border-collapse:collapse;font-size:13px}.gc-table th{text-align:left;color:var(--muted);font-weight:700;font-size:12px;padding:8px;border-bottom:1px solid var(--line)}
.gc-table td{padding:8px;border-bottom:1px solid var(--line);vertical-align:middle}.gc-table tr:hover td{background:var(--soft)}
.gc-thumb{width:44px;height:58px;object-fit:cover;border-radius:8px;background:var(--soft);display:block}
.gc-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:700;white-space:nowrap}
.gc-pill.ok{background:#ecfdf3;color:#067647}.gc-pill.warn{background:#fffaeb;color:#b54708}.gc-pill.err{background:#fef3f2;color:#b42318}.gc-pill.muted{background:var(--soft);color:var(--muted)}.gc-pill.wb{background:#cb11ab;color:#fff}
.gc-link{color:inherit;text-decoration:none}.gc-link:hover{text-decoration:underline}
.gc-menu{position:relative}.gc-menu-list{position:absolute;right:0;top:100%;background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 30px rgba(0,0,0,.15);padding:6px;z-index:5;min-width:190px}
.gc-menu-list button{display:block;width:100%;text-align:left;border:0;background:none;padding:8px 10px;border-radius:8px;font:inherit;font-size:13px;cursor:pointer;color:var(--ink)}.gc-menu-list button:hover{background:var(--soft)}
.gc-pager{display:flex;gap:6px;justify-content:flex-end;align-items:center;margin-top:10px;font-size:13px;color:var(--muted)}
.gc-empty{padding:40px;text-align:center;color:var(--muted)}
.gc-note{border-radius:12px;padding:10px 12px;font-size:13px;line-height:1.45}.gc-note.info{background:#eff8ff;color:#175cd3}.gc-note.err{background:#fef3f2;color:#b42318}.gc-note.ok{background:#ecfdf3;color:#067647}.gc-note.warn{background:#fffaeb;color:#b54708}
.gc-steps{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.gc-step{display:flex;align-items:center;gap:6px;font-weight:700;font-size:13px;color:var(--muted);cursor:pointer;border:0;background:none;font-family:inherit}
.gc-step b{width:24px;height:24px;border-radius:50%;display:grid;place-items:center;background:var(--soft);font-size:12px}.gc-step.on{color:var(--ink)}.gc-step.on b{background:var(--green);color:#fff}.gc-step.done b{background:#d1fadf;color:#067647}
.gc-sep{width:28px;height:1px;background:var(--line)}
.gc-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media(max-width:760px){.gc-grid{grid-template-columns:1fr}}
.gc-f{display:grid;gap:5px}.gc-f label{font-size:12px;font-weight:700;color:var(--muted)}.gc-f .hint{font-size:12px;color:var(--muted)}
.gc-in,.gc-ta,.gc-sel{width:100%;border:1px solid var(--line);border-radius:10px;padding:9px 11px;font:inherit;font-size:14px;background:var(--card);color:var(--ink)}
.gc-ta{min-height:170px;resize:vertical;line-height:1.45}.gc-in:focus,.gc-ta:focus,.gc-sel:focus{outline:2px solid #b2ddff;border-color:#84caff}
.gc-miss{border-color:var(--red)!important;box-shadow:0 0 0 1px var(--red)}
.gc-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.gc-h{font-size:15px;font-weight:800;margin:0 0 10px}.gc-sub{font-size:11px;font-weight:800;color:var(--muted);letter-spacing:.06em;margin:14px 0 8px}
.gc-photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:10px}
.gc-ph{position:relative;border:1px solid var(--line);border-radius:12px;overflow:hidden;background:var(--soft);aspect-ratio:3/4;cursor:grab}
.gc-ph img{width:100%;height:100%;object-fit:cover;display:block;pointer-events:none}.gc-ph.drag{opacity:.4}.gc-ph.over{outline:2px dashed var(--green)}
.gc-ph .x{position:absolute;top:6px;right:6px;width:24px;height:24px;border-radius:50%;border:0;background:rgba(0,0,0,.6);color:#fff;cursor:pointer;font-size:14px;line-height:24px}
.gc-ph .cover{position:absolute;left:6px;bottom:6px;background:var(--green);color:#fff;font-size:10px;font-weight:800;padding:2px 6px;border-radius:6px}
.gc-ph .n{position:absolute;left:6px;top:6px;background:rgba(0,0,0,.55);color:#fff;font-size:11px;font-weight:700;padding:1px 6px;border-radius:6px}
.gc-ph.lock{cursor:default;border:2px solid #e21b2d}.gc-ph.lock .lockbadge{position:absolute;left:6px;bottom:6px;right:6px;background:#e21b2d;color:#fff;font-size:10px;font-weight:800;padding:3px 6px;border-radius:6px;text-align:center}
.gc-ph .sel{position:absolute;left:6px;bottom:6px;width:26px;height:26px;border-radius:7px;background:rgba(255,255,255,.92);display:grid;place-items:center;cursor:pointer;box-shadow:0 1px 3px rgba(0,0,0,.25)}.gc-ph .sel input{width:16px;height:16px;cursor:pointer;margin:0}
.gc-ph .ai{position:absolute;right:6px;bottom:6px;width:30px;height:30px;border-radius:50%;border:0;background:var(--violet);color:#fff;cursor:pointer;font-size:14px;box-shadow:0 1px 3px rgba(0,0,0,.3)}
.gc-ph.sel-on{outline:3px solid var(--violet);outline-offset:-3px}.gc-ph .cover{bottom:auto;top:32px}
.gc-ph .busy{position:absolute;inset:0;background:rgba(255,255,255,.78);display:grid;place-items:center;text-align:center;font-size:12px;font-weight:700;color:var(--ink);gap:4px;align-content:center}
.gc-ph.pend{display:grid;place-items:center;cursor:default;border-style:dashed}
.gc-phmenu{position:absolute;right:6px;bottom:42px;background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.2);padding:5px;z-index:4;min-width:180px}
.gc-phmenu button{display:block;width:100%;text-align:left;border:0;background:none;padding:7px 9px;border-radius:8px;font:inherit;font-size:13px;cursor:pointer;color:var(--ink)}.gc-phmenu button:hover{background:var(--soft)}
.gc-phbar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:10px}
.gc-photos.drop{outline:3px dashed var(--green);outline-offset:4px}
.gc-res{display:grid;grid-template-columns:1fr 1fr;gap:10px;border:1px solid var(--line);border-radius:14px;padding:10px}.gc-res img{width:100%;aspect-ratio:1/1;object-fit:contain;background:var(--soft);border-radius:10px}
.gc-res .cap{font-size:11px;font-weight:800;color:var(--muted);margin-bottom:4px;letter-spacing:.05em}
.gc-res .acts{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:6px}.gc-res.done{opacity:.55}
.gc-add{border:2px dashed var(--line);border-radius:12px;display:grid;place-items:center;aspect-ratio:3/4;cursor:pointer;color:var(--muted);font-weight:700;font-size:13px;text-align:center;padding:8px}
.gc-combo{position:relative}.gc-combo-list{position:absolute;left:0;right:0;top:100%;max-height:320px;overflow:auto;background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 30px rgba(0,0,0,.15);z-index:6;margin-top:4px}
.gc-combo-list button{display:block;width:100%;text-align:left;border:0;background:none;padding:8px 12px;font:inherit;font-size:13px;cursor:pointer;color:var(--ink)}.gc-combo-list button:hover,.gc-combo-list button.on{background:var(--soft)}.gc-combo-list small{color:var(--muted);margin-left:6px}
.gc-attrs{display:grid;grid-template-columns:1fr 1fr;gap:10px 14px}@media(max-width:760px){.gc-attrs{grid-template-columns:1fr}}
.gc-src{display:inline-block;font-size:10px;font-weight:800;padding:1px 6px;border-radius:6px;margin-left:6px;vertical-align:1px;letter-spacing:.03em}.gc-src.wb{background:#cb11ab;color:#fff}.gc-src.ai{background:var(--violet);color:#fff}
.gc-chips{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:5px}.gc-chip{background:var(--soft);border-radius:999px;padding:3px 4px 3px 10px;font-size:12px;font-weight:600;display:inline-flex;align-items:center;gap:4px}.gc-chip button{border:0;background:none;cursor:pointer;color:var(--muted);font-size:14px}
.gc-bar{position:fixed;left:0;right:0;bottom:0;z-index:2147483251;background:var(--card);border-top:1px solid var(--line);padding:12px 18px;display:none;justify-content:center}
.gc-bar-in{max-width:1200px;width:100%;display:flex;gap:8px;align-items:center}.gc-bar-in .sp{margin-left:auto}
.gc-modal{position:fixed;inset:0;background:rgba(16,24,40,.45);z-index:2147483300;display:grid;place-items:center;padding:16px}
.gc-modal-box{background:var(--card);color:var(--ink);border-radius:18px;padding:20px;width:min(620px,100%);max-height:90vh;overflow:auto;display:grid;gap:12px;font-family:Inter,Arial,sans-serif}
.gc-spin{width:16px;height:16px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:gcspin .8s linear infinite;display:inline-block}@keyframes gcspin{to{transform:rotate(360deg)}}
.gc-pv{display:grid;grid-template-columns:minmax(220px,340px) 1fr;gap:18px}@media(max-width:760px){.gc-pv{grid-template-columns:1fr}}
.gc-pv-cover{width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:14px;background:var(--soft)}.gc-pv-th{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.gc-pv-th img{width:48px;height:64px;object-fit:cover;border-radius:6px}
.gc-kv{display:grid;grid-template-columns:minmax(140px,40%) 1fr;gap:6px 12px;font-size:13px}.gc-kv div:nth-child(odd){color:var(--muted)}
.gc-json{background:#0d1117;color:#e6edf3;border-radius:12px;padding:12px;font:12px/1.45 ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-all;max-height:420px;overflow:auto}
.gc-desc{white-space:pre-wrap;font-size:14px;line-height:1.5}
.gc-opts{display:grid;grid-template-columns:minmax(140px,40%) 1fr;gap:4px 12px;font-size:13px}.gc-opts div:nth-child(odd){color:var(--muted)}
.gc-flip-grid{display:grid;grid-template-columns:minmax(300px,1fr) minmax(300px,1fr);gap:14px;align-items:start}.gc-flip-stack{display:grid;gap:12px}.gc-flip-row{display:grid;grid-template-columns:24px 54px 1fr auto;gap:10px;align-items:center;padding:9px 0;border-bottom:1px solid var(--line)}.gc-flip-row:last-child{border-bottom:0}.gc-flip-thumb{width:48px;height:60px;border-radius:7px;object-fit:cover;background:var(--soft)}.gc-flip-editor{display:grid;grid-template-columns:minmax(280px,1.2fr) minmax(250px,.8fr);gap:14px;align-items:start}.gc-flip-fields{display:grid;gap:10px}.gc-flip-photos{display:grid;gap:6px}.gc-flip-photo{display:grid;grid-template-columns:26px 1fr auto;gap:6px;align-items:center}.gc-flip-preview{position:sticky;top:72px}.gc-flip-preview img{max-width:100%;max-height:300px;object-fit:contain;border-radius:12px;background:var(--soft)}.gc-flip-pre{font-size:12px;color:var(--muted)}@media(max-width:820px){.gc-flip-grid,.gc-flip-editor{grid-template-columns:1fr}.gc-flip-preview{position:static}}

.gc-list{min-width:680px}
/* ───── phone (iPhone mini 375 px and up to 600 px) ───── */
@media(max-width:600px){
  .gbc-page #gbCards{inset:52px 0 0}
  #gbCards{-webkit-overflow-scrolling:touch}
  .gc-in,.gc-ta,.gc-sel,#gbCards input,#gbCards select,#gbCards textarea,.gc-modal input,.gc-modal select,.gc-modal textarea{font-size:16px!important} /* iOS: no zoom on focus */
  .gc-btn{min-height:40px;padding:8px 11px}
  .gc-btn.sm{min-height:32px}
  .gc-head{padding:10px 12px;gap:8px}
  .gc-title{font-size:19px!important;gap:6px}
  .gc-head .gc-search{order:2;flex:1 1 100%;max-width:none!important}
  .gc-tools{order:3;display:flex;gap:6px;overflow-x:auto;flex:1 1 100%;margin:0 -12px;padding:0 12px 2px;scrollbar-width:none}
  .gc-tools::-webkit-scrollbar{display:none}
  .gc-tools .gc-btn{flex:0 0 auto;white-space:nowrap;font-size:13px}
  .gc-addfab{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:6;justify-content:center;min-height:50px;font-size:16px;border-radius:14px;box-shadow:0 10px 24px rgba(18,183,106,.35)}
  .gc-body{padding:12px 10px calc(96px + env(safe-area-inset-bottom));gap:10px}
  .gc-card{padding:12px;border-radius:14px}
  .gc-tabs{margin:0 -10px;padding:0 10px 2px;scrollbar-width:none}.gc-tabs::-webkit-scrollbar{display:none}
  .gc-tab{padding:7px 12px}
  /* list as cards */
  .gc-list-card{padding:2px 10px!important;overflow:visible!important}
  .gc-list{min-width:0!important;display:block}
  .gc-list thead{display:none}
  .gc-list tbody{display:block}
  .gc-list tr{display:grid;grid-template-columns:52px minmax(0,1fr) 40px;grid-template-areas:"t n m" "t s m";column-gap:10px;row-gap:4px;padding:10px 0;border-bottom:1px solid var(--line);align-items:center}
  .gc-list tr:last-child{border-bottom:0}
  .gc-list tr:hover td{background:none}
  .gc-list td{display:block;padding:0;border:0}
  .gc-list .gc-c-thumb{grid-area:t;align-self:start}
  .gc-list .gc-thumb{width:52px;height:68px}
  .gc-list .gc-c-name{grid-area:n;min-width:0}
  .gc-list .gc-c-name b{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:14px;line-height:1.3}
  .gc-list .gc-c-src{display:none}
  .gc-list .gc-c-st{grid-area:s;display:flex;gap:6px;align-items:center;flex-wrap:wrap}
  .gc-list .gc-c-upd{display:none}
  .gc-list .gc-c-menu{grid-area:m;align-self:center}
  .gc-list .gc-c-menu>.gc-btn{width:38px;height:38px;justify-content:center;padding:0}
  .gc-pager{justify-content:center;padding:6px 0 4px}
  .gc-pager .gc-btn{min-width:44px;justify-content:center}
  /* card header: one compact row + title + steps */
  .gc-head:has(.gc-h-back){display:grid;grid-template-columns:auto 1fr auto;grid-template-areas:"b n x" "t t t" "s s s";gap:8px;padding:8px 12px}
  .gc-h-back{grid-area:b}.gc-h-nav{grid-area:n;justify-self:center}.gc-h-close{grid-area:x}
  .gc-h-back .gc-lbl{display:none}
  .gc-h-nav .gc-btn{width:44px;justify-content:center;font-size:18px;padding:0}
  .gc-h-title{grid-area:t;margin:0!important;font-size:16px!important;min-width:0}
  .gc-h-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .gc-head .gc-steps{grid-area:s;flex-wrap:nowrap;gap:6px;justify-content:space-between}
  .gc-head .gc-sep{flex:1;width:auto;min-width:8px}
  .gc-head .gc-step{font-size:12.5px;padding:4px 0}
  .gc-head .gc-step:not(.on) .gc-step-l{display:none}
  /* bottom bar */
  #gcBar{padding-bottom:env(safe-area-inset-bottom)}
  .gc-bar-in{gap:6px!important;padding:8px 10px!important;flex-wrap:nowrap!important}
  .gc-bar-in .gc-btn{white-space:nowrap;min-height:44px;font-size:14px}
  .gc-bar-in .gc-lbl-wide,.gc-bar-in .gc-why{display:none}
  .gc-bar-in .sp{display:none}
  .gc-bar-in .gc-btn{flex:1 1 auto;justify-content:center}
  .gc-bar-in .gc-btn.green{flex:1.4 1 auto}
  /* photos: 3 in a row */
  .gc-photos{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
  /* modals: bottom sheet */
  .gc-modal{place-items:end stretch;padding:0}
  .gc-modal-box{width:100%!important;max-height:92vh;border-radius:18px 18px 0 0;padding:16px 14px calc(16px + env(safe-area-inset-bottom))}
  .gc-modal-box .gc-row{flex-wrap:wrap}
  .gc-modal-box .gc-row[style*="flex-end"]>.gc-btn{flex:1 1 auto;justify-content:center;min-height:46px}
  #gcToast{left:10px!important;right:10px!important;bottom:calc(76px + env(safe-area-inset-bottom))!important}
  .gc-attrs,.gc-grid,.gc-pv,.gc-flip-grid{grid-template-columns:1fr!important}
  .gc-opts{grid-template-columns:1fr;gap:0 0}.gc-opts div:nth-child(odd){margin-top:6px}
}
`;document.head.appendChild(st);
}

// ---------- shell ----------
function build(){
  let root=$('#gbCards');if(root)return root;
  root=document.createElement('div');root.id='gbCards';root.innerHTML='<div class="gc-head" id="gcHead"></div><div class="gc-body" id="gcBody"></div>';
  document.body.appendChild(root);
  const bar=document.createElement('div');bar.id='gcBar';bar.className='gc-bar';document.body.appendChild(bar);
  root.addEventListener('click',onClick);root.addEventListener('input',onInput);root.addEventListener('change',onChange);
  bar.addEventListener('click',onClick);
  document.addEventListener('click',e=>{if(S.photoMenu&&!e.target.closest('.gc-phmenu')&&!e.target.closest('[data-act="ph-menu"]')){S.photoMenu='';if(S.view==='card')renderBody()}if(S.menu&&!e.target.closest('.gc-menu')){S.menu='';if(S.view==='list')renderBody()}const cl=$('#gcCatList');if(cl&&!e.target.closest('.gc-combo'))cl.remove()});
  return root;
}

function notice(text,kind='info'){
  let n=$('#gcToast');if(!n){n=document.createElement('div');n.id='gcToast';n.style.cssText='position:fixed;right:18px;bottom:84px;z-index:2147483400;max-width:420px';document.body.appendChild(n)}
  n.innerHTML=`<div class="gc-note ${kind}" style="box-shadow:0 10px 30px rgba(0,0,0,.15)">${esc(text)}</div>`;
  clearTimeout(notice.t);notice.t=setTimeout(()=>{n.innerHTML=''},kind==='err'?9000:4500);
}

function render(){renderHead();renderBody();renderBar()}

function renderHead(){
  const h=$('#gcHead');if(!h)return;
  if(S.view==='list'){
    const flip=S.section==='flip';
    h.innerHTML=`<div class="gc-title">${flip?'📚 Kaspi → Flip':'📋 Копирование карточек с МП'}</div>
      ${flip?`<button class="gc-btn" data-act="flip-reload">↻ Обновить</button><button class="gc-btn green" data-act="flip-manual">＋ Черновик вручную</button>`:`<input class="gc-in gc-search" id="gcSearch" placeholder="Поиск: название, SKU, артикул WB" style="max-width:280px" value="${esc(S.q)}"><div class="gc-tools"><button class="gc-btn" data-act="reload">↻ Обновить</button><button class="gc-btn" data-act="settings" title="Настройки раздела">⚙ Настройки</button><button class="gc-btn" data-act="bulk-desc" title="Переписать описания всех карточек через ИИ">✨ Описания ИИ</button></div><button class="gc-btn green gc-addfab" data-act="add">＋ Добавить карточки</button>`}
      ${STANDALONE?'':'<button class="gc-btn" data-act="close">✕ Закрыть</button>'}`;
  }else{
    const c=S.card||{};
    const nv=navPos();
    h.innerHTML=`<button class="gc-btn gc-h-back" data-act="back-list">← <span class="gc-lbl">К списку</span></button>
      ${nv?`<div class="gc-row gc-h-nav" style="gap:4px;flex-wrap:nowrap"><button class="gc-btn" data-act="nav" data-dir="-1" ${nv.i<=0||S.busy?'disabled':''} title="Предыдущая карточка (Alt + ←)">‹</button><span style="font-size:13px;color:var(--muted);white-space:nowrap">${nv.i+1} / ${nv.n}</span><button class="gc-btn" data-act="nav" data-dir="1" ${nv.i>=nv.n-1||S.busy?'disabled':''} title="Следующая карточка (Alt + →)">›</button></div>`:''}
      <div class="gc-title gc-h-title" style="font-size:18px"><span class="gc-h-name">${esc(c.title||'Карточка')}</span> ${c.status?pill(c.status):''}</div>
      <div class="gc-steps">${[1,2,3].map((n,i)=>`${i?'<span class="gc-sep"></span>':''}<button class="gc-step ${S.step===n?'on':S.step>n?'done':''}" data-act="step" data-step="${n}"><b>${n}</b><span class="gc-step-l">${['Источник','Данные карточки','Предпросмотр'][i]}</span></button>`).join('')}</div>
      <button class="gc-btn gc-h-close" data-act="close">✕</button>`;
  }
}

function pill(s){const x=ST[s]||[s,'muted'];return `<span class="gc-pill ${x[1]}">${esc(x[0])}</span>`}

function renderBody(){
  const b=$('#gcBody');if(!b)return;
  if(S.view==='list')b.innerHTML=S.section==='flip'?flipHtml():listHtml();
  else if(!S.card)b.innerHTML=`<div class="gc-card gc-empty">${S.error?esc(S.error):'<span class="gc-spin"></span> Загрузка карточки…'}</div>`;
  else b.innerHTML=S.step===1?step1Html():S.step===2?step2Html():step3Html();
}

function renderBar(){
  const bar=$('#gcBar');if(!bar)return;
  if(!S.open||S.view!=='card'||!S.card){bar.style.display='none';return}
  bar.style.display='flex';
  const ready=canNext();
  const save=`<button class="gc-btn" data-act="save" ${S.busy?'disabled':''}>${S.busy==='save'?'<span class="gc-spin"></span>':'💾'} <span class="gc-lbl">Сохранить</span><span class="gc-lbl-wide"> черновик</span></button>`;
  const back=`<button class="gc-btn" data-act="prev" ${S.step===1?'disabled':''}>← <span class="gc-lbl">Назад</span></button>`;
  let next='';
  if(S.step<3)next=`<button class="gc-btn green" data-act="next" ${S.step===2&&!ready.ok?`disabled title="${esc(ready.why)}"`:''}>Далее →</button>`;
  else if(S.card.status==='draft'||S.card.status==='error'){const over=S.card.images.length-MAX_PHOTOS;if(over>0)next=`<span style="font-size:12px;color:var(--red)">Удалите лишние фото: ${over}</span> `;next+=`<button class="gc-btn green" data-act="publish" ${S.busy||!ready.ok||over>0?'disabled':''}>${S.busy==='publish'?'<span class="gc-spin"></span>':'🚀'} Опубликовать в Kaspi</button>`;}
  else if(S.card.status==='review')next=`<button class="gc-btn" data-act="check" ${S.busy?'disabled':''}>${S.busy==='check'?'<span class="gc-spin"></span>':'↻'} Проверить статус</button>`;
  bar.innerHTML=`<div class="gc-bar-in">${back}${S.step===2&&!ready.ok?`<span class="gc-why" style="font-size:12px;color:var(--red)">${esc(ready.why)}</span>`:''}<span class="sp"></span>${save}${next}</div>`;
}

// ---------- list ----------
function listHtml(){
  const L=S.list;const counts=(L&&L.counts)||{};
  const sections=`<div class="gc-tabs"><button class="gc-tab ${S.section==='kaspi'?'on':''}" data-act="flip-section" data-section="kaspi">WB → Kaspi</button><button class="gc-tab ${S.section==='flip'?'on':''}" data-act="flip-section" data-section="flip">Kaspi → Flip</button></div>`;
  const tabs=`<div class="gc-tabs">${TABS.map(([k,t])=>`<button class="gc-tab ${S.tab===k?'on':''}" data-act="tab" data-tab="${k}">${t}<small>${counts[k]!=null?counts[k]:''}</small></button>`).join('')}</div>`;
  if(S.error&&!L)return sections+tabs+`<div class="gc-card gc-note err">${esc(S.error)} <button class="gc-btn sm" data-act="reload">Повторить</button></div>`;
  if(!L)return sections+tabs+'<div class="gc-card gc-empty"><span class="gc-spin"></span> Загрузка…</div>';
  if(!L.items.length)return sections+tabs+`<div class="gc-card gc-empty">${S.tab==='all'&&!S.q?'Карточек пока нет. Нажмите «Добавить карточку» и вставьте ссылку на товар Wildberries.':'Нет карточек в этом фильтре.'}</div>`;
  const rows=L.items.map(c=>`<tr>
    <td class="gc-c-thumb">${c.preview?`<img class="gc-thumb" src="${esc(c.preview)}" loading="lazy" alt="">`:'<div class="gc-thumb"></div>'}</td>
    <td class="gc-c-name"><a class="gc-link" href="/cards/${esc(c.id)}?step=2" data-act="open" data-id="${esc(c.id)}"><b>${esc(c.title||'Без названия')}</b></a><div style="font-size:12px;color:var(--muted)">${esc(c.sku||'')}${c.priceRowAddedAt?' · в прайсе':''}</div>${c.status==='error'&&c.kaspiError?`<div style="font-size:12px;color:var(--red)">${esc(c.kaspiError.slice(0,140))}</div>`:''}</td>
    <td class="gc-c-src"><span class="gc-pill wb">WB</span> ${c.sourceUrl?`<a class="gc-link" href="${esc(c.sourceUrl)}" target="_blank" rel="noopener" title="Открыть на Wildberries">${esc(c.sourceId)} ↗</a>`:esc(c.sourceId||'—')}</td>
    <td class="gc-c-st">${pill(c.status)}</td>
    <td class="gc-c-upd" style="white-space:nowrap">${esc(fmt(c.updatedAt))}</td>
    <td class="gc-menu gc-c-menu"><button class="gc-btn sm" data-act="menu" data-id="${esc(c.id)}">⋮</button>${S.menu===c.id?`<div class="gc-menu-list">
      <button data-act="open" data-id="${esc(c.id)}">✏️ Редактировать</button>
      <button data-act="check-row" data-id="${esc(c.id)}">↻ Проверить статус</button>
      <button data-act="dup" data-id="${esc(c.id)}">⧉ Дублировать</button>
      <button data-act="del" data-id="${esc(c.id)}" style="color:var(--red)">🗑 Удалить</button></div>`:''}</td></tr>`).join('');
  const pager=L.pages>1?`<div class="gc-pager">Стр. ${L.page} из ${L.pages} <button class="gc-btn sm" data-act="page" data-page="${L.page-1}" ${L.page<=1?'disabled':''}>←</button><button class="gc-btn sm" data-act="page" data-page="${L.page+1}" ${L.page>=L.pages?'disabled':''}>→</button></div>`:'';
  return sections+tabs+`<div class="gc-card gc-list-card" style="padding:6px 10px;overflow-x:auto"><table class="gc-table gc-list"><thead><tr><th style="width:56px">Превью</th><th>Название</th><th>Источник</th><th>Статус</th><th>Обновлён</th><th style="width:50px"></th></tr></thead><tbody>${rows}</tbody></table>${pager}</div>`;
}

function flipSectionTabs(){return `<div class="gc-tabs"><button class="gc-tab ${S.section==='kaspi'?'on':''}" data-act="flip-section" data-section="kaspi">WB → Kaspi</button><button class="gc-tab ${S.section==='flip'?'on':''}" data-act="flip-section" data-section="flip">Kaspi → Flip</button></div>`}

async function loadFlipData(){
  const F=S.flip;F.loading=true;F.error='';
  try{F.data=await api('flip-data',{timeout:20000});if(F.draft){F.draft=(F.data.drafts||[]).find(x=>x.id===F.draft.id)||null}}
  catch(e){F.error=e.message}
  finally{F.loading=false;if(S.view==='list'&&S.section==='flip')renderBody()}
}

function flipHtml(){
  const F=S.flip,D=F.data||{},sources=D.sources||[],drafts=D.drafts||[];
  if(F.draft)return flipSectionTabs()+flipDraftHtml(F.draft);
  const sourceRows=sources.map(c=>`<label class="gc-flip-row"><input type="checkbox" data-flip-source="${esc(c.id)}" ${F.selected.has(c.id)?'checked':''}><img class="gc-flip-thumb" src="${esc(c.preview||'')}" alt="" loading="lazy"><span><b>${esc(c.title||'Без названия')}</b><span class="gc-flip-pre">${esc(c.sku||'Артикул не указан')}</span></span><span class="gc-pill ok">Опубликован</span></label>`).join('');
  const draftRows=drafts.map(d=>`<div class="gc-flip-row" style="grid-template-columns:54px 1fr auto"><img class="gc-flip-thumb" src="${esc(d.images&&d.images[0]||'')}" alt="" loading="lazy"><span><b>${esc(d.title||'Новый черновик')}</b><span class="gc-flip-pre">${esc(d.article||'Артикул не назначен')} · ${esc(d.status||'draft')}</span></span><button class="gc-btn sm" data-act="flip-edit" data-id="${esc(d.id)}">Открыть</button></div>`).join('');
  const probe=F.probe?`<div class="gc-note ${F.probe.ok?'ok':'warn'}">${F.probe.configured?`Проверено: ${F.probe.results.filter(x=>x.found).map(x=>esc(x.method)).join(', ')||'подтверждённых методов не найдено'}`:esc(F.probe.error||'Нет ключа Flip')}</div><pre class="gc-json">${esc(JSON.stringify(F.probe.results||[],null,2))}</pre>`:'';
  return flipSectionTabs()+`<div class="gc-card gc-note warn" style="margin-bottom:12px"><b>Черновой режим.</b> Товары на Flip не отправляются и существующие предложения не меняются. Сначала проверьте методы каталога Flip; после подтверждения API добавим отправку.</div>
    ${F.error?`<div class="gc-card gc-note err">${esc(F.error)}</div>`:''}
    <div class="gc-flip-grid">
      <div class="gc-flip-stack">
        <div class="gc-card"><div class="gc-row"><b>Мои опубликованные карточки WB → Kaspi</b><button class="gc-btn sm" data-act="flip-select-all">Выбрать все</button></div><div class="gc-flip-pre" style="margin:6px 0 10px">Выберите товары для переноса в редактируемые черновики.</div>${F.loading&&!F.data?'<div class="gc-empty"><span class="gc-spin"></span> Загружаем…</div>':sourceRows||'<div class="gc-empty">Опубликованных карточек пока нет.</div>'}<div class="gc-row" style="justify-content:flex-end;margin-top:10px"><button class="gc-btn green" data-act="flip-create-selected" ${F.selected.size?'':'disabled'}>Создать черновики (${F.selected.size})</button></div></div>
        <div class="gc-card"><div class="gc-row"><b>Черновики Flip</b><button class="gc-btn sm" data-act="flip-reload">Обновить</button></div>${draftRows||'<div class="gc-empty">Черновиков пока нет.</div>'}</div>
      </div>
      <div class="gc-flip-stack">
        <div class="gc-card"><div class="gc-row"><b>Каталог Flip API</b><button class="gc-btn sm" data-act="flip-probe" ${F.probing?'disabled':''}>${F.probing?'<span class="gc-spin"></span> Проверяем…':'Проверить методы'}</button></div><div class="gc-flip-pre" style="margin-top:8px">Только GET-запросы. Будут показаны статусы и форма ответа без значений.</div>${probe}</div>
        <div class="gc-card"><b>Настройки черновиков</b><div class="gc-f" style="margin-top:10px"><label>Наценка Flip, %</label><input class="gc-in" type="number" min="0" max="500" step="1" data-flip-setting="markupPercent" value="${esc(D.settings&&D.settings.markupPercent||0)}"><div class="hint">Цена по умолчанию — колонка N в «Прайс KASPI» плюс эта наценка.</div></div><label class="gc-row" style="justify-content:flex-start;margin-top:8px"><input type="checkbox" data-flip-setting="copyright" ${D.settings&&D.settings.copyright!==false?'checked':''}> Добавлять лист «Авторское право»</label><button class="gc-btn" style="margin-top:10px" data-act="flip-save-settings">Сохранить настройки</button></div>
        <div class="gc-card"><b>Источник с Kaspi</b><p class="gc-flip-pre">Загрузка карточки с Kaspi станет доступна после проверки ретранслятора. Пока можно создать ручной черновик и заполнить поля самостоятельно.</p><button class="gc-btn" data-act="flip-manual">＋ Ручной черновик</button></div>
      </div>
    </div>`;
}

function flipDraftHtml(d){
  const photos=(d.images||[]).map((url,i)=>`<div class="gc-flip-photo"><img class="gc-flip-thumb" src="${esc(url)}" alt=""><input class="gc-in" data-flip-photo="${i}" value="${esc(url)}"><span><button class="gc-btn sm" data-act="flip-photo-up" data-idx="${i}" ${i===0?'disabled':''}>↑</button> <button class="gc-btn sm" data-act="flip-photo-down" data-idx="${i}" ${i===(d.images||[]).length-1?'disabled':''}>↓</button> <button class="gc-btn sm danger" data-act="flip-photo-remove" data-idx="${i}">×</button></span></div>`).join('');
  return `<div class="gc-row" style="margin-bottom:10px"><button class="gc-btn" data-act="flip-back">← К черновикам</button><b style="margin-right:auto">Редактирование черновика Flip</b><button class="gc-btn" data-act="flip-delete" data-id="${esc(d.id)}">Удалить</button></div>
    <div class="gc-flip-editor"><div class="gc-card gc-flip-fields">
      <div class="gc-f"><label>Название</label><input class="gc-in" data-flip="title" value="${esc(d.title)}"></div>
      <div class="gc-f"><label>Описание</label><textarea class="gc-ta" data-flip="description" style="min-height:120px">${esc(d.description)}</textarea></div>
      <div class="gc-attrs"><div class="gc-f"><label>Бренд</label><input class="gc-in" data-flip="brand" value="${esc(d.brand)}"></div><div class="gc-f"><label>Категория Flip</label><input class="gc-in" data-flip="category" value="${esc(d.category)}" placeholder="Выберите после проверки каталога"></div></div>
      <div class="gc-f"><label>Характеристики (JSON)</label><textarea class="gc-ta" data-flip="characteristicsJson" style="min-height:120px">${esc(d.characteristicsRaw||JSON.stringify(d.characteristics||{},null,2))}</textarea></div>
      <div class="gc-attrs"><div class="gc-f"><label>Мой артикул</label><input class="gc-in" data-flip="article" value="${esc(d.article)}"></div><div class="gc-f"><label>Штрихкод / ISBN</label><input class="gc-in" data-flip="barcode" value="${esc(d.barcode||d.isbn)}"></div></div>
      <div class="gc-f"><label>Цена, ₸</label><input class="gc-in" type="number" min="0" step="1" data-flip="price" value="${esc(d.price==null?'':d.price)}"><div class="hint">Цена из колонки N: ${esc(d.basePrice==null?'не найдена':money(d.basePrice))}; наценка: ${esc(d.markupPercent||0)} %.</div></div>
      <div class="gc-f"><label>Фотографии — порядок можно менять кнопками</label><div class="gc-flip-photos">${photos||'<span class="hint">Фото пока не добавлены.</span>'}</div><div class="gc-row"><input class="gc-in" id="flipPhotoUrl" placeholder="https://… JPG или CDN-ссылка"><button class="gc-btn sm" data-act="flip-photo-add">Добавить фото</button></div></div>
      <label class="gc-row" style="justify-content:flex-start"><input type="checkbox" data-flip="copyright" ${d.copyright?'checked':''}> Лист «Авторское право»</label>
      <div class="gc-row"><button class="gc-btn green" data-act="flip-save" data-id="${esc(d.id)}">Сохранить черновик</button><button class="gc-btn" disabled title="Отправка появится после проверки методов API">Отправить на Flip</button><span class="gc-flip-pre">Отправка пока отключена</span></div>
    </div><div class="gc-card gc-flip-preview"><b>Предпросмотр</b><div style="margin-top:12px">${d.images&&d.images[0]?`<img src="${esc(d.images[0])}" alt="">`:''}</div><h3>${esc(d.title||'Название товара')}</h3><div class="gc-flip-pre">${esc(d.brand||'Бренд')} · ${esc(d.category||'Категория Flip')}</div><p class="gc-flip-pre">Артикул: ${esc(d.article||'—')}<br>Штрихкод / ISBN: ${esc(d.barcode||d.isbn||'—')}<br>Цена: ${esc(d.price==null?'—':money(d.price))}</p><div class="gc-desc">${esc(d.description||'Описание товара')}</div></div></div>`;
}

async function loadList(){
  S.nav=null;
  if(S.section==='flip')return loadFlipData();
  setTimeout(fixSkus,1500);
  S.loading=true;S.error='';
  try{S.list=await api('list',{params:{status:S.tab,page:S.page,q:S.q}})}catch(e){S.error=e.message}
  finally{S.loading=false;if(S.view==='list')renderBody()}
}
// Drafts left without an article (or with a broken WBBOOK234534576) get one — in the background, a few times per visit.
let skuFixAt=0;
async function fixSkus(){
  if(S.section==='flip'||Date.now()-skuFixAt<60000)return;skuFixAt=Date.now();
  try{const r=await api('fix-skus',{body:{},timeout:30000});if(r.fixed&&r.fixed.length){notice(`Артикул создан у карточек: ${r.fixed.length}`,'ok');if(S.view==='list')loadList()}}catch{}
}

// ---------- bulk AI descriptions ----------
// Rewrites descriptions card by card (one request per card, sequential: the AI limit and the store).
function bulkDescModal(){
  const counts=(S.list&&S.list.counts)||{};
  const m=document.createElement('div');m.className='gc-modal';m.innerHTML=`<div class="gc-modal-box" style="width:min(720px,100%)">
    <div class="gc-row"><b style="font-size:18px;margin-right:auto">✨ Обновить описания через ИИ</b><button class="gc-btn sm" data-close>✕</button></div>
    <div class="gc-f"><label>Какие карточки</label><select class="gc-in" id="gcBdScope">
      <option value="all">Все карточки (${counts.all||0})</option>
      <option value="draft">Только черновики (${counts.draft||0})</option>
      ${(S.tab&&S.tab!=='all'&&S.tab!=='draft')||S.q?`<option value="current">Как в текущем списке${S.q?` (поиск «${esc(S.q)}»)`:''}</option>`:''}
    </select><div class="hint">ИИ переписывает описание каждой карточки по описанию с WB (или текущему) и сразу сохраняет. Лист «Авторское право» добавляется сам. У опубликованных карточек описание меняется здесь — в Kaspi оно попадёт после повторной отправки.</div></div>
    <div id="gcBdMsg"></div>
    <div class="gc-row" style="justify-content:flex-end"><button class="gc-btn" data-close>Закрыть</button><button class="gc-btn red" id="gcBdStop" style="display:none">⏹ Остановить</button><button class="gc-btn green" id="gcBdGo">Запустить</button></div></div>`;
  document.body.appendChild(m);
  const goBtn=$('#gcBdGo',m),stopBtn=$('#gcBdStop',m),msg=$('#gcBdMsg',m);
  let running=false,stop=false,lastFails=[];
  const run=async(items,label)=>{
    running=true;stop=false;$('#gcBdScope',m).disabled=true;goBtn.disabled=true;
    stopBtn.style.display='';stopBtn.disabled=false;stopBtn.textContent='⏹ Остановить';
    let ok=0,i=0;const fails=[];const t0=Date.now();
    const draw=(cur)=>{const pct=Math.round(i/items.length*100);const left=i?Math.max(1,Math.round((Date.now()-t0)/i*(items.length-i)/60000)):0;
      msg.innerHTML=`<div class="gc-card" style="padding:10px 12px;display:grid;gap:8px">
        <div style="font-size:13px"><b>${esc(label)}</b>: ${i} из ${items.length} · готово ${ok}${fails.length?` · <span style="color:var(--red)">ошибок ${fails.length}</span>`:''}${i&&i<items.length?` · осталось ≈ ${left} мин`:''}</div>
        <div style="height:8px;background:var(--line);border-radius:99px;overflow:hidden"><div style="height:100%;width:${pct}%;background:var(--green)"></div></div>
        ${cur?`<div style="font-size:13px;color:var(--muted)"><span class="gc-spin"></span> ${esc(cur.sku||'')} · ${esc(cur.title||'')}</div>`:''}
        ${fails.length?`<div style="max-height:22vh;overflow:auto;font-size:12px;display:grid;gap:3px">${fails.map(f=>`<div><b>${esc(f.sku||'')}</b> ${esc(f.title||'')} — <span style="color:var(--red)">${esc(f.msg)}</span></div>`).join('')}</div>`:''}</div>`};
    for(;i<items.length;i++){
      if(stop)break;
      const it=items[i];draw(it);
      try{await api('ai-description-save',{body:{id:it.id},timeout:58000,label:'ИИ описание'});ok++}
      catch(e){fails.push({...it,msg:e.message});if(!ok&&fails.length>=3){notice('ИИ не отвечает — остановлено. Проверьте лимит Cloudflare AI.','err');break}}
    }
    draw(null);running=false;stopBtn.style.display='none';goBtn.disabled=false;
    msg.insertAdjacentHTML('beforeend',`<div class="gc-note ${fails.length?'warn':'ok'}" style="margin-top:8px">Описания обновлены: <b>${ok}</b>${fails.length?` · ошибок: ${fails.length}`:''}${stop?' · остановлено вручную':''}.</div>`);
    lastFails=fails;goBtn.textContent=fails.length?`Повторить для ошибок (${fails.length})`:'Запустить ещё раз';
    S.nav=null;loadList();
  };
  stopBtn.onclick=()=>{stop=true;stopBtn.disabled=true;stopBtn.textContent='Останавливаем после текущей…'};
  goBtn.onclick=async()=>{
    if(running)return;
    if(lastFails.length){const retry=lastFails;lastFails=[];return run(retry,'Повтор')}
    const scope=$('#gcBdScope',m).value;
    const params=scope==='all'?{status:'all',q:''}:scope==='draft'?{status:'draft',q:''}:{status:S.tab||'all',q:S.q||''};
    let items;
    try{items=(await api('ids',{params,timeout:20000})).items||[]}catch(e){notice(e.message,'err');return}
    if(!items.length){notice('Нет карточек','warn');return}
    if(!confirm(`Переписать описания у ${items.length} карточек через ИИ?\n\nТекущие описания будут заменены.`))return;
    run(items,'Описания');
  };
  m.addEventListener('click',e=>{if(!running&&(e.target===m||e.target.closest('[data-close]')))m.remove()});
}

// ---------- add ----------
// Up to 100 WB links at once (one per line, or separated by spaces/commas). Links are processed one
// after another (each: WB → category → attributes) — the server store is not written in parallel.
const MAX_LINKS=100;
function splitLinks(text){
  const seen=new Set(),out=[];
  for(const raw of String(text||'').split(/[\s,;]+/)){
    const t=raw.trim();if(!t)continue;
    const m=t.match(/\/catalog\/(\d{4,15})(?:[/?#]|$)/i)||t.match(/[?&](?:nm|card|article)=(\d{4,15})(?:&|$)/i)||t.match(/^(\d{4,15})$/);
    const key=m?m[1]:t;if(seen.has(key))continue;seen.add(key);out.push(t);
  }
  return out;
}
function addModal(prefill=''){
  const m=document.createElement('div');m.className='gc-modal';m.innerHTML=`<div class="gc-modal-box" style="width:min(760px,100%)">
    <div class="gc-row"><b style="font-size:18px;margin-right:auto">Добавить карточки</b><button class="gc-btn sm" data-close>✕</button></div>
    <div class="gc-f"><label>Ссылки на товары WB — до ${MAX_LINKS} штук, каждая с новой строки. Не закрывайте вкладку, пока идёт копирование (≈20–40 с на товар)</label><textarea class="gc-ta" id="gcUrl" style="min-height:150px;font-size:14px" placeholder="https://www.wildberries.ru/catalog/123456/detail.aspx&#10;https://www.wildberries.ru/catalog/654321/detail.aspx&#10;или просто артикулы WB">${esc(prefill)}</textarea><div class="hint" id="gcUrlHint">Подходит wildberries.ru, global.wildberries.ru или просто артикул WB. Повторы убираются автоматически.</div></div>
    <div id="gcAddMsg"></div>
    <div class="gc-row" style="justify-content:flex-end"><button class="gc-btn" data-close>Отмена</button><button class="gc-btn red" id="gcStop" style="display:none">⏹ Остановить</button><button class="gc-btn green" id="gcGo">Скопировать карточки</button></div></div>`;
  document.body.appendChild(m);
  const inp=$('#gcUrl',m),btn=$('#gcGo',m),hint=$('#gcUrlHint',m);inp.focus();
  const count=()=>{const n=splitLinks(inp.value).length;btn.textContent=n>1?`Скопировать карточки (${n})`:'Скопировать карточку';btn.disabled=n>MAX_LINKS;hint.innerHTML=n>MAX_LINKS?`<span style="color:var(--red)">Ссылок ${n} — за один раз можно до ${MAX_LINKS}. Удалите лишние.</span>`:'Подходит wildberries.ru, global.wildberries.ru или просто артикул WB. Повторы убираются автоматически.'};
  inp.addEventListener('input',count);count();
  let running=false,stop=false;
  $('#gcStop',m).onclick=()=>{stop=true;$('#gcStop',m).disabled=true;$('#gcStop',m).textContent='Останавливаем после текущей…'};
  const go=async()=>{
    if(running)return;
    const links=splitLinks(inp.value);if(!links.length)return;
    if(links.length>MAX_LINKS){notice(`За один раз можно до ${MAX_LINKS} ссылок`,'warn');return}
    running=true;inp.disabled=true;btn.disabled=true;btn.innerHTML='<span class="gc-spin"></span> Копируем…';$('#gcStop',m).style.display='';
    const rows=links.map(url=>({url,st:{},card:null,failed:false,done:false}));
    const STEPS=[['wb','WB'],['cat','Категория'],['attr','Характеристики']];
    const icon=x=>x&&x.state==='ok'?'✅':x&&x.state==='err'?'❌':x&&x.state==='run'?'<span class="gc-spin"></span>':'⏳';
    const draw=()=>{$('#gcAddMsg',m).innerHTML='<div class="gc-card" style="padding:10px 12px;display:grid;gap:8px;max-height:46vh;overflow:auto">'+rows.map((r,i)=>{
      const c=r.card,errs=STEPS.map(([k])=>r.st[k]).filter(x=>x&&x.state==='err');
      return `<div style="display:grid;gap:3px;font-size:13px;border-bottom:1px solid var(--line);padding-bottom:6px">
        <div class="gc-row" style="flex-wrap:nowrap"><b style="width:22px">${i+1}.</b><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${c?`<b>${esc(c.sku||'')}</b> · ${esc(c.title||r.url)}`:esc(r.url)}</span>
        ${STEPS.map(([k,t])=>`<span title="${esc(t)}" style="white-space:nowrap">${icon(r.st[k])} ${t}</span>`).join(' ')}
        ${c&&r.done?`<button class="gc-btn sm" data-open="${esc(c.id)}">Открыть</button>`:''}</div>
        ${errs.map(x=>`<div style="color:var(--red);margin-left:22px">${esc(x.msg)}</div>`).join('')}
        ${r.manual?`<div style="margin-left:22px"><button class="gc-btn sm" data-manual="${i}">Ввести данные вручную</button></div>`:''}</div>`}).join('')+'</div>'};
    draw();
    for(const r of rows){
      if(stop){r.skipped=true;continue}
      btn.innerHTML=`<span class="gc-spin"></span> Копируем ${rows.indexOf(r)+1} из ${rows.length}…`;
      const run=async(k,fn)=>{r.st[k]={state:'run'};draw();try{const x=await fn();r.st[k]={state:'ok'};draw();return x}catch(e){r.st[k]={state:'err',msg:e.message};draw();throw e}};
      try{
        const x=await run('wb',()=>api('parse',{body:{url:r.url},timeout:45000,label:'Создание черновика (WB → фото → артикул → сохранение)'}));
        r.card=x.card;if(x.duplicateOf)r.dup=true;
      }catch(e){r.failed=true;r.done=true;if(e.code==='wb_blocked'||e.code==='step_timeout')r.manual=true;draw();continue}
      r.failed=await autoSteps(r.card,run);r.done=true;draw();
    }
    running=false;$('#gcStop',m).style.display='none';
    const skipped=rows.filter(r=>r.skipped).length;
    const ok=rows.filter(r=>r.card),bad=rows.filter(r=>!r.card&&!r.skipped);
    if(rows.length===1&&ok.length&&!ok[0].failed){m.remove();openCard(ok[0].card.id,2);return}
    btn.disabled=false;btn.textContent='Готово — к списку';btn.onclick=()=>{m.remove();S.tab='all';S.page=1;loadList()};
    const dups=rows.filter(r=>r.dup).length;
    $('#gcAddMsg',m).insertAdjacentHTML('beforeend',`<div class="gc-note ${bad.length?'warn':'ok'}" style="margin-top:8px">Создано черновиков: <b>${ok.length}</b> из ${rows.length}${bad.length?` · не получилось: ${bad.length}`:''}${dups?` · уже копировались раньше: ${dups}`:''}${skipped?` · остановлено, не обработано: ${skipped}`:''}. Цена у всех — 6000 ₸, её можно поменять позже.</div>`);
    loadList();
  };
  btn.onclick=go;inp.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey))go()});
  m.addEventListener('click',e=>{
    const o=e.target.closest('[data-open]');if(o){m.remove();openCard(o.dataset.open,2);return}
    const mm=e.target.closest('[data-manual]');if(mm){const r=$('#gcUrl',m).value;const links=splitLinks(r);m.remove();manualModal(links[Number(mm.dataset.manual)]||'');return}
    if(!running&&(e.target===m||e.target.closest('[data-close]')))m.remove();
  });
}

// Category and attributes are picked in separate requests (each step ≤ 20 s on the server).
// Returns true when a step failed — the draft exists anyway and opens for manual input.
async function autoSteps(card,run){
  try{const r=await run('cat',()=>api('auto-category',{body:{id:card.id},timeout:55000,label:'Категория Kaspi'}));card=r.card}
  catch(e){return true}
  if(!card.categoryCode)return true;
  try{await run('attr',()=>api('auto-attributes',{body:{id:card.id},timeout:55000,label:'Характеристики Kaspi'}))}catch{return true}
  return false;
}

function manualModal(url){
  const m=document.createElement('div');m.className='gc-modal';m.innerHTML=`<div class="gc-modal-box">
    <div class="gc-row"><b style="font-size:18px;margin-right:auto">Данные вручную</b><button class="gc-btn sm" data-close>✕</button></div>
    <div class="gc-note warn">Wildberries не отдал данные серверу. Скопируйте их со страницы товара.</div>
    <div class="gc-f"><label>Ссылка WB</label><input class="gc-in" id="gmUrl" value="${esc(url)}"></div>
    <div class="gc-f"><label>Название</label><input class="gc-in" id="gmTitle"></div>
    <div class="gc-f"><label>Бренд</label><input class="gc-in" id="gmBrand"></div>
    <div class="gc-f"><label>Описание</label><textarea class="gc-ta" id="gmDesc" style="min-height:120px"></textarea></div>
    <div class="gc-f"><label>Характеристики (по одной в строке: «Название: значение»)</label><textarea class="gc-ta" id="gmOpts" style="min-height:90px"></textarea></div>
    <div class="gc-f"><label>Ссылки на фото (по одной в строке)</label><textarea class="gc-ta" id="gmImgs" style="min-height:70px" placeholder="https://basket-…wbbasket.ru/…/images/big/1.webp"></textarea><div class="hint">Свои фото можно будет загрузить на следующем шаге.</div></div>
    <div id="gmMsg"></div>
    <div class="gc-row" style="justify-content:flex-end"><button class="gc-btn" data-close>Отмена</button><button class="gc-btn green" id="gmGo">Создать черновик</button></div></div>`;
  document.body.appendChild(m);
  $('#gmGo',m).onclick=async()=>{
    const btn=$('#gmGo',m);btn.disabled=true;btn.innerHTML='<span class="gc-spin"></span> Создаём…';
    const lines=id=>$(id,m).value.split('\n').map(s=>s.trim()).filter(Boolean);
    try{
      const r=await api('manual',{label:'Создание черновика',body:{sourceUrl:$('#gmUrl',m).value.trim(),title:$('#gmTitle',m).value,brand:$('#gmBrand',m).value,description:$('#gmDesc',m).value,
        options:lines('#gmOpts').map(l=>{const i=l.indexOf(':');return i>0?{name:l.slice(0,i).trim(),value:l.slice(i+1).trim()}:null}).filter(Boolean),images:lines('#gmImgs')},timeout:30000});
      btn.innerHTML='<span class="gc-spin"></span> Подбираем категорию…';
      await autoSteps(r.card,async(k,fn)=>fn());
      m.remove();openCard(r.card.id,2);
    }catch(e){btn.disabled=false;btn.textContent='Создать черновик';$('#gmMsg',m).innerHTML=`<div class="gc-note err">${esc(e.message)}</div>`}
  };
  m.addEventListener('click',e=>{if(e.target===m||e.target.closest('[data-close]'))m.remove()});
}

// ---------- card ----------
function dirty(){return S.card&&JSON.stringify(editable(S.card))!==S.orig}
function editable(c){return {sku:c.sku,title:c.title,brand:c.brand,price:c.price,isbn:c.isbn||'',description:c.description,images:c.images,categoryCode:c.categoryCode,categoryTitle:c.categoryTitle,attributes:c.attributes,attrSource:c.attrSource||{}}}
function setCard(c){S.card=JSON.parse(JSON.stringify(c));S.orig=JSON.stringify(editable(S.card));S.errors=null;S.payload=null}

async function loadSettings(){try{S.settings=(await api('settings',{timeout:20000})).settings}catch{}}
const sheet=()=>S.settings&&S.settings.copyrightImage;

// ---------- navigation between cards (same filter/search as the list, all pages) ----------
function navKey(){return `${S.tab||'all'}|${S.q||''}`}
function navPos(){const N=S.nav;if(!N||N.key!==navKey()||!S.card)return null;const i=N.items.findIndex(x=>x.id===S.card.id);return i<0?null:{i,n:N.items.length}}
async function loadNav(force=false){
  if(!force&&S.nav&&S.nav.key===navKey())return;
  const key=navKey();
  try{const r=await api('ids',{params:{status:S.tab||'all',q:S.q||''},timeout:20000});S.nav={key,items:r.items||[]};if(S.view==='card')renderHead()}catch{}
}
async function goNav(dir){
  const p=navPos();if(!p||S.busy)return;
  const next=S.nav.items[p.i+dir];if(!next)return;
  if(dirty()&&!(await save(true)))return;
  openCard(next.id,S.step===1?2:S.step);
}

async function openCard(id,step=2,card=null){
  S.view='card';S.id=id;S.step=step;S.error='';S.card=null;S.errors=null;S.payload=null;writeUrl();
  if(S.id!==S.photosFor){S.photosFor=S.id;S.sel=new Set();S.pending=[];S.working=new Set();S.results=[];S.batch=null;S.photoMenu='';S.designStyle=null}
  if(card)setCard(card);
  render();
  try{
    if(!card){const r=await api('get',{params:{id}});if(r.settings)S.settings=r.settings;setCard(r.card)}else if(!S.settings)await loadSettings();
    render();
    loadCats();
    if(S.card.categoryCode)loadAttrs(S.card.categoryCode);
    loadNav();
    if(S.step===3)goStep3Refresh();
  }catch(e){S.error=e.message;renderBody()}
}
async function goStep3Refresh(){S.payload=null;S.errors=null;try{const v=await api('validate',{body:{id:S.card.id}});S.payload=v.payload;S.errors=v.errors}catch(e){S.errors=[{message:e.message}]}if(S.step===3&&S.view==='card')renderBody()}

async function loadCats(){
  if(S.cats||S.catsLoading)return;S.catsLoading=true;
  try{S.cats=(await api('categories',{timeout:30000,label:'Категории Kaspi'})).categories;S.catsError=''}catch(e){S.cats=null;S.catsError=e.message}
  S.catsLoading=false;
  if(S.view==='card'&&S.step===2)renderBody();
}

async function loadAttrs(code){
  if(!code){S.attrs=[];S.attrsFor='';return}
  if(S.attrsFor===code&&S.attrs)return;
  S.attrs=null;S.attrsFor=code;S.attrsError='';
  if(S.step===2)renderBody();
  try{const r=await api('attributes',{params:{category:code},timeout:30000,label:'Характеристики Kaspi'});if(S.attrsFor===code){S.attrs=r.attributes;S.attrsPartial=Boolean(r.partial)}}catch(e){S.attrs=[];S.attrsError=e.message}
  if(S.view==='card'){if(S.step===2)renderBody();renderBar()}
}

function shortErr(t){t=String(t||'');if(/credit card|AI Gateway/i.test(t))return 'AI недоступен';return t.length>160?t.slice(0,157)+'…':t}
function emptyVal(v){return v==null||v===''||(Array.isArray(v)&&!v.length)}

function missing(){
  const c=S.card,out=[];
  if(!(Number(c.price)>0))out.push('price');
  if(!c.title)out.push('title');
  if(!c.sku)out.push('sku');
  if(c.isbn&&!isbnOk(c.isbn))out.push('isbn');
  if(!c.images.length)out.push('images');
  if(!c.categoryCode)out.push('categoryCode');
  (S.attrs||[]).forEach(a=>{if(a.mandatory&&emptyVal((c.attributes||{})[a.code]))out.push('attr:'+a.code)});
  return out;
}

function canNext(){
  if(!S.card)return {ok:false,why:''};
  if(S.card.categoryCode&&(S.attrs==null||S.attrsFor!==S.card.categoryCode))return {ok:false,why:'Загружаются характеристики…'};
  const m=missing();
  if(!m.length)return {ok:true,why:''};
  const names={price:'базовую цену',title:'название',sku:'артикул',images:'фото',categoryCode:'категорию',isbn:'верный ISBN'};
  const attrsN=m.filter(x=>x.startsWith('attr:')).length;
  const parts=m.filter(x=>!x.startsWith('attr:')).map(x=>names[x]);
  if(attrsN)parts.push(`обязательные характеристики (${attrsN})`);
  return {ok:false,why:'Заполните: '+parts.join(', ')};
}

function step1Html(){
  const c=S.card,w=c.wb||{};
  return `<div class="gc-card"><div class="gc-row" style="margin-bottom:10px"><span class="gc-pill wb">Wildberries</span>
    ${c.sourceUrl?`<a class="gc-link" href="${esc(c.sourceUrl)}" target="_blank" rel="noopener">${esc(c.sourceUrl)} ↗</a>`:''}</div>
    <div class="gc-kv"><div>Артикул WB (ID)</div><div><b>${esc(c.sourceId||'—')}</b></div>
    <div>Название на WB</div><div>${esc(w.title||'—')}</div><div>Бренд на WB</div><div>${esc(w.brand||c.brand||'—')}</div>
    <div>Предмет WB</div><div>${esc([w.subject,w.subjectRoot].filter(Boolean).join(' / ')||'—')}</div>
    <div>Фото на WB</div><div>${esc(w.photoTotal||c.images.length)} (копируем все — лишние удалите на шаге 2)</div>
    ${w.priceRub?`<div>Цена WB</div><div>${esc(w.priceRub)} ₽</div>`:''}
    <div>Создана</div><div>${esc(fmt(c.createdAt))}</div></div></div>
    ${w.options&&w.options.length?`<div class="gc-card"><div class="gc-h">Характеристики WB</div><div class="gc-opts">${w.options.map(o=>`<div>${esc(o.name)}</div><div>${esc(o.value)}</div>`).join('')}</div></div>`:''}`;
}

function isbnBadge(src){return src==='wb'?'<span class="gc-src wb" title="Из характеристик Wildberries">WB</span>':src==='search'?'<span class="gc-src ai" style="background:#175cd3" title="Найден поиском по названию">ПОИСК</span>':src==='generated'?'<span class="gc-src ai" style="background:#b54708" title="Сгенерирован автоматически">СГЕНЕРИРОВАН</span>':''}
function isbnHint(src){return src==='wb'?'Взят из характеристик WB.':src==='search'?'На WB не было — найден поиском по названию и автору.':src==='generated'?'Не найден — сгенерирован (978-601-…, контрольная цифра посчитана). Проверьте.':'13 цифр, контрольная цифра проверяется перед публикацией.'}
function isbnOk(v){const d=String(v||'').replace(/[^\dX]/gi,'');if(!d)return true;if(!/^97[89]\d{10}$/.test(d))return false;let s=0;for(let i=0;i<12;i++)s+=Number(d[i])*(i%2?3:1);const r=10-s%10;return (r===10?0:r)===Number(d[12])}

function errBox(){
  const c=S.card;let h='';
  if(c.status==='error'&&c.kaspiError)h+=`<div class="gc-note err"><b>Kaspi вернул ошибку:</b> ${esc(c.kaspiError)}</div>`;
  if(c.status==='review')h+=`<div class="gc-note warn">Карточка на проверке Kaspi (код загрузки ${esc(c.kaspiImportCode)}). Статус проверяется автоматически каждые 15 минут.</div>`;
  return h;
}

function step2Html(){
  const c=S.card,miss=new Set(missing()),cls=f=>miss.has(f)?' gc-miss':'';
  const a=c.auto||{};
  const catTitle=c.categoryCode?(c.categoryTitle||((S.cats||[]).find(x=>x.code===c.categoryCode)||{}).title||c.categoryCode):'';
  return `${errBox()}
  <div class="gc-card"><div class="gc-h">Данные карточки</div><div class="gc-grid">
    <div class="gc-f"><label>Артикул (SKU)</label><input class="gc-in${cls('sku')}" data-f="sku" value="${esc(c.sku)}"><div class="hint">Создаётся сам: WB00001 — товары, WBBOOK00001 — книги. Не повторяется с другими карточками и «Прайс KASPI».</div></div>
    <div class="gc-f"><label>Базовая цена, ₸ *</label><input class="gc-in${cls('price')}" data-f="price" type="number" min="1" step="1" inputmode="numeric" value="${esc(c.price==null?'':c.price)}" placeholder="6000"><div class="hint">По умолчанию 6000 ₸ — поменяете позже.</div></div>
    ${c.isbn||/^WBBOOK/i.test(c.sku||'')?`<div class="gc-f"><label>ISBN ${isbnBadge(c.isbnSource)}</label><input class="gc-in${cls('isbn')}" data-f="isbn" value="${esc(c.isbn||'')}" inputmode="numeric" placeholder="978601…"><div class="hint">${esc(isbnHint(c.isbnSource))}</div></div>`:''}
    <div class="gc-f" style="grid-column:1/-1"><label>Название товара <span style="font-weight:500">(${esc((c.title||'').length)}/200)</span></label><div class="gc-row" style="flex-wrap:nowrap"><input class="gc-in${cls('title')}" data-f="title" value="${esc(c.title)}"><button class="gc-btn violet" data-act="ai-title" ${S.busy?'disabled':''}>${S.busy==='ai-title'?'<span class="gc-spin"></span>':'✨'} Дополнить AI</button></div></div>
    <div class="gc-f"><label>Бренд</label><input class="gc-in" data-f="brand" value="${esc(c.brand)}"><div class="hint">Если не указан — будет передан как NoName.</div></div>
    <div class="gc-f" style="grid-column:1/-1"><div class="gc-row"><label style="margin-right:auto;font-size:12px;font-weight:700;color:var(--muted)">Описание</label><button class="gc-btn violet sm" data-act="ai-desc" ${S.busy?'disabled':''}>${S.busy==='ai-desc'?'<span class="gc-spin"></span>':'✨'} Дополнить AI</button></div><textarea class="gc-ta" data-f="description">${esc(c.description)}</textarea></div>
  </div></div>
${photosHtml(c,cls)}
  <div class="gc-card"><div class="gc-row" style="margin-bottom:10px"><div class="gc-h" style="margin:0;margin-right:auto">Категория Kaspi и атрибуты</div>${c.categoryCode?`<button class="gc-btn violet sm" data-act="autofill" ${S.busy?'disabled':''} title="Сначала перенос с WB, затем AI заполняет только пустые поля">${S.busy==='autofill'?'<span class="gc-spin"></span>':'✨'} Заполнить пустые (WB → AI)</button>`:''}</div>
    <div class="gc-note info" style="margin-bottom:10px">Категория и атрибуты подобраны автоматически — проверьте перед публикацией.${a.categoryBy==='learned'?' Категория взята из вашего прошлого выбора для похожего товара.':''}</div>
    ${Object.values(a.notes||{}).filter(Boolean).map(t=>`<div class="gc-note warn" style="margin-bottom:10px">${esc(t)}</div>`).join('')}${a.aiError||a.error?`<div class="gc-note warn" style="margin-bottom:10px">${esc(shortErr(a.aiError||a.error))}</div>`:''}${a.fill?`<div class="gc-note ok" style="margin-bottom:10px">С WB перенесено: <b>${a.fill.wb}</b> <span class="gc-src wb">WB</span> · AI заполнил: <b>${a.fill.ai}</b> <span class="gc-src ai">AI</span>${a.fill.missing&&a.fill.missing.length?` · нет на WB, заполните вручную: ${esc(a.fill.missing.join(', '))}`:''}</div>`:''}${S.attrsPartial&&S.attrsFor===c.categoryCode?`<div class="gc-note warn" style="margin-bottom:10px">Часть справочников Kaspi не успела загрузиться. <button class="gc-btn sm" data-act="reload-attrs">Догрузить</button></div>`:''}
    ${S.catsError?`<div class="gc-note err" style="margin-bottom:10px">Категории Kaspi: ${esc(S.catsError)} <button class="gc-btn sm" data-act="reload-cats">Повторить</button></div>`:''}
    <div class="gc-f gc-combo"><label>Категория * ${S.busy==='category'?'<span class="gc-spin"></span> переносим характеристики…':''}</label><input class="gc-in${cls('categoryCode')}" id="gcCat" placeholder="${S.cats?'Начните вводить: Книги, Энциклопедии…':'Загрузка категорий…'}" value="${esc(catTitle)}" autocomplete="off"><div class="hint">${c.categoryCode?'Код: '+esc(c.categoryCode):''}</div></div>
    ${attrsHtml()}
  </div>`;
}

function attrsHtml(){
  const c=S.card;if(!c.categoryCode)return '';
  if(S.attrsError)return `<div class="gc-note err" style="margin-top:10px">${esc(S.attrsError)} <button class="gc-btn sm" data-act="reload-attrs">Повторить</button></div>`;
  if(!S.attrs||S.attrsFor!==c.categoryCode)return '<div class="gc-empty"><span class="gc-spin"></span> Загружаем характеристики категории…</div>';
  const req=S.attrs.filter(a=>a.mandatory),opt=S.attrs.filter(a=>!a.mandatory);
  return `<div class="gc-sub">ОБЯЗАТЕЛЬНЫЕ ПОЛЯ (${req.length})</div><div class="gc-attrs">${req.map(attrField).join('')||'<span style="color:var(--muted);font-size:13px">нет</span>'}</div>
    <div class="gc-sub">ДОПОЛНИТЕЛЬНЫЕ ПОЛЯ (${opt.length})</div><div class="gc-attrs">${opt.map(attrField).join('')||'<span style="color:var(--muted);font-size:13px">нет</span>'}</div>`;
}

function attrField(a){
  const v=(S.card.attributes||{})[a.code];
  const miss=a.mandatory&&emptyVal(v)?' gc-miss':'';
  const src=((S.card.attrSource||{})[a.code])||'';
  const badge=src==='isbn'?isbnBadge(S.card.isbnSource)||'<span class="gc-src wb">ISBN</span>':src==='wb'?'<span class="gc-src wb" title="Перенесено с Wildberries">WB</span>':src==='ai'?'<span class="gc-src ai" title="Заполнено AI — проверьте">AI</span>':'';
  const label=`<label title="${esc(a.code)}">${esc(a.title)}${a.mandatory?' *':''}${a.multiValued?' <span style="font-weight:500">(несколько)</span>':''}${badge}</label>`;
  let input;
  if(a.dictionary){
    const name=code=>{const x=a.values.find(d=>d.code===String(code));return x?x.name:String(code)};
    const opts=a.values.map(d=>`<option value="${esc(d.code)}">${esc(d.name)}</option>`).join('');
    if(a.multiValued){
      const arr=Array.isArray(v)?v:emptyVal(v)?[]:[v];
      input=`<div class="gc-chips">${arr.map(x=>`<span class="gc-chip">${esc(name(x))}<button data-act="chip-rm" data-code="${esc(a.code)}" data-val="${esc(x)}">×</button></span>`).join('')}</div>
        <select class="gc-sel${miss}" data-attr="${esc(a.code)}" data-multi="1"><option value="">＋ добавить значение…</option>${opts}</select>`;
    }else{
      input=`<select class="gc-sel${miss}" data-attr="${esc(a.code)}"><option value="">— не выбрано —</option>${a.values.map(d=>`<option value="${esc(d.code)}" ${String(v)===d.code?'selected':''}>${esc(d.name)}</option>`).join('')}</select>`;
    }
  }else if(a.type==='boolean'){
    input=`<select class="gc-sel${miss}" data-attr="${esc(a.code)}" data-type="boolean"><option value="">— не выбрано —</option><option value="true" ${v===true?'selected':''}>Да</option><option value="false" ${v===false?'selected':''}>Нет</option></select>`;
  }else if(['number','integer','double','float'].includes(a.type)){
    input=`<input class="gc-in${miss}" type="number" step="any" data-attr="${esc(a.code)}" data-type="number" value="${esc(emptyVal(v)?'':v)}">`;
  }else{
    const s=Array.isArray(v)?v.join('; '):emptyVal(v)?'':v;
    input=`<input class="gc-in${miss}" data-attr="${esc(a.code)}" data-type="string" ${a.multiValued?'data-multi="1" placeholder="Несколько значений через «;»"':''} value="${esc(s)}">`;
  }
  return `<div class="gc-f">${label}${input}</div>`;
}

function attrDisplay(a,v){
  const arr=Array.isArray(v)?v:[v];
  return arr.map(x=>{if(a&&a.dictionary){const d=a.values.find(y=>y.code===String(x));return d?d.name:x}if(x===true)return 'Да';if(x===false)return 'Нет';return x}).join(', ');
}

function step3Html(){
  const c=S.card;
  const attrs=Object.entries(c.attributes||{}).filter(([,v])=>!emptyVal(v));
  const byCode=Object.fromEntries((S.attrs||[]).map(a=>[a.code,a]));
  const errs=S.errors&&S.errors.length?`<div class="gc-note err"><b>Перед публикацией исправьте:</b><ul style="margin:6px 0 0 18px;padding:0">${S.errors.map(e=>`<li>${esc(e.message)}</li>`).join('')}</ul></div>`:'';
  return `${errBox()}${errs}${priceHtml()}
  <div class="gc-card"><div class="gc-pv"><div>${c.images[0]?`<img class="gc-pv-cover" src="${esc(c.images[0])}" alt="">`:'<div class="gc-pv-cover"></div>'}<div class="gc-pv-th">${[...c.images.slice(1),...(sheet()?[sheet()]:[])].map(u=>`<img src="${esc(u)}" alt="" loading="lazy">`).join('')}</div><div style="font-size:12px;color:var(--muted);margin-top:6px">${c.images.length+(sheet()?1:0)} фото, последнее — «Авторское право»</div></div>
    <div><div style="font-size:12px;color:var(--muted)">${esc(c.categoryTitle||c.categoryCode)} · ${esc(c.sku)}</div>
    <h2 style="margin:6px 0 4px;font-size:22px;line-height:1.25">${esc(c.title)}</h2>
    <div style="color:var(--muted);margin-bottom:10px">${esc(c.brand||'NoName')}</div>
    <div style="font-size:26px;font-weight:900;margin-bottom:14px">${esc(money(c.price))}</div>
    <div class="gc-h">Характеристики</div><div class="gc-kv" style="margin-bottom:14px">${attrs.map(([k,v])=>`<div>${esc((byCode[k]&&byCode[k].title)||k)}</div><div>${esc(attrDisplay(byCode[k],v))}</div>`).join('')||'<div>—</div><div></div>'}</div>
    <div class="gc-h">Описание</div><div class="gc-desc">${esc(c.description)}</div></div></div></div>
  <div class="gc-card"><details ${S.payload?'':''}><summary style="cursor:pointer;font-weight:800">Итоговый JSON для Kaspi</summary><div style="margin-top:10px">${S.payload?`<pre class="gc-json">${esc(JSON.stringify(S.payload,null,2))}</pre>`:'<span class="gc-spin"></span>'}</div>
    <div class="hint" style="font-size:12px;color:var(--muted);margin-top:6px">Фото перед отправкой конвертируются в JPG и загружаются в хранилище — в Kaspi уйдут уже их публичные ссылки.</div></details></div>
  ${c.kaspiResult?`<div class="gc-card"><details><summary style="cursor:pointer;font-weight:800">Ответ Kaspi по загрузке ${esc(c.kaspiImportCode)}</summary><pre class="gc-json" style="margin-top:10px">${esc(JSON.stringify(c.kaspiResult,null,2))}</pre></details></div>`:''}`;
}

function priceHtml(){
  const c=S.card;
  if(c.status!=='published')return '';
  if(c.priceRow&&c.priceRow.addedAt)return `<div class="gc-note ok">✅ Добавлено в «Прайс KASPI» (строка ${esc(c.priceRow.row)}, оптовая ${esc(money(c.priceRow.wholesale))}, цена Kaspi ${esc(money(c.priceRow.kaspiPrice))}). XML /api/kaspi: ${c.priceRow.xmlFound?'SKU найден':'SKU пока не найден'} <button class="gc-btn sm" data-act="xml">Проверить XML</button></div>`;
  return `<div class="gc-note ok">🎉 Карточка опубликована в Kaspi. Она создана без цены — добавьте товар в прайс, чтобы он появился в продаже. <button class="gc-btn green sm" data-act="price">Добавить в прайс Kaspi</button></div>`;
}

async function settingsModal(){
  if(!S.settings)await loadSettings();
  const st=S.settings||{};
  const m=document.createElement('div');m.className='gc-modal';m.innerHTML=`<div class="gc-modal-box">
    <div class="gc-row"><b style="font-size:18px;margin-right:auto">Настройки раздела</b><button class="gc-btn sm" data-close>✕</button></div>
    <div class="gc-f"><label>Текст об авторском праве (добавляется в конец каждого описания)</label><textarea class="gc-ta" id="gsText" style="min-height:150px">${esc(st.copyrightText||'')}</textarea>
      <div class="hint">Блок отделяется пустой строкой и не дублируется. Старый текст будет заменён в карточках при следующем сохранении.</div></div>
    <div class="gc-f"><label>Лист «Авторское право» — всегда последнее фото</label>
      <div class="gc-row" style="align-items:flex-start"><img id="gsImg" src="${esc(st.copyrightImage||'')}" style="width:120px;height:160px;object-fit:cover;border-radius:10px;border:1px solid var(--line)">
      <div style="display:grid;gap:8px"><label class="gc-btn">🖼 Заменить картинку<input type="file" accept="image/*" hidden id="gsFile"></label>
      ${st.customImage?'<button class="gc-btn" id="gsReset">Вернуть лист по умолчанию</button>':'<span class="hint" style="font-size:12px;color:var(--muted)">Сейчас стоит лист по умолчанию.</span>'}</div></div></div>
    <div class="gc-f"><div class="gc-row"><label style="margin-right:auto;font-size:12px;font-weight:700;color:var(--muted)">Шаблон дизайна карточек (для «✨ Дизайн по шаблону»)</label><button class="gc-btn sm" id="gsTplReset">Сбросить к стандартному</button></div>
      <textarea class="gc-ta" id="gsTpl" style="min-height:260px;font-size:13px">${esc(st.designTemplate||'')}</textarea>
      <div class="hint">ИИ для картинок: ${st.imageAi?esc(st.imageAi):'не подключён — добавьте CLOUDFLARE_ACCOUNT_ID и CLOUDFLARE_API_TOKEN в Vercel'}.</div></div>
    <div id="gsMsg"></div>
    <div class="gc-row" style="justify-content:flex-end"><button class="gc-btn" data-close>Отмена</button><button class="gc-btn green" id="gsSave">Сохранить</button></div></div>`;
  document.body.appendChild(m);
  const msg=(t,k)=>{$('#gsMsg',m).innerHTML=`<div class="gc-note ${k}">${esc(t)}</div>`};
  $('#gsFile',m).onchange=async e=>{const f=e.target.files[0];if(!f)return;msg('Загружаем картинку…','info');
    try{const data=await resizeToJpeg(f);const r=await api('settings-image',{body:{data},label:'Загрузка листа'});S.settings=r.settings;$('#gsImg',m).src=r.settings.copyrightImage;msg('Картинка заменена — она будет последним фото во всех карточках','ok')}catch(err){msg(err.message,'err')}};
  const rs=$('#gsReset',m);if(rs)rs.onclick=async()=>{try{const r=await api('save-settings',{body:{resetImage:true}});S.settings=r.settings;$('#gsImg',m).src=r.settings.copyrightImage;msg('Возвращён лист по умолчанию','ok')}catch(err){msg(err.message,'err')}};
  $('#gsTplReset',m).onclick=()=>{if(confirm('Вернуть стандартный текст шаблона?')){$('#gsTpl',m).value=(S.settings&&S.settings.defaultTemplate)||''}};
  $('#gsSave',m).onclick=async()=>{try{const r=await api('save-settings',{body:{copyrightText:$('#gsText',m).value,designTemplate:$('#gsTpl',m).value}});S.settings=r.settings;m.remove();notice('Настройки сохранены','ok')}catch(err){msg(err.message,'err')}};
  m.addEventListener('click',e=>{if(e.target===m||e.target.closest('[data-close]'))m.remove()});
}

async function priceModal(){
  const c=S.card;
  const m=document.createElement('div');m.className='gc-modal';m.innerHTML=`<div class="gc-modal-box"><div class="gc-row"><b style="font-size:18px;margin-right:auto">Добавить в «Прайс KASPI»</b><button class="gc-btn sm" data-close>✕</button></div><div id="gpBody"><span class="gc-spin"></span> Считаем строку…</div></div>`;
  document.body.appendChild(m);
  m.addEventListener('click',e=>{if(e.target===m||e.target.closest('[data-close]'))m.remove()});
  const show=async wholesale=>{
    try{
      const r=await api('price-preview',{params:{id:c.id,...(wholesale?{wholesale}:{})}});const p=r.preview,col=p.columns;
      $('#gpBody',m).innerHTML=`${r.exists?`<div class="gc-note err">Артикул ${esc(col.A)} уже есть в прайсе — повторно добавить нельзя.</div>`:''}
        <div class="gc-note info">Строка будет добавлена в конец листа «${esc(p.sheet)}». Формулы цены (J–Q) копируются из строки выше.</div>
        <div class="gc-kv"><div>A · Артикул</div><div><b>${esc(col.A)}</b></div><div>B · Название</div><div>${esc(col.B)}</div>
        <div>C · Цена оптовая</div><div><input class="gc-in" id="gpWh" type="number" value="${esc(col.C)}" style="max-width:140px"></div>
        <div>Цена Kaspi (расчёт N)</div><div><b>${esc(money(p.kaspiPrice))}</b> (базовая в карточке ${esc(money(p.basePrice))})</div>
        <div>Чистая прибыль (расчёт)</div><div>${esc(money(p.profit))}</div>
        <div>D–I · Налог / Комиссия / Упаковка / Доставка / Реклама / Маржа</div><div>${col.D*100}% / ${col.E*100}% / ${col.F} ₸ / ${col.G} ₸ / ${col.H} ₸ / ${col.I*100}%</div>
        <div>S · Категория</div><div>${esc(col.S||'—')}</div><div>T · ВБ ссылка</div><div>${esc(col.T||'—')}</div>
        <div>W · Дней доставки</div><div>${esc(col.W)} (предзаказ)</div></div>
        <div id="gpMsg"></div>
        <div class="gc-row" style="justify-content:flex-end"><button class="gc-btn" id="gpRecalc">Пересчитать</button><button class="gc-btn green" id="gpAdd" ${r.exists?'disabled':''}>Подтвердить и добавить</button></div>`;
      $('#gpRecalc',m).onclick=()=>show($('#gpWh',m).value);
      $('#gpAdd',m).onclick=async()=>{
        const btn=$('#gpAdd',m);btn.disabled=true;btn.innerHTML='<span class="gc-spin"></span> Добавляем…';
        try{const r2=await api('price-add',{body:{id:c.id,wholesale:$('#gpWh',m).value}});setCard(r2.card);m.remove();
          notice(r2.xml&&r2.xml.found?`Строка ${r2.row.row} добавлена, SKU уже есть в XML`:`Строка ${r2.row.row} добавлена. В XML SKU пока не виден${r2.xml&&r2.xml.error?' ('+r2.xml.error+')':''} — проверьте позже`,r2.xml&&r2.xml.found?'ok':'warn');render()}
        catch(e){btn.disabled=false;btn.textContent='Подтвердить и добавить';$('#gpMsg',m).innerHTML=`<div class="gc-note err">${esc(e.message)}</div>`}
      };
    }catch(e){$('#gpBody',m).innerHTML=`<div class="gc-note err">${esc(e.message)}</div>`}
  };
  show();
}

// ---------- category combobox ----------
function showCatList(q){
  const host=$('#gcCat');if(!host)return;
  let box=$('#gcCatList');if(!box){box=document.createElement('div');box.id='gcCatList';box.className='gc-combo-list';host.parentElement.appendChild(box)}
  if(!S.cats){box.innerHTML='<div style="padding:10px"><span class="gc-spin"></span></div>';return}
  const words=String(q||'').toLowerCase().split(/\s+/).filter(Boolean);
  const list=S.cats.filter(c=>{const t=(c.title+' '+c.code).toLowerCase();return words.every(w=>t.includes(w))}).slice(0,80);
  box.innerHTML=list.length?list.map(c=>`<button type="button" data-act="cat" data-code="${esc(c.code)}" class="${c.code===S.card.categoryCode?'on':''}">${esc(c.title)}<small>${esc(c.code)}</small></button>`).join(''):'<div style="padding:10px;color:var(--muted);font-size:13px">Ничего не найдено</div>';
}

async function chooseCategory(code){
  const c=S.card,cat=(S.cats||[]).find(x=>x.code===code);
  if(!cat)return;
  const box=$('#gcCatList');if(box)box.remove();
  if(c.categoryCode===code)return;
  const old=c.categoryCode;
  S.busy='category';c.categoryCode=code;c.categoryTitle=cat.title;S.attrs=null;S.attrsFor=code;renderBody();renderBar();
  try{
    const [r]=await Promise.all([
      api('change-category',{body:{id:c.id,categoryCode:code,oldCategoryCode:old,attributes:c.attributes||{},attrSource:c.attrSource||{}},timeout:58000,label:'Смена категории'}),
      (async()=>{S.attrsFor='';await loadAttrs(code)})(),
    ]);
    c.attributes=r.attributes;c.attrSource=r.attrSource;c.categoryTitle=r.categoryTitle;
    c.auto=c.auto||{};c.auto.fill={wb:r.wb,ai:r.ai,missing:r.missing};if(r.error)c.auto.aiError=r.error;
    notice(`Категория: ${r.categoryTitle}. Перенесено из прежней: ${r.carried}, с WB: ${r.wb}, AI: ${r.ai}${r.error?' · '+r.error:''}`,'ok');
  }catch(e){notice(e.message,'err')}
  finally{S.busy='';renderBody();renderBar()}
}

async function autofill(){
  S.busy='autofill';renderBody();renderBar();
  try{const cur=S.card.attributes||{};const r=await api('autofill',{body:{id:S.card.id,categoryCode:S.card.categoryCode,attributes:cur},timeout:55000,label:'Подбор характеристик'});
    const src=S.card.attrSource||(S.card.attrSource={});for(const [k,v] of Object.entries(r.attributes||{})){if(emptyVal(cur[k])){cur[k]=v;src[k]=(r.sources||{})[k]||''}}S.card.attributes=cur;S.attrsPartial=Boolean(r.partial);
    notice(`С WB перенесено: ${r.wb||0}, AI заполнил: ${r.ai||0}${r.error?' · '+r.error:''}`,r.error?'warn':'ok')}
  catch(e){notice(e.message,'err')}
  finally{S.busy='';renderBody();renderBar()}
}

// ---------- photos ----------
// ---------- photos block ----------
// The limit is always counted from the list shown on screen: product photos + uploads in progress
// + the copyright sheet (always last) ≤ 10.
const MAX_PHOTOS=9;
const ACTIONS={template:'✨ Дизайн по шаблону',white:'⬜ Белый фон',custom:'✏️ Свой запрос'};
function room(){return Math.max(0,MAX_PHOTOS-S.card.images.length-S.pending.length)}

function photosHtml(c,cls){
  const shown=c.images.length+S.pending.length+(sheet()?1:0);
  const selN=c.images.filter(u=>S.sel.has(u)).length;
  const busy=Boolean(S.batch);
  const tiles=c.images.map((u,i)=>{
    const on=S.sel.has(u),work=S.working.has(u);
    return `<div class="gc-ph${on?' sel-on':''}" draggable="${work?'false':'true'}" data-idx="${i}"><img src="${esc(u)}" alt="" loading="lazy"><span class="n">${i+1}</span>${i===0?'<span class="cover">ОБЛОЖКА</span>':''}
      ${work?'':`<button class="x" data-act="rm-photo" data-idx="${i}" title="Удалить">×</button>`}
      <label class="sel" title="Выбрать для обработки"><input type="checkbox" data-sel="${i}" ${on?'checked':''} ${busy?'disabled':''}></label>
      ${work?'':`<button class="ai" data-act="ph-menu" data-idx="${i}" title="Обработать фото ИИ" ${busy?'disabled':''}>✨</button>`}
      ${S.photoMenu===u&&!work?`<div class="gc-phmenu">${Object.entries(ACTIONS).map(([k,t])=>`<button data-act="ph-ai" data-action="${k}" data-idx="${i}">${t}</button>`).join('')}</div>`:''}
      ${work?'<div class="busy"><span class="gc-spin"></span>ИИ рисует…</div>':''}</div>`}).join('');
  const pend=S.pending.map(p=>`<div class="gc-ph pend"><div class="busy" style="background:none"><span class="gc-spin"></span>${esc(p.label||'Загрузка…')}</div></div>`).join('');
  const add=room()>0?`<label class="gc-add" title="jpg, png, webp — можно несколько">＋<br>Загрузить фото<input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden id="gcFile"></label>`:'';
  const sheetTile=sheet()?`<div class="gc-ph lock" title="Лист об авторском праве — всегда последнее фото. Заменить картинку можно в настройках раздела."><img src="${esc(sheet())}" alt="Авторское право"><span class="n">${shown}</span><span class="lockbadge">🔒 Авторское право</span></div>`:'';
  const progress=S.batch?`<span style="font-size:13px;font-weight:700"><span class="gc-spin"></span> ${esc(ACTIONS[S.batch.action]||'')}: ${S.batch.done} из ${S.batch.total}</span>`:'';
  const resN=S.results.filter(r=>!r.closed&&!r.done).length;
  const over=c.images.length-MAX_PHOTOS;
  return `<div class="gc-card"><div class="gc-row" style="margin-bottom:8px"><div class="gc-h" style="margin:0${over>0?';color:var(--red)':''}">Фотографии (${shown} / 10)</div><span style="font-size:12px;color:var(--muted)">Перетащите, чтобы поменять порядок. Первое фото — обложка, последнее — лист «Авторское право». Свои фото: кнопка, перетаскивание файлов сюда или Cmd/Ctrl+V.</span></div>
    <div class="gc-phbar">
      <button class="gc-btn sm" data-act="sel-all" ${busy||!c.images.length?'disabled':''}>Выбрать все</button>
      <button class="gc-btn sm" data-act="sel-none" ${busy||!selN?'disabled':''}>Снять выбор</button>
      <select class="gc-sel" id="gcBatchAction" style="width:auto;padding:5px 8px;font-size:13px" ${busy?'disabled':''}>${Object.entries(ACTIONS).map(([k,t])=>`<option value="${k}" ${(S.batchAction||'template')===k?'selected':''}>${t}</option>`).join('')}</select>
      <button class="gc-btn violet sm" data-act="batch-run" ${busy||!selN?'disabled':''}>✨ Обработать выбранные (${selN})</button>
      ${resN?`<button class="gc-btn sm" data-act="results">Результаты ИИ (${resN})</button>`:''}
      ${progress}
    </div>
    <div class="gc-photos${cls('images')}" id="gcPhotos" style="border-radius:12px">${tiles}${pend}${add}${sheetTile}</div>
    ${over>0?`<div class="gc-note warn" style="margin-top:8px">С WB скопированы все фото (${c.images.length}). Kaspi принимает до 10 вместе с листом «Авторское право» — удалите лишние: <b>${over}</b>. Пока их больше, публикация недоступна.</div>`:room()===0&&!S.pending.length?'<div class="hint" style="margin-top:8px;font-size:12px;color:var(--muted)">Добавлено 10 из 10, удалите фото, чтобы загрузить новое.</div>':''}</div>`;
}

const IMG_TYPES=/^image\/(jpeg|png|webp)$/i;
async function addFiles(list){
  const c=S.card;let files=[...list].filter(f=>f&&f.type&&/^image\//i.test(f.type));
  const bad=files.filter(f=>!IMG_TYPES.test(f.type));files=files.filter(f=>IMG_TYPES.test(f.type));
  if(bad.length)notice(`Поддерживаются jpg, png и webp — пропущено: ${bad.length}`,'warn');
  if(!files.length)return;
  const free=room();
  if(!free){notice('Добавлено 10 из 10 (с листом «Авторское право»). Удалите фото, чтобы загрузить новое','warn');return}
  if(files.length>free){notice(`Места осталось на ${free} фото — лишние (${files.length-free}) не добавлены`,'warn');files=files.slice(0,free)}
  await Promise.all(files.map(f=>queueUpload(f.name,async()=>({data:await resizeToJpeg(f)}))));
}
async function addUrl(url){
  if(!room()){notice('Добавлено 10 из 10 (с листом «Авторское право»). Удалите фото, чтобы загрузить новое','warn');return}
  await queueUpload('Скачиваем по ссылке…',async()=>({url}));
}
// One placeholder tile per upload; the server gets the count of photos shown right now.
let uploadChain=Promise.resolve();
function queueUpload(label,prepare){
  const c=S.card,p={id:Math.random().toString(36).slice(2),label:'Загрузка…'};
  S.pending.push(p);renderBody();renderBar();
  const run=async()=>{
    try{
      const body=await prepare();
      const r=body.url?await api('upload-url',{body:{id:c.id,url:body.url,count:c.images.length},label:'Фото по ссылке'}):await api('upload',{body:{id:c.id,data:body.data,count:c.images.length},label:'Загрузка фото'});
      if(c.images.length<MAX_PHOTOS)c.images.push(r.url);else notice('Добавлено 10 из 10 — фото не добавлено','warn');
    }catch(e){notice(e.message,'err')}
    finally{S.pending=S.pending.filter(x=>x!==p);if(S.card===c){renderBody();renderBar()}}
  };
  uploadChain=uploadChain.then(run,run);return uploadChain;
}

function onPaste(e){
  if(!S.open||S.view!=='card'||S.step!==2||!S.card||document.querySelector('.gc-modal'))return;
  const a=document.activeElement;if(a&&(a.tagName==='INPUT'||a.tagName==='TEXTAREA'||a.tagName==='SELECT'||a.isContentEditable))return;
  const cd=e.clipboardData;if(!cd)return;
  const files=[...(cd.files||[])].filter(f=>/^image\//i.test(f.type));
  if(!files.length)for(const it of cd.items||[]){if(it.kind==='file'&&/^image\//i.test(it.type)){const f=it.getAsFile();if(f)files.push(f)}}
  if(files.length){e.preventDefault();addFiles(files);return}
  const html=cd.getData('text/html')||'';const text=(cd.getData('text/plain')||'').trim();
  const fromHtml=(html.match(/<img[^>]+src=["']([^"']+)["']/i)||[])[1]||'';
  const url=[fromHtml,text].find(u=>/^https?:\/\/\S+$/i.test(u||''));
  if(url){e.preventDefault();addUrl(url)}
}
document.addEventListener('paste',onPaste);

// ---------- AI processing (one request per photo, in order) ----------
function promptModal(title,initial=''){
  return new Promise(resolve=>{
    const m=document.createElement('div');m.className='gc-modal';m.innerHTML=`<div class="gc-modal-box"><div class="gc-row"><b style="font-size:18px;margin-right:auto">${esc(title)}</b><button class="gc-btn sm" data-close>✕</button></div>
      <textarea class="gc-ta" id="gpPrompt" style="min-height:110px" placeholder="Например: товар на деревянном столе в уютной детской комнате, мягкий утренний свет">${esc(initial)}</textarea>
      <div class="hint" style="font-size:12px;color:var(--muted)">Товар сохраняется без изменений, текста на картинке не будет.</div>
      <div class="gc-row" style="justify-content:flex-end"><button class="gc-btn" data-close>Отмена</button><button class="gc-btn violet" id="gpOk">✨ Запустить</button></div></div>`;
    document.body.appendChild(m);const ta=$('#gpPrompt',m);ta.focus();
    const done=v=>{m.remove();resolve(v)};
    $('#gpOk',m).onclick=()=>{const v=ta.value.trim();if(v)done(v)};
    m.addEventListener('click',e=>{if(e.target===m||e.target.closest('[data-close]'))done(null)});
  });
}

async function designOne(url,action,prompt){
  const c=S.card;const idx=c.images.indexOf(url);
  const r=await api('design',{body:{id:c.id,imageUrl:url,index:idx+1,total:c.images.length,action,prompt:prompt||'',style:S.designStyle||c.designStyle||null},timeout:65000,label:'Обработка фото ИИ'});
  if(r.design&&r.design.style)S.designStyle=r.design.style;
  return r.design;
}

const QUOTA_TEXT='Дневной бесплатный лимит ИИ исчерпан, обновится в 05:00';
async function runDesign(urls,action){
  if(S.batch)return;
  let prompt='';
  if(action==='custom'){prompt=await promptModal('Свой запрос для ИИ');if(!prompt)return}
  const list=urls.filter(u=>S.card.images.includes(u));
  if(!list.length)return;
  S.photoMenu='';S.batch={action,done:0,total:list.length};
  const fresh=[];
  for(const url of list){
    S.working.add(url);renderBody();
    try{const d=await designOne(url,action,prompt);const res={key:d.id,srcUrl:url,action,prompt,design:d};S.results.push(res);fresh.push(res)}
    catch(e){
      S.working.delete(url);
      if(e.code==='ai_quota'||/лимит ИИ исчерпан/.test(e.message)){notice(QUOTA_TEXT,'err');S.results.push({key:'q'+Date.now(),srcUrl:url,action,prompt,error:QUOTA_TEXT});break}
      S.results.push({key:'e'+Math.random(),srcUrl:url,action,prompt,error:e.message});
    }
    S.working.delete(url);S.batch.done++;renderBody();
  }
  S.batch=null;S.sel.clear();renderBody();renderBar();
  resultsModal();
}

function resultsModal(){
  let m=$('#gcResModal');
  const list=S.results.filter(r=>!r.closed);
  if(!list.length){if(m)m.remove();return}
  if(!m){m=document.createElement('div');m.id='gcResModal';m.className='gc-modal';document.body.appendChild(m);
    m.addEventListener('click',onResClick);m.addEventListener('click',e=>{if(e.target===m||e.target.closest('[data-close]')){m.remove();renderBody()}})}
  const pending=list.filter(r=>r.design&&!r.done).length;
  m.innerHTML=`<div class="gc-modal-box" style="width:min(980px,100%)"><div class="gc-row"><b style="font-size:18px;margin-right:auto">Результаты ИИ: было / стало</b>
    ${pending?`<button class="gc-btn green sm" data-ract="accept-all">Принять все (${pending})</button>`:''}<button class="gc-btn sm" data-close>Закрыть</button></div>
    <div class="hint" style="font-size:12px;color:var(--muted)">Оригинал не меняется, пока вы не нажмёте «Принять». Изменения сохраняются в черновик сразу.</div>
    ${list.map(r=>resultHtml(r)).join('')}</div>`;
}

function resultHtml(r){
  const d=r.design,t=d&&d.texts;
  const after=r.error?`<div class="gc-note err" style="height:100%">${esc(r.error)}</div>`:`<img src="${esc(d.finalUrl)}" alt="">`;
  const edit=r.editing&&t?`<div style="grid-column:1/-1;display:grid;gap:6px">
      <div class="gc-grid"><div class="gc-f"><label>Казахский заголовок (сверху)</label><input class="gc-in" data-rf="kz_title" value="${esc(t.kz_title)}"></div><div class="gc-f"><label>Русский заголовок (снизу)</label><input class="gc-in" data-rf="ru_title" value="${esc(t.ru_title)}"></div>
      <div class="gc-f"><label>Казахские пункты (до 3, по строке)</label><textarea class="gc-ta" style="min-height:80px" data-rf="kz_points">${esc((t.kz_points||[]).join('\n'))}</textarea></div><div class="gc-f"><label>Русские пункты (до 3, по строке)</label><textarea class="gc-ta" style="min-height:80px" data-rf="ru_points">${esc((t.ru_points||[]).join('\n'))}</textarea></div></div>
      <div class="gc-row"><button class="gc-btn violet sm" data-ract="redraw" data-key="${esc(r.key)}">${r.busy==='redraw'?'<span class="gc-spin"></span>':'🖌'} Перерисовать текст (без ИИ)</button><button class="gc-btn sm" data-ract="edit-cancel" data-key="${esc(r.key)}">Отмена</button></div></div>`:'';
  const busy=r.busy?'disabled':'';
  const acts=r.done?`<span class="gc-pill ok">${esc(r.done)}</span>`:`
      ${d?`<button class="gc-btn green sm" data-ract="accept" data-key="${esc(r.key)}" ${busy}>Принять</button>
      <button class="gc-btn sm" data-ract="add" data-key="${esc(r.key)}" ${busy||room()===0?'disabled title="Нет места: 10 из 10"':''}>Добавить как новое фото</button>
      ${t?`<button class="gc-btn sm" data-ract="edit" data-key="${esc(r.key)}" ${busy}>Изменить текст</button>`:''}`:''}
      <button class="gc-btn sm" data-ract="retry" data-key="${esc(r.key)}" ${busy||S.batch?'disabled':''}>${r.busy==='retry'?'<span class="gc-spin"></span>':'↻'} Повторить</button>
      <button class="gc-btn sm danger" data-ract="reject" data-key="${esc(r.key)}" ${busy}>Отклонить</button>`;
  return `<div class="gc-res${r.done?' done':''}"><div><div class="cap">БЫЛО</div><img src="${esc(r.srcUrl)}" alt=""></div><div><div class="cap">СТАЛО · ${esc(ACTIONS[r.action]||'')}</div>${after}</div>
    ${edit}<div class="acts">${acts}</div></div>`;
}

async function acceptResult(r,asNew){
  const c=S.card,url=r.design.finalUrl;
  const i=c.images.indexOf(r.srcUrl);
  if(asNew){
    if(room()===0){notice('Нет места: 10 из 10. Удалите фото или нажмите «Принять» для замены','warn');return false}
    c.images.splice(i>=0?i+1:c.images.length,0,url);
  }else if(i>=0){c.images[i]=url;if(S.sel.has(r.srcUrl)){S.sel.delete(r.srcUrl)}}
  else{if(room()===0){notice('Исходного фото уже нет, а места для нового нет','warn');return false}c.images.push(url)}
  r.done=asNew?'Добавлено':'Принято';
  // later results of the same source now point at the accepted photo
  if(!asNew)S.results.forEach(x=>{if(x!==r&&x.srcUrl===r.srcUrl&&!x.done)x.srcUrl=url});
  return true;
}

async function onResClick(e){
  const t=e.target.closest('[data-ract]');if(!t)return;
  const act=t.dataset.ract,r=S.results.find(x=>x.key===t.dataset.key);
  const m=$('#gcResModal');
  if(act==='accept-all'){let n=0;for(const x of S.results.filter(x=>x.design&&!x.done&&!x.closed))if(await acceptResult(x,false))n++;await save(true);notice(`Принято: ${n}`,'ok');resultsModal();renderBody();return}
  if(!r)return;
  if(act==='accept'||act==='add'){if(await acceptResult(r,act==='add')){await save(true);notice(act==='add'?'Фото добавлено':'Фото заменено','ok')}resultsModal();renderBody();return}
  if(act==='reject'){r.closed=true;resultsModal();renderBody();return}
  if(act==='edit'){r.editing=true;resultsModal();return}
  if(act==='edit-cancel'){r.editing=false;resultsModal();return}
  if(act==='redraw'){
    const box=t.closest('.gc-res');const val=k=>box.querySelector(`[data-rf="${k}"]`).value;
    const texts={kz_title:val('kz_title'),ru_title:val('ru_title'),kz_points:val('kz_points').split('\n'),ru_points:val('ru_points').split('\n')};
    r.busy='redraw';resultsModal();
    try{const res=await api('design-text',{body:{id:S.card.id,designId:r.design.id,texts},label:'Перерисовка текста'});r.design=res.design;r.editing=false;notice('Текст перерисован без ИИ','ok')}
    catch(err){notice(err.message,'err')}finally{r.busy='';resultsModal()}
    return;
  }
  if(act==='retry'){
    if(S.batch)return;
    if(!S.card.images.includes(r.srcUrl)){notice('Исходного фото уже нет в карточке','warn');return}
    r.busy='retry';r.error='';S.working.add(r.srcUrl);resultsModal();renderBody();
    try{r.design=await designOne(r.srcUrl,r.action,r.prompt);r.key=r.design.id;r.editing=false}
    catch(err){r.error=(err.code==='ai_quota'||/лимит ИИ исчерпан/.test(err.message))?QUOTA_TEXT:err.message;r.design=r.design||null;notice(r.error,'err')}
    finally{r.busy='';S.working.delete(r.srcUrl);resultsModal();renderBody()}
  }
}

function resizeToJpeg(file){
  return new Promise((resolve,reject)=>{
    const img=new Image();const url=URL.createObjectURL(file);
    img.onload=()=>{const k=Math.min(1,2000/Math.max(img.width,img.height));const cv=document.createElement('canvas');cv.width=Math.round(img.width*k);cv.height=Math.round(img.height*k);
      const ctx=cv.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,cv.width,cv.height);ctx.drawImage(img,0,0,cv.width,cv.height);URL.revokeObjectURL(url);resolve(cv.toDataURL('image/jpeg',0.9))};
    img.onerror=()=>{URL.revokeObjectURL(url);reject(new Error('Не удалось прочитать изображение'))};img.src=url;
  });
}

let dragIdx=-1;
function bindDnD(){
  const box=$('#gcPhotos');if(!box||box.dataset.dnd)return;box.dataset.dnd='1';
  box.addEventListener('dragstart',e=>{const ph=e.target.closest('.gc-ph');if(!ph||ph.classList.contains('lock')){e.preventDefault();return}dragIdx=Number(ph.dataset.idx);ph.classList.add('drag');e.dataTransfer.effectAllowed='move';try{e.dataTransfer.setData('text/plain',String(dragIdx))}catch{}});
  const isFiles=e=>dragIdx<0&&e.dataTransfer&&[...(e.dataTransfer.types||[])].some(t=>t==='Files'||t==='text/uri-list');
  box.addEventListener('dragover',e=>{if(isFiles(e)){e.preventDefault();box.classList.add('drop');return}});
  box.addEventListener('dragleave',e=>{if(!box.contains(e.relatedTarget))box.classList.remove('drop')});
  box.addEventListener('drop',e=>{if(dragIdx>=0)return;e.preventDefault();box.classList.remove('drop');const fl=[...(e.dataTransfer.files||[])];if(fl.length){addFiles(fl);return}const u=(e.dataTransfer.getData('text/uri-list')||'').split('\n').find(x=>/^https?:/i.test(x.trim()));if(u)addUrl(u.trim())});
  box.addEventListener('dragover',e=>{const ph=e.target.closest('.gc-ph:not(.lock)');if(!ph||dragIdx<0)return;e.preventDefault();box.querySelectorAll('.over').forEach(x=>x.classList.remove('over'));ph.classList.add('over')});
  box.addEventListener('drop',e=>{const ph=e.target.closest('.gc-ph:not(.lock)');if(!ph||dragIdx<0)return;e.preventDefault();const to=Number(ph.dataset.idx);const arr=S.card.images;const [m]=arr.splice(dragIdx,1);arr.splice(to,0,m);dragIdx=-1;renderBody();renderBar()});
  box.addEventListener('dragend',()=>{dragIdx=-1;box.querySelectorAll('.drag,.over').forEach(x=>x.classList.remove('drag','over'))});
}

// ---------- actions ----------
async function save(quiet=false){
  const c=S.card;S.busy='save';renderBar();
  try{const r=await api('save',{body:{id:c.id,patch:editable(c)}});setCard(r.card);if(!quiet)notice('Черновик сохранён','ok');return true}
  catch(e){notice(e.message,'err');return false}
  finally{S.busy='';renderHead();renderBody();renderBar()}
}

async function goStep(n){
  if(n===S.step)return;
  if(n===3&&!canNext().ok){notice(canNext().why,'warn');return}
  if(dirty()&&!(await save(true)))return;
  S.step=n;writeUrl();render();
  if(n===2){loadCats();if(S.card.categoryCode)loadAttrs(S.card.categoryCode)}
  if(n===3){S.payload=null;S.errors=null;
    if(S.card.categoryCode)loadAttrs(S.card.categoryCode);
    try{const v=await api('validate',{body:{id:S.card.id}});S.payload=v.payload;S.errors=v.errors}catch(e){S.errors=[{message:e.message}]}
    if(S.step===3)renderBody();
  }
}

async function publish(){
  const c=S.card;
  if(!confirm(`Отправить карточку ${c.sku} в Kaspi?\n\nKaspi создаст карточку товара и отправит её на модерацию. Цена в Kaspi не передаётся — её добавите в прайс после публикации.`))return;
  if(dirty()&&!(await save(true)))return;
  S.busy='publish';renderBar();
  try{
    const r=await api('publish',{body:{id:c.id},timeout:58000,label:'Публикация в Kaspi'});
    if(r.ok===false&&r.errors){S.errors=r.errors;notice('Исправьте ошибки перед публикацией','err')}
    else{setCard(r.card);notice(`Отправлено в Kaspi, код загрузки ${r.card.kaspiImportCode}`,'ok')}
  }catch(e){notice(e.message,'err');try{setCard((await api('get',{params:{id:c.id}})).card)}catch{}}
  finally{S.busy='';render()}
}

async function checkStatus(id){
  S.busy='check';renderBar();
  try{const r=await api('check',{body:{id}});if(S.card&&S.card.id===id)setCard(r.card);notice(`Статус: ${(ST[r.card.status]||[r.card.status])[0]}${r.card.kaspiStatus?' ('+r.card.kaspiStatus+')':''}`,r.card.status==='error'?'err':'ok')}
  catch(e){notice(e.message,'err')}
  finally{S.busy='';if(S.view==='list')loadList();else render()}
}

async function onClick(e){
  const t=e.target.closest('[data-act]');if(!t)return;
  const act=t.dataset.act,id=t.dataset.id;
  if(t.tagName==='A'&&act==='open')e.preventDefault();
  switch(act){
    case 'close':return close();
    case 'flip-section':S.section=t.dataset.section==='flip'?'flip':'kaspi';S.flip.draft=null;S.flip.probe=null;render();return loadList();
    case 'flip-reload':S.flip.data=null;S.flip.draft=null;renderBody();return loadFlipData();
    case 'flip-probe':{S.flip.probing=true;renderBody();try{S.flip.probe=await api('flip-probe-catalog',{timeout:60000,label:'Проверка каталога Flip'})}catch(err){S.flip.probe={ok:false,error:err.message,results:[]}}S.flip.probing=false;return renderBody()}
    case 'flip-manual':{const sourceUrl=prompt('Ссылка или код товара Kaspi (можно оставить пустым):');if(sourceUrl===null)return;try{const r=await api('flip-create-drafts',{body:{sourceUrl}});await loadFlipData();S.flip.draft=JSON.parse(JSON.stringify(r.created[0]));S.flip.draftOrig=JSON.stringify(r.created[0]);renderBody()}catch(err){notice(err.message,'err')}return}
    case 'flip-select-all':{const sources=(S.flip.data&&S.flip.data.sources)||[];S.flip.selected=new Set(sources.map(x=>x.id));return renderBody()}
    case 'flip-create-selected':{const sourceIds=[...S.flip.selected];if(!sourceIds.length)return;try{const r=await api('flip-create-drafts',{body:{sourceIds}});S.flip.selected.clear();await loadFlipData();if(r.created&&r.created[0]){S.flip.draft=JSON.parse(JSON.stringify(r.created[0]));S.flip.draftOrig=JSON.stringify(r.created[0])}renderBody()}catch(err){notice(err.message,'err')}return}
    case 'flip-edit':{const d=(S.flip.data&&S.flip.data.drafts||[]).find(x=>x.id===id);if(d){S.flip.draft=JSON.parse(JSON.stringify(d));S.flip.draftOrig=JSON.stringify(d);renderBody()}return}
    case 'flip-back':if(S.flip.draft&&JSON.stringify(S.flip.draft)!==S.flip.draftOrig&&!confirm('Есть несохранённые изменения. Выйти без сохранения?'))return;S.flip.draft=null;return renderBody();
    case 'flip-save':{const d=S.flip.draft;if(!d)return;let characteristics=d.characteristics||{};try{if(d.characteristicsRaw!=null)characteristics=JSON.parse(d.characteristicsRaw||'{}')}catch{notice('Характеристики должны быть корректным JSON','err');return}try{const r=await api('flip-save-draft',{body:{id:d.id,patch:{title:d.title,description:d.description,brand:d.brand,category:d.category,characteristics,images:d.images,article:d.article,isbn:d.isbn,barcode:d.barcode,price:d.price,copyright:d.copyright}}});S.flip.draft=JSON.parse(JSON.stringify(r.draft));S.flip.draftOrig=JSON.stringify(r.draft);await loadFlipData();renderBody();notice('Черновик сохранён','ok')}catch(err){notice(err.message,'err')}return}
    case 'flip-delete':if(!confirm('Удалить этот черновик Flip?'))return;try{await api('flip-delete-draft',{body:{id}});S.flip.draft=null;await loadFlipData()}catch(err){notice(err.message,'err')}return;
    case 'flip-photo-add':{const input=$('#flipPhotoUrl'),url=String(input&&input.value||'').trim();if(!/^https:\/\//i.test(url)){notice('Укажите ссылку фото, начинающуюся с https://','warn');return}S.flip.draft.images=[...(S.flip.draft.images||[]),url].slice(0,30);return renderBody()}
    case 'flip-photo-remove':S.flip.draft.images.splice(Number(t.dataset.idx),1);return renderBody();
    case 'flip-photo-up':{const i=Number(t.dataset.idx),a=S.flip.draft.images;[a[i-1],a[i]]=[a[i],a[i-1]];return renderBody()}
    case 'flip-photo-down':{const i=Number(t.dataset.idx),a=S.flip.draft.images;[a[i+1],a[i]]=[a[i],a[i+1]];return renderBody()}
    case 'flip-save-settings':{const markupPercent=Number($('[data-flip-setting="markupPercent"]')?.value||0),copyright=Boolean($('[data-flip-setting="copyright"]')?.checked);try{await api('flip-save-settings',{body:{markupPercent,copyright}});await loadFlipData();notice('Настройки сохранены','ok')}catch(err){notice(err.message,'err')}return}
    case 'reload':S.list=null;renderBody();return loadList();
    case 'add':return addModal();
    case 'tab':S.tab=t.dataset.tab;S.page=1;S.list=null;renderBody();return loadList();
    case 'page':S.page=Number(t.dataset.page)||1;return loadList();
    case 'menu':e.stopPropagation();S.menu=S.menu===id?'':id;return renderBody();
    case 'open':S.menu='';return openCard(id,2);
    case 'check-row':S.menu='';return checkStatus(id);
    case 'dup':S.menu='';try{await api('duplicate',{body:{id}});notice('Карточка продублирована','ok')}catch(err){notice(err.message,'err')}return loadList();
    case 'del':S.menu='';if(!confirm('Удалить карточку из списка? В Kaspi ничего не удаляется.'))return renderBody();try{await api('delete',{body:{id}});notice('Удалено','ok')}catch(err){notice(err.message,'err')}return loadList();
    case 'nav':return goNav(Number(t.dataset.dir));
    case 'bulk-desc':return bulkDescModal();
    case 'back-list':if(dirty()&&!confirm('Есть несохранённые изменения. Выйти без сохранения?'))return;S.view='list';S.card=null;writeUrl();render();return loadList();
    case 'step':return goStep(Number(t.dataset.step));
    case 'prev':return goStep(S.step-1);
    case 'next':return goStep(S.step+1);
    case 'save':return save();
    case 'publish':return publish();
    case 'check':return checkStatus(S.card.id);
    case 'rm-photo':{const u=S.card.images[Number(t.dataset.idx)];S.card.images.splice(Number(t.dataset.idx),1);S.sel.delete(u);if(S.photoMenu===u)S.photoMenu='';renderBody();return renderBar()}
    case 'ph-menu':{e.stopPropagation();const u=S.card.images[Number(t.dataset.idx)];S.photoMenu=S.photoMenu===u?'':u;return renderBody()}
    case 'ph-ai':{const u=S.card.images[Number(t.dataset.idx)];S.photoMenu='';if(u)runDesign([u],t.dataset.action);return}
    case 'sel-all':S.card.images.forEach(u=>S.sel.add(u));return renderBody();
    case 'sel-none':S.sel.clear();return renderBody();
    case 'batch-run':{const sel=S.card.images.filter(u=>S.sel.has(u));return runDesign(sel,($('#gcBatchAction')||{}).value||'template')}
    case 'results':return resultsModal();
    case 'cat':return chooseCategory(t.dataset.code);
    case 'autofill':return autofill();
    case 'reload-cats':S.catsError='';renderBody();return loadCats();
    case 'reload-attrs':{const code=S.card.categoryCode;S.attrsFor='';S.attrs=null;return loadAttrs(code)}
    case 'chip-rm':{const a=S.card.attributes||{};const code=t.dataset.code;markManual(code);a[code]=(Array.isArray(a[code])?a[code]:[a[code]]).filter(x=>String(x)!==t.dataset.val);if(!a[code].length)delete a[code];S.card.attributes=a;renderBody();return renderBar()}
    case 'ai-title':S.busy='ai-title';renderBody();try{const r=await api('ai-title',{body:{id:S.card.id,title:S.card.title,brand:S.card.brand}});S.card.title=r.title;notice('Название обновлено — проверьте','ok')}catch(err){notice(err.message,'err')}S.busy='';renderBody();return renderBar();
    case 'ai-desc':S.busy='ai-desc';renderBody();try{const r=await api('ai-description',{body:{id:S.card.id,title:S.card.title,description:S.card.description}});S.card.description=r.description;notice('Описание переписано — проверьте','ok')}catch(err){notice(err.message,'err')}S.busy='';renderBody();return renderBar();
    case 'price':return priceModal();
    case 'settings':return settingsModal();
    case 'xml':try{const r=await api('xml-check',{body:{id:S.card.id}});notice(r.xml.found?'SKU найден в XML /api/kaspi':'SKU пока нет в XML /api/kaspi',r.xml.found?'ok':'warn');setCard((await api('get',{params:{id:S.card.id}})).card);render()}catch(err){notice(err.message,'err')}return;
  }
}

let searchT=null;
function onInput(e){
  const t=e.target;
  if(t.dataset.flip){const d=S.flip.draft;if(!d)return;const k=t.dataset.flip;if(k==='characteristicsJson')d.characteristicsRaw=t.value;else if(k==='price')d.price=t.value===''?null:Number(t.value);else if(k!=='copyright')d[k]=t.value;return}
  if(t.dataset.flipPhoto!=null){const i=Number(t.dataset.flipPhoto);if(S.flip.draft.images[i]!=null)S.flip.draft.images[i]=t.value;return}
  if(t.dataset.flipSetting==='markupPercent'&&S.flip.data){S.flip.data.settings.markupPercent=Number(t.value)||0;return}
  if(t.id==='gcSearch'){clearTimeout(searchT);searchT=setTimeout(()=>{S.q=t.value;S.page=1;loadList()},350);return}
  if(t.id==='gcCat'){showCatList(t.value);return}
  if(!S.card)return;
  if(t.dataset.f){const f=t.dataset.f;S.card[f]=f==='price'?(t.value===''?null:Number(t.value)):f==='sku'?t.value.toUpperCase():f==='isbn'?t.value.toUpperCase().replace(/[^\dX]/g,'').slice(0,13):t.value;
    if(f==='isbn'){const a=(S.attrs||[]).find(x=>/isbn/i.test(x.code)||/isbn/i.test(x.title||''));if(a){const at=S.card.attributes||(S.card.attributes={});if(S.card.isbn)at[a.code]=a.multiValued?[S.card.isbn]:S.card.isbn;else delete at[a.code];markManual(a.code)}}
    t.classList.toggle('gc-miss',(f==='price'&&!(Number(t.value)>0))||((f==='title'||f==='sku')&&!t.value.trim())||(f==='isbn'&&!isbnOk(t.value)));renderBar();return}
  if(t.dataset.attr&&t.tagName==='INPUT'){setAttr(t);t.classList.toggle('gc-miss',t.closest('.gc-f').querySelector('label').textContent.includes('*')&&!t.value.trim());renderBar()}
}

function markManual(code){const m=S.card.attrSource||(S.card.attrSource={});if(m[code])delete m[code]}
function setAttr(t){
  const a=S.card.attributes||(S.card.attributes={});const code=t.dataset.attr;const v=t.value;markManual(code);
  if(v===''){delete a[code];return}
  if(t.dataset.type==='number')a[code]=Number(v);
  else if(t.dataset.type==='boolean')a[code]=v==='true';
  else if(t.dataset.multi&&t.tagName==='INPUT')a[code]=v.split(';').map(s=>s.trim()).filter(Boolean);
  else a[code]=v;
}

function onChange(e){
  const t=e.target;
  if(t.dataset.flipSource){if(t.checked)S.flip.selected.add(t.dataset.flipSource);else S.flip.selected.delete(t.dataset.flipSource);return renderBody()}
  if(t.dataset.flip==='copyright'){if(S.flip.draft)S.flip.draft.copyright=t.checked;return}
  if(t.dataset.flipSetting==='copyright'&&S.flip.data){S.flip.data.settings.copyright=t.checked;return}
  if(t.id==='gcFile'){const files=[...t.files];t.value='';if(files.length)addFiles(files);return}
  if(t.id==='gcBatchAction'){S.batchAction=t.value;return}
  if(t.dataset.sel!=null){const u=S.card.images[Number(t.dataset.sel)];if(u){if(t.checked)S.sel.add(u);else S.sel.delete(u)}renderBody();return}
  if(t.dataset.attr&&t.tagName==='SELECT'){
    if(t.dataset.multi){if(!t.value)return;const a=S.card.attributes||(S.card.attributes={});const cur=Array.isArray(a[t.dataset.attr])?a[t.dataset.attr]:emptyVal(a[t.dataset.attr])?[]:[a[t.dataset.attr]];if(!cur.includes(t.value))cur.push(t.value);a[t.dataset.attr]=cur;markManual(t.dataset.attr)}
    else setAttr(t);
    renderBody();renderBar();
  }
}

// ---------- nav & url ----------
function ensureNav(){
  if($('#gbCardsNav'))return true;
  const all=[...document.querySelectorAll('button,a')];
  const ref=$('#gbReviewsNav')||$('#gbFlipNav')||$('#gbQualityNav2')||$('#gbDynNav')||all.find(el=>/Прайс Kaspi/i.test(el.textContent||''))||all.find(el=>/Настройки/i.test(el.textContent||''));
  if(!ref||!ref.parentElement)return false;
  const b=document.createElement('button');b.id='gbCardsNav';b.type='button';b.className=ref.className;b.textContent='📋 Копирование карточек с МП';b.onclick=()=>{location.href='/cards'};
  ref.parentElement.insertBefore(b,ref.nextSibling);return true;
}

function writeUrl(){
  try{
    let path='/',q=new URLSearchParams(location.search);q.delete('cards');q.delete('step');
    if(S.open){if(S.view==='card'&&S.id){path='/cards/'+encodeURIComponent(S.id);q.set('step',String(S.step))}else path='/cards'}
    const s=q.toString();history.replaceState(history.state,'',path+(s?'?'+s:'')+location.hash);
  }catch{}
}

function fromUrl(){
  const m=location.pathname.match(/^\/cards(?:\/([^/?#]+))?\/?$/);
  const q=new URLSearchParams(location.search);
  if(!m&&q.get('cards')!=='1')return null;
  const id=m&&m[1]?decodeURIComponent(m[1]):'';
  const step=Math.min(3,Math.max(1,Number(q.get('step'))||2));
  return {id,step};
}

function open(target){
  const root=build();if(!S.open)S.overflow=document.body.style.overflow;
  S.open=true;document.body.style.overflow='hidden';root.style.display='flex';
  if(target&&target.id){openCard(target.id,target.step||2);return}
  S.view='list';writeUrl();render();loadList();if(!S.settings)loadSettings();
}

function close(){
  if(S.view==='card'&&dirty()&&!confirm('Есть несохранённые изменения. Закрыть без сохранения?'))return;
  if(STANDALONE){location.href='/';return}
  S.open=false;S.view='list';S.card=null;const root=$('#gbCards');if(root)root.style.display='none';renderBar();document.body.style.overflow=S.overflow;writeUrl();
}

// photo DnD needs re-binding after each render of step 2
const _renderBody=renderBody;
renderBody=function(){_renderBody();if(S.view==='card'&&S.step===2)bindDnD()};

if(STANDALONE){
  // /cards: own light page (public/cards.html) — the dashboard and its sales refresh are not loaded.
  addStyle();
  const go=()=>open(fromUrl()||{});
  if(document.body)go();else document.addEventListener('DOMContentLoaded',go);
}else{
  // Dashboard: only the menu button, which opens /cards.
  let tries=0;const boot=setInterval(()=>{if(ensureNav()||++tries>120)clearInterval(boot)},300);
}
window.addEventListener('keydown',e=>{if(e.key!=='Escape'||!S.open||document.querySelector('.gc-modal'))return;const cl=$('#gcCatList');if(cl)cl.remove()});
document.addEventListener('keydown',e=>{if(!S.open||S.view!=='card'||!e.altKey)return;if(e.key==='ArrowLeft'){e.preventDefault();goNav(-1)}else if(e.key==='ArrowRight'){e.preventDefault();goNav(1)}});
window.addEventListener('beforeunload',e=>{if(S.open&&dirty()){e.preventDefault();e.returnValue=''}});
window.GBCards={open,close};
})();
