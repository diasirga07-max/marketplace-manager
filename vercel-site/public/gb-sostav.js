(()=>{
'use strict';
// GRANTS BOOK · «✂️ Состав заказа»: убрать товар из заказа Kaspi или уменьшить его количество.
// Данные и запись: /api/data?module=sostav (op=find, op=change → Kaspi Shop API orderEntryCancelOperation).
// Правила Kaspi: только с согласия покупателя; у Kaspi Доставки — только до формирования накладной.
if(window.GB_SOSTAV_LOADED)return;
window.GB_SOSTAV_LOADED=true;

const API='/api/data';
const KASPI_ORDER='https://kaspi.kz/mc/#/orders/';
const RECENT_KEY='gbSostavRecent';
// BUYER_NOT_REACHABLE Kaspi при удалении товара не принимает (HTTP 400) — только для отмены всего заказа.
const REASONS={BUYER_CANCELLATION_BY_MERCHANT:'Отказ покупателя',MERCHANT_OUT_OF_STOCK:'Нет в наличии'};
const S={open:false,overflow:'',code:'',loading:false,error:'',order:null,items:[],warnings:[],draft:new Map(),reason:'',notes:'',consent:false,saving:false,log:[],seq:0,recheck:null,
  watch:{loading:false,error:'',data:null,at:0,saving:false,edit:false,text:''},
  // правка прямо в списке: code → Map(entryId → сколько оставить); причина и согласие — одни на весь список
  wd:new Map(),wreason:'',wconsent:false,wbusy:new Set(),wmsg:new Map()};
const WATCH_STALE_MS=60000;

const $=(s,r=document)=>r.querySelector(s);
const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const nf=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:0});
const money=v=>nf.format(Math.round(Number(v)||0))+' ₸';
function toast(msg,kind='info',title){if(window.GBToast)return window.GBToast(msg,kind,title)}
const plural=(n,a,b,c)=>{const x=Math.abs(n)%100,y=x%10;if(x>10&&x<20)return c;if(y>1&&y<5)return b;if(y===1)return a;return c};
const shortName=n=>String(n||'Товар').replace(/^Ручка шариковая\s+/i,'Ручка ').slice(0,70);
const cleanCode=v=>String(v||'').trim().replace(/^[#№\s]+/,'').replace(/[\s'"`,;]+/g,'').replace(/-\d+$/,'');
function recent(){try{const a=JSON.parse(localStorage.getItem(RECENT_KEY)||'[]');return Array.isArray(a)?a.filter(x=>/^\d{4,20}$/.test(x)).slice(0,6):[]}catch{return []}}
function remember(code){try{localStorage.setItem(RECENT_KEY,JSON.stringify([code,...recent().filter(x=>x!==code)].slice(0,6)))}catch{}}

// ---------- styles ----------
function addStyle(){
  if($('#gbSostavStyle'))return;
  const st=document.createElement('style');st.id='gbSostavStyle';st.textContent=`
#gbSostav{--bg:#f5f7fa;--card:#fff;--line:#e4e7ec;--ink:#101828;--muted:#667085;--soft:#f2f4f7;--accent:#007AFF;--red:#d92d20;--red-bg:rgba(240,68,56,.12);--green:#12a05c;--green-bg:rgba(18,183,106,.13);--orange:#b54708;--orange-bg:rgba(247,144,9,.13);
  position:fixed;inset:58px 0 0;z-index:2147483250;background:var(--bg);display:none;flex-direction:column;font-family:Inter,-apple-system,Arial,sans-serif;color:var(--ink);overflow:auto}
#gbSostav *{box-sizing:border-box}
.gso-head{background:var(--card);border-bottom:1px solid var(--line);padding:12px 18px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;position:sticky;top:0;z-index:3}
.gso-title{font-size:24px;font-weight:800;letter-spacing:-.02em;margin-right:auto;line-height:1.15}.gso-sub{font-size:12px;color:var(--muted);font-weight:500;letter-spacing:0}
.gso-btn{border:1px solid var(--line);background:var(--card);border-radius:10px;padding:8px 12px;font-weight:700;cursor:pointer;color:var(--ink);font-size:13px;font-family:inherit;white-space:nowrap}
.gso-btn:hover{background:var(--soft)}.gso-btn.dark{background:var(--ink);color:var(--card);border-color:var(--ink)}.gso-btn.blue{background:var(--accent);border-color:var(--accent);color:#fff}
.gso-btn.red{color:var(--red);border-color:rgba(240,68,56,.35)}.gso-btn:disabled{opacity:.45;cursor:default}
.gso-body{padding:16px 18px 60px;display:grid;gap:14px;max-width:980px;width:100%;margin:0 auto}
.gso-card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:14px 16px}
.gso-find{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.gso-find input{flex:1 1 220px;min-width:0;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:12px;padding:11px 14px;font:700 18px/1.2 inherit;font-family:inherit;letter-spacing:.02em}
.gso-find input:focus{outline:2px solid var(--accent);outline-offset:1px}
.gso-recent{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;font-size:12px;color:var(--muted);align-items:center}
.gso-chip{border:1px solid var(--line);background:var(--soft);color:var(--ink);border-radius:999px;padding:4px 10px;font:600 12px/1.2 inherit;font-family:inherit;cursor:pointer}
.gso-ohead{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:baseline}
.gso-ohead h2{margin:0;font-size:20px;font-weight:800;letter-spacing:-.01em}
.gso-tag{display:inline-block;padding:3px 9px;border-radius:999px;font-weight:800;font-size:12px;background:var(--soft);color:var(--muted)}
.gso-tag.ok{background:var(--green-bg);color:var(--green)}.gso-tag.warn{background:var(--orange-bg);color:var(--orange)}.gso-tag.bad{background:var(--red-bg);color:var(--red)}
.gso-meta{color:var(--muted);font-size:13px;margin-top:4px;display:flex;flex-wrap:wrap;gap:4px 12px}
.gso-meta a{color:var(--accent);font-weight:700;text-decoration:none}
.gso-banner{margin-top:12px;border-radius:12px;padding:10px 12px;font-weight:600;font-size:13px;line-height:1.45}
.gso-banner.bad{background:var(--red-bg);color:var(--red)}.gso-banner.warn{background:var(--orange-bg);color:var(--orange)}.gso-banner.ok{background:var(--green-bg);color:var(--green)}
.gso-items{display:grid;gap:10px;margin-top:14px}
.gso-item{display:grid;grid-template-columns:64px minmax(0,1fr) auto;gap:12px;align-items:center;border:1px solid var(--line);border-radius:14px;padding:10px 12px;background:var(--card)}
.gso-item.changed{border-color:var(--orange);box-shadow:0 0 0 1px var(--orange) inset}
.gso-item.gone{opacity:.55}
.gso-ph{width:64px;height:64px;border-radius:10px;background:var(--soft);object-fit:contain;display:block}
.gso-ph.empty{display:grid;place-items:center;font-size:24px}
.gso-name{font-weight:700;font-size:14px;line-height:1.3;word-break:break-word}
.gso-small{color:var(--muted);font-size:12px;margin-top:3px}
.gso-diff{font-size:12px;font-weight:800;color:var(--orange);margin-top:4px}
.gso-ctl{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.gso-step{display:inline-flex;align-items:center;border:1px solid var(--line);border-radius:10px;overflow:hidden}
.gso-step button{border:0;background:var(--card);color:var(--ink);width:36px;height:36px;font:800 18px/1 inherit;font-family:inherit;cursor:pointer}
.gso-step button:disabled{opacity:.35;cursor:default}
.gso-step b{min-width:40px;text-align:center;font-size:17px}
.gso-form{display:grid;gap:10px;margin-top:4px}
.gso-form label{display:grid;gap:5px;font-size:12px;font-weight:700;color:var(--muted)}
.gso-form select,.gso-form textarea{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:10px;padding:9px 11px;font:600 14px/1.35 inherit;font-family:inherit;width:100%}
.gso-form textarea{min-height:60px;resize:vertical}
.gso-consent{display:flex!important;grid-template-columns:none!important;gap:10px!important;align-items:flex-start;color:var(--ink)!important;font-size:13px!important;line-height:1.4;cursor:pointer}
.gso-consent input{width:20px;height:20px;margin:0;flex:0 0 auto;accent-color:var(--accent)}
.gso-sumlist{margin:0;padding-left:18px;font-size:13px;line-height:1.6}
.gso-total{display:flex;gap:6px 16px;flex-wrap:wrap;font-size:13px;color:var(--muted)}.gso-total b{color:var(--ink);font-size:15px}
.gso-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.gso-log{margin:0;padding-left:18px;font-size:13px;line-height:1.6}
.gso-empty{color:var(--muted);text-align:center;padding:26px 10px;font-weight:600}
.gso-spin{display:inline-block;width:14px;height:14px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:gsoSpin .8s linear infinite;vertical-align:-2px;margin-right:6px}
@keyframes gsoSpin{to{transform:rotate(360deg)}}
.gso-wlist{display:grid;gap:8px;margin-top:12px}
.gso-worder{display:block;width:100%;text-align:left;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:14px;padding:10px 12px;font-family:inherit}
.gso-worder.changed{border-color:var(--orange);box-shadow:0 0 0 1px var(--orange) inset}.gso-worder.locked{opacity:.6}
.gso-link{border:0;background:none;padding:0;color:var(--ink);font-family:inherit;font-weight:800;font-size:15px;line-height:1.2;cursor:pointer}.gso-link:hover{color:var(--accent)}
.gso-pill.ch{background:var(--orange);color:#fff}.gso-pill.zero .nm{text-decoration:line-through}
.gso-mini{display:inline-flex;align-items:center;gap:2px;background:var(--card);border-radius:999px;padding:1px}
.gso-mini button,.gso-pill .x{border:0;background:transparent;color:var(--ink);width:24px;height:24px;border-radius:999px;font-family:inherit;font-weight:800;font-size:15px;line-height:1;cursor:pointer}
.gso-mini button:disabled{opacity:.3;cursor:default}.gso-mini b{min-width:18px;text-align:center;color:var(--ink)}
.gso-pill .x{color:inherit;width:22px;height:22px;font-size:13px}.gso-pill .x:hover,.gso-mini button:hover:not(:disabled){background:var(--soft)}
.gso-wbar{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;margin-top:12px;padding:10px 12px;border-radius:12px;background:var(--soft)}
.gso-wbar select{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:10px;padding:7px 10px;font:600 13px/1.3 inherit;font-family:inherit}
.gso-wbar .gso-consent{flex:1 1 320px}
.gso-wsave{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:flex-end;margin-top:8px;padding-top:8px;border-top:1px dashed var(--line)}
.gso-wsave .txt{margin-right:auto;font-size:12px;font-weight:700;color:var(--orange)}
.gso-worder .top{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;font-size:15px;font-weight:800}
.gso-worder .its{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.gso-pill{display:inline-flex;gap:6px;align-items:center;background:var(--orange-bg);color:var(--orange);border-radius:999px;padding:3px 10px;font-size:12px;font-weight:700}
.gso-worder .more{font-size:12px;color:var(--muted);margin-top:5px}
.gso-worder .go{font-size:22px;color:var(--muted);font-weight:700}
.gso-skus textarea{width:100%;min-height:150px;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:10px;padding:9px 11px;font:600 13px/1.5 ui-monospace,Menlo,monospace}
@media(max-width:700px){.gso-head{padding:10px 12px}.gso-title{font-size:20px}.gso-body{padding:12px 12px 50px}
  .gso-item{grid-template-columns:52px minmax(0,1fr)}.gso-ph{width:52px;height:52px}.gso-ctl{grid-column:1/-1;justify-content:space-between}}
`;
  document.head.appendChild(st);
}

// ---------- shell ----------
let root=null;
function build(){
  addStyle();if(root)return root;
  root=document.createElement('section');root.id='gbSostav';root.setAttribute('aria-label','Состав заказа');
  root.innerHTML=`<div class="gso-head"><div class="gso-title">Состав заказа<div class="gso-sub">Убрать товар или уменьшить количество в заказе Kaspi — только с согласия покупателя</div></div>
    <button class="gso-btn dark" id="gsoClose" type="button">Закрыть</button></div>
    <div class="gso-body">
      <div class="gso-card"><form class="gso-find" id="gsoFind" autocomplete="off">
        <input id="gsoCode" inputmode="numeric" placeholder="Номер заказа Kaspi" aria-label="Номер заказа Kaspi" enterkeyhint="search">
        <button class="gso-btn blue" type="submit" id="gsoGo">Найти</button></form>
        <div class="gso-recent" id="gsoRecent"></div></div>
      <div id="gsoMain"></div>
    </div>`;
  document.body.appendChild(root);
  $('#gsoClose',root).onclick=close;
  $('#gsoFind',root).addEventListener('submit',e=>{e.preventDefault();find($('#gsoCode',root).value)});
  $('#gsoRecent',root).addEventListener('click',e=>{const b=e.target.closest('[data-code]');if(b){$('#gsoCode',root).value=b.dataset.code;find(b.dataset.code)}});
  const main=$('#gsoMain',root);
  main.addEventListener('click',onClick);
  main.addEventListener('change',onChange);
  main.addEventListener('input',e=>{if(e.target.id==='gsoNotes')S.notes=e.target.value;else if(e.target.id==='gsoSkus')S.watch.text=e.target.value});
  return root;
}

// ---------- data ----------
async function api(op,{method='GET',query={},body=null,timeout=60000}={}){
  const q=new URLSearchParams({module:'sostav',op,...query});
  const ctrl=new AbortController(),t=setTimeout(()=>ctrl.abort(),timeout);
  try{
    const r=await fetch(API+'?'+q.toString(),{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,cache:'no-store',signal:ctrl.signal});
    let j={};try{j=await r.json()}catch{j={ok:false,error:`Сервер вернул HTTP ${r.status}`}}
    if(r.status===401&&j.code==='access_required')return {ok:false,error:'Нужен код доступа GRANTS BOOK'};
    return j;
  }catch(e){return {ok:false,error:e.name==='AbortError'?'Kaspi отвечает слишком долго — попробуйте ещё раз':e.message}}
  finally{clearTimeout(t)}
}
function applyOrder(j){
  S.order=j.order||null;S.items=Array.isArray(j.items)?j.items:[];S.warnings=Array.isArray(j.warnings)?j.warnings:[];
  // черновик не должен ссылаться на товары, которых больше нет, или разрешать «увеличить»
  for(const [id,v] of [...S.draft]){const it=S.items.find(x=>x.entryId===id);if(!it||v>=it.quantity)S.draft.delete(id)}
}
async function find(raw,{keepLog=false}={}){
  const code=cleanCode(raw);
  if(!/^\d{4,20}$/.test(code)){S.error='Введите номер заказа Kaspi — только цифры';render();return}
  const seq=++S.seq;clearTimeout(S.recheck);
  S.code=code;S.loading=true;S.error='';S.order=null;S.items=[];S.draft.clear();S.consent=false;S.reason='';S.notes='';if(!keepLog)S.log=[];
  setUrl(code);render();
  const j=await api('find',{query:{code}});
  if(seq!==S.seq)return;
  S.loading=false;
  if(!j.ok){S.error=j.error||'Не удалось получить заказ';render();return}
  applyOrder(j);remember(code);render();
}
async function reload(){
  if(!S.code)return;
  const seq=++S.seq;S.loading=true;render();
  const j=await api('find',{query:{code:S.code}});
  if(seq!==S.seq)return;
  S.loading=false;
  if(!j.ok){toast(j.error||'Не удалось обновить заказ','err','Состав заказа');render();return}
  applyOrder(j);render();
}

// ---------- заказы с отслеживаемыми товарами ----------
async function loadWatch(force){
  const w=S.watch;if(w.loading)return;
  w.loading=true;w.error='';render();
  const j=await api('watch',{query:force?{force:'1'}:{},timeout:150000});
  w.loading=false;
  if(!j.ok)w.error=j.error||'Не удалось получить заказы';
  else{
    w.data=j;w.at=Date.now();
    // черновики правок в списке, которые больше не подходят к свежему составу, убираем
    for(const [code,m] of [...S.wd]){const o=wOrder(code);if(!o||!o.editable){S.wd.delete(code);continue}
      for(const [id,v] of [...m]){const i=o.items.find(x=>x.entryId===id);if(!i||v>=(Number(i.quantity)||0))m.delete(id)}
      if(!m.size)S.wd.delete(code)}
  }
  render();
}
function watchIfStale(){if(!S.watch.data||Date.now()-S.watch.at>WATCH_STALE_MS)loadWatch(false)}
async function saveSkus(){
  const w=S.watch;if(w.saving)return;
  w.saving=true;render();
  const j=await api('watch-skus',{method:'POST',body:{skus:w.text}});
  w.saving=false;
  if(!j.ok){toast(j.error||'Не удалось сохранить список','err','Состав заказа');render();return}
  w.edit=false;
  toast(j.persisted?`Список сохранён: ${j.skus.length} арт.`:`Список сохранён временно${j.note?': '+j.note:''}`,j.persisted?'ok':'warn','Состав заказа');
  loadWatch(true);
}
function back(){clearTimeout(S.recheck);S.seq++;S.code='';S.order=null;S.items=[];S.error='';S.loading=false;S.draft.clear();setUrl('');const i=$('#gsoCode',root);if(i)i.value='';render();watchIfStale()}

// ---------- draft ----------
const itemOf=id=>S.items.find(x=>x.entryId===id);
const remainOf=it=>S.draft.has(it.entryId)?S.draft.get(it.entryId):it.quantity;
function setRemain(id,v){
  const it=itemOf(id);if(!it)return;
  v=Math.max(0,Math.min(it.quantity,Math.round(Number(v)||0)));
  if(v===it.quantity)S.draft.delete(id);else S.draft.set(id,v);
  render();
}
function changes(){return S.items.filter(it=>S.draft.has(it.entryId)).map(it=>({it,to:S.draft.get(it.entryId)}))}
const leftAfter=()=>S.items.reduce((s,it)=>s+remainOf(it),0);
const totalAfter=()=>S.items.reduce((s,it)=>s+remainOf(it)*(Number(it.basePrice)||0),0);

// ---------- actions ----------
function onClick(e){
  const b=e.target.closest('button');if(!b||b.disabled)return;
  const id=b.dataset.id;
  if(b.dataset.act==='minus'){const it=itemOf(id);if(it)setRemain(id,remainOf(it)-1)}
  else if(b.dataset.act==='plus'){const it=itemOf(id);if(it)setRemain(id,remainOf(it)+1)}
  else if(b.dataset.act==='remove')setRemain(id,0);
  else if(b.dataset.act==='undo'){S.draft.delete(id);render()}
  else if(b.dataset.act==='reset'){S.draft.clear();render()}
  else if(b.dataset.act==='save')save();
  else if(b.dataset.act==='reload')reload();
  else if(b.dataset.act==='open'){$('#gsoCode',root).value=b.dataset.code;find(b.dataset.code,{keepLog:true});root.scrollTop=0}
  else if(b.dataset.act==='back')back();
  else if(b.dataset.act==='wreload')loadWatch(true);
  else if(b.dataset.act==='wedit'){const d=S.watch.data;S.watch.edit=true;S.watch.text=((d&&d.skus)||[]).join('\n');render();setTimeout(()=>{const t=$('#gsoSkus',root);if(t)t.focus()},30)}
  else if(b.dataset.act==='wcancel'){S.watch.edit=false;render()}
  else if(b.dataset.act==='wsave')saveSkus();
  else if(b.dataset.act==='wminus'||b.dataset.act==='wplus'||b.dataset.act==='wzero'){
    const o=wOrder(b.dataset.code),it=o&&o.items.find(x=>x.entryId===id);if(!it)return;
    wSet(o,it,b.dataset.act==='wzero'?0:wRemain(o,it)+(b.dataset.act==='wplus'?1:-1));
  }
  else if(b.dataset.act==='wreset'){S.wd.delete(b.dataset.code);render()}
  else if(b.dataset.act==='wsaverow')wSaveRow(b.dataset.code);
}
function onChange(e){
  const t=e.target;
  if(t.id==='gsoWReason'){S.wreason=t.value;render();return}
  if(t.id==='gsoWConsent'){S.wconsent=t.checked;render();return}
  if(t.id==='gsoReason'){S.reason=t.value;render()}
  else if(t.id==='gsoConsent'){S.consent=t.checked;render()}
}
async function save(){
  const list=changes();
  if(!list.length||S.saving)return;
  if(!S.consent){toast('Отметьте согласие покупателя','warn','Состав заказа');return}
  if(!REASONS[S.reason]){toast('Выберите причину','warn','Состав заказа');return}
  if(leftAfter()<=0){toast('Нельзя убрать все товары — отмените заказ целиком в кабинете Kaspi','warn','Состав заказа');return}
  const lines=list.map(({it,to})=>`• ${it.name}: ${it.quantity} → ${to} шт.${to===0?' (убрать)':''}`).join('\n');
  if(!confirm(`Изменить состав заказа ${S.order.code} в Kaspi?\n\n${lines}\n\nПричина: ${REASONS[S.reason]}\nПокупатель получит уведомление от Kaspi. Отменить это изменение с сайта нельзя.`))return;
  S.saving=true;render();
  let done=0,pending=0,failed='';
  const code=S.order.code;
  for(const {it,to} of list){
    const j=await api('change',{method:'POST',timeout:90000,body:{code,entryId:it.entryId,remainedQuantity:to,reason:S.reason,notes:S.notes,consent:true}});
    if(j.order)applyOrder(j);
    if(!j.ok){failed=`${it.name}: ${j.error||'Kaspi не принял изменение'}`;break}
    done++;if(!j.applied)pending++;
    S.log.unshift(`${new Date().toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})} — ${it.name}: ${it.quantity} → ${to} шт. (${REASONS[S.reason]})${j.applied?'':' · Kaspi обрабатывает'}`);
    S.draft.delete(it.entryId);render();
  }
  S.saving=false;
  if(done){S.consent=false;S.watch.at=0;toast(`Kaspi принял ${done} ${done===1?'изменение':'изменения'}`,'ok','Состав заказа')}
  if(failed)toast(failed,'err','Состав заказа');
  render();
  // Kaspi отвечает «в обработке»: перечитываем заказ, чтобы увидеть итоговый состав.
  if(pending&&!failed){clearTimeout(S.recheck);S.recheck=setTimeout(()=>{if(S.open&&S.code===code)reload()},6000)}
}

// ---------- render ----------
function render(){
  if(!root)return;
  const rec=recent();
  $('#gsoRecent',root).innerHTML=rec.length?'Недавние: '+rec.map(c=>`<button class="gso-chip" type="button" data-code="${esc(c)}">${esc(c)}</button>`).join(''):'Номер можно отсканировать сканером или вставить из кабинета Kaspi';
  const main=$('#gsoMain',root);
  if(S.loading&&!S.order){main.innerHTML=`<div class="gso-card gso-empty"><span class="gso-spin"></span>Ищу заказ ${esc(S.code)} в Kaspi…</div>`;return}
  if(S.error){main.innerHTML=`<div class="gso-card"><div class="gso-banner bad" style="margin:0">${esc(S.error)}</div></div>`+watchHtml();return}
  if(!S.order){main.innerHTML=watchHtml();return}
  const o=S.order,editable=o.editable&&!S.saving;
  const tagKind=o.editable?'ok':'bad';
  const items=S.items.map(it=>{
    const to=remainOf(it),changed=S.draft.has(it.entryId),gone=it.quantity===0;
    const ph=it.photo?`<img class="gso-ph" src="${esc(it.photo)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'gso-ph empty',textContent:'📦'}))">`:'<div class="gso-ph empty">📦</div>';
    const ctl=gone?'<span class="gso-tag">Убран</span>':`<div class="gso-step"><button type="button" data-act="minus" data-id="${esc(it.entryId)}" ${!editable||to<=0?'disabled':''} aria-label="Меньше">−</button><b>${to}</b><button type="button" data-act="plus" data-id="${esc(it.entryId)}" ${!editable||to>=it.quantity?'disabled':''} aria-label="Больше">+</button></div>
      ${changed?`<button class="gso-btn" type="button" data-act="undo" data-id="${esc(it.entryId)}" ${S.saving?'disabled':''}>Вернуть</button>`:`<button class="gso-btn red" type="button" data-act="remove" data-id="${esc(it.entryId)}" ${!editable?'disabled':''}>Убрать</button>`}`;
    return `<div class="gso-item${changed?' changed':''}${gone?' gone':''}">${ph}<div><div class="gso-name">${esc(it.name)}</div>
      <div class="gso-small">${it.sku?esc(it.sku)+' · ':''}${money(it.basePrice)} за шт. · в заказе ${it.quantity} шт.</div>
      ${changed?`<div class="gso-diff">Было ${it.quantity} → станет ${to} шт.${to===0?' — товар уберётся из заказа':''}</div>`:''}</div>
      <div class="gso-ctl">${ctl}</div></div>`;
  }).join('');
  const list=changes(),left=leftAfter();
  const canSave=editable&&list.length&&S.consent&&REASONS[S.reason]&&left>0;
  const summary=list.length?`<div class="gso-card"><div class="gso-ohead"><h2>Изменения</h2></div>
    <ul class="gso-sumlist">${list.map(({it,to})=>`<li>${esc(it.name)}: <b>${it.quantity} → ${to} шт.</b>${to===0?' (убрать)':''}</li>`).join('')}</ul>
    <div class="gso-total" style="margin-top:8px"><span>Сумма заказа сейчас: <b>${money(o.totalPrice)}</b></span><span>Примерно станет: <b>${money(totalAfter())}</b></span></div>
    ${left<=0?'<div class="gso-banner bad">Нельзя убрать все товары. Чтобы отказаться от всего заказа, отмените его целиком в кабинете Kaspi.</div>':''}
    <div class="gso-form" style="margin-top:12px">
      <label>Причина<select id="gsoReason" ${S.saving?'disabled':''}><option value="">— выберите —</option>${Object.entries(REASONS).map(([k,v])=>`<option value="${k}" ${S.reason===k?'selected':''}>${esc(v)}</option>`).join('')}</select></label>
      <label>Комментарий для Kaspi (необязательно)<textarea id="gsoNotes" maxlength="500" placeholder="Например: покупатель попросил убрать одну книгу" ${S.saving?'disabled':''}>${esc(S.notes)}</textarea></label>
      <label class="gso-consent"><input type="checkbox" id="gsoConsent" ${S.consent?'checked':''} ${S.saving?'disabled':''}><span>Покупатель согласен на изменение — подтвердил в чате Kaspi или по телефону. Без согласия Kaspi запрещает менять состав и может ограничить магазин.</span></label>
      <div class="gso-actions"><button class="gso-btn" type="button" data-act="reset" ${S.saving?'disabled':''}>Сбросить</button>
        <button class="gso-btn blue" type="button" data-act="save" ${canSave?'':'disabled'}>${S.saving?'<span class="gso-spin"></span>Сохраняю в Kaspi…':'Сохранить в Kaspi'}</button></div>
    </div></div>`:'';
  const log=S.log.length?`<div class="gso-card"><div class="gso-ohead"><h2>Сделано</h2></div><ul class="gso-log">${S.log.map(x=>`<li>${esc(x)}</li>`).join('')}</ul></div>`:'';
  main.innerHTML=`<div class="gso-card">
    <div class="gso-ohead"><button class="gso-btn" type="button" data-act="back" ${S.saving?'disabled':''}>← Все заказы</button><h2>Заказ ${esc(o.code)}</h2><span class="gso-tag ${tagKind}">${esc(o.statusLabel)}</span>${o.preorder?'<span class="gso-tag warn">Предзаказ</span>':''}
      <button class="gso-btn" type="button" data-act="reload" style="margin-left:auto" ${S.loading||S.saving?'disabled':''}>${S.loading?'<span class="gso-spin"></span>':'↻ '}Обновить</button></div>
    <div class="gso-meta"><span>${money(o.totalPrice)}</span>${o.deliveryMode?`<span>${esc(o.deliveryMode)}</span>`:''}${o.city?`<span>${esc(o.city)}</span>`:''}<a href="${KASPI_ORDER+encodeURIComponent(o.code)}" target="_blank" rel="noopener">Открыть в кабинете Kaspi ↗</a></div>
    ${o.editable?'':`<div class="gso-banner bad">${esc(o.why||'Состав этого заказа менять нельзя')}</div>`}
    ${S.warnings.map(w=>`<div class="gso-banner warn">${esc(w)}</div>`).join('')}
    <div class="gso-items">${items||'<div class="gso-empty">Kaspi не вернул товары этого заказа</div>'}</div></div>${summary}${log}`;
}

// ---------- правка состава прямо в списке ----------
const wOrder=code=>{const d=S.watch.data;return d&&Array.isArray(d.orders)?d.orders.find(o=>o.code===code):null};
const wRemain=(o,i)=>{const m=S.wd.get(o.code);return m&&m.has(i.entryId)?m.get(i.entryId):(Number(i.quantity)||0)};
const wChanges=o=>{const m=S.wd.get(o.code);return m?o.items.filter(i=>m.has(i.entryId)).map(i=>({it:i,to:m.get(i.entryId)})):[]};
const wLeft=o=>o.items.reduce((s,i)=>s+wRemain(o,i),0);
const skuKey=v=>String(v==null?'':v).replace(/\s+/g,'').toUpperCase();
function wSet(o,it,v){
  const q=Number(it.quantity)||0;v=Math.max(0,Math.min(q,Math.round(Number(v)||0)));
  let m=S.wd.get(o.code);if(!m){m=new Map();S.wd.set(o.code,m)}
  if(v===q)m.delete(it.entryId);else m.set(it.entryId,v);
  if(!m.size)S.wd.delete(o.code);
  S.wmsg.delete(o.code);render();
}
function applyWatchItems(o,items){
  const set=new Set(((S.watch.data&&S.watch.data.skus)||[]).map(skuKey));
  o.items=items.filter(i=>(Number(i.quantity)||0)>0).map(i=>({...i,watched:set.has(skuKey(i.sku))}));
  o.watchedQty=o.items.filter(i=>i.watched).reduce((s,i)=>s+(Number(i.quantity)||0),0);
  o.onlyWatched=o.items.every(i=>i.watched);
}
function recomputeTotals(){const d=S.watch.data;if(!d)return;d.totals={orders:d.orders.length,editable:d.orders.filter(o=>o.editable).length,units:d.orders.reduce((s,o)=>s+(o.watchedQty||0),0)}}
async function wSaveRow(code){
  const o=wOrder(code);if(!o||S.wbusy.has(code))return;
  const list=wChanges(o);if(!list.length)return;
  if(!REASONS[S.wreason]){toast('Выберите причину над списком заказов','warn','Состав заказа');return}
  if(!S.wconsent){toast('Отметьте над списком, что покупатели согласны','warn','Состав заказа');return}
  if(wLeft(o)<=0){toast('В заказе должен остаться хотя бы 1 товар. Чтобы отказаться от всего заказа, отмените его в кабинете Kaspi','warn','Состав заказа');return}
  const lines=list.map(({it,to})=>`• ${shortName(it.name)}: ${it.quantity} → ${to} шт.${to===0?' (убрать)':''}`).join('\n');
  if(!confirm(`Изменить заказ ${code} в Kaspi?\n\n${lines}\n\nПричина: ${REASONS[S.wreason]}\nПокупатель получит уведомление от Kaspi. Отменить это изменение с сайта нельзя.`))return;
  S.wbusy.add(code);S.wmsg.delete(code);render();
  let done=0,pending=0,failed='';
  for(const {it,to} of list){
    const j=await api('change',{method:'POST',timeout:90000,body:{code,entryId:it.entryId,remainedQuantity:to,reason:S.wreason,notes:'',consent:true}});
    if(j.order&&j.order.editable===false){o.editable=false;o.stage=j.order.statusLabel||o.stage;o.why=j.order.why||''}
    if(Array.isArray(j.items))applyWatchItems(o,j.items);
    if(!j.ok){failed=`${shortName(it.name)}: ${j.error||'Kaspi не принял изменение'}`;break}
    done++;if(!j.applied)pending++;
    const m=S.wd.get(code);if(m){m.delete(it.entryId);if(!m.size)S.wd.delete(code)}
    S.log.unshift(`${new Date().toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})} — заказ ${code}, ${shortName(it.name)}: ${it.quantity} → ${to} шт. (${REASONS[S.wreason]})${j.applied?'':' · Kaspi обрабатывает'}`);
  }
  S.wbusy.delete(code);
  // уже не актуальные черновики (товар исчез или количество изменилось) убираем
  const m=S.wd.get(code);if(m){for(const [id,v] of [...m]){const i=o.items.find(x=>x.entryId===id);if(!i||v>=(Number(i.quantity)||0))m.delete(id)}if(!m.size)S.wd.delete(code)}
  S.wmsg.set(code,failed?{kind:'bad',text:failed}:{kind:'ok',text:`✓ Сохранено в Kaspi${pending?' — Kaspi ещё обрабатывает, обновите список через минуту':''}`});
  if(done)toast(`Заказ ${code}: Kaspi принял ${done} ${done===1?'изменение':'изменения'}`,'ok','Состав заказа');
  if(failed)toast(failed,'err','Состав заказа');
  recomputeTotals();render();
}
function watchRow(o){
  const busy=S.wbusy.has(o.code),can=o.editable&&!busy;
  const watched=o.items.filter(i=>i.watched);
  const otherQty=o.items.filter(i=>!i.watched).reduce((s,i)=>s+(Number(i.quantity)||0),0);
  const list=wChanges(o),left=wLeft(o),msg=S.wmsg.get(o.code);
  const more=!o.editable?(o.why||'Накладная уже сформирована — менять нельзя'):o.onlyWatched?'В заказе только эти товары: лишние можно убрать, но хотя бы 1 товар должен остаться':`Ещё ${otherQty} шт. других товаров`;
  const pills=watched.map(i=>{
    const to=wRemain(o,i),ch=to!==(Number(i.quantity)||0);
    if(!can||!i.entryId)return `<span class="gso-pill">${esc(shortName(i.name))} × ${Number(i.quantity)||0}</span>`;
    return `<span class="gso-pill${ch?' ch':''}${to===0?' zero':''}"><span class="nm">${esc(shortName(i.name))}</span>
      <span class="gso-mini"><button type="button" data-act="wminus" data-code="${esc(o.code)}" data-id="${esc(i.entryId)}" ${to<=0?'disabled':''} aria-label="Меньше">−</button><b>${to}</b><button type="button" data-act="wplus" data-code="${esc(o.code)}" data-id="${esc(i.entryId)}" ${to>=(Number(i.quantity)||0)?'disabled':''} aria-label="Больше">+</button></span>
      <button type="button" class="x" data-act="wzero" data-code="${esc(o.code)}" data-id="${esc(i.entryId)}" title="Убрать из заказа" aria-label="Убрать из заказа">✕</button></span>`;
  }).join('');
  const save=list.length?`<div class="gso-wsave"><span class="txt">${left<=0?'Нельзя убрать все товары — в заказе должен остаться хотя бы 1':list.map(({it,to})=>`${esc(shortName(it.name).slice(0,28))}: ${it.quantity}→${to}`).join(' · ')}</span>
      <button class="gso-btn" type="button" data-act="wreset" data-code="${esc(o.code)}" ${busy?'disabled':''}>Сбросить</button>
      <button class="gso-btn blue" type="button" data-act="wsaverow" data-code="${esc(o.code)}" ${busy||left<=0||!S.wconsent||!REASONS[S.wreason]?'disabled':''}>${busy?'<span class="gso-spin"></span>Сохраняю…':'Сохранить'}</button></div>`:'';
  return `<div class="gso-worder${o.editable?'':' locked'}${list.length?' changed':''}">
    <div class="top"><button type="button" class="gso-link" data-act="open" data-code="${esc(o.code)}" title="Открыть заказ">№ ${esc(o.code)} ›</button> <span class="gso-tag ${o.editable?'ok':'bad'}">${esc(o.stage)}</span>${o.editable?'':'<span class="gso-tag bad">нельзя менять</span>'}</div>
    <div class="its">${pills}</div>
    <div class="more">${esc(more)}</div>${save}${msg?`<div class="gso-banner ${msg.kind}">${esc(msg.text)}</div>`:''}</div>`;
}
function watchHtml(){
  const w=S.watch,d=w.data,t=d&&d.totals;
  let html=`<div class="gso-card"><div class="gso-ohead"><h2>Заказы с отслеживаемыми товарами</h2>${t?`<span class="gso-tag">${t.orders} ${plural(t.orders,'заказ','заказа','заказов')}</span>`:''}
    <span style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap"><button class="gso-btn" type="button" data-act="wedit" ${w.edit||!d?'disabled':''}>Артикулы${d?` (${(d.skus||[]).length})`:''}</button>
    <button class="gso-btn" type="button" data-act="wreload" ${w.loading?'disabled':''}>${w.loading?'<span class="gso-spin"></span>':'↻ '}Обновить</button></span></div>
    <div class="gso-meta">${t?`${t.units} шт. в ${t.orders} ${plural(t.orders,'заказе','заказах','заказах')}, менять можно в ${t.editable}. `:''}Меняйте количество прямо здесь и нажимайте «Сохранить» у заказа. Номер заказа открывает его целиком.</div>`;
  if(t&&t.editable&&!w.edit)html+=`<div class="gso-wbar"><label class="gso-small" style="display:flex;gap:8px;align-items:center;font-weight:700">Причина
      <select id="gsoWReason"><option value="">— выберите —</option>${Object.entries(REASONS).map(([k,v])=>`<option value="${k}" ${S.wreason===k?'selected':''}>${esc(v)}</option>`).join('')}</select></label>
    <label class="gso-consent"><input type="checkbox" id="gsoWConsent" ${S.wconsent?'checked':''}><span>Покупатели заказов, которые я меняю, согласны — подтвердили в чате Kaspi или по телефону</span></label></div>`;
  if(w.edit)html+=`<div class="gso-skus" style="margin-top:12px"><div class="gso-small" style="margin-bottom:6px">Артикулы — по одному в строке или через запятую. Список общий для всех ваших устройств.</div>
    <textarea id="gsoSkus" spellcheck="false" ${w.saving?'disabled':''}>${esc(w.text)}</textarea>
    <div class="gso-actions" style="margin-top:8px"><button class="gso-btn" type="button" data-act="wcancel" ${w.saving?'disabled':''}>Отмена</button>
    <button class="gso-btn blue" type="button" data-act="wsave" ${w.saving?'disabled':''}>${w.saving?'<span class="gso-spin"></span>Сохраняю…':'Сохранить список'}</button></div></div>`;
  if(w.error)html+=`<div class="gso-banner bad">${esc(w.error)}</div>`;
  if(d&&Array.isArray(d.warnings))html+=d.warnings.map(x=>`<div class="gso-banner warn">${esc(x)}</div>`).join('');
  if(!d&&w.loading)html+=`<div class="gso-empty"><span class="gso-spin"></span>Ищу заказы с этими товарами… первый раз это может занять до минуты</div>`;
  else if(d)html+=d.orders.length?`<div class="gso-wlist">${d.orders.map(watchRow).join('')}</div>`:'<div class="gso-empty">Сейчас нет активных заказов с этими артикулами</div>';
  return html+'</div>';
}

// ---------- open / close / nav ----------
function setUrl(code){try{const q=new URLSearchParams(location.search);if(code===false)q.delete('sostav');else q.set('sostav',code||'1');const s=q.toString();history.replaceState(history.state,'',location.pathname+(s?'?'+s:'')+location.hash)}catch{}}
function open(code){
  build();if(!S.open)S.overflow=document.body.style.overflow;S.open=true;root.style.display='flex';document.body.style.overflow='hidden';
  const c=cleanCode(code);
  if(/^\d{4,20}$/.test(c)){$('#gsoCode',root).value=c;find(c)}
  else{setUrl(S.code||'');render();if(!S.order)watchIfStale();setTimeout(()=>{const i=$('#gsoCode',root);if(i&&!S.order)i.focus()},50)}
}
function close(){S.open=false;clearTimeout(S.recheck);if(root)root.style.display='none';document.body.style.overflow=S.overflow||'';setUrl(false)}

// «Состав заказа» — в группе «Заказы», после «Приёмки заказов» (запасной вариант: после «Заказы»).
function nav(force){
  if($('#gbSostavNav'))return true;
  const ref=$('#gbPriemkaNav')||(force?($('#gbPreNav')||$('#gbNewOrdersNav')||$('[data-p="orders"]')):null);
  if(!ref||!ref.parentElement)return false;
  const b=document.createElement('button');b.id='gbSostavNav';b.type='button';b.className=ref.className;b.classList.remove('on','active','gbx-active');
  b.removeAttribute('aria-current');b.textContent='✂️ Состав заказа';b.onclick=()=>open();
  ref.parentElement.insertBefore(b,ref.nextSibling);return true;
}

window.GBSostav={open,close};
let tries=0;const boot=setInterval(()=>{tries++;if(nav(tries>40)||tries>240)clearInterval(boot)},250);
const deep=new URLSearchParams(location.search).get('sostav');
if(deep)setTimeout(()=>open(deep),700);
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&S.open)close()});
})();
