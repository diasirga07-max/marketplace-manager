(()=>{
'use strict';
// GRANTS BOOK · «Приёмка заказов»: какие предзаказы Kaspi должны прийти к нам сегодня, завтра и по дням.
// День = «Планируемая дата прибытия» из кабинета Kaspi. Данные: /api/data?module=priemka.
// Раздел только показывает — в Kaspi ничего не меняет.
if(window.GB_PRIEMKA_LOADED)return;
window.GB_PRIEMKA_LOADED=true;

const API='/api/data';
const TZ='Asia/Almaty';
const KASPI_ORDER='https://kaspi.kz/mc/#/orders/';
const MODES={DELIVERY_PICKUP:'Постомат / ПВЗ',DELIVERY_REGIONAL_PICKUP:'ПВЗ',DELIVERY_REGIONAL_TODOOR:'До двери',DELIVERY_LOCAL:'По городу'};
const GROUPS=['WB','Курдай','Алматы'];
const STALE_MS=5*60000;
const S={open:false,list:null,listAt:0,listLoading:false,listError:'',day:'',days:new Map(),dayLoading:'',dayError:'',view:'products',group:'all',q:'',overflow:'',seq:0};

const $=(s,r=document)=>r.querySelector(s);
const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const nf=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:0});
const money=v=>nf.format(Math.round(Number(v)||0))+' ₸';
const plural=(n,a,b,c)=>{const x=Math.abs(n)%100,y=x%10;if(x>10&&x<20)return c;if(y>1&&y<5)return b;if(y===1)return a;return c};
const ordersWord=n=>n+' '+plural(n,'заказ','заказа','заказов');
const inOrders=n=>'в '+n+' '+(n%10===1&&n%100!==11?'заказе':'заказах');
const dt=iso=>new Date(iso+'T12:00:00+05:00');
const fmtD=(iso,o)=>new Intl.DateTimeFormat('ru-RU',{timeZone:TZ,...o}).format(dt(iso));
const shortDate=iso=>fmtD(iso,{day:'numeric',month:'short'}).replace('.','');
const longDate=iso=>fmtD(iso,{day:'numeric',month:'long'});
const cap=s=>s?s[0].toUpperCase()+s.slice(1):s;
const fmtTime=ms=>ms?new Date(ms).toLocaleString('ru-RU',{timeZone:TZ,day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}).replace('.',''):'—';
function shift(iso,n){const d=dt(iso);d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
function dayName(iso,today){if(iso===today)return'Сегодня';if(iso===shift(today,1))return'Завтра';if(iso===shift(today,2))return'Послезавтра';return cap(fmtD(iso,{weekday:'long'}))}
function toast(msg,kind='info',title){if(window.GBToast)return window.GBToast(msg,kind,title)}

async function api(op,params={},timeout=180000){
  const q=new URLSearchParams({module:'priemka',op});
  for(const [k,v] of Object.entries(params))if(v!==''&&v!=null)q.set(k,v);
  const ctrl=new AbortController(),t=setTimeout(()=>ctrl.abort(),timeout);
  try{
    const r=await fetch(API+'?'+q,{cache:'no-store',signal:ctrl.signal});
    let j={};try{j=await r.json()}catch{throw new Error(`Сервер вернул HTTP ${r.status} без данных`)}
    if(!r.ok||j.ok===false){if(r.status===401&&j.code==='access_required')throw new Error('Нужен код доступа GRANTS BOOK');throw new Error(j.error||`HTTP ${r.status}`)}
    return j;
  }catch(e){if(e.name==='AbortError')throw new Error('Kaspi отвечает слишком долго. Нажмите «Обновить».');throw e}
  finally{clearTimeout(t)}
}

// ---------- styles ----------
function addStyle(){
  if($('#gbPriemkaStyle'))return;
  const st=document.createElement('style');st.id='gbPriemkaStyle';st.textContent=`
#gbPriemka{--bg:#f5f7fa;--card:#fff;--line:#e4e7ec;--ink:#101828;--muted:#667085;--soft:#f2f4f7;--accent:#007AFF;--red:#d92d20;--red-bg:rgba(240,68,56,.12);--orange:#b54708;--orange-bg:rgba(247,144,9,.13);
  position:fixed;inset:58px 0 0;z-index:2147483250;background:var(--bg);display:none;flex-direction:column;font-family:Inter,-apple-system,Arial,sans-serif;color:var(--ink);overflow:auto}
#gbPriemka *{box-sizing:border-box}
.gpk-head{background:var(--card);border-bottom:1px solid var(--line);padding:12px 18px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;position:sticky;top:0;z-index:3}
.gpk-title{font-size:24px;font-weight:800;letter-spacing:-.02em;margin-right:auto;line-height:1.15}.gpk-sub{font-size:12px;color:var(--muted);font-weight:500;letter-spacing:0}
.gpk-btn{border:1px solid var(--line);background:var(--card);border-radius:10px;padding:8px 12px;font-weight:700;cursor:pointer;color:var(--ink);font-size:13px;font-family:inherit;white-space:nowrap}
.gpk-btn:hover{background:var(--soft)}.gpk-btn.dark{background:var(--ink);color:var(--card);border-color:var(--ink)}.gpk-btn:disabled{opacity:.5;cursor:default}
.gpk-body{padding:16px 18px 60px;display:grid;gap:14px;max-width:1240px;width:100%;margin:0 auto}
.gpk-days{display:flex;gap:8px;overflow-x:auto;padding:2px 2px 6px;scrollbar-width:thin;-webkit-overflow-scrolling:touch}
.gpk-day{flex:0 0 auto;min-width:112px;text-align:left;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:14px;padding:10px 12px;cursor:pointer;font-family:inherit;display:grid;gap:2px;transition:border-color .15s,background .15s}
.gpk-day:hover{border-color:var(--muted)}
.gpk-day .dn{font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.gpk-day .dd{font-size:18px;font-weight:800;letter-spacing:-.01em}
.gpk-day .dc{font-size:12px;font-weight:600;color:var(--muted)}
.gpk-day.zero .dc{opacity:.7}
.gpk-day.over{border-color:rgba(240,68,56,.45)}.gpk-day.over .dn,.gpk-day.over .dc{color:var(--red)}
.gpk-day.on{background:var(--ink);border-color:var(--ink);color:var(--card)}.gpk-day.on .dn,.gpk-day.on .dc{color:inherit;opacity:.8}
.gpk-day.on.over{background:var(--red);border-color:var(--red)}
.gpk-card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:14px 16px}
.gpk-dayhead{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px}
.gpk-dayhead h2{margin:0;font-size:20px;font-weight:800;letter-spacing:-.01em}
.gpk-dayhead .gpk-sub{font-size:13px}
.gpk-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:12px}
.gpk-stat{background:var(--soft);border-radius:12px;padding:10px 12px}
.gpk-stat small{display:block;font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}
.gpk-stat b{display:block;font-size:22px;font-weight:800;letter-spacing:-.02em;margin-top:2px;font-variant-numeric:tabular-nums}
.gpk-tools{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.gpk-seg{display:inline-flex;background:var(--soft);border-radius:10px;padding:3px}
.gpk-seg button{border:0;background:transparent;color:var(--muted);font:700 13px/1 inherit;font-family:inherit;padding:8px 12px;border-radius:8px;cursor:pointer}
.gpk-seg button.on{background:var(--card);color:var(--ink);box-shadow:0 1px 3px rgba(0,0,0,.1)}
.gpk-chip{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:999px;padding:6px 11px;font-size:12px;font-weight:700;cursor:pointer;font-family:inherit}
.gpk-chip.on{background:var(--ink);color:var(--card);border-color:var(--ink)}
.gpk-search{flex:1 1 200px;min-width:160px;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:10px;padding:8px 11px;font:500 13px/1.2 inherit;font-family:inherit}
.gpk-list{display:grid;gap:0}
.gpk-row{display:grid;grid-template-columns:56px minmax(0,1fr) auto;gap:12px;align-items:center;padding:10px 4px;border-bottom:1px solid var(--line)}
.gpk-row:last-child{border-bottom:0}
.gpk-ph{width:56px;height:56px;border-radius:10px;background:#fff;border:1px solid var(--line);overflow:hidden;display:grid;place-items:center;font-size:10px;color:#98a2b3;text-align:center}
.gpk-ph img{width:100%;height:100%;object-fit:contain}
.gpk-name{font-weight:700;font-size:14px;line-height:1.3;overflow-wrap:anywhere}
.gpk-meta{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center;margin-top:3px;font-size:12px;color:var(--muted)}
.gpk-sku{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.gpk-badge{display:inline-block;padding:2px 7px;border-radius:999px;background:var(--soft);font-size:11px;font-weight:700;color:var(--muted)}
.gpk-badge.err{background:var(--red-bg);color:var(--red)}
.gpk-meta a,.gpk-orders a,.gpk-oc a{color:var(--accent);text-decoration:none;font-weight:600}
.gpk-qty{text-align:right;font-size:24px;font-weight:800;letter-spacing:-.02em;font-variant-numeric:tabular-nums;white-space:nowrap}
.gpk-qty small{display:block;font-size:11px;font-weight:600;color:var(--muted);letter-spacing:0}
.gpk-orders{margin-top:4px;font-size:12px}.gpk-orders summary{cursor:pointer;color:var(--muted);font-weight:600}
.gpk-orders div{display:flex;flex-wrap:wrap;gap:4px 10px;margin-top:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.gpk-row.gpk-order{grid-template-columns:150px minmax(0,1fr) 150px 96px}
.gpk-oc a{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:14px;font-weight:800;white-space:nowrap}
.gpk-oc small,.gpk-when small{display:block;font-size:11px;color:var(--muted);font-weight:600;margin-top:2px}
.gpk-items{font-size:13px;line-height:1.35}.gpk-items .it{display:flex;gap:8px;align-items:center}.gpk-items .it+.it{margin-top:6px}
.gpk-items .mini{width:34px;height:34px;flex:0 0 34px;border-radius:7px;background:#fff;border:1px solid var(--line);overflow:hidden}
.gpk-items .mini img{width:100%;height:100%;object-fit:contain}
.gpk-when{font-size:13px;font-weight:700}.gpk-when.late{color:var(--red)}
.gpk-sum{text-align:right;font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap}
.gpk-alert{padding:10px 12px;border-radius:10px;font-size:13px;line-height:1.4}.gpk-alert.err{background:var(--red-bg);color:var(--red)}.gpk-alert.warn{background:var(--orange-bg);color:var(--orange)}
.gpk-empty{padding:28px 10px;text-align:center;color:var(--muted);font-weight:600}
.gpk-spin{padding:28px 10px;text-align:center;color:var(--muted);font-weight:600}
.gpk-spin:before{content:"";display:inline-block;width:14px;height:14px;margin-right:8px;vertical-align:-2px;border:2px solid var(--line);border-top-color:var(--accent);border-radius:50%;animation:gpkSpin .8s linear infinite}
@keyframes gpkSpin{to{transform:rotate(360deg)}}
.gpk-note{font-size:12px;color:var(--muted);line-height:1.45}
@media(max-width:900px){.gpk-row.gpk-order{grid-template-columns:minmax(0,1fr) auto;gap:8px 12px}.gpk-order .gpk-sum{grid-row:1;grid-column:2}.gpk-order .gpk-items,.gpk-order .gpk-when{grid-column:1/-1}
  .gpk-order .gpk-when{display:flex;flex-wrap:wrap;gap:2px 6px;align-items:baseline;font-size:12px}.gpk-order .gpk-when small{display:inline;margin:0}.gpk-order .gpk-when small+small:before{content:"·  "}}
@media(max-width:760px){.gpk-head{padding:10px 12px}.gpk-title{font-size:20px}.gpk-body{padding:12px 12px 50px}.gpk-stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.gpk-stat{padding:8px 10px}.gpk-stat b{font-size:18px}.gpk-dayhead h2{font-size:18px}
  .gpk-row{grid-template-columns:48px minmax(0,1fr) auto;gap:10px}.gpk-ph{width:48px;height:48px}.gpk-qty{font-size:20px}.gpk-day{min-width:100px;padding:9px 10px}.gpk-day .dd{font-size:16px}
  .gpk-tools .gpk-btn{flex:1 1 auto}}
`;
  document.head.appendChild(st);
}

// ---------- shell ----------
let root=null;
function build(){
  addStyle();if(root)return root;
  root=document.createElement('section');root.id='gbPriemka';root.setAttribute('aria-label','Приёмка заказов');
  root.innerHTML=`<div class="gpk-head"><div class="gpk-title">Приёмка заказов<div class="gpk-sub">Предзаказы Kaspi по планируемой дате прибытия товара</div></div>
    <button class="gpk-btn" id="gpkRefresh" type="button">↻ Обновить</button>
    <button class="gpk-btn dark" id="gpkClose" type="button">Закрыть</button></div>
    <div class="gpk-body"><div class="gpk-days" id="gpkDays" role="tablist" aria-label="Дни прибытия"></div><div id="gpkMain"></div></div>`;
  document.body.appendChild(root);
  $('#gpkClose',root).onclick=close;
  $('#gpkRefresh',root).onclick=()=>refresh();
  $('#gpkDays',root).addEventListener('click',e=>{const b=e.target.closest('[data-day]');if(b)selectDay(b.dataset.day)});
  return root;
}

// ---------- data ----------
async function loadList(force){
  S.listLoading=true;S.listError='';renderDays();
  try{
    S.list=await api('list',force?{force:1}:{});S.listAt=Date.now();
    const s=S.list.summary;
    const valid=new Set([...s.days.map(d=>d.date),s.overdue.count?'overdue':'',s.undated.count?'undated':''].filter(Boolean));
    if(!S.day||!valid.has(S.day))S.day=s.today;
  }catch(e){S.listError=e.message}
  finally{S.listLoading=false;renderDays()}
}
async function loadDay(day){
  if(!day)return;
  if(S.days.has(day)){renderMain();return}
  const seq=++S.seq;S.dayLoading=day;S.dayError='';renderMain();
  try{
    const data=await api('day',{day});
    S.days.set(day,data);
    if(data.summary)S.list={...(S.list||{}),summary:data.summary,count:(S.list&&S.list.count)};
  }catch(e){if(seq===S.seq)S.dayError=e.message}
  finally{if(seq===S.seq){S.dayLoading='';renderDays();renderMain()}}
}
function selectDay(day){if(day===S.day&&(S.days.has(day)||S.dayLoading===day))return;S.day=day;S.q='';S.group='all';renderDays();loadDay(day);
  const chip=root&&root.querySelector(`[data-day="${day}"]`);if(chip&&chip.scrollIntoView)chip.scrollIntoView({block:'nearest',inline:'nearest',behavior:'smooth'})}
async function refresh(){
  const b=$('#gpkRefresh',root);if(b){b.disabled=true;b.textContent='Обновляю…'}
  S.days.clear();
  await loadList(true);
  if(b){b.disabled=false;b.textContent='↻ Обновить'}
  await loadDay(S.day);
}

// ---------- render ----------
function chip(key,name,date,count,cls){
  return `<button type="button" role="tab" aria-selected="${S.day===key}" class="gpk-day ${cls||''}${S.day===key?' on':''}${count?'':' zero'}" data-day="${esc(key)}"><span class="dn">${esc(name)}</span><span class="dd">${esc(date)}</span><span class="dc">${count?esc(ordersWord(count)):'нет заказов'}</span></button>`;
}
function renderDays(){
  const box=root&&$('#gpkDays',root);if(!box)return;
  const s=S.list&&S.list.summary;
  if(!s){box.innerHTML=S.listLoading?'<div class="gpk-spin">Получаю предзаказы из Kaspi…</div>':'';return}
  const today=s.today,html=[];
  if(s.overdue.count)html.push(chip('overdue','Просрочено','до '+shortDate(shift(today,-1)),s.overdue.count,'over'));
  for(const d of s.days)html.push(chip(d.date,dayName(d.date,today),shortDate(d.date),d.count,''));
  if(s.undated.count)html.push(chip('undated','Без даты','—',s.undated.count,''));
  box.innerHTML=html.join('');
}

function dayTitle(day,today){
  if(day==='overdue')return['Просроченные','Дата прибытия уже прошла, а «Прибыл» в Kaspi не отмечен'];
  if(day==='undated')return['Без даты прибытия','Kaspi не указал планируемую передачу курьеру'];
  return[dayName(day,today)+', '+longDate(day),'Должны прийти к нам — планируемая дата прибытия'];
}
function itemGroup(it){const s=String(it.sku||'').toUpperCase();return s.startsWith('OPT')?'Курдай':s.startsWith('WB')?'WB':'Алматы'}
function matches(text){return !S.q||String(text).toLowerCase().includes(S.q)}
function filteredProducts(data){
  return (data.products||[]).filter(p=>(S.group==='all'||p.group===S.group)&&matches([p.name,p.sku,...p.orders].join(' ')));
}
function filteredOrders(data){
  return (data.orders||[]).filter(o=>{
    const items=o.items||[];
    if(S.group!=='all'&&!items.some(it=>itemGroup(it)===S.group))return false;
    return matches([o.code,o.city,...items.flatMap(it=>[it.name,it.sku])].join(' '));
  });
}
function photo(url,alt,cls){
  return url?`<div class="${cls}"><img src="${esc(url)}" alt="${esc(alt)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"></div>`:`<div class="${cls}">нет фото</div>`;
}
function productRow(p){
  const codes=p.orders.map(c=>`<a href="${KASPI_ORDER+encodeURIComponent(c)}" target="_blank" rel="noopener">${esc(c)}</a>`).join('');
  return `<div class="gpk-row">${photo(p.photo,p.sku||p.name,'gpk-ph')}
    <div><div class="gpk-name">${esc(p.name)}</div>
      <div class="gpk-meta">${p.sku?`<span class="gpk-sku">${esc(p.sku)}</span>`:''}<span class="gpk-badge">${esc(p.group)}</span>${p.wbUrl?`<a href="${esc(p.wbUrl)}" target="_blank" rel="noopener">WB ↗</a>`:''}</div>
      <details class="gpk-orders"><summary>${esc(inOrders(p.orders.length))}</summary><div>${codes}</div></details></div>
    <div class="gpk-qty">${nf.format(p.quantity)}<small>шт</small></div></div>`;
}
function orderRow(o,today){
  const items=(o.items||[]);
  const list=items.length?items.map(it=>`<div class="it"><div class="mini">${it.photo?`<img src="${esc(it.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">`:''}</div><div><b>${esc(it.name)}</b>${Number(it.quantity)>1?` <b>×${esc(it.quantity)}</b>`:''}<div class="gpk-sku" style="color:var(--muted)">${esc(it.sku||'')}</div></div></div>`).join('')
    :`<span class="gpk-badge err">${esc(o.itemsError?'Товары не загрузились':'Нет позиций')}</span>`;
  const late=o.arrivalDate&&o.arrivalDate<today;
  const place=[o.city,MODES[o.deliveryMode]||''].filter(Boolean).join(' · ');
  return `<div class="gpk-row gpk-order">
    <div class="gpk-oc"><a href="${KASPI_ORDER+encodeURIComponent(o.code)}" target="_blank" rel="noopener" title="Открыть заказ в кабинете Kaspi">${esc(o.code)} ↗</a><small>${esc(place||'—')}</small></div>
    <div class="gpk-items">${list}</div>
    <div class="gpk-when${late?' late':''}"><small>Прибытие</small>${o.arrivalDate?esc(shortDate(o.arrivalDate)):'—'}<small>Передача курьеру</small>${esc(fmtTime(o.transmissionPlanned))}</div>
    <div class="gpk-sum">${money(o.totalPrice)}</div></div>`;
}
function stat(label,value){return `<div class="gpk-stat"><small>${esc(label)}</small><b>${value}</b></div>`}

function renderMain(){
  const main=root&&$('#gpkMain',root);if(!main)return;
  if(S.listError&&!S.list){main.innerHTML=`<div class="gpk-alert err">Не удалось получить предзаказы: ${esc(S.listError)}</div>`;return}
  const s=S.list&&S.list.summary;
  if(!s){main.innerHTML='';return}
  const today=s.today,day=S.day||today,data=S.days.get(day);
  const [title,sub]=dayTitle(day,today);
  const bucket=day==='overdue'?s.overdue:day==='undated'?s.undated:(s.days.find(d=>d.date===day)||{count:0,total:0});
  const head=`<div class="gpk-card"><div class="gpk-dayhead"><h2>${esc(title)}</h2><span class="gpk-sub">${esc(sub)}</span></div>
    <div class="gpk-stats">${stat('Заказов',nf.format(data?data.totals.orders:bucket.count))}${stat('Товаров, шт',data?nf.format(data.totals.units):'…')}${stat('Позиций',data?nf.format(data.products.length):'…')}${stat('Сумма',money(data?data.totals.sum:bucket.total))}</div></div>`;
  const warn=[S.listError?'Список дней мог устареть: '+S.listError:'',...((data&&data.warnings)||[])].filter(Boolean);
  const warnHtml=warn.length?`<div class="gpk-alert warn">${warn.map(esc).join('<br>')}</div>`:'';
  if(!data){
    const body=S.dayLoading===day?'<div class="gpk-card"><div class="gpk-spin">Загружаю товары по заказам дня…</div></div>'
      :S.dayError?`<div class="gpk-alert err">Не удалось загрузить заказы: ${esc(S.dayError)} <button class="gpk-btn" type="button" id="gpkRetry">Повторить</button></div>`:'';
    main.innerHTML=head+warnHtml+body;
    const retry=$('#gpkRetry',main);if(retry)retry.onclick=()=>loadDay(day);
    return;
  }
  if(!data.orders.length){
    main.innerHTML=head+warnHtml+`<div class="gpk-card"><div class="gpk-empty">${day==='overdue'?'Просроченных предзаказов нет 👍':'На этот день предзаказов нет.'}</div></div>`;
    return;
  }
  const groups=GROUPS.filter(g=>data.products.some(p=>p.group===g));
  const tools=`<div class="gpk-tools">
    <div class="gpk-seg" role="tablist"><button type="button" data-view="products" class="${S.view==='products'?'on':''}">По товарам · ${nf.format(data.products.length)}</button><button type="button" data-view="orders" class="${S.view==='orders'?'on':''}">По заказам · ${nf.format(data.orders.length)}</button></div>
    ${groups.length>1?['all',...groups].map(g=>`<button type="button" class="gpk-chip${S.group===g?' on':''}" data-group="${esc(g)}">${g==='all'?'Все':esc(g)}</button>`).join(''):''}
    <input class="gpk-search" id="gpkSearch" type="search" placeholder="Поиск: название, артикул, № заказа" value="${esc(S.q)}" autocomplete="off">
    <button class="gpk-btn" type="button" id="gpkCopy" title="Номера заказов по текущему фильтру — по одному в строке">📋 Номера заказов</button></div>`;
  const note=S.view==='products'?'<div class="gpk-note" style="margin-top:8px">Сколько штук каждого товара должно прийти за день — сумма по всем заказам. Нажмите «в N заказах», чтобы увидеть номера.</div>':'';
  main.innerHTML=head+warnHtml+`<div class="gpk-card">${tools}<div class="gpk-list" id="gpkList" style="margin-top:10px"></div>${note}</div>`;
  const current=()=>S.view==='products'?filteredProducts(data):filteredOrders(data);
  const renderList=()=>{
    const rows=current();
    $('#gpkList',main).innerHTML=rows.length
      ?(S.view==='products'?rows.map(productRow).join(''):rows.map(o=>orderRow(o,today)).join(''))
      :'<div class="gpk-empty">Ничего не найдено</div>';
  };
  renderList();
  main.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{S.view=b.dataset.view;renderMain()});
  main.querySelectorAll('[data-group]').forEach(b=>b.onclick=()=>{S.group=b.dataset.group;main.querySelectorAll('[data-group]').forEach(x=>x.classList.toggle('on',x===b));renderList()});
  $('#gpkSearch',main).oninput=e=>{S.q=e.target.value.trim().toLowerCase();renderList()};
  $('#gpkCopy',main).onclick=async()=>{
    const rows=current();
    const codes=[...new Set(S.view==='products'?rows.flatMap(p=>p.orders):rows.map(o=>o.code))];
    if(!codes.length)return;
    try{await navigator.clipboard.writeText(codes.join('\n'));toast(`Скопировано: ${ordersWord(codes.length)}`,'ok')}
    catch{toast('Не удалось скопировать номера','err')}
  };
}

