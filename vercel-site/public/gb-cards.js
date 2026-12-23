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
const S={picked:new Map(),category:'',sort:(()=>{try{return localStorage.getItem('gb_cards_sort')==='new'?'':'category'}catch{return 'category'}})(),moving:false,settings:null,sel:new Set(),pending:[],working:new Set(),results:[],batch:null,photoMenu:'',designStyle:null,open:false,view:'list',section:'kaspi',flip:{data:null,error:'',loading:false,selected:new Set(),draft:null,draftOrig:'',probe:null,tab:'all',urls:'',batch:null,busy:'',step:'',preview:null,cats:null},wb:{data:null,error:'',loading:false,draft:null,draftOrig:'',tab:'all',urls:'',batch:null,busy:'',step:'',preview:null,subjQ:'',subjList:null,subjBusy:false,queue:null,running:false,queueError:''},tab:'all',page:1,q:'',list:null,loading:false,error:'',id:'',step:1,card:null,orig:'',cats:null,attrs:null,attrsFor:'',busy:'',errors:null,payload:null,overflow:'',menu:''};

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
.gc-pickbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.gc-pickbar select{width:auto;max-width:340px;min-width:0}
.gc-c-pick{width:34px}.gc-c-pick input,.gc-grp input{width:18px;height:18px;margin:0;accent-color:var(--green);cursor:pointer;display:block}
.gc-c-pick label{display:grid;place-items:center;padding:8px;margin:-8px;cursor:pointer}
.gc-list tr.on td{background:var(--soft)}.gc-table tr.gc-grp td{background:none;padding:16px 8px 8px;font-weight:800;font-size:14px}.gc-grp small{color:var(--muted);font-weight:700;margin:0 8px 0 4px}
.gc-mv-list{max-height:38vh;overflow:auto;border:1px solid var(--line);border-radius:12px}.gc-mv-list button{display:block;width:100%;text-align:left;border:0;background:none;padding:9px 12px;font:inherit;font-size:13px;cursor:pointer;color:var(--ink)}.gc-mv-list button:hover{background:var(--soft)}.gc-mv-list button.on{background:var(--green);color:#fff}.gc-mv-list small{opacity:.65;margin-left:6px}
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
.gc-ph.hasg{aspect-ratio:auto;display:flex;flex-direction:column}.gc-ph.hasg>img{aspect-ratio:3/4;height:auto;flex:1 0 auto}
.gc-ph .gptb{flex:0 0 34px;width:100%;border:0;border-top:1px solid var(--line);background:var(--card);color:var(--ink);font-family:inherit;font-weight:700;font-size:11px;line-height:1.15;padding:2px 4px;cursor:pointer}.gc-ph .gptb:hover{background:var(--soft)}
.gc-ph.hasg .sel,.gc-ph.hasg .ai,.gc-ph.hasg .gc-flip-badge{bottom:40px}.gc-ph.hasg .gc-phmenu{bottom:76px}.gc-ph.hasg .cover[style]{bottom:40px!important}
.gc-ph .main{position:absolute;top:36px;right:6px;width:24px;height:24px;border-radius:50%;border:0;padding:0;background:rgba(0,0,0,.6);color:#fff;cursor:pointer;font-size:13px;line-height:24px}
.gc-ready{border:2px dashed var(--line);border-radius:12px;padding:12px;margin-top:10px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;font-size:13px}.gc-ready:focus{outline:2px solid #84caff}.gc-ready.drop{border-color:var(--green);background:var(--soft)}
.gc-ready>span{flex:1 1 220px}.gc-ready img{width:48px;height:64px;object-fit:cover;border-radius:8px}
.gc-gpt-grid{display:grid;grid-template-columns:220px minmax(0,1fr);gap:14px}.gc-gpt-pv{height:290px;border-radius:12px;background:var(--soft);display:grid;place-items:center;overflow:hidden}.gc-gpt-pv img{width:100%;height:290px;object-fit:contain}
@media(max-width:600px){.gc-gpt-grid{grid-template-columns:minmax(0,1fr)}.gc-gpt-pv,.gc-gpt-pv img{height:130px}#ggPrompt{min-height:0!important;height:130px}}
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
.gc-flip-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;align-items:start}.gc-flip-stack{display:grid;gap:12px}.gc-flip-row{display:grid;grid-template-columns:24px 54px 1fr auto;gap:10px;align-items:center;padding:9px 0;border-bottom:1px solid var(--line)}.gc-flip-row:last-child{border-bottom:0}.gc-flip-thumb{width:48px;height:60px;border-radius:7px;object-fit:cover;background:var(--soft)}.gc-flip-editor{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,.7fr);gap:14px;align-items:start}.gc-flip-fields{display:grid;gap:10px}.gc-flip-char{display:grid;grid-template-columns:minmax(120px,.8fr) 1.2fr auto;gap:6px;margin-bottom:6px}.gc-flip-badge{position:absolute;right:6px;bottom:6px;background:#b54708;color:#fff;font-size:10px;font-weight:800;padding:2px 6px;border-radius:6px}.gc-flip-pre{display:block}.gc-flip-preview{position:sticky;top:72px}.gc-flip-preview img{max-width:100%;max-height:300px;object-fit:contain;border-radius:12px;background:var(--soft)}.gc-flip-pre{font-size:12px;color:var(--muted)}@media(max-width:820px){.gc-flip-grid,.gc-flip-editor{grid-template-columns:1fr}.gc-flip-preview{position:static}}

.gc-wb-char{display:grid;grid-template-columns:minmax(130px,.85fr) 1.15fr;gap:8px;align-items:center;margin-bottom:6px}.gc-wb-char label{font-size:12px;font-weight:700;color:var(--muted);overflow:hidden;text-overflow:ellipsis}.gc-wb-dims{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}.gc-q-list{display:grid;gap:2px;max-height:420px;overflow:auto}.gc-q-row{display:grid;grid-template-columns:22px minmax(0,1fr) auto;gap:8px;align-items:center;padding:7px 0;border-bottom:1px solid var(--line);font-size:13px}.gc-q-row:last-child{border-bottom:0}.gc-q-t{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.gc-wb-subj{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;max-height:220px;overflow:auto}@media(max-width:600px){.gc-q-row{grid-template-columns:22px minmax(0,1fr)}.gc-q-row>span:last-child{grid-column:2;justify-content:flex-start}.gc-wb-char{grid-template-columns:1fr;gap:3px;margin-bottom:8px}.gc-wb-dims{grid-template-columns:repeat(2,minmax(0,1fr))}}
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
  .gc-list.pick tr{grid-template-columns:26px 52px minmax(0,1fr) 40px;grid-template-areas:"c t n m" "c t s m"}
  .gc-list .gc-c-pick{grid-area:c;width:auto}
  .gc-list.pick tr.gc-grp{display:block;padding:14px 0 8px}.gc-table tr.gc-grp td{padding:0}
  .gc-pickbar select{max-width:none;flex:1 1 40%}.gc-pickbar select:first-child{flex:1 1 100%}
  .gc-list tr.on td{background:none}
  #gbCards.picking .gc-addfab{display:none}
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
  .gc-flip-grid,.gc-flip-editor{grid-template-columns:minmax(0,1fr)!important}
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
  bindReady();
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
    const flip=S.section==='flip',wbs=S.section==='wb';
    h.innerHTML=`<div class="gc-title">${flip?'📚 Kaspi → Flip':wbs?'🛍 Kaspi → WB':'📋 Копирование карточек с МП'}</div>
      ${flip?`<button class="gc-btn" data-act="flip-reload">↻ Обновить</button><button class="gc-btn green" data-act="flip-manual">＋ Черновик вручную</button>`:wbs?`<button class="gc-btn" data-act="kwb-reload">↻ Обновить</button><button class="gc-btn green" data-act="kwb-manual">＋ Черновик вручную</button>`:`<input class="gc-in gc-search" id="gcSearch" placeholder="Поиск: название, SKU, артикул WB" style="max-width:280px" value="${esc(S.q)}"><div class="gc-tools"><button class="gc-btn" data-act="reload">↻ Обновить</button><button class="gc-btn" data-act="settings" title="Настройки раздела">⚙ Настройки</button><button class="gc-btn" data-act="bulk-desc" title="Переписать описания всех карточек через ИИ">✨ Описания ИИ</button></div><button class="gc-btn green gc-addfab" data-act="add">＋ Добавить карточки</button>`}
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
  if(S.view==='list'){b.innerHTML=S.section==='flip'?flipHtml():S.section==='wb'?wbHtml():listHtml();if(S.section==='flip'&&S.flip.draft)bindFlipDnD();if(S.section==='wb'&&S.wb.draft)bindWbDnD()}
  else if(!S.card)b.innerHTML=`<div class="gc-card gc-empty">${S.error?esc(S.error):'<span class="gc-spin"></span> Загрузка карточки…'}</div>`;
  else b.innerHTML=S.step===1?step1Html():S.step===2?step2Html():step3Html();
}

function renderBar(){
  const bar=$('#gcBar');if(!bar)return;
  if(S.open&&S.view==='list'&&S.section==='flip'&&S.flip.draft){bar.style.display='flex';bar.innerHTML=flipBar();return}
  if(S.open&&S.view==='list'&&S.section==='wb'&&S.wb.draft){bar.style.display='flex';bar.innerHTML=wbBar();return}
  const picking=S.open&&pickable()&&S.picked.size>0;
  const root=$('#gbCards');if(root)root.classList.toggle('picking',picking);
  if(picking){bar.style.display='flex';bar.innerHTML=`<div class="gc-bar-in"><b style="white-space:nowrap">Выбрано: ${S.picked.size}</b><button class="gc-btn" data-act="pick-none">Снять<span class="gc-lbl-wide"> выбор</span></button><span class="sp"></span><button class="gc-btn green" data-act="pick-move">Перенести<span class="gc-lbl-wide"> в категорию</span> →</button></div>`;return}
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
  const sections=flipSectionTabs();
  const tabs=`<div class="gc-tabs">${TABS.map(([k,t])=>`<button class="gc-tab ${S.tab===k?'on':''}" data-act="tab" data-tab="${k}">${t}<small>${counts[k]!=null?counts[k]:''}</small></button>`).join('')}</div>`;
  if(S.error&&!L)return sections+tabs+`<div class="gc-card gc-note err">${esc(S.error)} <button class="gc-btn sm" data-act="reload">Повторить</button></div>`;
  if(!L)return sections+tabs+'<div class="gc-card gc-empty"><span class="gc-spin"></span> Загрузка…</div>';
  const pk=pickable(),grouped=pk&&S.sort==='category';
  const tools=pk?pickToolsHtml(L):'';
  if(!L.items.length)return sections+tabs+tools+`<div class="gc-card gc-empty">${S.tab==='all'&&!S.q?'Карточек пока нет. Нажмите «Добавить карточку» и вставьте ссылку на товар Wildberries.':'Нет карточек в этом фильтре.'}</div>`;
  let group=null;
  const groupRow=c=>{const code=c.categoryCode||'none';if(!grouped||group===code)return '';group=code;const g=(L.categories||[]).find(x=>x.code===code)||{title:c.categoryTitle,count:''};
    return `<tr class="gc-grp"><td colspan="7">${esc(g.title)} <small>${g.count}</small><button class="gc-btn sm" data-act="pick-cat" data-code="${esc(code)}">Выбрать все</button></td></tr>`};
  const rows=L.items.map(c=>`${groupRow(c)}<tr data-row="${esc(c.id)}" class="${pk&&S.picked.has(c.id)?'on':''}">${pk?`<td class="gc-c-pick"><label><input type="checkbox" data-pick="${esc(c.id)}" aria-label="Выбрать: ${esc(c.title)}" ${S.picked.has(c.id)?'checked':''}></label></td>`:''}
    <td class="gc-c-thumb">${c.preview?`<img class="gc-thumb" src="${esc(c.preview)}" loading="lazy" alt="">`:'<div class="gc-thumb"></div>'}</td>
    <td class="gc-c-name"><a class="gc-link" href="/cards/${esc(c.id)}?step=2" data-act="open" data-id="${esc(c.id)}"><b>${esc(c.title||'Без названия')}</b></a><div style="font-size:12px;color:var(--muted)">${esc(c.sku||'')}${c.priceRowAddedAt?' · в прайсе':''}${pk&&!grouped?' · '+esc(c.categoryTitle||'без категории'):''}</div>${c.status==='error'&&c.kaspiError?`<div style="font-size:12px;color:var(--red)">${esc(c.kaspiError.slice(0,140))}</div>`:''}</td>
    <td class="gc-c-src"><span class="gc-pill wb">WB</span> ${c.sourceUrl?`<a class="gc-link" href="${esc(c.sourceUrl)}" target="_blank" rel="noopener" title="Открыть на Wildberries">${esc(c.sourceId)} ↗</a>`:esc(c.sourceId||'—')}</td>
    <td class="gc-c-st">${pill(c.status)}</td>
    <td class="gc-c-upd" style="white-space:nowrap">${esc(fmt(c.updatedAt))}</td>
    <td class="gc-menu gc-c-menu"><button class="gc-btn sm" data-act="menu" data-id="${esc(c.id)}">⋮</button>${S.menu===c.id?`<div class="gc-menu-list">
      <button data-act="open" data-id="${esc(c.id)}">✏️ Редактировать</button>
      <button data-act="check-row" data-id="${esc(c.id)}">↻ Проверить статус</button>
      <button data-act="dup" data-id="${esc(c.id)}">⧉ Дублировать</button>
      <button data-act="del" data-id="${esc(c.id)}" style="color:var(--red)">🗑 Удалить</button></div>`:''}</td></tr>`).join('');
  const pager=L.pages>1?`<div class="gc-pager">Стр. ${L.page} из ${L.pages} <button class="gc-btn sm" data-act="page" data-page="${L.page-1}" ${L.page<=1?'disabled':''}>←</button><button class="gc-btn sm" data-act="page" data-page="${L.page+1}" ${L.page>=L.pages?'disabled':''}>→</button></div>`:'';
  return sections+tabs+tools+`<div class="gc-card gc-list-card" style="padding:6px 10px;overflow-x:auto"><table class="gc-table gc-list${pk?' pick':''}"><thead><tr>${pk?`<th class="gc-c-pick"><label title="Выбрать всю страницу"><input type="checkbox" data-pick-page aria-label="Выбрать всю страницу" ${L.items.every(c=>S.picked.has(c.id))?'checked':''}></label></th>`:''}<th style="width:56px">Превью</th><th>Название</th><th>Источник</th><th>Статус</th><th>Обновлён</th><th style="width:50px"></th></tr></thead><tbody>${rows}</tbody></table>${pager}</div>`;
}

// ---------- drafts by category: pick several → move ----------
const pickable=()=>S.view==='list'&&S.section==='kaspi'&&S.tab==='draft';
const MOVE_STEP=5;
// The same filter for the table, «‹ / ›» and «select all».
function listParams(){return {status:S.tab||'all',q:S.q||'',...(S.tab==='draft'?{category:S.category,sort:S.sort}:{})}}
function pickToolsHtml(L){
  const cats=L.categories||[],sum=cats.reduce((n,c)=>n+c.count,0);
  const known=!S.category||cats.some(c=>c.code===S.category);
  return `<div class="gc-pickbar"><select class="gc-in" data-pick-cat aria-label="Категория"><option value="">Все категории (${sum})</option>${known?'':`<option value="${esc(S.category)}" selected>Выбранная категория (0)</option>`}${cats.map(c=>`<option value="${esc(c.code)}" ${S.category===c.code?'selected':''}>${esc(c.title)} (${c.count})</option>`).join('')}</select>
    <select class="gc-in" data-pick-sort aria-label="Порядок"><option value="category" ${S.sort?'selected':''}>По категориям</option><option value="" ${S.sort?'':'selected'}>Сначала новые</option></select>
    ${L.total?`<button class="gc-btn" data-act="pick-all">☑ Выбрать все (${L.total})</button>`:''}</div>`;
}
function pickSync(){
  document.querySelectorAll('#gcBody [data-pick]').forEach(x=>{const on=S.picked.has(x.dataset.pick);x.checked=on;x.closest('tr').classList.toggle('on',on)});
  const h=$('#gcBody [data-pick-page]');if(h&&S.list)h.checked=S.list.items.every(c=>S.picked.has(c.id));
  renderBar();
}
async function pickMany(params){
  try{const r=await api('ids',{params,timeout:20000});if(!pickable())return;(r.items||[]).forEach(c=>S.picked.set(c.id,c));pickSync()}catch(e){notice(e.message,'err')}
}
function moveModal(){
  let items=[...S.picked.values()],code='',running=false,stop=false;
  const m=document.createElement('div');m.className='gc-modal';m.innerHTML=`<div class="gc-modal-box" style="width:min(720px,100%)">
    <div class="gc-row"><b style="font-size:18px;margin-right:auto">Перенести в категорию: ${items.length}</b><button class="gc-btn sm" data-close>✕</button></div>
    <div class="gc-f" id="gcMvPick" style="display:grid;gap:8px"><label for="gcMvQ">Категория Kaspi</label><input class="gc-in" id="gcMvQ" placeholder="Поиск категории" autocomplete="off"><div class="gc-mv-list" id="gcMvList"></div>
      <div class="hint">Подходящие характеристики перенесутся, пустые заполнит ИИ. Изменения сохраняются сразу.</div></div>
    <div id="gcMvMsg"></div>
    <div class="gc-row" style="justify-content:flex-end"><button class="gc-btn" data-close>Закрыть</button><button class="gc-btn red" id="gcMvStop" style="display:none">⏹ Остановить</button><button class="gc-btn green" id="gcMvGo" disabled>Выберите категорию</button></div></div>`;
  document.body.appendChild(m);
  const go=$('#gcMvGo',m),stopBtn=$('#gcMvStop',m),msg=$('#gcMvMsg',m),qIn=$('#gcMvQ',m),box=$('#gcMvList',m);
  const used=((S.list&&S.list.categories)||[]).filter(c=>c.code!=='none');
  const title=()=>((S.cats||used).find(c=>c.code===code)||{}).title||code;
  const draw=()=>{
    const words=qIn.value.toLowerCase().split(/\s+/).filter(Boolean);
    const count=new Map(used.map(c=>[c.code,c.count]));
    // categories that drafts already use go first
    const src=[...used,...(S.cats||[]).filter(c=>!count.has(c.code))].filter(c=>{const t=(c.title+' '+c.code).toLowerCase();return words.every(w=>t.includes(w))}).slice(0,80);
    box.innerHTML=(S.catsError?`<div style="padding:10px;color:var(--red);font-size:13px">${esc(S.catsError)}</div>`:'')+(src.length?src.map(c=>`<button type="button" data-code="${esc(c.code)}" class="${c.code===code?'on':''}">${esc(c.title)}<small>${count.has(c.code)?`черновиков: ${count.get(c.code)}`:esc(c.code)}</small></button>`).join(''):S.cats?'<div style="padding:10px;color:var(--muted);font-size:13px">Ничего не найдено</div>':'')+(S.cats||S.catsError?'':'<div style="padding:10px;font-size:13px"><span class="gc-spin"></span> Загружаем категории Kaspi…</div>');
  };
  draw();loadCats().then(draw);
  qIn.oninput=draw;
  box.onclick=e=>{const b=e.target.closest('[data-code]');if(!b||running)return;code=b.dataset.code;const y=box.scrollTop;draw();box.scrollTop=y;go.disabled=false;go.textContent=`Перенести: ${items.length}`};
  stopBtn.onclick=()=>{stop=true;stopBtn.disabled=true;stopBtn.textContent='Останавливаем…'};
  go.onclick=async()=>{
    if(running||!code||!items.length)return;
    running=true;S.moving=true;stop=false;go.style.display='none';$('#gcMvPick',m).style.display='none';stopBtn.style.display='';stopBtn.disabled=false;stopBtn.textContent='⏹ Остановить';
    m.querySelectorAll('[data-close]').forEach(b=>{b.disabled=true});
    const total=items.length,t0=Date.now();let done=0,ok=0,gaps=0;const fails=[];
    const show=()=>{const left=done?Math.max(1,Math.round((Date.now()-t0)/done*(total-done)/60000)):0;
      msg.innerHTML=`<div style="display:grid;gap:8px;font-size:13px"><div><b>${esc(title())}</b>: ${done} из ${total}${running&&done&&done<total?` · осталось ≈ ${left} мин`:''}</div><div style="height:8px;background:var(--line);border-radius:99px;overflow:hidden"><div style="height:100%;width:${Math.round(done/total*100)}%;background:var(--green)"></div></div>${running?'<div style="color:var(--muted)"><span class="gc-spin"></span> Не закрывайте страницу до конца переноса</div>':''}
      ${fails.length?`<div style="max-height:26vh;overflow:auto;display:grid;gap:3px">${fails.map(f=>`<div><b>${esc(f.sku||'')}</b> ${esc(f.title||'')} — <span style="color:var(--red)">${esc(f.msg)}</span></div>`).join('')}</div>`:''}</div>`};
    show();
    for(let i=0;i<total&&!stop;i+=MOVE_STEP){
      const part=items.slice(i,i+MOVE_STEP);
      try{
        const r=await api('move-category',{body:{ids:part.map(x=>x.id),categoryCode:code},timeout:110000,label:'Перенос в категорию'});
        for(const x of r.results){if(x.ok){ok++;if(x.missing)gaps++;S.picked.delete(x.id)}else fails.push({...part.find(y=>y.id===x.id),msg:x.error})}
      }catch(e){part.forEach(x=>fails.push({...x,msg:e.message}));if(!ok){done+=part.length;break}}
      done+=part.length;show();
    }
    running=false;S.moving=false;show();stopBtn.style.display='none';m.querySelectorAll('[data-close]').forEach(b=>{b.disabled=false});
    msg.insertAdjacentHTML('beforeend',`<div class="gc-note ${fails.length||done<total?'warn':'ok'}" style="margin-top:10px">Перенесено: <b>${ok}</b> из ${total}.${gaps?` Не все обязательные характеристики заполнены: ${gaps} — проверьте их перед публикацией.`:''}${done<total||fails.length?' Остальные карточки остались выбранными.':''}</div>`);
    items=[...S.picked.values()];
    if(items.length){go.style.display='';go.textContent=`Продолжить: ${items.length}`}
    renderBar();loadList();
  };
  m.addEventListener('click',e=>{if(!running&&(e.target===m||e.target.closest('[data-close]')))m.remove()});
  if(matchMedia('(min-width:601px)').matches)qIn.focus();
}

// ---------- Kaspi → Flip ----------
// Черновики Flip: сервер — lib/cards/flip-service.js (ops flip-*). Отправка на Flip выключена, пока методы API не подтверждены.
const FST={draft:['Черновик','muted'],sent:['Отправлено на Flip','warn'],moderation:['На модерации Flip','warn'],published:['Опубликован','ok'],error:['Ошибка','err']};
const FTABS=[['all','Все'],['draft','Черновик'],['sent','Отправлено'],['moderation','На модерации'],['published','Опубликован'],['error','Ошибка']];
const CAT_BY={learned:'из вашего прошлого выбора для этой категории Kaspi',similar:'похожая на ваш прошлый выбор — проверьте',ai:'подобрано AI среди ваших прошлых категорий — проверьте',manual:'выбрано вручную'};
function flipPill(s){const x=FST[s]||[s,'muted'];return `<span class="gc-pill ${x[1]}">${esc(x[0])}</span>`}
function flipSectionTabs(){return `<div class="gc-tabs"><button class="gc-tab ${S.section==='kaspi'?'on':''}" data-act="flip-section" data-section="kaspi">WB → Kaspi</button><button class="gc-tab ${S.section==='flip'?'on':''}" data-act="flip-section" data-section="flip">Kaspi → Flip</button><button class="gc-tab ${S.section==='wb'?'on':''}" data-act="flip-section" data-section="wb">Kaspi → WB</button></div>`}
const isBlobUrl=u=>/^https:\/\/[^/]+\.blob\.vercel-storage\.com\//i.test(String(u||''));

// Закладка «→ Flip»: запускается на странице товара kaspi.kz в браузере пользователя (Kaspi не отвечает серверам).
// Берёт BACKEND.components.item и JSON-LD, открывает /cards?flip-import=1 и передаёт данные через postMessage
// (только на origin сайта). Ключей и кода доступа не содержит.
function flipBookmarklet(kind='flip'){
  const site=location.origin,label=kind==='wb'?'→ WB':'→ Flip',win=kind==='wb'?'gbWbImport':'gbFlipImport';
  const src=`(function(){var S=${JSON.stringify(site)};
if(!/(^|\\.)kaspi\\.kz$/.test(location.hostname)||!/\\/shop\\/p\\//.test(location.pathname)){alert('Откройте страницу товара на kaspi.kz и нажмите «${label}» ещё раз');return}
var B=typeof BACKEND!='undefined'?BACKEND:window.BACKEND,it=B&&B.components&&B.components.item,E='</scr'+'ipt>',h='<title>'+document.title.replace(/</g,'')+'</title>';
document.querySelectorAll('script[type="application/ld+json"]').forEach(function(s){h+='<script type="application/ld+json">'+s.textContent.replace(/<\\/script/gi,'<\\\\/script')+E});
if(it)h+='<script>BACKEND.components.item = '+JSON.stringify(it).replace(/<\\/script/gi,'<\\\\/script')+';'+E;
else document.querySelectorAll('script:not([src])').forEach(function(s){if(s.textContent.indexOf('BACKEND.components.item')>=0)h+='<script>'+s.textContent+E});
if(h.indexOf('BACKEND.components.item')<0&&h.indexOf('ld+json')<0){alert('На этой странице нет данных товара Kaspi — обновите страницу и попробуйте ещё раз');return}
var w=window.open(S+'/cards?${kind}-import=1','${win}');if(!w){alert('Браузер заблокировал окно — разрешите всплывающие окна для kaspi.kz');return}
var m={type:'gb-${kind}-import',url:location.href.split('#')[0],html:h},n=0,t=setInterval(function(){try{w.postMessage(m,S)}catch(e){}if(++n>120)clearInterval(t)},500);
window.addEventListener('message',function(e){if(e.origin===S&&e.data==='gb-${kind}-received')clearInterval(t)});})();`;
  return 'javascript:'+encodeURIComponent(src.replace(/\n/g,''));
}

function bookmarkletHtml(kind='flip'){
  const wb=kind==='wb',name=wb?'🛍 → WB':'📚 → Flip',label=wb?'→ WB':'→ Flip';
  return `<div class="gc-card"><div class="gc-row"><b style="margin-right:auto">Закладка «${label}» — копирование с Kaspi из браузера</b></div>
    <div class="gc-flip-pre" style="margin:6px 0 10px">Kaspi не отвечает серверам, а вашему браузеру отвечает. Закладка берёт данные прямо с открытой страницы товара: название, описание, бренд, категорию, все характеристики и фото в максимальном размере.</div>
    <div class="gc-row" style="justify-content:flex-start;flex-wrap:nowrap"><a class="gc-btn green" href="${esc(flipBookmarklet(kind))}" data-act="${wb?'kwb-bm':'flip-bm'}" title="Перетащите на панель закладок" draggable="true">${name}</a><span class="gc-flip-pre">← перетащите эту кнопку на панель закладок (Ctrl/⌘ + Shift + B — показать панель)</span></div>
    <ol class="gc-flip-pre" style="margin:10px 0 0 18px;padding:0;line-height:1.6"><li>Откройте товар на kaspi.kz.</li><li>Нажмите закладку «${name}».</li><li>Откроется эта вкладка с готовым черновиком ${wb?'WB':'Flip'}.</li></ol></div>`;
}

// /cards?flip-import=1: ждём данные от закладки (postMessage с kaspi.kz) и создаём черновик.
function flipImportListen(){
  const q=new URLSearchParams(location.search);if(q.get('flip-import')!=='1')return false;
  q.delete('flip-import');try{history.replaceState(history.state,'','/cards'+(q.toString()?'?'+q:''))}catch{}
  S.section='flip';S.flip.importing=true;
  let done=false;
  const stop=setTimeout(()=>{if(!done){S.flip.importing=false;notice('Данные с Kaspi не пришли — нажмите закладку «→ Flip» на странице товара ещё раз','warn');renderBody()}},60000);
  window.addEventListener('message',async e=>{
    if(!/^https:\/\/([a-z0-9-]+\.)*kaspi\.kz$/i.test(e.origin)||!e.data||e.data.type!=='gb-flip-import')return;
    try{e.source&&e.source.postMessage('gb-flip-received',e.origin)}catch{}
    if(done)return;done=true;clearTimeout(stop);
    const url=String(e.data.url||''),html=String(e.data.html||'');
    S.flip.batch=[{url,state:'run',msg:'Данные со страницы Kaspi получены — создаём черновик…'}];renderBody();
    try{
      const r=await api('flip-from-kaspi',{body:{url,html},timeout:45000,label:'Черновик из Kaspi'});
      S.flip.batch=null;S.flip.importing=false;await loadFlipData();
      notice(r.existing?'Черновик для этого товара уже был — открыт он':'Черновик Flip создан из страницы Kaspi','ok');openFlipDraft(r.draft.id);
    }catch(err){S.flip.importing=false;S.flip.batch=[{url,state:'err',msg:err.message,manual:true}];renderBody()}
  });
  return true;
}

async function loadFlipData(){
  const F=S.flip;F.loading=true;F.error='';
  try{F.data=await api('flip-data',{timeout:30000,label:'Черновики Flip'})}catch(e){F.error=e.message}
  finally{F.loading=false;if(S.view==='list'&&S.section==='flip'&&!F.draft)renderBody()}
}

async function loadFlipCats(){if(S.flip.cats)return;try{S.flip.cats=(await api('flip-categories',{timeout:20000})).categories}catch{S.flip.cats=[]}if(S.flip.draft)renderBody()}

function flipHtml(){
  const F=S.flip;
  if(F.draft)return flipSectionTabs()+flipDraftHtml(F.draft);
  const D=F.data||{},sources=D.sources||[],drafts=D.drafts||[],counts=D.counts||{},st=D.settings||{markupPercent:0,copyright:true};
  const relayOk=D.relay==='настроен';
  const free=sources.filter(c=>!c.draftId);
  const sourceRows=sources.map(c=>`<label class="gc-flip-row"><input type="checkbox" data-flip-source="${esc(c.id)}" ${F.selected.has(c.id)?'checked':''} ${c.draftId?'disabled':''}><img class="gc-flip-thumb" src="${esc(c.preview||'')}" alt="" loading="lazy"><span><b>${esc(c.title||'Без названия')}</b><span class="gc-flip-pre">${esc(c.sku||'Артикул не указан')}${c.isbn?' · ISBN '+esc(c.isbn):''}</span></span>${c.draftId?`<button class="gc-btn sm" data-act="flip-edit" data-id="${esc(c.draftId)}">Черновик есть</button>`:'<span class="gc-pill ok">Опубликован</span>'}</label>`).join('');
  const shown=drafts.filter(d=>F.tab==='all'||d.status===F.tab);
  const draftRows=shown.map(d=>`<div class="gc-flip-row" style="grid-template-columns:54px 1fr auto"><img class="gc-flip-thumb" src="${esc(d.preview||'')}" alt="" loading="lazy"><span><a class="gc-link" href="#" data-act="flip-edit" data-id="${esc(d.id)}"><b>${esc(d.title||'Без названия')}</b></a><span class="gc-flip-pre">${esc(d.article||'артикул не указан')} · ${esc(money(d.price))} · ${esc({kaspi:'Kaspi',card:'WB → Kaspi',manual:'вручную'}[d.source]||'')}${d.duplicates?` · <span style="color:${d.duplicates?'#b54708':'inherit'}">найдено на Flip: ${d.duplicates}</span>`:''}</span>${d.status==='error'&&d.error?`<span class="gc-flip-pre" style="color:var(--red)">${esc(d.error.slice(0,160))}</span>`:''}</span><span style="display:grid;gap:4px;justify-items:end">${flipPill(d.status)}<button class="gc-btn sm" data-act="flip-edit" data-id="${esc(d.id)}">Открыть</button></span></div>`).join('');
  const tabs=`<div class="gc-tabs" style="margin:8px 0">${FTABS.map(([k,t])=>`<button class="gc-tab ${F.tab===k?'on':''}" data-act="flip-tab" data-tab="${k}">${t}<small>${counts[k]!=null?counts[k]:''}</small></button>`).join('')}</div>`;
  const run=F.batch?`<div class="gc-card" style="padding:10px 12px;display:grid;gap:6px;margin-top:10px">${F.batch.map(x=>`<div style="display:flex;gap:8px;font-size:13px"><span style="width:18px">${x.state==='ok'?'✅':x.state==='err'?'❌':x.state==='run'?'<span class="gc-spin"></span>':'⏳'}</span><div><b>${esc(x.url)}</b>${x.msg?`<div style="color:${x.state==='err'?'var(--red)':'var(--muted)'}">${esc(x.msg)}</div>`:''}${x.state==='err'&&x.manual?`<div style="color:var(--muted);margin-top:4px">Откройте этот товар на Kaspi и нажмите закладку «📚 → Flip» — она возьмёт данные из вашего браузера.</div><button class="gc-btn sm" style="margin-top:4px" data-act="flip-manual" data-url="${esc(x.url)}">Заполнить вручную</button>`:''}${x.id?` <button class="gc-btn sm" data-act="flip-edit" data-id="${esc(x.id)}">Открыть</button>`:''}</div></div>`).join('')}</div>`:'';
  return flipSectionTabs()+`<div class="gc-card gc-note warn"><b>Отправка на Flip пока не подключена</b> — методы создания товаров в API Flip не подтверждены (публичной документации нет). Черновики, цены, проверка дублей и предпросмотр работают. Ваши существующие карточки и остатки на Flip этот раздел не меняет.</div>
    ${F.error?`<div class="gc-card gc-note err">${esc(F.error)} <button class="gc-btn sm" data-act="flip-reload">Повторить</button></div>`:''}
    <div class="gc-flip-grid">
      <div class="gc-flip-stack">
        ${bookmarkletHtml()}
        <div class="gc-card"><b>С Kaspi по ссылке (через сервер)</b>
          <div class="gc-f" style="margin-top:8px"><textarea class="gc-ta" id="gfUrls" style="min-height:76px" placeholder="https://kaspi.kz/shop/p/…-166628759/ или код товара — до 10, каждая с новой строки">${esc(F.urls||'')}</textarea>
          <div class="hint">Сервер запрашивает страницу через ретранслятор. Kaspi часто не отвечает серверам — тогда используйте закладку «→ Flip» выше.</div></div>
          ${relayOk?'':`<div class="gc-note warn" style="margin-top:8px">Ретранслятор Kaspi: ${esc(D.relay||'—')}. Без него Kaspi не отвечает серверу — используйте закладку «→ Flip» или «Заполнить вручную».</div>`}
          <div class="gc-row" style="justify-content:flex-end;margin-top:8px"><button class="gc-btn" data-act="flip-manual">Заполнить вручную</button><button class="gc-btn green" data-act="flip-from-kaspi" ${F.busy==='kaspi'?'disabled':''}>${F.busy==='kaspi'?'<span class="gc-spin"></span> Копируем…':'Скопировать с Kaspi'}</button></div>${run}</div>
        <div class="gc-card"><div class="gc-row"><b style="margin-right:auto">Мои карточки WB → Kaspi · Опубликован</b><button class="gc-btn sm" data-act="flip-select-all" ${free.length?'':'disabled'}>Выбрать все</button></div><div class="gc-flip-pre" style="margin:6px 0 10px">Данные берутся с карточки, без запроса к Kaspi. Отметьте несколько — черновики создадутся пачкой.</div>${F.loading&&!F.data?'<div class="gc-empty"><span class="gc-spin"></span> Загружаем…</div>':sourceRows||'<div class="gc-empty">Опубликованных карточек пока нет.</div>'}<div class="gc-row" style="justify-content:flex-end;margin-top:10px"><button class="gc-btn green" data-act="flip-create-selected" ${F.selected.size&&F.busy!=='cards'?'':'disabled'}>${F.busy==='cards'?'<span class="gc-spin"></span> Создаём…':`Создать черновики (${F.selected.size})`}</button></div></div>
      </div>
      <div class="gc-flip-stack">
        <div class="gc-card"><div class="gc-row"><b style="margin-right:auto">Черновики Flip</b><button class="gc-btn sm" data-act="flip-reload">↻</button></div>${tabs}${F.loading&&!F.data?'<div class="gc-empty"><span class="gc-spin"></span></div>':draftRows||'<div class="gc-empty">Черновиков пока нет.</div>'}</div>
        <div class="gc-card"><b>Настройки Flip</b><div class="gc-f" style="margin-top:10px"><label>Наценка Flip, %</label><input class="gc-in" type="number" min="0" max="500" step="1" id="gfMarkup" value="${esc(st.markupPercent||0)}"><div class="hint">Цена по умолчанию = цена артикула в «Прайс KASPI» (колонка N) + наценка, вверх до 10 ₸. Применяется к новым черновикам и по кнопке «Цена из прайса».</div></div><label class="gc-row" style="justify-content:flex-start;margin-top:8px"><input type="checkbox" id="gfCopyright" ${st.copyright!==false?'checked':''}> Лист «Авторское право» последним фото (для Flip)</label><button class="gc-btn" style="margin-top:10px" data-act="flip-save-settings">Сохранить настройки</button></div>
        ${probeHtml()}
      </div>
    </div>`;
}

function probeHtml(){
  const P=S.flip.probe;
  const rows=P&&P.results&&P.results.length?`<table class="gc-table" style="margin-top:8px"><thead><tr><th>Метод</th><th>HTTP</th><th>Вывод</th></tr></thead><tbody>${P.results.map(r=>`<tr><td style="font-family:ui-monospace,Menlo,monospace;font-size:12px">${esc(r.method)}</td><td>${esc(r.status==null?'—':r.status)}</td><td>${r.exists?'<b>':''}${esc(r.verdict||'')}${r.exists?'</b>':''}</td></tr>`).join('')}</tbody></table>
    <details style="margin-top:8px"><summary style="cursor:pointer;font-weight:700;font-size:13px">Форма ответов (без значений)</summary><pre class="gc-json" style="margin-top:6px">${esc(JSON.stringify(P.results,null,2))}</pre></details>
    <button class="gc-btn sm" style="margin-top:8px" data-act="flip-probe-copy">📋 Скопировать результат</button>`:'';
  return `<div class="gc-card"><div class="gc-row"><b style="margin-right:auto">Методы каталога Flip (диагностика)</b><button class="gc-btn sm" data-act="flip-probe" ${P&&P.running?'disabled':''}>${P&&P.running?`<span class="gc-spin"></span> Часть ${P.part||1} из ${P.parts||2}…`:'Проверить методы'}</button></div>
    <div class="gc-flip-pre" style="margin-top:6px">По одному GET-запросу к возможным методам (категории, характеристики, товары, бренды), последовательно с паузой. Показываются только статус и форма ответа — без значений. Пришлите результат разработчику: по нему подключим отправку.</div>
    ${P&&P.error?`<div class="gc-note err" style="margin-top:8px">${esc(P.error)}</div>`:''}${rows}</div>`;
}

function flipDraftHtml(d){
  const F=S.flip,cats=F.cats||[],notes=Object.values(d.notes||{}).filter(Boolean);
  const kc=d.kaspiCategory||{};
  const src=d.source==='kaspi'?`Kaspi ${d.kaspiCode?`<a class="gc-link" href="${esc(d.sourceUrl||('https://kaspi.kz/shop/p/-'+d.kaspiCode+'/'))}" target="_blank" rel="noopener">${esc(d.kaspiCode)} ↗</a>`:''}`:d.source==='card'?`моя карточка WB → Kaspi (${esc(d.article||'')})`:'введено вручную';
  const chars=(d.characteristics||[]).map((c,i)=>`<div class="gc-flip-char"><input class="gc-in" data-flip-char="${i}" data-k="name" value="${esc(c.name)}" placeholder="Название"><input class="gc-in" data-flip-char="${i}" data-k="value" value="${esc(c.value)}" placeholder="Значение"><button class="gc-btn sm danger" data-act="flip-char-rm" data-idx="${i}" title="Удалить">×</button></div>`).join('');
  const sheet=d.copyright&&((S.settings&&S.settings.copyrightImage)||'/cards-copyright.jpg?v=2');
  const tiles=(d.images||[]).map((u,i)=>`<div class="gc-ph hasg" draggable="true" data-fidx="${i}"><img src="${esc(u)}" alt="" loading="lazy"><span class="n">${i+1}</span>${i===0?'<span class="cover" style="top:auto;bottom:6px">ОБЛОЖКА</span>':''}<button class="x" data-act="flip-photo-rm" data-idx="${i}" title="Удалить">×</button>${isBlobUrl(u)?'':'<span class="gc-flip-badge" title="Будет скачано, сконвертировано в JPG и загружено в Vercel Blob перед предпросмотром">не в Blob</span>'}${gptTile(i)}</div>`).join('');
  const sheetTile=sheet?`<div class="gc-ph lock" title="Лист «Авторское право» — последнее фото. Выключается галочкой ниже."><img src="${esc(sheet)}" alt=""><span class="lockbadge">🔒 Авторское право</span></div>`:'';
  const dup=d.duplicates;
  const dupHtml=!dup?'<div class="gc-flip-pre">Ещё не проверено.</div>':`
    ${dup.mine.length?`<div class="gc-note err" style="margin-top:6px"><b>Уже есть у вас на Flip — новую карточку не создавайте:</b><ul style="margin:6px 0 0 18px;padding:0">${dup.mine.map(m=>`<li>${esc(m.title||'товар')} — ${esc(m.how)} (${esc(m.from)})${m.url?` <a class="gc-link" href="${esc(m.url)}" target="_blank" rel="noopener">открыть на Flip ↗</a>`:''}</li>`).join('')}</ul></div>`:''}
    ${dup.catalog.length?`<div class="gc-note warn" style="margin-top:6px"><b>Похоже, товар уже есть в каталоге Flip</b> (поиск на витрине flip.kz по ${esc([...new Set(dup.catalog.map(c=>c.query))].join(', '))} — проверьте, то ли это издание):<div style="display:grid;gap:6px;margin-top:6px">${dup.catalog.map(c=>`<div class="gc-row" style="flex-wrap:nowrap">${c.image?`<img src="${esc(c.image)}" style="width:36px;height:48px;object-fit:cover;border-radius:6px" alt="">`:''}<a class="gc-link" href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.title||('Товар '+c.produceId))} ↗</a></div>`).join('')}</div><div style="margin-top:6px">Привязать своё предложение к существующей карточке можно будет, если API Flip это позволяет — выясним по диагностике методов.</div></div>`:''}
    ${dup.drafts&&dup.drafts.length?`<div class="gc-note warn" style="margin-top:6px">Тот же артикул/штрихкод в других черновиках: ${dup.drafts.map(x=>`<a class="gc-link" href="#" data-act="flip-edit" data-id="${esc(x.id)}">${esc(x.title||x.article)}</a>`).join(', ')}</div>`:''}
    ${!dup.mine.length&&!dup.catalog.length&&!(dup.drafts||[]).length?'<div class="gc-note ok" style="margin-top:6px">Совпадений не найдено.</div>':''}
    ${dup.errors&&dup.errors.length?`<div class="gc-flip-pre" style="margin-top:6px">Не проверено: ${esc(dup.errors.join('; '))}</div>`:''}
    <div class="gc-flip-pre" style="margin-top:4px">Проверено ${esc(fmt(dup.checkedAt))}. «У вас на Flip» ищется по заказам и продажам из API — товар без продаж там не виден.</div>`;
  const pv=F.preview;
  const pvHtml=pv?`<div class="gc-card" id="gfPreview"><div class="gc-h">Предпросмотр для Flip</div>
    ${pv.errors.length?`<div class="gc-note err"><b>Исправьте:</b><ul style="margin:6px 0 0 18px;padding:0">${pv.errors.map(e=>`<li>${esc(e.message)}</li>`).join('')}</ul></div>`:'<div class="gc-note ok">Карточка заполнена.</div>'}
    ${pv.warnings.length?`<div class="gc-note warn" style="margin-top:6px"><ul style="margin:0 0 0 18px;padding:0">${pv.warnings.map(e=>`<li>${esc(e.message)}</li>`).join('')}</ul></div>`:''}
    <div class="gc-pv" style="margin-top:10px"><div>${pv.payload.images[0]?`<img class="gc-pv-cover" src="${esc(pv.payload.images[0])}" alt="">`:'<div class="gc-pv-cover"></div>'}<div class="gc-pv-th">${pv.payload.images.slice(1).map(u=>`<img src="${esc(u)}" alt="" loading="lazy">`).join('')}</div><div class="gc-flip-pre" style="margin-top:6px">${pv.payload.images.length} фото${d.copyright?', последнее — «Авторское право»':''}</div></div>
      <div><div class="gc-flip-pre">${esc(pv.payload.category||'Категория Flip')} · ${esc(pv.payload.article||'')}</div><h2 style="margin:6px 0 4px;font-size:22px;line-height:1.25">${esc(pv.payload.title)}</h2><div style="color:var(--muted);margin-bottom:10px">${esc(pv.payload.brand||'')}</div><div style="font-size:26px;font-weight:900;margin-bottom:14px">${esc(money(pv.payload.price))}</div>
      <div class="gc-kv" style="margin-bottom:12px">${pv.payload.barcode?`<div>Штрихкод</div><div>${esc(pv.payload.barcode)}</div>`:''}${pv.payload.isbn?`<div>ISBN</div><div>${esc(pv.payload.isbn)}</div>`:''}${pv.payload.characteristics.map(c=>`<div>${esc(c.name)}</div><div>${esc(c.value)}</div>`).join('')}</div>
      <div class="gc-desc">${esc(pv.payload.description)}</div></div></div>
    <details style="margin-top:10px"><summary style="cursor:pointer;font-weight:800">Данные для Flip (JSON)</summary><pre class="gc-json" style="margin-top:8px">${esc(JSON.stringify(pv.payload,null,2))}</pre><div class="gc-flip-pre">Формат запроса к Flip будет подтверждён после диагностики методов.</div></details>
    <div class="gc-row" style="margin-top:10px"><button class="gc-btn green" data-act="flip-submit" disabled title="${esc(pv.submit&&pv.submit.reason||'')}">🚀 Отправить на Flip</button><span class="gc-flip-pre" style="flex:1">${esc(pv.submit&&pv.submit.reason||'')}</span></div></div>`:'';
  return `<div class="gc-row" style="margin-bottom:4px"><button class="gc-btn" data-act="flip-back">← К черновикам</button><b style="margin-right:auto;font-size:16px">${esc(d.title||'Черновик Flip')}</b>${flipPill(d.status)}<button class="gc-btn danger" data-act="flip-delete" data-id="${esc(d.id)}">🗑 Удалить</button></div>
    ${d.status==='error'&&d.error?`<div class="gc-note err"><b>Flip вернул ошибку:</b> ${esc(d.error)}</div>`:''}
    ${notes.map(t=>`<div class="gc-note warn">${esc(t)}</div>`).join('')}
    <div class="gc-flip-editor"><div class="gc-flip-stack">
      <div class="gc-card gc-flip-fields">
        <div class="gc-flip-pre">Источник: ${src}${kc.title?` · категория Kaspi: ${esc([...(kc.path||[]).filter(x=>x!==kc.title),kc.title].join(' / '))}`:''}</div>
        <div class="gc-f"><label>Название <span style="font-weight:500">(${esc((d.title||'').length)})</span></label><input class="gc-in${d.title?'':' gc-miss'}" data-flip="title" value="${esc(d.title)}"></div>
        <div class="gc-f"><label>Описание</label><textarea class="gc-ta${d.description?'':' gc-miss'}" data-flip="description" style="min-height:150px">${esc(d.description)}</textarea></div>
        <div class="gc-attrs"><div class="gc-f"><label>Бренд / издательство</label><input class="gc-in" data-flip="brand" value="${esc(d.brand)}"></div>
          <div class="gc-f"><label>Категория Flip *</label><input class="gc-in${d.category?'':' gc-miss'}" data-flip="category" list="gfCats" value="${esc(d.category)}" placeholder="Например: Художественная литература"><datalist id="gfCats">${cats.map(c=>`<option value="${esc(c.title)}"></option>`).join('')}</datalist><div class="hint">${d.category&&CAT_BY[d.categoryBy]?esc(CAT_BY[d.categoryBy]):'Выбор запомнится и подставится для этой категории Kaspi.'}</div></div></div>
        <div class="gc-attrs"><div class="gc-f"><label>Мой артикул *</label><div class="gc-row" style="flex-wrap:nowrap"><input class="gc-in${d.article?'':' gc-miss'}" data-flip="article" value="${esc(d.article)}" placeholder="KITAPENT00001"><button class="gc-btn sm" data-act="flip-price" title="Цена артикула из «Прайс KASPI» (N) + наценка Flip" ${F.busy?'disabled':''}>${F.busy==='price'?'<span class="gc-spin"></span>':'₸'} Цена из прайса</button></div></div>
          <div class="gc-f"><label>Цена Flip, ₸ *</label><input class="gc-in${Number(d.price)>0?'':' gc-miss'}" type="number" min="1" step="1" data-flip="price" value="${esc(d.price==null?'':d.price)}"><div class="hint">${d.basePrice?`«Прайс KASPI» (N): ${esc(money(d.basePrice))}, наценка ${esc(d.markupPercent||0)} %`:'Цена в «Прайс KASPI» не найдена'}${d.priceBy==='manual'?' · изменена вручную':''}</div></div></div>
        <div class="gc-attrs"><div class="gc-f"><label>Штрихкод</label><input class="gc-in" data-flip="barcode" value="${esc(d.barcode)}" inputmode="numeric"></div><div class="gc-f"><label>ISBN</label><input class="gc-in" data-flip="isbn" value="${esc(d.isbn)}"></div></div>
      </div>
      <div class="gc-card"><div class="gc-row" style="margin-bottom:8px"><div class="gc-h" style="margin:0;margin-right:auto">Характеристики Flip (${(d.characteristics||[]).length})</div><button class="gc-btn sm" data-act="flip-char-add">＋ Добавить</button></div>${chars||'<div class="gc-flip-pre">Нет характеристик.</div>'}</div>
      <div class="gc-card"><div class="gc-row" style="margin-bottom:8px"><div class="gc-h" style="margin:0">Фото (${(d.images||[]).length}${sheet?' + лист':''})</div><span class="gc-flip-pre">Перетащите, чтобы поменять порядок. Первое — обложка. Перед предпросмотром фото конвертируются в JPG и загружаются в Vercel Blob.</span></div>
        <div class="gc-photos" id="gfPhotos">${tiles}${sheetTile}</div>
        ${readyHtml()}
        <div class="gc-row" style="margin-top:8px;flex-wrap:nowrap"><input class="gc-in" id="gfPhotoUrl" placeholder="https://… ссылка на фото"><button class="gc-btn sm" data-act="flip-photo-add">＋ Фото по ссылке</button></div>
        <label class="gc-row" style="justify-content:flex-start;margin-top:8px"><input type="checkbox" data-flip="copyright" ${d.copyright?'checked':''}> Лист «Авторское право» последним фото</label></div>
      <div class="gc-card"><div class="gc-row" style="margin-bottom:6px"><div class="gc-h" style="margin:0;margin-right:auto">Есть ли товар на Flip</div><button class="gc-btn sm" data-act="flip-dups" ${F.busy?'disabled':''}>${F.busy==='dups'?'<span class="gc-spin"></span> Проверяем…':'Проверить дубли'}</button></div>
        <div class="gc-flip-pre">По штрихкоду/ISBN и артикулу: у вас на Flip и в каталоге Flip.</div>${dupHtml}</div>
      ${pvHtml}
    </div>
    <div class="gc-card gc-flip-preview"><b>Как увидит покупатель</b><div style="margin-top:12px">${d.images&&d.images[0]?`<img src="${esc(d.images[0])}" alt="">`:''}</div><h3 style="margin:10px 0 4px">${esc(d.title||'Название товара')}</h3><div class="gc-flip-pre">${esc(d.brand||'Бренд')} · ${esc(d.category||'Категория Flip')}</div><div style="font-size:22px;font-weight:900;margin:8px 0">${esc(money(d.price))}</div><p class="gc-flip-pre">Артикул: ${esc(d.article||'—')}<br>Штрихкод: ${esc(d.barcode||'—')} · ISBN: ${esc(d.isbn||'—')}</p><div class="gc-desc" style="max-height:260px;overflow:auto;font-size:13px">${esc(d.description||'Описание товара')}</div></div></div>`;
}

function flipBar(){
  const d=S.flip.draft,b=S.flip.busy;
  return `<div class="gc-bar-in"><button class="gc-btn" data-act="flip-back">← К черновикам</button><span class="sp"></span>
    <button class="gc-btn" data-act="flip-save" ${b?'disabled':''}>${b==='save'?'<span class="gc-spin"></span>':'💾'} Сохранить</button>
    <button class="gc-btn green" data-act="flip-preview" ${b?'disabled':''}>${b==='preview'?`<span class="gc-spin"></span> ${esc(S.flip.step||'')}`:'👁 Предпросмотр'}</button>
    <button class="gc-btn" data-act="flip-submit" disabled title="${esc((S.flip.data&&S.flip.data.flipApi&&S.flip.data.flipApi.reason)||'')}">🚀 Отправить на Flip</button></div>`;
}

const flipEditable=d=>({title:d.title,description:d.description,brand:d.brand,category:d.category,characteristics:d.characteristics,images:d.images,article:d.article,isbn:d.isbn,barcode:d.barcode,price:d.price,copyright:d.copyright});
function flipDirty(){const d=S.flip.draft;return Boolean(d)&&JSON.stringify(flipEditable(d))!==S.flip.draftOrig}
function setFlipDraft(d){S.flip.draft=d?JSON.parse(JSON.stringify(d)):null;S.flip.draftOrig=d?JSON.stringify(flipEditable(d)):'';}

async function openFlipDraft(id){
  const F=S.flip;F.preview=null;F.busy='';
  try{const r=await api('flip-get',{params:{id},timeout:20000});setFlipDraft(r.draft);if(!S.settings)await loadSettings();render();loadFlipCats()}catch(e){notice(e.message,'err')}
}

async function saveFlip(quiet=false){
  const d=S.flip.draft;if(!d)return false;S.flip.busy='save';renderBar();
  try{const r=await api('flip-save-draft',{body:{id:d.id,patch:flipEditable(d)},label:'Сохранение черновика Flip'});setFlipDraft(r.draft);if(!quiet)notice('Черновик сохранён','ok');S.flip.cats=null;loadFlipCats();return true}
  catch(e){notice(e.message,'err');return false}
  finally{S.flip.busy='';renderBody();renderBar()}
}

async function flipPreview(){
  const F=S.flip;if(!F.draft)return;
  if(flipDirty()&&!(await saveFlip(true)))return;
  F.busy='preview';F.preview=null;
  try{
    for(let i=0;i<15;i++){
      const left=F.draft.images.filter(u=>!isBlobUrl(u)).length;if(!left)break;
      F.step=`Фото → Blob: осталось ${left}`;renderBar();
      const r=await api('flip-photos',{body:{id:F.draft.id},timeout:45000,label:'Подготовка фото'});setFlipDraft(r.draft);renderBody();
      if(r.errors&&r.errors.length)notice(`Фото не подготовлено: ${r.errors[0].error}`,'warn');
      if(!r.converted)break;
    }
    F.step='Проверка';renderBar();
    F.preview=await api('flip-preview',{body:{id:F.draft.id},timeout:30000,label:'Предпросмотр'});
  }catch(e){notice(e.message,'err')}
  finally{F.busy='';F.step='';renderBody();renderBar();const el=$('#gfPreview');if(el)el.scrollIntoView({behavior:'smooth',block:'start'})}
}

async function flipFromKaspi(){
  const F=S.flip,ta=$('#gfUrls');F.urls=ta?ta.value:F.urls||'';
  const urls=[...new Set(String(F.urls).split('\n').map(s=>s.trim()).filter(Boolean))];
  if(!urls.length){notice('Вставьте ссылку или код товара Kaspi','warn');return}
  if(urls.length>10){notice('За раз — до 10 ссылок','warn');return}
  F.busy='kaspi';F.batch=urls.map(url=>({url,state:'wait'}));renderBody();
  const ok=[];
  for(const x of F.batch){
    x.state='run';renderBody();
    try{const r=await api('flip-from-kaspi',{body:{url:x.url},timeout:58000,label:'Карточка Kaspi'});x.state='ok';x.id=r.draft.id;x.msg=r.existing?'Черновик уже был — открыт существующий':`${r.draft.title} · характеристик ${r.draft.characteristics.length} · фото ${r.draft.images.length}`;ok.push(r.draft)}
    catch(e){x.state='err';x.msg=e.message;x.manual=['kaspi_unavailable','kaspi_parse','step_timeout'].includes(e.code)||/сервер не ответил/.test(e.message)}
    renderBody();
  }
  F.busy='';F.urls=F.batch.filter(x=>x.state==='err').map(x=>x.url).join('\n');
  await loadFlipData();
  if(ok.length===1&&F.batch.length===1){F.batch=null;openFlipDraft(ok[0].id)}else renderBody();
}

function flipManualModal(url='',error='',kind='flip'){
  const wbm=kind==='wb';
  const m=document.createElement('div');m.className='gc-modal';m.innerHTML=`<div class="gc-modal-box">
    <div class="gc-row"><b style="font-size:18px;margin-right:auto">Черновик ${wbm?'WB':'Flip'} вручную</b><button class="gc-btn sm" data-close>✕</button></div>
    ${error?`<div class="gc-note err">${esc(error)}</div>`:'<div class="gc-note info">Скопируйте данные со страницы товара Kaspi. Артикул и цена подставятся из «Прайс KASPI», если найдутся.</div>'}
    <div class="gc-f"><label>Ссылка или код Kaspi</label><input class="gc-in" id="gmfUrl" value="${esc(url)}"></div>
    <div class="gc-f"><label>Название *</label><input class="gc-in" id="gmfTitle"></div>
    <div class="gc-grid"><div class="gc-f"><label>Бренд / издательство</label><input class="gc-in" id="gmfBrand"></div><div class="gc-f"><label>Категория Kaspi</label><input class="gc-in" id="gmfCat" placeholder="Художественная литература"></div>
      <div class="gc-f"><label>Мой артикул</label><input class="gc-in" id="gmfArticle" placeholder="KITAPENT…"></div><div class="gc-f"><label>ISBN / штрихкод</label><input class="gc-in" id="gmfIsbn"></div></div>
    <div class="gc-f"><label>Описание</label><textarea class="gc-ta" id="gmfDesc" style="min-height:110px"></textarea></div>
    <div class="gc-f"><label>Характеристики (по одной в строке: «Название: значение»)</label><textarea class="gc-ta" id="gmfChars" style="min-height:90px"></textarea></div>
    <div class="gc-f"><label>Ссылки на фото (по одной в строке)</label><textarea class="gc-ta" id="gmfImgs" style="min-height:70px" placeholder="https://resources.cdn-kaspi.kz/img/m/p/…jpg"></textarea></div>
    <div id="gmfMsg"></div>
    <div class="gc-row" style="justify-content:flex-end"><button class="gc-btn" data-close>Отмена</button><button class="gc-btn green" id="gmfGo">Создать черновик</button></div></div>`;
  document.body.appendChild(m);
  $('#gmfGo',m).onclick=async()=>{
    const btn=$('#gmfGo',m);btn.disabled=true;btn.innerHTML='<span class="gc-spin"></span> Создаём…';
    const v=id=>$(id,m).value;const code=v('#gmfIsbn').replace(/\D/g,'');
    try{const r=await api(wbm?'kwb-manual':'flip-manual',{label:'Черновик вручную',timeout:45000,body:{sourceUrl:v('#gmfUrl').trim(),title:v('#gmfTitle'),brand:v('#gmfBrand'),kaspiCategory:v('#gmfCat'),article:v('#gmfArticle'),
      isbn:/^97[89]/.test(code)?v('#gmfIsbn').trim():'',barcode:/^97[89]/.test(code)?'':v('#gmfIsbn').trim(),description:v('#gmfDesc'),characteristics:v('#gmfChars'),images:v('#gmfImgs').split('\n').map(s=>s.trim()).filter(Boolean)}});
      m.remove();if(wbm){await loadWbData();openWbDraft(r.draft.id)}else{await loadFlipData();openFlipDraft(r.draft.id)}}
    catch(e){btn.disabled=false;btn.textContent='Создать черновик';$('#gmfMsg',m).innerHTML=`<div class="gc-note err">${esc(e.message)}</div>`}
  };
  m.addEventListener('click',e=>{if(e.target===m||e.target.closest('[data-close]'))m.remove()});
}

async function flipProbe(){
  const F=S.flip;F.probe={running:true,part:1,parts:2,results:[]};renderBody();
  try{
    for(let part=1;part<=F.probe.parts;part++){
      F.probe.part=part;renderBody();
      const r=await api('flip-probe-catalog',{params:{part},timeout:60000,label:'Проверка методов Flip'});
      if(r.ok===false){F.probe.error=r.error;break}
      F.probe.results.push(...(r.results||[]));F.probe.parts=r.parts||F.probe.parts;
    }
  }catch(e){F.probe.error=e.message}
  F.probe.running=false;renderBody();
}

function bindFlipDnD(){
  const box=$('#gfPhotos');if(!box||box.dataset.dnd)return;box.dataset.dnd='1';let from=-1;
  box.addEventListener('dragstart',e=>{const ph=e.target.closest('.gc-ph[data-fidx]');if(!ph){e.preventDefault();return}from=Number(ph.dataset.fidx);ph.classList.add('drag');try{e.dataTransfer.setData('text/plain',String(from))}catch{}});
  box.addEventListener('dragover',e=>{const ph=e.target.closest('.gc-ph[data-fidx]');if(!ph||from<0)return;e.preventDefault();box.querySelectorAll('.over').forEach(x=>x.classList.remove('over'));ph.classList.add('over')});
  box.addEventListener('drop',e=>{const ph=e.target.closest('.gc-ph[data-fidx]');if(!ph||from<0)return;e.preventDefault();const to=Number(ph.dataset.fidx),a=S.flip.draft.images;const [x]=a.splice(from,1);a.splice(to,0,x);from=-1;renderBody()});
  box.addEventListener('dragend',()=>{from=-1;box.querySelectorAll('.drag,.over').forEach(x=>x.classList.remove('drag','over'))});
}

async function flipClick(act,t,e){
  const F=S.flip,id=t.dataset.id;
  switch(act){
    case 'flip-section':{const unsaved=(S.section==='flip'&&F.draft&&flipDirty())||(S.section==='wb'&&S.wb.draft&&wbDirty());if(unsaved&&!confirm('Есть несохранённые изменения. Выйти без сохранения?'))return true;const sec=t.dataset.section;S.section=sec==='flip'||sec==='wb'?sec:'kaspi';setFlipDraft(null);F.preview=null;setWbDraft(null);S.wb.preview=null;S.wb.subjList=null;render();loadList();return true}
    case 'flip-reload':F.data=null;renderBody();loadFlipData();return true;
    case 'flip-tab':F.tab=t.dataset.tab;renderBody();return true;
    case 'flip-from-kaspi':flipFromKaspi();return true;
    case 'flip-manual':flipManualModal(t.dataset.url||'',t.dataset.url?((F.batch||[]).find(x=>x.url===t.dataset.url)||{}).msg||'':'');return true;
    case 'flip-select-all':((F.data&&F.data.sources)||[]).filter(x=>!x.draftId).forEach(x=>F.selected.add(x.id));renderBody();return true;
    case 'flip-create-selected':{const sourceIds=[...F.selected];if(!sourceIds.length)return true;F.busy='cards';renderBody();
      try{const r=await api('flip-create-drafts',{body:{sourceIds},timeout:58000,label:'Черновики из карточек'});F.selected.clear();
        notice(`Создано черновиков: ${r.created.length}${r.skipped.length?`, пропущено: ${r.skipped.length} (${r.skipped[0].reason})`:''}`,r.created.length?'ok':'warn');
        await loadFlipData();if(r.created.length===1){F.busy='';openFlipDraft(r.created[0].id);return true}}
      catch(err){notice(err.message,'err')}F.busy='';renderBody();return true}
    case 'flip-edit':e.preventDefault();openFlipDraft(id);return true;
    case 'flip-back':if(flipDirty()&&!confirm('Есть несохранённые изменения. Выйти без сохранения?'))return true;setFlipDraft(null);F.preview=null;render();loadFlipData();return true;
    case 'flip-save':saveFlip();return true;
    case 'flip-preview':flipPreview();return true;
    case 'flip-submit':{const pv=F.preview;if(!pv||!pv.previewHash){notice('Сначала откройте предпросмотр','warn');return true}
      if(!confirm(`Отправить карточку «${F.draft.title}» на Flip?`))return true;
      try{await api('flip-submit',{body:{id:F.draft.id,confirm:true,previewHash:pv.previewHash},timeout:45000,label:'Отправка на Flip'});notice('Отправлено на Flip','ok');openFlipDraft(F.draft.id)}catch(err){notice(err.message,err.code==='flip_api_unconfirmed'?'warn':'err')}return true}
    case 'flip-delete':if(!confirm('Удалить черновик Flip? На Flip ничего не удаляется.'))return true;try{await api('flip-delete-draft',{body:{id}});setFlipDraft(null);F.preview=null;notice('Черновик удалён','ok');render();loadFlipData()}catch(err){notice(err.message,'err')}return true;
    case 'flip-price':{const d=F.draft;F.busy='price';renderBody();try{const r=await api('flip-price',{body:{id:d.id,article:d.article},label:'Цена из прайса'});d.article=r.article;d.basePrice=r.basePrice;d.markupPercent=r.markupPercent;d.price=r.price;d.priceBy='sheet';notice(`Цена: ${money(r.price)} (N ${money(r.basePrice)} + ${r.markupPercent} %) — сохраните черновик`,'ok')}catch(err){notice(err.message,'err')}F.busy='';renderBody();renderBar();return true}
    case 'flip-dups':{if(flipDirty()&&!(await saveFlip(true)))return true;F.busy='dups';renderBody();try{const r=await api('flip-duplicates',{body:{id:F.draft.id},timeout:45000,label:'Проверка дублей'});setFlipDraft(r.draft)}catch(err){notice(err.message,'err')}F.busy='';renderBody();renderBar();return true}
    case 'flip-char-add':F.draft.characteristics.push({name:'',value:''});renderBody();return true;
    case 'flip-char-rm':F.draft.characteristics.splice(Number(t.dataset.idx),1);renderBody();return true;
    case 'flip-photo-rm':F.draft.images.splice(Number(t.dataset.idx),1);renderBody();return true;
    case 'flip-photo-add':{const input=$('#gfPhotoUrl'),url=String(input&&input.value||'').trim();if(!/^https:\/\//i.test(url)){notice('Нужна ссылка на фото, начинающаяся с https://','warn');return true}F.draft.images.push(url);renderBody();return true}
    case 'flip-save-settings':{const markupPercent=Number(($('#gfMarkup')||{}).value||0),copyright=Boolean(($('#gfCopyright')||{}).checked);try{await api('flip-save-settings',{body:{markupPercent,copyright}});await loadFlipData();notice('Настройки Flip сохранены','ok')}catch(err){notice(err.message,'err')}return true}
    case 'flip-bm':e.preventDefault();notice('Перетащите кнопку «📚 → Flip» на панель закладок, а нажимайте её на странице товара kaspi.kz','info');return true;
    case 'flip-probe':flipProbe();return true;
    case 'flip-probe-copy':{const text=JSON.stringify({checkedAt:new Date().toISOString(),results:(F.probe&&F.probe.results)||[]},null,2);try{await navigator.clipboard.writeText(text);notice('Результат скопирован — пришлите его разработчику','ok')}catch{notice('Не удалось скопировать — выделите текст в блоке «Форма ответов»','warn')}return true}
  }
  return false;
}

function flipInput(t){
  const d=S.flip.draft;
  if(t.id==='gfUrls'){S.flip.urls=t.value;return true}
  if(!d)return false;
  if(t.dataset.flipChar!=null){const c=d.characteristics[Number(t.dataset.flipChar)];if(c)c[t.dataset.k]=t.value;return true}
  return false;
}

function flipChange(t){
  return false;
}


// ---------- Kaspi → WB ----------
// Черновики Wildberries из товаров Kaspi: сервер — lib/cards/kaspi-wb-service.js (ops kwb-*), API WB — lib/cards/wb-content.js.
// Шаги после ссылки: kwb-from-kaspi (данные Kaspi + артикул и цена) → kwb-auto-subject (предмет WB) → kwb-autofill (AI-характеристики).
const WST={draft:['Черновик','muted'],sent:['Отправлено на WB','warn'],created:['Создана на WB','ok'],error:['Ошибка','err']};
const WTABS=[['all','Все'],['draft','Черновик'],['sent','Отправлено'],['created','Создана на WB'],['error','Ошибка']];
const SUBJ_BY={learned:'из вашего прошлого выбора для этой категории Kaspi',search:'совпадает с категорией Kaspi',ai:'подобран AI — проверьте',similar:'похож по названию — проверьте',manual:'выбран вручную'};
const WB_TITLE_MAX=60;
const WB_DIMS=[['length','Длина, см'],['width','Ширина, см'],['height','Высота, см'],['weightBrutto','Вес, кг']];
const DIMS_BY={kaspi:'с Kaspi',ai:'оценка AI',manual:'вручную'};
const CUR_SIGN={KZT:'₸',RUB:'₽'};
function wbPill(s){const x=WST[s]||[s,'muted'];return `<span class="gc-pill ${x[1]}">${esc(x[0])}</span>`}
const wbLocked=d=>Boolean(d)&&(d.status==='sent'||d.status==='created');
const wbUrl=nm=>`https://www.wildberries.ru/catalog/${encodeURIComponent(nm)}/detail.aspx`;
const filledN=list=>(list||[]).filter(c=>String(c.value||'').trim()).length;
function wbMoney(n,cur){if(n==null||n==='')return '—';return Number(n).toLocaleString('ru-RU')+' '+(CUR_SIGN[cur]||cur||'')}

async function loadWbData(){
  const W=S.wb;W.loading=true;W.error='';
  try{const [d,q]=await Promise.all([api('kwb-data',{timeout:30000,label:'Черновики WB'}),api('kwb-queue',{timeout:30000,label:'Очередь WB'}).catch(()=>null)]);W.data=d;if(q)W.queue=q}catch(e){W.error=e.message}
  finally{W.loading=false;if(S.view==='list'&&S.section==='wb'&&!W.draft)renderBody();if(W.queue&&W.queue.counts&&W.queue.counts.active&&!W.running)wbRunQueue()}
}

// ---------- очередь автодобавления ----------
// Страница вызывает kwb-auto-step подряд, пока в очереди есть работа (каждый вызов — шаги до ~55 с на сервере).
// Страницу можно закрыть: очередь продолжит Vercel Cron раз в 5 минут.
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const QICON={sent:'✅',ready:'🟢',attention:'⚠️',failed:'❌',skipped:'⏭'};
async function wbRunQueue(){
  const W=S.wb;if(W.running)return;W.running=true;W.queueError='';let errs=0;
  const paint=()=>{if(S.view==='list'&&S.section==='wb'&&!W.draft)renderBody()};paint();
  try{
    for(;;){
      let r;
      try{r=await api('kwb-auto-step',{body:{},timeout:80000,label:'Автодобавление'});errs=0}
      catch(e){errs++;W.queueError=e.message;paint();if(errs>=3)break;await sleep(5000);continue}
      W.queue=r;W.queueError='';paint();
      if(r.busy){await sleep(15000);continue}
      if(r.idle||!r.counts||!r.counts.active)break;
    }
  }finally{
    W.running=false;
    try{W.data=await api('kwb-data',{timeout:30000})}catch{}
    paint();
    const c=(W.queue&&W.queue.counts)||{};if(!W.queueError&&(c.sent||c.attention||c.failed||c.ready))notice(`Очередь WB: отправлено ${c.sent||0}, готово ${c.ready||0}, нужно поправить ${c.attention||0}, ошибок ${c.failed||0}`,c.attention||c.failed?'warn':'ok');
  }
}

async function wbEnqueue(urls){
  const W=S.wb;
  const list=[...new Set(urls.map(s=>String(s).trim()).filter(Boolean))];
  if(!list.length){notice('Вставьте ссылки или коды товаров Kaspi','warn');return false}
  if(list.length>100){notice('За раз — до 100 ссылок','warn');return false}
  W.busy='queue';renderBody();
  try{
    const r=await api('kwb-enqueue',{body:{urls:list},timeout:45000,label:'Очередь WB'});W.queue=r;
    const extra=[r.skipped&&r.skipped.length?`пропущено ${r.skipped.length} (${r.skipped[0].reason})`:'',r.invalid&&r.invalid.length?`не ссылки Kaspi: ${r.invalid.length}`:''].filter(Boolean).join(', ');
    notice(`В очереди: ${r.added}${extra?' · '+extra:''}`,r.added?'ok':'warn');
    if(r.added){W.urls=''}
    return true;
  }catch(e){notice(e.message,'err');return false}
  finally{W.busy='';renderBody();if(W.queue&&W.queue.counts&&W.queue.counts.active)wbRunQueue()}
}

function wbQueueHtml(){
  const W=S.wb,Q=W.queue;if(!Q||!Q.jobs||!Q.jobs.length)return W.queueError?`<div class="gc-card gc-note err">Очередь WB: ${esc(W.queueError)}</div>`:'';
  const c=Q.counts||{};
  const chips=[['active','в работе'],['sent','отправлено'],['ready','готово'],['attention','нужно поправить'],['failed','ошибки'],['skipped','пропущено']].filter(([k])=>c[k]).map(([k,t])=>`<span class="gc-pill ${k==='sent'||k==='ready'?'ok':k==='attention'?'warn':k==='failed'?'err':'muted'}">${esc(t)}: ${esc(c[k])}</span>`).join(' ');
  const rows=Q.jobs.slice(0,100).map(j=>`<div class="gc-q-row"><span>${j.active?(W.running?'<span class="gc-spin"></span>':'⏳'):QICON[j.stage]||'•'}</span><div style="min-width:0"><b class="gc-q-t">${esc(j.title||j.url)}</b><div style="font-size:12px;color:${j.stage==='failed'?'var(--red)':j.stage==='attention'?'#b54708':'var(--muted)'}">${esc(j.stageRu||'')}${j.message&&j.message!==j.stageRu?' — '+esc(j.message):''}</div></div><span class="gc-row" style="flex-wrap:nowrap;gap:4px">${j.draftId?`<button class="gc-btn sm" data-act="kwb-edit" data-id="${esc(j.draftId)}">Открыть</button>`:''}${['attention','failed','ready'].includes(j.stage)?`<button class="gc-btn sm" data-act="kwb-q-retry" data-id="${esc(j.id)}" ${W.running?'disabled':''}>${j.stage==='ready'?'Проверить снова':'Повторить'}</button>`:''}</span></div>`).join('');
  return `<div class="gc-card"><div class="gc-row"><b style="margin-right:auto">Автодобавление на WB</b>${W.running?'<span class="gc-pill warn"><span class="gc-spin" style="width:12px;height:12px"></span> идёт</span>':c.active?`<button class="gc-btn sm green" data-act="kwb-q-run">▶ Продолжить</button>`:''}<button class="gc-btn sm" data-act="kwb-q-clear" ${c.all>c.active?'':'disabled'}>Убрать завершённые</button></div>
    <div class="gc-row" style="margin:8px 0">${chips}</div>
    ${W.queueError?`<div class="gc-note err" style="margin-bottom:8px">${esc(W.queueError)}</div>`:''}
    <div class="gc-q-list">${rows}</div>
    <div class="gc-flip-pre" style="margin-top:8px">Каждая ссылка проходит: страница Kaspi → предмет WB → характеристики → название и описание → фото → проверка → отправка на WB. Пока эта страница открыта — работа идёт подряд; если закрыть, очередь продолжится на сервере раз в 5 минут.</div></div>`;
}

// /cards?wb-import=1: данные от закладки «→ WB» (postMessage с kaspi.kz) → черновик → предмет и характеристики.
function wbImportListen(){
  const q=new URLSearchParams(location.search);if(q.get('wb-import')!=='1')return false;
  q.delete('wb-import');try{history.replaceState(history.state,'','/cards'+(q.toString()?'?'+q:''))}catch{}
  S.section='wb';
  let done=false;
  const stop=setTimeout(()=>{if(!done){notice('Данные с Kaspi не пришли — нажмите закладку «→ WB» на странице товара ещё раз','warn');renderBody()}},60000);
  window.addEventListener('message',async e=>{
    if(!/^https:\/\/([a-z0-9-]+\.)*kaspi\.kz$/i.test(e.origin)||!e.data||e.data.type!=='gb-wb-import')return;
    try{e.source&&e.source.postMessage('gb-wb-received',e.origin)}catch{}
    if(done)return;done=true;clearTimeout(stop);
    const url=String(e.data.url||''),html=String(e.data.html||''),x={url,state:'run',msg:'Данные со страницы Kaspi получены — создаём черновик…'};
    S.wb.batch=[x];renderBody();
    try{
      const r=await api('kwb-from-kaspi',{body:{url,html},timeout:45000,label:'Черновик из Kaspi'});
      S.wb.batch=null;await loadWbData();
      if(r.existing&&['sent','created'].includes(r.draft.status)){notice('Этот товар уже отправлен на WB — открыт его черновик','info');openWbDraft(r.draft.id);return}
      // дальше — та же очередь, что и для ссылок: предмет, характеристики, фото и отправка без кнопок
      if(!(await wbEnqueue([url])))openWbDraft(r.draft.id);
    }catch(err){S.wb.batch=[{url,state:'err',msg:err.message,manual:true}];renderBody()}
  });
  return true;
}

function wbHtml(){
  const W=S.wb;
  if(W.draft)return flipSectionTabs()+wbDraftHtml(W.draft);
  const D=W.data||{},drafts=D.drafts||[],counts=D.counts||{},st=D.settings||{markupPercent:0,copyright:false,currency:'',rate:null,dims:{}},dims=st.dims||{};
  const relayOk=D.relay==='настроен',tokenOk=!D.wbApi||D.wbApi.configured!==false;
  const shown=W.tab==='all'?drafts:drafts.filter(d=>d.status===W.tab);
  const rows=shown.map(d=>`<div class="gc-flip-row" style="grid-template-columns:54px 1fr auto"><img class="gc-flip-thumb" src="${esc(d.preview||'')}" alt="" loading="lazy"><span><a class="gc-link" href="#" data-act="kwb-edit" data-id="${esc(d.id)}"><b>${esc(d.title||'Без названия')}</b></a><span class="gc-flip-pre">${esc(d.article||'артикул не указан')} · ${esc(money(d.price))}${d.subjectName?' · '+esc(d.subjectName):' · предмет не выбран'}${d.nmId?` · <a class="gc-link" href="${esc(wbUrl(d.nmId))}" target="_blank" rel="noopener">WB ${esc(d.nmId)} ↗</a>`:''}${d.photos===false?' · фото ещё не загружены':''}</span>${d.status==='error'&&d.error?`<span class="gc-flip-pre" style="color:var(--red)">${esc(d.error.slice(0,180))}</span>`:''}</span><span style="display:grid;gap:4px;justify-items:end">${wbPill(d.status)}<button class="gc-btn sm" data-act="kwb-edit" data-id="${esc(d.id)}">Открыть</button></span></div>`).join('');
  const tabs=`<div class="gc-tabs" style="margin:8px 0">${WTABS.map(([k,t])=>`<button class="gc-tab ${W.tab===k?'on':''}" data-act="kwb-tab" data-tab="${k}">${t}<small>${counts[k]!=null?counts[k]:''}</small></button>`).join('')}</div>`;
  const run=W.batch?`<div class="gc-card" style="padding:10px 12px;display:grid;gap:6px;margin-top:10px">${W.batch.map(x=>`<div style="display:flex;gap:8px;font-size:13px"><span style="width:18px">${x.state==='ok'?'✅':x.state==='err'?'❌':x.state==='run'?'<span class="gc-spin"></span>':'⏳'}</span><div><b>${esc(x.url)}</b>${x.msg?`<div style="color:${x.state==='err'?'var(--red)':'var(--muted)'}">${esc(x.msg)}</div>`:''}${x.state==='err'&&x.manual?`<div style="color:var(--muted);margin-top:4px">Откройте этот товар на Kaspi и нажмите закладку «🛍 → WB» — она возьмёт данные из вашего браузера.</div><button class="gc-btn sm" style="margin-top:4px" data-act="kwb-manual" data-url="${esc(x.url)}">Заполнить вручную</button>`:''}${x.id?` <button class="gc-btn sm" data-act="kwb-edit" data-id="${esc(x.id)}">Открыть</button>`:''}</div></div>`).join('')}</div>`:'';
  const cur=st.currency||'';
  const curOpts=[['','— выберите —'],['KZT','₸ тенге (KZT)'],['RUB','₽ рубли (RUB)']];if(cur&&!curOpts.some(o=>o[0]===cur))curOpts.push([cur,cur]);
  return flipSectionTabs()+`${tokenOk?'':`<div class="gc-card gc-note warn"><b>Токен WB не задан.</b> Создайте токен в кабинете продавца WB — <a class="gc-link" href="https://seller.wildberries.ru/supplier-settings/access-to-api" target="_blank" rel="noopener"><b>«Доступ к API» ↗</b></a> (создаёт владелец кабинета) — с категорией «Контент» и, по желанию, «Цены и скидки», чтобы валюта определялась сама. Добавьте его в Vercel → Settings → Environment Variables как <b>WB_CONTENT_TOKEN</b> и сделайте Redeploy. Без токена черновики создаются, но предмет, характеристики и отправка на WB недоступны.</div>`}
    ${W.error?`<div class="gc-card gc-note err">${esc(W.error)} <button class="gc-btn sm" data-act="kwb-reload">Повторить</button></div>`:''}
    ${wbQueueHtml()}
    <div class="gc-flip-grid">
      <div class="gc-flip-stack">
        <div class="gc-card"><b>Ссылки или коды товаров Kaspi</b>
          <div class="gc-f" style="margin-top:8px"><textarea class="gc-ta" id="gwUrls" style="min-height:110px" placeholder="https://kaspi.kz/shop/p/…-123456789/  — до 100, по одной в строке">${esc(W.urls)}</textarea>
          <div class="hint">${st.autoSend!==false?'Дальше всё само: артикул и цена из «Прайс KASPI», предмет WB, характеристики, название и описание, фото — и отправка на WB. Карточки с ошибками останутся черновиками с пометкой «Нужно поправить».':'Автоотправка выключена в настройках: карточки подготовятся и будут ждать кнопки «На WB».'}</div></div>
          ${D.kaspiWorker||relayOk?'':`<div class="gc-note warn" style="margin-top:8px">Нет ни воркера Kaspi (KASPI_WORKER_URL), ни ретранслятора — Kaspi не отдаст серверу страницы товаров. Используйте закладку «→ WB».</div>`}
          <div class="gc-row" style="justify-content:flex-end;margin-top:8px"><button class="gc-btn" data-act="kwb-manual">Заполнить вручную</button><button class="gc-btn green" data-act="kwb-enqueue" ${W.busy==='queue'?'disabled':''}>${W.busy==='queue'?'<span class="gc-spin"></span> Ставим в очередь…':st.autoSend!==false?'🚀 Добавить на WB':'Подготовить черновики'}</button></div>${run}</div>
        ${bookmarkletHtml('wb')}
      </div>
      <div class="gc-flip-stack">
        <div class="gc-card"><div class="gc-row"><b style="margin-right:auto">Черновики WB</b><button class="gc-btn sm" data-act="kwb-reload">↻</button></div>${tabs}${W.loading&&!W.data?'<div class="gc-empty"><span class="gc-spin"></span></div>':rows||'<div class="gc-empty">Черновиков пока нет.</div>'}</div>
        <div class="gc-card"><b>Настройки WB</b>
          <div class="gc-attrs" style="margin-top:10px"><div class="gc-f"><label>Наценка WB, %</label><input class="gc-in" type="number" min="0" max="500" step="1" id="gwMarkup" value="${esc(st.markupPercent||0)}"><div class="hint">Цена = «Прайс KASPI» (N) + наценка, вверх до 10 ₸. Для новых черновиков и кнопки «Цена из прайса».</div></div>
            <div class="gc-f"><label>Валюта цен в кабинете WB *</label><select class="gc-in" id="gwCurrency">${curOpts.map(([v,t])=>`<option value="${esc(v)}" ${v===cur?'selected':''}>${esc(t)}</option>`).join('')}</select><button class="gc-btn sm" data-act="kwb-currency" style="justify-self:start" ${tokenOk?'':'disabled'}>Определить по кабинету WB</button></div></div>
          <div class="gc-f" id="gwRateBox" style="margin-top:8px;display:${cur&&cur!=='KZT'?'grid':'none'}"><label id="gwRateL">Курс: ₸ за 1 ${esc(cur||'RUB')}</label><input class="gc-in" id="gwRate" inputmode="decimal" value="${esc(st.rate||'')}" placeholder="например 6.2"><div class="hint">Цена на WB = цена в ₸ ÷ курс, вверх до целого.</div></div>
          <div class="gc-flip-pre" style="margin-top:8px">Габариты и вес с упаковкой — у каждой карточки свои: с Kaspi, а если там их нет — оценка AI по типу товара. Их видно и можно поправить в черновике.</div>
          <label class="gc-row" style="justify-content:flex-start;margin-top:8px"><input type="checkbox" id="gwAutoSend" ${st.autoSend!==false?'checked':''}> Отправлять на WB автоматически, если в карточке нет ошибок</label>
          <label class="gc-row" style="justify-content:flex-start;margin-top:8px"><input type="checkbox" id="gwCopyright" ${st.copyright?'checked':''}> Лист «Авторское право» последним фото (для WB)</label>
          <button class="gc-btn" style="margin-top:10px" data-act="kwb-save-settings">Сохранить настройки</button></div>
      </div>
    </div>`;
}

function wbDraftHtml(d){
  const W=S.wb,lock=wbLocked(d),dis=lock?'disabled':'',b=W.busy;
  const st=(W.data&&W.data.settings)||{},cur=st.currency||'';
  const notes=Object.entries(d.notes||{}).filter(([k,v])=>v&&!(k==='wait'&&d.status!=='sent')).map(([,v])=>v);
  const kc=d.kaspiCategory||{},kpath=[...(kc.path||[]).filter(x=>x!==kc.title),kc.title].filter(Boolean).join(' / ');
  const src=d.kaspiCode?`Kaspi <a class="gc-link" href="${esc(d.sourceUrl||('https://kaspi.kz/shop/p/-'+d.kaspiCode+'/'))}" target="_blank" rel="noopener">${esc(d.kaspiCode)} ↗</a>`:'введено вручную';
  const req=d.chars.filter(c=>c.required),opt=d.chars.filter(c=>!c.required);
  const charRow=c=>{const v=String(c.value||'');return `<div class="gc-wb-char"><label title="${esc(c.name)}">${esc(c.name)}${c.required?' *':''}${c.unit?` <span style="font-weight:500">(${esc(c.unit)})</span>`:''}</label><input class="gc-in${c.required&&!v.trim()?' gc-miss':''}" data-kwb-char="${esc(c.id)}" value="${esc(v)}" ${c.type==='number'?'inputmode="decimal" placeholder="число"':c.maxCount>1?`placeholder="до ${esc(c.maxCount)} значений через ;"`:''} ${dis}></div>`};
  const charsHtml=!d.subjectId?'<div class="gc-flip-pre">Сначала выберите предмет WB — характеристики зависят от него.</div>':!d.chars.length?'<div class="gc-flip-pre">У предмета нет характеристик для заполнения.</div>':`${req.map(charRow).join('')}${opt.length?`<details ${req.length?'':'open'} style="margin-top:6px"><summary style="cursor:pointer;font-weight:700;font-size:13px">Необязательные (заполнено ${filledN(opt)} из ${opt.length})</summary><div style="margin-top:8px">${opt.map(charRow).join('')}</div></details>`:''}`;
  const subjList=W.subjList?(W.subjList.length?`<div class="gc-wb-subj">${W.subjList.map(s=>`<button class="gc-btn sm" data-act="kwb-subj-pick" data-sid="${esc(s.id)}" data-name="${esc(s.name)}" data-parent="${esc(s.parentName)}" ${b?'disabled':''}><span style="color:var(--muted);font-weight:500">${esc(s.parentName)} /</span> ${esc(s.name)}</button>`).join('')}</div>`:'<div class="gc-flip-pre" style="margin-top:6px">Ничего не найдено — попробуйте другое слово (например «литература», «книги»).</div>'):'';
  const sheet=d.copyright&&((S.settings&&S.settings.copyrightImage)||'/cards-copyright.jpg?v=2');
  const tiles=(d.images||[]).map((u,i)=>`<div class="gc-ph hasg" draggable="${lock?'false':'true'}" data-widx="${i}"><img src="${esc(u)}" alt="" loading="lazy"><span class="n">${i+1}</span>${i===0?'<span class="cover" style="top:auto;bottom:6px">ОБЛОЖКА</span>':''}${lock?'':`<button class="x" data-act="kwb-photo-rm" data-idx="${i}" title="Удалить">×</button>`}${isBlobUrl(u)?'':'<span class="gc-flip-badge" title="Перед предпросмотром фото скачается, станет JPG (не меньше 700×900) и загрузится в Vercel Blob">не в Blob</span>'}${gptTile(i,lock)}</div>`).join('');
  const sheetTile=sheet?`<div class="gc-ph lock" title="Лист «Авторское право» — последнее фото"><img src="${esc(sheet)}" alt=""><span class="lockbadge">🔒 Авторское право</span></div>`:'';
  const pv=W.preview;
  const pvPrice=pv&&pv.price?(pv.price.wb?(pv.price.currency==='KZT'?wbMoney(pv.price.wb,'KZT'):`${wbMoney(pv.price.wb,pv.price.currency)} (${money(pv.price.kzt)})`):'—'):'—';
  const pvCard=pv&&pv.payload&&pv.payload[0]&&pv.payload[0].variants[0];
  const pvHtml=pv?`<div class="gc-card" id="gwPreview"><div class="gc-h">Предпросмотр для WB</div>
    ${pv.errors.length?`<div class="gc-note err"><b>Нужно исправить:</b><ul style="margin:6px 0 0 18px;padding:0">${pv.errors.map(e=>`<li>${esc(e.message)}</li>`).join('')}</ul></div>`:'<div class="gc-note ok">Карточка готова к отправке на WB.</div>'}
    ${pv.warnings.length?`<div class="gc-note warn" style="margin-top:6px"><ul style="margin:0 0 0 18px;padding:0">${pv.warnings.map(e=>`<li>${esc(e.message)}</li>`).join('')}</ul></div>`:''}
    ${pvCard?`<div class="gc-pv" style="margin-top:10px"><div>${pv.photos[0]?`<img class="gc-pv-cover" src="${esc(pv.photos[0])}" alt="">`:'<div class="gc-pv-cover"></div>'}<div class="gc-pv-th">${pv.photos.slice(1).map(u=>`<img src="${esc(u)}" alt="" loading="lazy">`).join('')}</div><div class="gc-flip-pre" style="margin-top:6px">${pv.photos.length} фото — загрузятся на WB после создания карточки</div></div>
      <div><div class="gc-flip-pre">${esc(d.parentName?d.parentName+' / ':'')}${esc(d.subjectName||'Предмет WB')} · ${esc(pvCard.vendorCode||'')}</div><h2 style="margin:6px 0 4px;font-size:22px;line-height:1.25">${esc(pvCard.title)}</h2><div style="color:var(--muted);margin-bottom:10px">${esc(pvCard.brand||'')}</div><div style="font-size:26px;font-weight:900;margin-bottom:10px">${esc(pvPrice)}</div>
        <div class="gc-opts">${d.chars.filter(c=>String(c.value||'').trim()).map(c=>`<div>${esc(c.name)}</div><div>${esc(c.value)}</div>`).join('')}<div>Габариты</div><div>${esc(pvCard.dimensions.length)}×${esc(pvCard.dimensions.width)}×${esc(pvCard.dimensions.height)} см, ${esc(pvCard.dimensions.weightBrutto)} кг</div><div>Баркод</div><div>${esc((pvCard.sizes[0].skus||[])[0]||'WB создаст')}</div></div>
        <div class="gc-desc" style="margin-top:10px;max-height:240px;overflow:auto;font-size:13px">${esc(pvCard.description)}</div></div></div>`:''}
    <details style="margin-top:10px"><summary style="cursor:pointer;font-weight:800">Данные для WB (JSON, POST /content/v2/cards/upload)</summary><pre class="gc-json" style="margin-top:8px">${esc(JSON.stringify(pv.payload,null,2))}</pre></details>
    ${lock?'':`<div class="gc-row" style="margin-top:10px"><button class="gc-btn green" data-act="kwb-submit" ${pv.ready&&!b?'':'disabled'}>${b==='submit'?'<span class="gc-spin"></span>':'🚀'} Отправить на WB</button><span class="gc-flip-pre" style="flex:1">${pv.ready?'Создаст новую карточку в вашем кабинете WB. Существующие карточки не меняются.':'Исправьте ошибки выше и нажмите «Предпросмотр» снова.'}</span></div>`}</div>`:'';
  const statusHtml=d.status==='sent'?`<div class="gc-note warn"><b>Отправлено на WB</b> ${esc(fmt(d.submittedAt))}. WB создаёт карточку до 30 минут — статус проверяется автоматически каждые 15 минут. <button class="gc-btn sm" data-act="kwb-check" ${b?'disabled':''}>${b==='check'?'<span class="gc-spin"></span>':'↻'} Проверить статус</button></div>`
    :d.status==='created'?`<div class="gc-note ok"><b>Карточка создана на WB</b> · артикул WB <a class="gc-link" href="${esc(wbUrl(d.nmId))}" target="_blank" rel="noopener"><b>${esc(d.nmId)} ↗</b></a> · ${d.photosAt?'фото загружены':'фото ещё не загружены'}. Остатки и цены дальше — в кабинете WB.${d.photosAt?'':` <button class="gc-btn sm" data-act="kwb-check" ${b?'disabled':''}>${b==='check'?'<span class="gc-spin"></span>':'↻'} Загрузить фото</button>`}</div>`
    :d.status==='error'&&d.error?`<div class="gc-note err"><b>WB не создал карточку:</b> ${esc(d.error)}<div style="margin-top:4px">Исправьте поля, сохраните и отправьте снова.</div></div>`:'';
  const priceHint=`${d.basePrice?`«Прайс KASPI» (N): ${esc(money(d.basePrice))}, наценка ${esc(d.markupPercent||0)} %`:'Цена в «Прайс KASPI» не найдена'}${d.priceBy==='manual'?' · изменена вручную':''}${cur&&cur!=='KZT'&&st.rate&&Number(d.price)>0?` · на WB: ${esc(wbMoney(Math.ceil(Number(d.price)/st.rate),cur))}`:''}${cur?'':' · <b>валюта WB не выбрана</b> (настройки раздела)'}`;
  return `<div class="gc-row" style="margin-bottom:4px"><button class="gc-btn" data-act="kwb-back">← К черновикам</button><b style="margin-right:auto;font-size:16px">${esc(d.title||'Черновик WB')}</b>${wbPill(d.status)}<button class="gc-btn danger" data-act="kwb-delete" data-id="${esc(d.id)}">🗑 Удалить</button></div>
    ${statusHtml}
    ${notes.length?`<div class="gc-note warn">${notes.map(n=>`<div>• ${esc(n)}</div>`).join('')}</div>`:''}
    <div class="gc-flip-editor"><div class="gc-flip-stack">
      <div class="gc-card gc-flip-fields">
        <div class="gc-flip-pre">Источник: ${src}${kpath?` · категория Kaspi: ${esc(kpath)}`:''}</div>
        <div class="gc-f"><label>Название * <span id="gwTitleN" style="font-weight:500;${(d.title||'').length>WB_TITLE_MAX?'color:var(--red)':''}">(${esc((d.title||'').length)}/${WB_TITLE_MAX})</span></label><div class="gc-row" style="flex-wrap:nowrap"><input class="gc-in${d.title?'':' gc-miss'}" data-kwb="title" value="${esc(d.title)}" ${dis}>${lock?'':`<button class="gc-btn sm" data-act="kwb-ai-title" title="Название до 60 символов через AI" ${b?'disabled':''}>${b==='title'?'<span class="gc-spin"></span>':'✨'} AI</button>`}</div>${d.kaspi&&d.kaspi.title&&d.kaspi.title!==d.title?`<div class="hint">На Kaspi: ${esc(d.kaspi.title)}</div>`:''}</div>
        <div class="gc-f"><label>Описание * <span id="gwDescN" style="font-weight:500">(${esc((d.description||'').length)} симв.)</span></label><textarea class="gc-ta${d.description?'':' gc-miss'}" data-kwb="description" style="min-height:150px" ${dis}>${esc(d.description)}</textarea><div class="hint">Без ссылок и e-mail. Лимит WB зависит от предмета: 1000–5000 символов.</div></div>
        <div class="gc-attrs"><div class="gc-f"><label>Бренд / издательство</label><input class="gc-in" data-kwb="brand" value="${esc(d.brand)}" placeholder="без бренда" ${dis}>${d.kaspiBrand&&!d.brand?`<div class="hint">На Kaspi: ${esc(d.kaspiBrand)} — на WB такого бренда нет</div>`:''}</div>
          <div class="gc-f"><label>Артикул продавца *</label><div class="gc-row" style="flex-wrap:nowrap"><input class="gc-in${d.article?'':' gc-miss'}" data-kwb="article" value="${esc(d.article)}" placeholder="KITAPENT00001" ${dis}>${lock?'':`<button class="gc-btn sm" data-act="kwb-price" title="Цена артикула из «Прайс KASPI» (N) + наценка WB" ${b?'disabled':''}>${b==='price'?'<span class="gc-spin"></span>':'₸'} Цена из прайса</button>`}</div></div></div>
        <div class="gc-attrs"><div class="gc-f"><label>Цена, ₸ *</label><input class="gc-in${Number(d.price)>0?'':' gc-miss'}" type="number" min="1" step="1" data-kwb="price" value="${esc(d.price==null?'':d.price)}" ${dis}><div class="hint">${priceHint}</div></div>
          <div class="gc-f"><label>Штрихкод</label><input class="gc-in" data-kwb="barcode" value="${esc(d.barcode)}" inputmode="numeric" ${dis}><div class="hint">Для книг — ISBN-13 без дефисов. Пусто — WB создаст баркод сам.</div></div></div>
        <div class="gc-attrs"><div class="gc-f"><label>ISBN</label><input class="gc-in" data-kwb="isbn" value="${esc(d.isbn)}" ${dis}></div><div></div></div>
      </div>
      <div class="gc-card"><div class="gc-row" style="margin-bottom:6px"><div class="gc-h" style="margin:0;margin-right:auto">Предмет WB *</div>${lock||d.subjectId?'':`<button class="gc-btn sm" data-act="kwb-auto-subject" ${b?'disabled':''}>${b==='subject'?'<span class="gc-spin"></span> Подбираем…':'Подобрать автоматически'}</button>`}</div>
        ${d.subjectId?`<div><b>${esc(d.parentName?d.parentName+' / ':'')}${esc(d.subjectName)}</b> <span style="font-size:12px;color:var(--muted)">· ID ${esc(d.subjectId)}${SUBJ_BY[d.subjectBy]?' · '+esc(SUBJ_BY[d.subjectBy]):''}</span></div>`:'<div class="gc-note warn">Предмет WB не выбран</div>'}
        ${lock?'':`<div class="gc-row" style="margin-top:8px;flex-wrap:nowrap"><input class="gc-in" id="gwSubjQ" value="${esc(W.subjQ||kc.title||'')}" placeholder="Поиск предмета WB, например «Художественная литература»"><button class="gc-btn sm" data-act="kwb-subj-search" ${W.subjBusy?'disabled':''}>${W.subjBusy?'<span class="gc-spin"></span>':'Найти'}</button></div>${subjList}`}
        <div class="gc-flip-pre" style="margin-top:6px">Выбор запомнится и подставится для этой категории Kaspi.</div></div>
      <div class="gc-card"><div class="gc-row" style="margin-bottom:8px"><div class="gc-h" style="margin:0;margin-right:auto">Характеристики WB (${filledN(d.chars)} из ${d.chars.length})</div>${lock||!d.subjectId?'':`<button class="gc-btn sm" data-act="kwb-autofill" ${b?'disabled':''}>${b==='fill'?'<span class="gc-spin"></span> Заполняем…':'✨ Заполнить пустые (AI)'}</button>`}</div>${charsHtml}
        ${d.kaspiSpecs.length?`<details style="margin-top:10px"><summary style="cursor:pointer;font-weight:700;font-size:13px">Характеристики с Kaspi (${d.kaspiSpecs.length})</summary><div class="gc-opts" style="margin-top:8px">${d.kaspiSpecs.map(s=>`<div>${esc(s.name)}</div><div>${esc(s.value)}</div>`).join('')}</div></details>`:''}</div>
      <div class="gc-card"><div class="gc-row" style="margin-bottom:8px"><div class="gc-h" style="margin:0;margin-right:auto">Габариты и вес с упаковкой *</div>${d.dimsBy?`<span class="gc-pill ${d.dimsBy==='ai'?'warn':'muted'}">${esc(DIMS_BY[d.dimsBy]||d.dimsBy)}</span>`:''}${lock?'':`<button class="gc-btn sm" data-act="kwb-ai-dims" ${b?'disabled':''}>${b==='dims'?'<span class="gc-spin"></span>':'✨'} Оценить AI</button>`}</div><div class="gc-wb-dims">${WB_DIMS.map(([k,l])=>`<div class="gc-f"><label>${esc(l)}</label><input class="gc-in${Number(d.dims[k])>0?'':' gc-miss'}" inputmode="decimal" data-kwb-dim="${k}" value="${esc(d.dims[k]==null?'':d.dims[k])}" ${dis}></div>`).join('')}</div><div class="hint" style="font-size:12px;color:var(--muted);margin-top:6px">Длина, ширина, высота — целые сантиметры, вес — килограммы. WB сверяет их на складе.</div></div>
      <div class="gc-card"><div class="gc-row" style="margin-bottom:8px"><div class="gc-h" style="margin:0">Фото (${(d.images||[]).length}${sheet?' + лист':''})</div><span class="gc-flip-pre">Первое — обложка, порядок — перетаскиванием. На WB фото уходят после создания карточки, до 30 штук, не меньше 700×900.</span></div>
        <div class="gc-photos" id="gwPhotos">${tiles}${sheetTile}</div>
        ${readyHtml()}
        ${lock?'':`<div class="gc-row" style="margin-top:8px;flex-wrap:nowrap"><input class="gc-in" id="gwPhotoUrl" placeholder="https://… ссылка на фото"><button class="gc-btn sm" data-act="kwb-photo-add">＋ Фото по ссылке</button></div>
        <label class="gc-row" style="justify-content:flex-start;margin-top:8px"><input type="checkbox" data-kwb="copyright" ${d.copyright?'checked':''}> Лист «Авторское право» последним фото</label>`}</div>
      ${pvHtml}
    </div>
    <div class="gc-card gc-flip-preview"><b>Как увидит покупатель</b><div style="margin-top:12px">${d.images&&d.images[0]?`<img src="${esc(d.images[0])}" alt="">`:''}</div><h3 style="margin:10px 0 4px">${esc(d.title||'Название товара')}</h3><div class="gc-flip-pre">${esc(d.brand||'Бренд')} · ${esc(d.subjectName||'Предмет WB')}</div><div style="font-size:22px;font-weight:900;margin:8px 0">${esc(money(d.price))}</div><p class="gc-flip-pre">Артикул: ${esc(d.article||'—')}<br>Баркод: ${esc(d.barcode||'WB создаст')}${d.nmId?`<br>Артикул WB: ${esc(d.nmId)}`:''}</p><div class="gc-desc" style="max-height:260px;overflow:auto;font-size:13px">${esc(d.description||'Описание товара')}</div></div></div>`;
}

function wbBar(){
  const W=S.wb,d=W.draft,b=W.busy;
  if(wbLocked(d))return `<div class="gc-bar-in"><button class="gc-btn" data-act="kwb-back">← К черновикам</button><span class="sp"></span><button class="gc-btn green" data-act="kwb-check" ${b?'disabled':''}>${b==='check'?'<span class="gc-spin"></span>':'↻'} Проверить статус</button></div>`;
  const ready=W.preview&&W.preview.ready&&!wbDirty();
  return `<div class="gc-bar-in"><button class="gc-btn" data-act="kwb-back">← <span class="gc-lbl">К черновикам</span></button><span class="sp"></span>
    <button class="gc-btn" data-act="kwb-save" ${b?'disabled':''}>${b==='save'?'<span class="gc-spin"></span>':'💾'} <span class="gc-lbl">Сохранить</span></button>
    <button class="gc-btn green" data-act="kwb-preview" ${b?'disabled':''}>${b==='preview'?`<span class="gc-spin"></span> ${esc(W.step||'')}`:'👁 Предпросмотр'}</button>
    <button class="gc-btn violet" data-act="kwb-submit" ${ready&&!b?'':'disabled'} title="${ready?'Создать карточку на WB':'Сначала «Предпросмотр» без ошибок'}">${b==='submit'?'<span class="gc-spin"></span>':'🚀'} <span class="gc-lbl">На WB</span></button></div>`;
}

const wbEditable=d=>({title:d.title,description:d.description,brand:d.brand,article:d.article,isbn:d.isbn,barcode:d.barcode,price:d.price,chars:(d.chars||[]).map(c=>({id:c.id,value:c.value})),dims:d.dims,images:d.images,copyright:d.copyright});
function wbDirty(){const d=S.wb.draft;return Boolean(d)&&!wbLocked(d)&&JSON.stringify(wbEditable(d))!==S.wb.draftOrig}
function setWbDraft(d){S.wb.draft=d?JSON.parse(JSON.stringify(d)):null;S.wb.draftOrig=d?JSON.stringify(wbEditable(d)):''}

async function openWbDraft(id){
  const W=S.wb;W.preview=null;W.busy='';W.subjList=null;W.subjQ='';
  try{const r=await api('kwb-get',{params:{id},timeout:20000});setWbDraft(r.draft);if(!W.data)loadWbData();if(!S.settings)await loadSettings();render();const root=$('#gbCards');if(root)root.scrollTop=0}catch(e){notice(e.message,'err')}
}

async function saveWb(quiet=false){
  const d=S.wb.draft;if(!d)return false;S.wb.busy='save';renderBar();
  try{const r=await api('kwb-save',{body:{id:d.id,patch:wbEditable(d)},label:'Сохранение черновика WB'});setWbDraft(r.draft);if(!quiet)notice('Черновик сохранён','ok');return true}
  catch(e){notice(e.message,'err');return false}
  finally{S.wb.busy='';renderBody();renderBar()}
}

// Шаг с сохранением несохранённых правок: сервер берёт черновик из хранилища.
async function wbStep(busy,op,body,label,timeout=45000){
  const W=S.wb;if(wbDirty()&&!(await saveWb(true)))return null;
  W.busy=busy;W.preview=null;renderBody();renderBar();
  try{const r=await api(op,{body,timeout,label});if(r.draft)setWbDraft(r.draft);return r}
  catch(e){notice(e.message,'err');return null}
  finally{W.busy='';renderBody();renderBar()}
}

async function wbPreview(){
  const W=S.wb;if(!W.draft)return;
  if(wbDirty()&&!(await saveWb(true)))return;
  W.busy='preview';W.preview=null;
  try{
    for(let i=0;i<15;i++){
      const left=W.draft.images.filter(u=>!isBlobUrl(u)).length;if(!left)break;
      W.step=`Фото → Blob: осталось ${left}`;renderBar();
      const r=await api('kwb-photos',{body:{id:W.draft.id},timeout:45000,label:'Подготовка фото'});setWbDraft(r.draft);renderBody();
      if(r.errors&&r.errors.length)notice(`Фото не подготовлено: ${r.errors[0].error}`,'warn');
      if(!r.converted)break;
    }
    W.step='Проверка';renderBar();
    W.preview=await api('kwb-preview',{body:{id:W.draft.id},timeout:30000,label:'Предпросмотр'});
  }catch(e){notice(e.message,'err')}
  finally{W.busy='';W.step='';renderBody();renderBar();const el=$('#gwPreview');if(el)el.scrollIntoView({behavior:'smooth',block:'start'})}
}

async function wbSubmit(){
  const W=S.wb,d=W.draft;if(!d)return;
  if(wbDirty()||!W.preview||!W.preview.ready){notice('Сначала сохраните и нажмите «Предпросмотр» — без ошибок','warn');return}
  if(!confirm(`Создать карточку на Wildberries?\n\n${d.title}\nАртикул: ${d.article}\n\nОтменить создание нельзя — дальше карточка правится в кабинете WB.`))return;
  W.busy='submit';renderBody();renderBar();
  try{const r=await api('kwb-submit',{body:{id:d.id},timeout:58000,label:'Отправка на WB'});setWbDraft(r.draft);W.preview=null;notice('Отправлено на WB. Карточка появится в течение 30 минут — статус проверится сам','ok')}
  catch(e){notice(e.message,'err');if(e.code==='wb_rejected'){try{setWbDraft((await api('kwb-get',{params:{id:d.id}})).draft)}catch{}}}
  finally{W.busy='';renderBody();renderBar()}
}

function bindWbDnD(){
  const box=$('#gwPhotos');if(!box||box.dataset.dnd||wbLocked(S.wb.draft))return;box.dataset.dnd='1';let from=-1;
  box.addEventListener('dragstart',e=>{const ph=e.target.closest('.gc-ph[data-widx]');if(!ph){e.preventDefault();return}from=Number(ph.dataset.widx);ph.classList.add('drag');try{e.dataTransfer.setData('text/plain',String(from))}catch{}});
  box.addEventListener('dragover',e=>{const ph=e.target.closest('.gc-ph[data-widx]');if(!ph||from<0)return;e.preventDefault();box.querySelectorAll('.over').forEach(x=>x.classList.remove('over'));ph.classList.add('over')});
  box.addEventListener('drop',e=>{const ph=e.target.closest('.gc-ph[data-widx]');if(!ph||from<0)return;e.preventDefault();const to=Number(ph.dataset.widx),a=S.wb.draft.images;const [x]=a.splice(from,1);a.splice(to,0,x);from=-1;S.wb.preview=null;renderBody();renderBar()});
  box.addEventListener('dragend',()=>{from=-1;box.querySelectorAll('.drag,.over').forEach(x=>x.classList.remove('drag','over'))});
}

async function wbClick(act,t,e){
  const W=S.wb,id=t.dataset.id,d=W.draft;
  switch(act){
    case 'kwb-reload':W.data=null;renderBody();loadWbData();return true;
    case 'kwb-tab':W.tab=t.dataset.tab;renderBody();return true;
    case 'kwb-enqueue':{const ta=$('#gwUrls');W.urls=ta?ta.value:W.urls||'';wbEnqueue(String(W.urls).split('\n'));return true}
    case 'kwb-q-run':wbRunQueue();return true;
    case 'kwb-q-retry':{try{W.queue=await api('kwb-queue-retry',{body:{id},label:'Повтор'})}catch(err){notice(err.message,'err');return true}renderBody();wbRunQueue();return true}
    case 'kwb-q-clear':{try{W.queue=await api('kwb-queue-clear',{body:{},label:'Очередь'})}catch(err){notice(err.message,'err')}renderBody();return true}
    case 'kwb-manual':flipManualModal(t.dataset.url||'',t.dataset.url?((W.batch||[]).find(x=>x.url===t.dataset.url)||{}).msg||'':'','wb');return true;
    case 'kwb-edit':e.preventDefault();openWbDraft(id);return true;
    case 'kwb-back':if(wbDirty()&&!confirm('Есть несохранённые изменения. Выйти без сохранения?'))return true;setWbDraft(null);W.preview=null;W.subjList=null;render();loadWbData();return true;
    case 'kwb-save':saveWb();return true;
    case 'kwb-preview':wbPreview();return true;
    case 'kwb-submit':wbSubmit();return true;
    case 'kwb-check':{if(!d)return true;W.busy='check';renderBody();renderBar();
      try{const r=await api('kwb-check',{body:{id:d.id},timeout:58000,label:'Статус WB'});setWbDraft(r.draft);const x=r.draft;
        notice(x.status==='created'?`Карточка создана на WB: ${x.nmId}${x.photosAt?', фото загружены':' — фото не загрузились, повторите'}`:x.status==='error'?`WB не создал карточку: ${x.error}`:'WB ещё создаёт карточку — проверим позже',x.status==='error'?'err':x.status==='created'?'ok':'info')}
      catch(err){notice(err.message,'err')}W.busy='';renderBody();renderBar();return true}
    case 'kwb-delete':if(!confirm(wbLocked(d)?'Удалить черновик с сайта? Карточка на WB останется.':'Удалить черновик WB? На WB ничего не удаляется.'))return true;try{await api('kwb-delete',{body:{id}});setWbDraft(null);W.preview=null;notice('Черновик удалён','ok');render();loadWbData()}catch(err){notice(err.message,'err')}return true;
    case 'kwb-price':{W.busy='price';renderBody();try{const r=await api('kwb-price',{body:{id:d.id,article:d.article},label:'Цена из прайса'});d.article=r.article;d.basePrice=r.basePrice;d.markupPercent=r.markupPercent;d.price=r.price;d.priceBy='sheet';W.preview=null;notice(`Цена: ${money(r.price)} (N ${money(r.basePrice)} + ${r.markupPercent} %) — сохраните черновик`,'ok')}catch(err){notice(err.message,'err')}W.busy='';renderBody();renderBar();return true}
    case 'kwb-ai-title':{W.busy='title';renderBody();try{const r=await api('kwb-ai-title',{body:{id:d.id},timeout:30000,label:'Название AI'});d.title=r.title;W.preview=null;notice('Название обновлено — проверьте и сохраните','ok')}catch(err){notice(err.message,'err')}W.busy='';renderBody();renderBar();return true}
    case 'kwb-auto-subject':{const r=await wbStep('subject','kwb-auto-subject',{id:d.id},'Предмет WB');if(!r)return true;if(!r.picked){notice('Предмет WB не подобран — найдите его поиском','warn');return true}
      const f=await wbStep('fill','kwb-autofill',{id:d.id},'Характеристики WB');if(f)notice(`Предмет: ${f.draft.subjectName}. Заполнено характеристик: ${filledN(f.draft.chars)} из ${f.draft.chars.length}`,'ok');return true}
    case 'kwb-ai-dims':{const r=await wbStep('dims','kwb-ai-dims',{id:d.id},'Габариты AI');if(r){const x=r.draft.dims;notice(`Габариты: ${x.length}×${x.width}×${x.height} см, ${x.weightBrutto} кг — проверьте`,'ok')}return true}
    case 'kwb-autofill':{const f=await wbStep('fill','kwb-autofill',{id:d.id},'Характеристики WB');if(f)notice(f.aiError?f.aiError:`AI заполнил характеристик: ${f.filled}`,f.aiError?'warn':'ok');return true}
    case 'kwb-subj-search':{const q=String(($('#gwSubjQ')||{}).value||W.subjQ||'').trim();W.subjQ=q;if(q.length<2){notice('Введите хотя бы 2 буквы','warn');return true}
      W.subjBusy=true;renderBody();try{W.subjList=(await api('kwb-subjects',{params:{q},timeout:20000,label:'Поиск предмета'})).subjects}catch(err){notice(err.message,'err')}W.subjBusy=false;renderBody();return true}
    case 'kwb-subj-pick':{const r=await wbStep('subject','kwb-subject',{id:d.id,subjectId:Number(t.dataset.sid),subjectName:t.dataset.name||'',parentName:t.dataset.parent||''},'Предмет WB');if(!r)return true;W.subjList=null;
      const f=await wbStep('fill','kwb-autofill',{id:d.id},'Характеристики WB');notice(`Предмет: ${(f||r).draft.subjectName}. Заполнено характеристик: ${filledN((f||r).draft.chars)} из ${(f||r).draft.chars.length}`,'ok');return true}
    case 'kwb-photo-rm':d.images.splice(Number(t.dataset.idx),1);W.preview=null;renderBody();renderBar();return true;
    case 'kwb-photo-add':{const input=$('#gwPhotoUrl'),url=String(input&&input.value||'').trim();if(!/^https:\/\//i.test(url)){notice('Нужна ссылка на фото, начинающаяся с https://','warn');return true}d.images.push(url);W.preview=null;renderBody();renderBar();return true}
    case 'kwb-save-settings':{const v=x=>(($(x)||{}).value||'').trim();
      try{await api('kwb-save-settings',{body:{markupPercent:Number(v('#gwMarkup')||0),currency:v('#gwCurrency'),rate:v('#gwRate'),copyright:Boolean(($('#gwCopyright')||{}).checked),autoSend:Boolean(($('#gwAutoSend')||{}).checked)}});await loadWbData();notice('Настройки WB сохранены','ok')}catch(err){notice(err.message,'err')}return true}
    case 'kwb-currency':{try{const r=await api('kwb-currency',{body:{},timeout:30000,label:'Валюта WB'});if(r.currency){const sel=$('#gwCurrency');if(sel){if(![...sel.options].some(o=>o.value===r.currency))sel.insertAdjacentHTML('beforeend',`<option value="${esc(r.currency)}">${esc(r.currency)}</option>`);sel.value=r.currency;wbChange(sel)}notice(`Валюта кабинета WB: ${r.currency}. Нажмите «Сохранить настройки»`,'ok')}else notice(r.note||'Валюту определить не удалось — выберите вручную','warn')}catch(err){notice(err.message,'err')}return true}
    case 'kwb-bm':e.preventDefault();notice('Перетащите кнопку «🛍 → WB» на панель закладок, а нажимайте её на странице товара kaspi.kz','info');return true;
  }
  return false;
}

function wbInput(t){
  const W=S.wb,d=W.draft;
  if(t.id==='gwUrls'){W.urls=t.value;return true}
  if(t.id==='gwSubjQ'){W.subjQ=t.value;return true}
  if(!d||wbLocked(d))return false;
  const touched=()=>{if(W.preview){W.preview=null;renderBar()}else renderBar()};
  if(t.dataset.kwb&&t.dataset.kwb!=='copyright'){const f=t.dataset.kwb;d[f]=f==='price'?(t.value===''?null:Number(t.value)):f==='article'?t.value.toUpperCase():t.value;
    if(f==='title'){const n=$('#gwTitleN');if(n){n.textContent=`(${t.value.length}/${WB_TITLE_MAX})`;n.style.color=t.value.length>WB_TITLE_MAX?'var(--red)':''}}
    if(f==='description'){const n=$('#gwDescN');if(n)n.textContent=`(${t.value.length} симв.)`}
    t.classList.toggle('gc-miss',(f==='price'&&!(Number(t.value)>0))||(['title','article','description'].includes(f)&&!t.value.trim())||(f==='title'&&t.value.length>WB_TITLE_MAX));touched();return true}
  if(t.dataset.kwbChar!=null){const c=d.chars.find(x=>String(x.id)===t.dataset.kwbChar);if(c){c.value=t.value;if(c.required)t.classList.toggle('gc-miss',!t.value.trim())}touched();return true}
  if(t.dataset.kwbDim){d.dims[t.dataset.kwbDim]=t.value===''?null:t.value;t.classList.toggle('gc-miss',!(Number(String(t.value).replace(',','.'))>0));touched();return true}
  return false;
}

function wbChange(t){
  if(t.id==='gwCurrency'){const box=$('#gwRateBox');if(box)box.style.display=t.value&&t.value!=='KZT'?'grid':'none';const l=$('#gwRateL');if(l)l.textContent=`Курс: ₸ за 1 ${t.value||'RUB'}`;return true}
  const d=S.wb.draft;
  if(d&&!wbLocked(d)&&t.dataset.kwb==='copyright'){d.copyright=t.checked;S.wb.preview=null;renderBody();renderBar();return true}
  return false;
}

async function loadList(){
  S.nav=null;
  if(S.section==='flip')return loadFlipData();
  if(S.section==='wb')return loadWbData();
  setTimeout(fixSkus,1500);
  S.loading=true;S.error='';
  try{const key=navKey(),r=await api('list',{params:{...listParams(),page:S.page}});if(key!==navKey())return;S.list=r;S.page=r.page}catch(e){S.error=e.message}
  finally{S.loading=false;if(S.view==='list'){renderBody();renderBar()}}
}
// Drafts left without an article (or with a broken WBBOOK234534576) get one — in the background, a few times per visit.
let skuFixAt=0;
async function fixSkus(){
  if(S.section==='flip'||S.section==='wb'||Date.now()-skuFixAt<60000)return;skuFixAt=Date.now();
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
    </select><div class="hint">ИИ переписывает описание каждой карточки по описанию с WB (или текущему) и сразу сохраняет: сначала текст на казахском, потом на русском. Лист «Авторское право» добавляется сам. У опубликованных карточек описание меняется здесь — в Kaspi оно попадёт после повторной отправки.</div></div>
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
      catch(e){fails.push({...it,msg:e.message});if(!ok&&fails.length>=3){notice('ИИ не отвечает — остановлено. Проверьте лимит ИИ (Gemini).','err');break}}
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
    const STEPS=[['wb','WB'],['cat','Категория'],['attr','Характеристики'],['desc','Описание KZ/RU']];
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

// Category, attributes and the description are separate requests (each step has its own server time).
// The description is written by AI in two languages: Kazakh translation first, then Russian.
// Returns true when a step failed — the draft exists anyway and opens for manual input.
async function autoSteps(card,run){
  let failed=false;
  try{const r=await run('cat',()=>api('auto-category',{body:{id:card.id},timeout:55000,label:'Категория Kaspi'}));card=r.card}
  catch(e){failed=true}
  if(!failed&&card.categoryCode){try{await run('attr',()=>api('auto-attributes',{body:{id:card.id},timeout:55000,label:'Характеристики Kaspi'}))}catch{failed=true}}
  else failed=true;
  try{await run('desc',()=>api('ai-description-save',{body:{id:card.id},timeout:58000,label:'Описание KZ/RU'}))}catch{failed=true}
  return failed;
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
      btn.innerHTML='<span class="gc-spin"></span> Категория, характеристики, описание KZ/RU…';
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
function navKey(){return JSON.stringify(listParams())}
function navPos(){const N=S.nav;if(!N||N.key!==navKey()||!S.card)return null;const i=N.items.findIndex(x=>x.id===S.card.id);return i<0?null:{i,n:N.items.length}}
async function loadNav(force=false){
  if(!force&&S.nav&&S.nav.key===navKey())return;
  const key=navKey();
  try{const r=await api('ids',{params:listParams(),timeout:20000});S.nav={key,items:r.items||[]};if(S.view==='card')renderHead()}catch{}
}
async function goNav(dir){
  const p=navPos();if(!p||S.busy)return;
  const next=S.nav.items[p.i+dir];if(!next)return;
  if(dirty()&&!(await save(true)))return;
  openCard(next.id,S.step===1?2:S.step);
}

async function openCard(id,step=2,card=null){
  S.view='card';S.id=id;S.step=step;if(!S.descRun)S.descNote='';S.error='';S.card=null;S.errors=null;S.payload=null;writeUrl();
  if(S.id!==S.photosFor){S.photosFor=S.id;S.sel=new Set();S.pending=[];S.working=new Set();S.results=[];S.batch=null;S.photoMenu='';S.designStyle=null}
  if(card)setCard(card);
  render();
  try{
    if(!card){const r=await api('get',{params:{id}});if(r.settings)S.settings=r.settings;setCard(r.card);S.needKk=r.needsKk?id:''}else if(!S.settings)await loadSettings();
    render();
    loadCats();
    if(S.card.categoryCode)loadAttrs(S.card.categoryCode);
    loadNav();
    autoDesc();
    if(S.step===3)goStep3Refresh();
  }catch(e){S.error=e.message;renderBody()}
}
// Description KZ + RU without a button: a draft without the Kazakh part is translated as soon as it
// is opened. One request at a time; only the text field is updated, so typing elsewhere is not lost.
function descNote(html){S.descNote=html;const n=$('#gcDescAuto');if(n)n.innerHTML=html}
async function autoDesc(){
  if(S.descRun||S.view!=='card'||!S.card||S.needKk!==S.card.id)return;
  const id=S.card.id,before=S.card.description;S.needKk='';S.descRun=id;
  descNote('<span class="gc-spin"></span> Переводим на казахский…');
  let note='';
  try{
    const r=await api('auto-description',{body:{id},timeout:58000,label:'Описание KZ/RU'});
    if(S.card&&S.card.id===id&&S.card.description===before){
      const o=JSON.parse(S.orig);if(o.description===before){o.description=r.description;S.orig=JSON.stringify(o)}
      S.card.description=r.description;
      const ta=document.querySelector('textarea[data-f="description"]');if(ta)ta.value=r.description;
      const w=$('#gcDescWords');if(w)w.textContent=descWords(r.description);
      if(S.step===3)goStep3Refresh();
    }
  }catch(e){note=`<span style="color:var(--red)">Перевод не удался: ${esc(shortErr(e.message))}</span>`}
  S.descRun='';descNote(S.card&&S.card.id===id?note:'');
  autoDesc();
}

// «Крупный шрифт» empty on a draft → «Да», saved at once (new cards get it on the server).
function largePrintYes(a){
  if(!/large[ _-]?(print|font)|big[ _-]?font/i.test(String(a.code||'').split('*').pop())&&!/^крупный шрифт/i.test(a.title||''))return null;
  let v='Да';
  if(a.dictionary){const h=(a.values||[]).find(x=>/^(да|есть|yes|true)(?![a-zа-яё])/i.test(String(x.name||'').trim())||/^(да|yes|true)$/i.test(String(x.code||'')));if(!h)return null;v=h.code}
  else if(a.type==='boolean')v=true;
  else if(['number','integer','double','float','long'].includes(a.type))return null;
  return a.multiValued?[v]:v;
}
// No author → «Автор не найден»; WB / AI may replace this stub later.
const NO_AUTHOR='Автор не найден';
const isNoAuthor=v=>String(Array.isArray(v)?v[0]:v||'').trim().toLowerCase()===NO_AUTHOR.toLowerCase();
function authorStub(a){
  if(!/\*author$/i.test(a.code||'')&&!/^автор$/i.test(String(a.title||'').trim()))return null;
  if(a.dictionary||['boolean','number','integer','double','float','long'].includes(a.type))return null;
  return a.multiValued?[NO_AUTHOR]:NO_AUTHOR;
}
async function autoDefaults(){
  const c=S.card;if(!c||!['draft','error'].includes(c.status)||S.attrsFor!==c.categoryCode)return;
  const add={},src={};
  for(const a of S.attrs||[]){const v=emptyVal((c.attributes||{})[a.code])?largePrintYes(a)??authorStub(a):null;if(v!=null){add[a.code]=v;src[a.code]='default'}}
  if(!Object.keys(add).length)return;
  const clean=!dirty();
  c.attributes={...(c.attributes||{}),...add};c.attrSource={...(c.attrSource||{}),...src};
  if(!clean||S.busy)return;
  const patch={attributes:c.attributes,attrSource:c.attrSource},snap=JSON.parse(JSON.stringify(patch));
  try{await api('save',{body:{id:c.id,patch},timeout:20000});if(S.card===c)S.orig=JSON.stringify({...JSON.parse(S.orig),...snap})}catch{}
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
  try{const r=await api('attributes',{params:{category:code},timeout:30000,label:'Характеристики Kaspi'});if(S.attrsFor===code){S.attrs=r.attributes;S.attrsPartial=Boolean(r.partial);autoDefaults()}}catch(e){S.attrs=[];S.attrsError=e.message}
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

// Kaspi: description at most 250 words (with the copyright block); the server cuts the extra on save.
function wordCount(t){return (String(t||'').match(/[^\s]+/g)||[]).length}
function descWords(t){const n=wordCount(t);return `(${n}/250 слов${n>250?' — лишнее обрежется при сохранении':''})`}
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
    <div class="gc-f" style="grid-column:1/-1"><div class="gc-row"><label style="margin-right:auto;font-size:12px;font-weight:700;color:var(--muted)">Описание <span id="gcDescWords" style="font-weight:600">${descWords(c.description)}</span> <span id="gcDescAuto" style="font-weight:600">${S.descRun===c.id||!S.descRun?S.descNote||'':''}</span></label><button class="gc-btn violet sm" data-act="ai-desc" ${S.busy?'disabled':''}>${S.busy==='ai-desc'?'<span class="gc-spin"></span>':'✨'} AI: KZ + RU</button></div><textarea class="gc-ta" data-f="description">${esc(c.description)}</textarea></div>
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
    <label class="gc-row" style="justify-content:flex-start"><input type="checkbox" id="gsCover" ${st.autoCover===false?'':'checked'}> ИИ сам делает обложку для каждого черновика</label>
    <div id="gsMsg"></div>
    <div class="gc-row" style="justify-content:flex-end"><button class="gc-btn" data-close>Отмена</button><button class="gc-btn green" id="gsSave">Сохранить</button></div></div>`;
  document.body.appendChild(m);
  const msg=(t,k)=>{$('#gsMsg',m).innerHTML=`<div class="gc-note ${k}">${esc(t)}</div>`};
  $('#gsFile',m).onchange=async e=>{const f=e.target.files[0];if(!f)return;msg('Загружаем картинку…','info');
    try{const data=await resizeToJpeg(f);const r=await api('settings-image',{body:{data},label:'Загрузка листа'});S.settings=r.settings;$('#gsImg',m).src=r.settings.copyrightImage;msg('Картинка заменена — она будет последним фото во всех карточках','ok')}catch(err){msg(err.message,'err')}};
  const rs=$('#gsReset',m);if(rs)rs.onclick=async()=>{try{const r=await api('save-settings',{body:{resetImage:true}});S.settings=r.settings;$('#gsImg',m).src=r.settings.copyrightImage;msg('Возвращён лист по умолчанию','ok')}catch(err){msg(err.message,'err')}};
  $('#gsTplReset',m).onclick=()=>{if(confirm('Вернуть стандартный текст шаблона?')){$('#gsTpl',m).value=(S.settings&&S.settings.defaultTemplate)||''}};
  $('#gsSave',m).onclick=async()=>{try{const r=await api('save-settings',{body:{autoCover:$('#gsCover',m).checked,copyrightText:$('#gsText',m).value,designTemplate:$('#gsTpl',m).value}});S.settings=r.settings;m.remove();notice('Настройки сохранены','ok')}catch(err){msg(err.message,'err')}};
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
    const src=S.card.attrSource||(S.card.attrSource={});for(const [k,v] of Object.entries(r.attributes||{})){if(emptyVal(cur[k])||isNoAuthor(cur[k])){cur[k]=v;src[k]=(r.sources||{})[k]||''}}S.card.attributes=cur;S.attrsPartial=Boolean(r.partial);
    notice(`С WB перенесено: ${r.wb||0}, AI заполнил: ${r.ai||0}${r.error?' · '+r.error:''}`,r.error?'warn':'ok')}
  catch(e){notice(e.message,'err')}
  finally{S.busy='';renderBody();renderBar()}
}

// ---------- photos ----------
// ---------- photos block ----------
// AI cover: drawn by the server (op=cover-cron) without a click. An open card looks for it every 20 s.
const coverOf=c=>(c&&c.auto&&c.auto.cover)||{};
const COVER_TRIES=3;
function coverWaits(c){const x=coverOf(c);return Boolean(S.settings&&S.settings.autoCover&&c.status==='draft'&&!x.url&&x.state!=='done'&&(x.tries||0)<COVER_TRIES&&/^https:\/\/basket-\d+\.wbbasket\.ru\//.test(c.images[0]||'')&&(x.state||!(c.designs||[]).some(d=>d.sourceUrl===c.images[0])))}
function coverHtml(c){
  const x=coverOf(c);
  if(coverWaits(c))return `<div class="gc-note info" style="margin-bottom:10px">${x.state==='pause'?`ИИ-обложка отложена: ${esc(x.error)}. Попробуем снова сами.`:'<span class="gc-spin"></span> ИИ сам сделает обложку из первого фото. Можно закрыть страницу; исходное фото останется вторым.'}</div>`;
  return x.state==='error'&&!x.url?`<div class="gc-note warn" style="margin-bottom:10px">ИИ-обложка не получилась: ${esc(x.error)}. Запустите вручную: ✨ на фото.</div>`:'';
}
async function coverPoll(){
  const c=S.card;if(!S.open||S.view!=='card'||!c||S.busy||document.hidden||!coverWaits(c))return;
  try{
    const r=await api('get',{params:{id:c.id},timeout:20000});
    if(S.card!==c||S.busy)return;
    const x=coverOf(r.card),old=JSON.stringify(coverOf(c));if(JSON.stringify(x)===old)return;
    c.auto={...(c.auto||{}),cover:x};
    if(x.url&&r.card.images.includes(x.url)&&!c.images.includes(x.url)){
      const o=JSON.parse(S.orig);o.images=r.card.images;S.orig=JSON.stringify(o);c.images.unshift(x.url);
      notice('ИИ сделал обложку','ok');
    }
    if(S.step===2){const a=document.activeElement;if(!(a&&/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)))renderBody()}
    renderBar();
  }catch{}
}
setInterval(coverPoll,20000);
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
    return `<div class="gc-ph hasg${on?' sel-on':''}" draggable="${work?'false':'true'}" data-idx="${i}"><img src="${esc(u)}" alt="" loading="lazy"><span class="n">${i+1}</span>${i===0?'<span class="cover">ОБЛОЖКА</span>':''}
      ${work?'':`<button class="x" data-act="rm-photo" data-idx="${i}" title="Удалить">×</button>`}
      <label class="sel" title="Выбрать для обработки"><input type="checkbox" data-sel="${i}" ${on?'checked':''} ${busy?'disabled':''}></label>
      ${work?'':`<button class="ai" data-act="ph-menu" data-idx="${i}" title="Обработать фото ИИ" ${busy?'disabled':''}>✨</button>`}
      ${S.photoMenu===u&&!work?`<div class="gc-phmenu">${Object.entries(ACTIONS).map(([k,t])=>`<button data-act="ph-ai" data-action="${k}" data-idx="${i}">${t}</button>`).join('')}</div>`:''}
      ${work?'<div class="busy"><span class="gc-spin"></span>ИИ рисует…</div>':''}${gptTile(i,work)}</div>`}).join('');
  const pend=S.pending.map(p=>`<div class="gc-ph pend"><div class="busy" style="background:none"><span class="gc-spin"></span>${esc(p.label||'Загрузка…')}</div></div>`).join('');
  const add=room()>0?`<label class="gc-add" title="jpg, png, webp — можно несколько">＋<br>Загрузить фото<input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden id="gcFile"></label>`:'';
  const sheetTile=sheet()?`<div class="gc-ph lock" title="Лист об авторском праве — всегда последнее фото. Заменить картинку можно в настройках раздела."><img src="${esc(sheet())}" alt="Авторское право"><span class="n">${shown}</span><span class="lockbadge">🔒 Авторское право</span></div>`:'';
  const progress=S.batch?`<span style="font-size:13px;font-weight:700"><span class="gc-spin"></span> ${esc(ACTIONS[S.batch.action]||'')}: ${S.batch.done} из ${S.batch.total}</span>`:'';
  const resN=S.results.filter(r=>!r.closed&&!r.done).length;
  const over=c.images.length-MAX_PHOTOS;
  return `<div class="gc-card"><div class="gc-row" style="margin-bottom:8px"><div class="gc-h" style="margin:0${over>0?';color:var(--red)':''}">Фотографии (${shown} / 10)</div><span style="font-size:12px;color:var(--muted)">Перетащите, чтобы поменять порядок. Первое фото — обложка, последнее — лист «Авторское право». Свои фото: кнопка, перетаскивание файлов сюда или Cmd/Ctrl+V.</span></div>
    ${coverHtml(c)}<div class="gc-phbar">
      <button class="gc-btn sm" data-act="sel-all" ${busy||!c.images.length?'disabled':''}>Выбрать все</button>
      <button class="gc-btn sm" data-act="sel-none" ${busy||!selN?'disabled':''}>Снять выбор</button>
      <select class="gc-sel" id="gcBatchAction" style="width:auto;padding:5px 8px;font-size:13px" ${busy?'disabled':''}>${Object.entries(ACTIONS).map(([k,t])=>`<option value="${k}" ${(S.batchAction||'template')===k?'selected':''}>${t}</option>`).join('')}</select>
      <button class="gc-btn violet sm" data-act="batch-run" ${busy||!selN?'disabled':''}>✨ Обработать выбранные (${selN})</button>
      ${resN?`<button class="gc-btn sm" data-act="results">Результаты ИИ (${resN})</button>`:''}
      ${progress}
    </div>
    <div class="gc-photos${cls('images')}" id="gcPhotos" style="border-radius:12px">${tiles}${pend}${add}${sheetTile}</div>
    ${readyHtml()}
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
document.addEventListener('paste',e=>{if(!readyPaste(e))onPaste(e)});

// ---------- «Открыть в ChatGPT» (dialog: gb-cards-chatgpt.js) and the finished photo ----------
// The same block works in the card editor (step 2) and in the Flip / WB drafts.
function gptTarget(){
  if(!S.open)return null;
  if(S.view==='card')return S.card&&S.step===2?{kind:'kaspi',id:S.card.id,doc:S.card,locked:false,save:()=>save(true),busy:()=>S.busy==='save',orig:()=>S.orig,setOrig:v=>{S.orig=v}}:null;
  const X=S.section==='flip'?S.flip:S.section==='wb'?S.wb:null;if(!X||!X.draft)return null;
  const flip=X===S.flip;
  return {kind:flip?'flip':'wb',id:X.draft.id,doc:X.draft,locked:flip?['sent','moderation'].includes(X.draft.status):Boolean(wbLocked(X.draft)),
    save:()=>{X.preview=null;return flip?saveFlip(true):saveWb(true)},busy:()=>X.busy==='save',orig:()=>X.draftOrig,setOrig:v=>{X.draftOrig=v;X.preview=null}};
}
function gptAuthor(T){
  const one=v=>(Array.isArray(v)?v:[v]).map(x=>String(x==null?'':x).trim()).filter(x=>x&&!isNoAuthor(x)).join(', ');
  const isAuthor=n=>/^автор(ы|\(ы\))?( книги)?$/i.test(String(n||'').trim());
  const d=T.doc,named=l=>one(((l||[]).find(x=>isAuthor(x.name)&&one(x.value))||{}).value);
  if(T.kind!=='kaspi')return named(d.characteristics)||named(d.chars)||named(d.kaspiSpecs);
  for(const [code,v] of Object.entries(d.attributes||{})){
    const a=(S.attrs||[]).find(x=>x.code===code);
    if(!/\*author$/i.test(code)&&!isAuthor(a&&a.title))continue;
    const names=(Array.isArray(v)?v:[v]).map(x=>{const h=a&&a.dictionary&&(a.values||[]).find(y=>y.code===String(x));return h?h.name:x});
    if(one(names))return one(names);
  }
  return named(d.wb&&d.wb.options);
}
function gptTile(i,locked){return `${i>0&&!locked?`<button class="main" data-act="gpt-main" data-idx="${i}" title="Сделать главным" aria-label="Сделать главным">★</button>`:''}<button class="gptb" data-act="gpt-open" data-idx="${i}">Открыть в ChatGPT</button>`}
async function openChatGpt({src,file}){
  const T=gptTarget();if(!T)return;
  if(!window.GBChatGPT){notice('Обновите страницу','warn');return}
  if(!S.settings)await loadSettings();
  if(!S.settings){notice('Не удалось загрузить промт — попробуйте ещё раз','err');return}
  GBChatGPT.open({src,file,title:T.doc.title,author:gptAuthor(T),settings:S.settings,notice,canReturn:!T.locked,zone:()=>readyHtml(true),onLaunch(){S.gptFor=T.kind+T.id},
    async saveTemplate(template){const r=await api('chatgpt-template',{body:{template},timeout:20000,label:'Сохранение промта'});S.settings=r.settings;return r.settings}});
}

function readyHtml(modal){
  const T=gptTarget();if(!T||T.locked)return '';
  const R=S.ready&&S.ready.key===T.kind+T.id?S.ready:{},i=R.url?T.doc.images.indexOf(R.url):-1;
  const state=R.busy?'<span><span class="gc-spin"></span> Сохраняем фото в карточку…</span>'
    :i>=0?`<img src="${esc(R.url)}" alt=""><span><b>Фото сохранено в карточке (№ ${i+1}).</b> Исходное фото осталось.</span>${i?'<button class="gc-btn green sm" data-act="ready-main">★ Сделать главным</button>':'<span class="gc-pill ok" style="flex:none">Главное фото</span>'}`
    :`<span><b>Вставить готовое фото</b><br>Нажмите сюда и Ctrl/⌘+V, перетащите файл или выберите его. Фото сразу сохранится в этой карточке.</span>`;
  return `<div class="gc-ready" tabindex="0" aria-label="Вставить готовое фото">${state}<label class="gc-btn sm">📥 ${i>=0?'Ещё фото':'Выбрать файл'}<input type="file" accept="image/*" hidden data-gpt-file="ready" ${R.busy?'disabled':''}></label>${modal?'':'<label class="gc-btn sm">🖼 Своё фото → ChatGPT<input type="file" accept="image/*" hidden data-gpt-file="own"></label>'}</div>`;
}
function readyRefresh(){renderBody();renderBar();if(window.GBChatGPT)GBChatGPT.refresh()}

let readyChain=Promise.resolve();
function addReady(file){
  const T=gptTarget();if(!T||T.locked)return;
  if(!/^image\//i.test(file.type||'')){notice('Это не изображение','warn');return}
  const key=T.kind+T.id,cur=()=>{const t=gptTarget();return t&&t.kind+t.id===key?t:null};
  S.ready={key,busy:true};readyRefresh();
  const run=async()=>{
    let url='';
    try{
      const data=await resizeToJpeg(file);
      while(cur()&&cur().busy())await new Promise(r=>setTimeout(r,150));
      const before=cur()&&cur().orig();
      const r=await api('chatgpt-result',{body:{kind:T.kind,id:T.id,data},timeout:58000,label:'Сохранение готового фото'});
      url=r.url;
      while(cur()&&cur().busy())await new Promise(x=>setTimeout(x,150));
      const now=cur();
      if(now){
        // The server has already added the photo; other unsaved edits on the screen stay unsaved.
        const raced=now.orig()!==before;
        if(!now.doc.images.includes(url))now.doc.images.push(url);
        now.setOrig(JSON.stringify({...JSON.parse(now.orig()),images:r.images}));
        if(raced)await now.save(); // the draft was saved meanwhile, maybe without this photo
      }
      notice(r.existing?'Это фото уже есть в карточке':'Готовое фото сохранено в карточке','ok');
    }catch(e){notice(e.message,'err')}
    if(S.ready&&S.ready.key===key)S.ready={key,url};
    readyRefresh();
  };
  readyChain=readyChain.then(run,run);
}
async function makeMain(url){
  const T=gptTarget();if(!T||T.locked||T.busy())return;
  const a=T.doc.images,i=a.indexOf(url);if(i<1)return;
  a.splice(i,1);a.unshift(url);
  const ok=await T.save();if(ok)notice('Главное фото изменено','ok');
  readyRefresh();
}

function clipImage(cd){
  const f=[...(cd.files||[])].find(x=>/^image\//i.test(x.type));if(f)return f;
  for(const it of cd.items||[])if(it.kind==='file'&&/^image\//i.test(it.type)){const x=it.getAsFile();if(x)return x}
  return null;
}
// → true when the pasted picture is the finished photo. In the card editor Ctrl+V keeps its old meaning
// (own photo, saved with the draft) until ChatGPT was opened for this card or the zone is selected.
function readyPaste(e){
  const T=gptTarget();if(!T||T.locked||!e.clipboardData)return false;
  const modal=document.querySelector('.gc-modal'),a=document.activeElement;
  if(modal&&!(modal.id==='gcGpt'&&GBChatGPT.launched()))return false;
  if(a&&/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)&&e.clipboardData.getData('text/plain'))return false;
  if(!modal&&T.kind==='kaspi'&&S.gptFor!==T.kind+T.id&&!(a&&a.closest('.gc-ready')))return false;
  const f=clipImage(e.clipboardData);if(!f)return false;
  e.preventDefault();addReady(f);return true;
}
function bindReady(){
  const zone=e=>e.target.closest&&e.target.closest('.gc-ready');
  const files=e=>[...((e.dataTransfer&&e.dataTransfer.types)||[])].some(t=>t==='Files'||t==='text/uri-list');
  document.addEventListener('dragover',e=>{const z=zone(e);if(z&&files(e)){e.preventDefault();z.classList.add('drop')}});
  document.addEventListener('dragleave',e=>{const z=zone(e);if(z&&!z.contains(e.relatedTarget))z.classList.remove('drop')});
  document.addEventListener('drop',e=>{const z=zone(e);if(!z||!files(e))return;e.preventDefault();z.classList.remove('drop');
    const f=[...e.dataTransfer.files].find(x=>/^image\//i.test(x.type));
    if(f)addReady(f);else notice('Перетащился не файл, а ссылка. Скопируйте фото в ChatGPT и вставьте сюда или скачайте его и выберите файл','warn')});
  // the zone inside the ChatGPT dialog is outside #gbCards
  document.addEventListener('change',e=>{if(e.target.dataset&&e.target.dataset.gptFile&&e.target.closest('#gcGpt'))onChange(e)});
  document.addEventListener('click',e=>{if(e.target.closest('#gcGpt [data-act="ready-main"]'))makeMain(S.ready&&S.ready.url)});
}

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
  try{const r=await api('save',{body:{id:c.id,patch:editable(c),coverSeen:coverOf(c).url||''}});setCard(r.card);if(!quiet)notice('Черновик сохранён','ok');return true}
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
  if(act.startsWith('flip-')&&await flipClick(act,t,e))return;
  if(act.startsWith('kwb-')&&await wbClick(act,t,e))return;
  switch(act){
    case 'gpt-open':{const T=gptTarget(),u=T&&T.doc.images[Number(t.dataset.idx)];if(u)openChatGpt({src:u});return}
    case 'gpt-main':{const T=gptTarget(),u=T&&T.doc.images[Number(t.dataset.idx)];if(u)makeMain(u);return}
    case 'ready-main':return makeMain(S.ready&&S.ready.url);
    case 'close':return close();
    case 'reload':S.list=null;renderBody();return loadList();
    case 'add':return addModal();
    case 'pick-none':S.picked.clear();return pickSync();
    case 'pick-all':return pickMany(listParams());
    case 'pick-cat':return pickMany({...listParams(),category:t.dataset.code});
    case 'pick-move':return moveModal();
    case 'tab':S.picked.clear();S.category='';S.tab=t.dataset.tab;S.page=1;S.list=null;renderBody();return loadList();
    case 'page':S.page=Number(t.dataset.page)||1;return loadList();
    case 'menu':e.stopPropagation();S.menu=S.menu===id?'':id;return renderBody();
    case 'open':S.menu='';return openCard(id,2);
    case 'check-row':S.menu='';return checkStatus(id);
    case 'dup':S.menu='';try{await api('duplicate',{body:{id}});notice('Карточка продублирована','ok')}catch(err){notice(err.message,'err')}return loadList();
    case 'del':S.menu='';if(!confirm('Удалить карточку из списка? В Kaspi ничего не удаляется.'))return renderBody();try{await api('delete',{body:{id}});S.picked.delete(id);notice('Удалено','ok')}catch(err){notice(err.message,'err')}return loadList();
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
  if(S.section==='flip'&&flipInput(t))return;
  if(S.section==='wb'&&wbInput(t))return;
  if(t.id==='gcSearch'){clearTimeout(searchT);searchT=setTimeout(()=>{S.q=t.value;S.page=1;loadList()},350);return}
  if(t.id==='gcCat'){showCatList(t.value);return}
  if(!S.card)return;
  if(t.dataset.f){const f=t.dataset.f;S.card[f]=f==='price'?(t.value===''?null:Number(t.value)):f==='sku'?t.value.toUpperCase():f==='isbn'?t.value.toUpperCase().replace(/[^\dX]/g,'').slice(0,13):t.value;
    if(f==='description'){const w=document.getElementById('gcDescWords');if(w){w.textContent=descWords(t.value);w.style.color=wordCount(t.value)>250?'var(--red)':''}}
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
  if(t.dataset.gptFile){const f=t.files[0],own=t.dataset.gptFile==='own';t.value='';if(f)own?openChatGpt({file:f}):addReady(f);return}
  if(S.section==='flip'&&flipChange(t))return;
  if(S.section==='wb'&&wbChange(t))return;
  if(t.dataset.pick){const c=S.list.items.find(x=>x.id===t.dataset.pick);if(c&&t.checked)S.picked.set(c.id,{id:c.id,sku:c.sku,title:c.title});else S.picked.delete(t.dataset.pick);return pickSync()}
  if(t.dataset.pickPage!=null){S.list.items.forEach(c=>t.checked?S.picked.set(c.id,{id:c.id,sku:c.sku,title:c.title}):S.picked.delete(c.id));return pickSync()}
  if(t.dataset.pickCat!=null){S.category=t.value;S.page=1;return loadList()}
  if(t.dataset.pickSort!=null){S.sort=t.value;S.page=1;try{localStorage.setItem('gb_cards_sort',t.value||'new')}catch{}return loadList()}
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
  const go=()=>{if(!flipImportListen()&&!wbImportListen()&&new URLSearchParams(location.search).get('section')==='wb')S.section='wb';open(fromUrl()||{})};
  if(document.body)go();else document.addEventListener('DOMContentLoaded',go);
}else{
  // Dashboard: only the menu button, which opens /cards.
  let tries=0;const boot=setInterval(()=>{if(ensureNav()||++tries>120)clearInterval(boot)},300);
}
window.addEventListener('keydown',e=>{if(e.key!=='Escape'||!S.open||document.querySelector('.gc-modal'))return;const cl=$('#gcCatList');if(cl)cl.remove()});
document.addEventListener('keydown',e=>{if(!S.open||S.view!=='card'||!e.altKey)return;if(e.key==='ArrowLeft'){e.preventDefault();goNav(-1)}else if(e.key==='ArrowRight'){e.preventDefault();goNav(1)}});
window.addEventListener('beforeunload',e=>{if(S.open&&(S.moving||dirty()||(S.section==='wb'&&wbDirty()))){e.preventDefault();e.returnValue=''}});
window.GBCards={open,close};
})();