// ---------- open / close / nav ----------
function setUrl(open){try{const q=new URLSearchParams(location.search);if(open)q.set('priemka','1');else q.delete('priemka');const s=q.toString();history.replaceState(history.state,'',location.pathname+(s?'?'+s:'')+location.hash)}catch{}}
async function open(){
  build();if(!S.open)S.overflow=document.body.style.overflow;S.open=true;root.style.display='flex';document.body.style.overflow='hidden';setUrl(true);
  if(S.list&&Date.now()-S.listAt>STALE_MS){S.days.clear()}
  renderDays();renderMain();
  if(!S.list||S.listError||!S.days.size){await loadList(false)}
  renderMain();loadDay(S.day);
}
function close(){S.open=false;if(root)root.style.display='none';document.body.style.overflow=S.overflow||'';setUrl(false)}

// «Приёмка заказов» — в группе «Заказы», после «Даты принятия» (запасной вариант: после «Новые заказы» / «Заказы»).
function nav(force){
  if($('#gbPriemkaNav'))return true;
  const ref=$('#gbPreNav')||(force?($('#gbNewOrdersNav')||$('[data-p="orders"]')):null);
  if(!ref||!ref.parentElement)return false;
  const b=document.createElement('button');b.id='gbPriemkaNav';b.type='button';b.className=ref.className;b.classList.remove('on','active','gbx-active');
  b.removeAttribute('aria-current');b.textContent='📥 Приёмка заказов';b.onclick=()=>open();
  ref.parentElement.insertBefore(b,ref.nextSibling);return true;
}

window.GBPriemka={open,close};
let tries=0;const boot=setInterval(()=>{tries++;if(nav(tries>40)||tries>240)clearInterval(boot)},250);
if(new URLSearchParams(location.search).get('priemka')==='1')setTimeout(()=>open(),700);
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&S.open)close()});
})();
