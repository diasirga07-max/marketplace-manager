(()=>{
'use strict';
// GRANTS BOOK · «Приёмка заказов»: какие предзаказы Kaspi должны прийти к нам сегодня, завтра и по дням.
// День = «Планируемая дата прибытия» из кабинета Kaspi. Данные: /api/data?module=priemka.
// Перенос даты прибытия: через сервер входа в кабинет Kaspi (kaspi-cabinet-worker; /api/data?module=priemka&op=dates|postpone),
// а если он не подключён — через расширение GRANTS BOOK 1.6.0+ в Chrome (data-gb-kaspi-req / data-gb-kaspi-res).
if(window.GB_PRIEMKA_LOADED)return;
window.GB_PRIEMKA_LOADED=true;

const API='/api/data';
const TZ='Asia/Almaty';
const KASPI_ORDER='https://kaspi.kz/mc/#/orders/';
const MODES={DELIVERY_PICKUP:'Постомат / ПВЗ',DELIVERY_REGIONAL_PICKUP:'ПВЗ',DELIVERY_REGIONAL_TODOOR:'До двери',DELIVERY_LOCAL:'По городу'};
const GROUPS=['WB','Курдай','Алматы'];
const STALE_MS=5*60000;
const EXT_MIN='1.6.0';
const EXT_ZIP='/grants-book-kaspi-date-extension-latest.zip';
const VIEW_KEY='gbPriemkaView';
const S={gen:0,editing:'',autoChecked:new Set(),extSeen:'',pp:new Map(),sel:new Set(),ppBusy:'',ppStop:false,ppFilter:'all',rerender:null,open:false,list:null,listAt:0,listLoading:false,listError:'',day:'',days:new Map(),dayLoading:'',dayError:'',view:(()=>{try{return localStorage.getItem(VIEW_KEY)==='products'?'products':'orders'}catch{return 'orders'}})(),group:'all',q:'',overflow:'',seq:0};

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

// ---------- extension channel: dates to move to / move (kaspi-postpone.js in the extension) ----------
const extVersion=()=>document.documentElement.getAttribute('data-gb-extension')||'';
function verGte(a,b){const x=String(a).split('.').map(Number),y=String(b).split('.').map(Number);for(let i=0;i<3;i++){const p=x[i]||0,q=y[i]||0;if(p!==q)return p>q}return true}
const extReady=()=>{const v=extVersion();return !!v&&verGte(v,EXT_MIN)};
const serverReady=()=>!!(S.list&&S.list.postpone&&S.list.postpone.server);
const canMove=()=>serverReady()||extReady();
let kaspiQueue=Promise.resolve();
async function serverReq(payload,timeout){
  const ctrl=new AbortController(),t=setTimeout(()=>ctrl.abort(),timeout);
  try{
    const r=await fetch(API+'?module=priemka&op='+encodeURIComponent(payload.op),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),cache:'no-store',signal:ctrl.signal});
    let j={};try{j=await r.json()}catch{j={ok:false,error:`Сервер вернул HTTP ${r.status}`}}
    if(r.status===401&&j.code==='access_required')return {ok:false,error:'Нужен код доступа GRANTS BOOK'};
    return j;
  }catch(e){throw new Error(e.name==='AbortError'?'Сервер Kaspi отвечает слишком долго — попробуйте ещё раз':e.message)}
  finally{clearTimeout(t)}
}
function kaspiReq(payload,timeout=180000){
  // Сервер (воркер) отвечает на запросы параллельно — очередь нужна только расширению.
  if(serverReady())return serverReq(payload,timeout);
  const run=()=>new Promise((resolve,reject)=>{
    const id='k'+Date.now().toString(36)+Math.random().toString(36).slice(2,7);
    document.documentElement.setAttribute('data-gb-kaspi-req',JSON.stringify({id,...payload}));
    const started=Date.now();
    const timer=setInterval(()=>{
      let r=null;try{r=JSON.parse(document.documentElement.getAttribute('data-gb-kaspi-res')||'null')}catch{}
      if(r&&r.id===id){clearInterval(timer);resolve(r)}
      else if(Date.now()-started>timeout){clearInterval(timer);reject(new Error('Расширение GRANTS BOOK не ответило. Chrome открыт и вы вошли в kaspi.kz/mc?'))}
    },250);
  });
  const p=kaspiQueue.then(run,run);kaspiQueue=p.catch(()=>{});return p;
}
const ppOf=code=>S.pp.get(code)||{state:'idle',options:[]};
function setPP(code,v){S.pp.set(code,{...ppOf(code),...v})}
const movable=code=>{const x=ppOf(code);return x.state==='ready'&&x.options&&x.options.length>0};
// Цвет строки заказа: зелёный — дату можно перенести (или уже перенесли), красный — Kaspi не даёт.
const ppKind=code=>{const x=ppOf(code);if(x.state==='done'||movable(code))return 'can';if(x.state==='ready')return 'cannot';return ''};
// Группа заказа: '0' — нельзя перенести, '1'…'5' — максимум дней переноса, 'done' — уже перенесли, '' — Kaspi ещё не ответил.
const maxDays=code=>{const o=ppOf(code).options||[];return o.length?Math.max(...o.map(x=>x.days)):0};
const ppGroup=code=>{const x=ppOf(code);if(x.state==='done')return 'done';if(x.state!=='ready')return '';return String(maxDays(code))};
const groupRank=g=>g===''?1e3:g==='done'?999:Number(g);
const daysWord=n=>n+' '+plural(n,'день','дня','дней');
function groupTitle(g){if(g==='0')return '🔴 Нельзя перенести';if(g==='done')return '✓ Уже перенесены';if(!g)return 'Kaspi ещё не ответил';return `🟢 Можно перенести максимум на ${daysWord(Number(g))}`}
function groupChip(g){if(g==='0')return '🔴 Нельзя';if(g==='done')return '✓ Перенесены';return `🟢 ${g==='1'?'1 день':'до '+daysWord(Number(g))}`}
function rerender(){if(S.rerender)S.rerender()}
// Даты переноса — порциями по 30 заказов, через сервер по 4 порции одновременно
// (134 заказа ≈ 2 с вместо 9). «Изменить дату» у одного заказа не ждёт весь день.
const DATES_CHUNK=30;
async function pool(items,limit,fn){let next=0;await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(next<items.length){const i=next++;await fn(items[i],i)}}))}
async function checkDates(codes,{quiet=false}={}){
  codes=[...new Set(codes)].filter(c=>!['loading','saving'].includes(ppOf(c).state));
  if(!codes.length)return;
  codes.forEach(c=>setPP(c,{state:'loading',error:''}));rerender();
  const parts=[];for(let i=0;i<codes.length;i+=DATES_CHUNK)parts.push(codes.slice(i,i+DATES_CHUNK));
  let stop='';
  await pool(parts,serverReady()?4:1,async part=>{
    if(stop)return;
    try{
      const r=await kaspiReq({op:'dates',codes:part},120000);
      if(!r.ok)stop=stop||r.error||'Kaspi не ответил';
      else for(const c of part){const x=r.results&&r.results[c];if(x&&x.ok)setPP(c,{state:'ready',options:x.options||[],error:''});else setPP(c,{state:'error',error:(x&&x.error)||'Kaspi не ответил'})}
    }catch(e){stop=stop||e.message}
    rerender();
  });
  if(stop){codes.filter(c=>ppOf(c).state==='loading').forEach(c=>setPP(c,{state:'error',error:stop}));rerender();if(!quiet)toast(stop,'err','Перенос дат')}
}
async function postponeOne(o,opt,ask){
  if(ask&&!confirm(`Перенести дату прибытия заказа ${o.code}${o.arrivalDate?' с '+longDate(o.arrivalDate):''} на ${longDate(opt.date)}?\n\nДата изменится в кабинете Kaspi.`))return false;
  const fromGroup=ppGroup(o.code);
  setPP(o.code,{state:'saving',error:''});rerender();
  try{
    const r=await kaspiReq({op:'postpone',code:o.code,days:opt.days,date:opt.date},120000);
    if(r.ok){setPP(o.code,{state:'done',movedTo:r.date||opt.date,options:[],fromGroup});return true}
    setPP(o.code,{state:Array.isArray(r.options)?'ready':'error',options:Array.isArray(r.options)?r.options:ppOf(o.code).options,error:r.error||'Kaspi не перенёс дату'});
    return false;
  }catch(e){setPP(o.code,{state:'error',error:e.message});return false}
  finally{rerender()}
}
// Kaspi moved some orders: day chips and other days must be re-read; the open day keeps the ✓ marks.
let afterMovesTimer=null;
function afterMoves(){
  clearTimeout(afterMovesTimer);
  afterMovesTimer=setTimeout(async()=>{S.gen++;inflight.clear();for(const k of [...S.days.keys()])if(k!==S.day)S.days.delete(k);await loadList(true);renderMain()},2500);
}
// Перенести выбранные заказы на N дней — каждый от своей текущей даты прибытия.
// Заказы, для которых Kaspi не даёт столько дней, пропускаются.
async function bulkMove(days){
  days=Number(days);const data=S.days.get(S.day);if(!data||!days)return;
  const chosen=data.orders.filter(o=>S.sel.has(o.code));
  const plan=chosen.map(o=>({o,opt:movable(o.code)?ppOf(o.code).options.find(x=>x.days===days):null})).filter(x=>x.opt);
  const skipped=chosen.length-plan.length;
  if(!plan.length){toast(`Ни для одного выбранного заказа Kaspi не даёт перенос на ${daysWord(days)}`,'warn','Перенос дат');return}
  const sample=plan.slice(0,6).map(x=>`${x.o.code}: ${x.o.arrivalDate?shortDate(x.o.arrivalDate)+' → ':''}${shortDate(x.opt.date)}`).join('\n');
  if(!confirm(`Перенести ${ordersWord(plan.length)} на ${daysWord(days)} позже?\n\n${sample}${plan.length>6?'\n…':''}`+(skipped?`\n\n${skipped} пропущу: для них Kaspi не даёт перенос на ${daysWord(days)}.`:'')+'\n\nДаты изменятся в кабинете Kaspi.'))return;
  S.ppStop=false;let ok=0,fail=0,done=0;
  S.ppBusy=`Переношу ${ordersWord(plan.length)}…`;rerender();
  // Через сервер — по 3 заказа одновременно; «Стоп» не начинает новые.
  await pool(plan,serverReady()?3:1,async x=>{
    if(S.ppStop)return;
    if(await postponeOne(x.o,x.opt,false)){ok++;S.sel.delete(x.o.code)}else fail++;
    done++;if(!S.ppStop)S.ppBusy=`Перенесено ${done} из ${plan.length}…`;rerender();
  });
  const stopped=S.ppStop;S.ppBusy='';S.ppStop=false;rerender();
  toast(`Перенесено на ${daysWord(days)}: ${ok}`+(fail?`, не удалось: ${fail}`:'')+(skipped?`, пропущено: ${skipped}`:'')+(stopped?' (остановлено)':''),fail?'warn':'ok','Перенос дат');
  if(ok)afterMoves();
}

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
.gpk-row{display:grid;grid-template-columns:104px minmax(0,1fr) auto;gap:12px;align-items:center;padding:10px 4px;border-bottom:1px solid var(--line)}
.gpk-row:last-child{border-bottom:0}
.gpk-ph{width:104px;height:104px;border-radius:12px;cursor:zoom-in;background:#fff;border:1px solid var(--line);overflow:hidden;display:grid;place-items:center;font-size:10px;color:#98a2b3;text-align:center}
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
.gpk-items{font-size:13px;line-height:1.35}.gpk-items .it{display:flex;gap:8px;align-items:center}.gpk-items .it+.it{margin-top:8px}
.gpk-items .mini{width:72px;height:72px;flex:0 0 72px;border-radius:10px;cursor:zoom-in;display:grid;place-items:center;font-size:9px;color:#98a2b3;text-align:center;background:#fff;border:1px solid var(--line);overflow:hidden}
.gpk-items .mini img{width:100%;height:100%;object-fit:contain}
.gpk-when{font-size:13px;font-weight:700}.gpk-when.late{color:var(--red)}
.gpk-sum{text-align:right;font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap}
.gpk-alert{padding:10px 12px;border-radius:10px;font-size:13px;line-height:1.4}.gpk-alert.err{background:var(--red-bg);color:var(--red)}.gpk-alert.warn{background:var(--orange-bg);color:var(--orange)}
.gpk-empty{padding:28px 10px;text-align:center;color:var(--muted);font-weight:600}
.gpk-spin{padding:28px 10px;text-align:center;color:var(--muted);font-weight:600}
.gpk-spin:before{content:"";display:inline-block;width:14px;height:14px;margin-right:8px;vertical-align:-2px;border:2px solid var(--line);border-top-color:var(--accent);border-radius:50%;animation:gpkSpin .8s linear infinite}
@keyframes gpkSpin{to{transform:rotate(360deg)}}
.gpk-note{font-size:12px;color:var(--muted);line-height:1.45}
.gpk-ppbar{display:flex;flex-wrap:wrap;gap:8px 10px;align-items:center;margin-top:10px;padding:10px 12px;border-radius:12px;background:var(--soft);font-size:13px;line-height:1.4}
.gpk-ppbar b{font-weight:800}.gpk-ppbar a{color:var(--accent);font-weight:700}
.gpk-ppbar select{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:9px;padding:7px 9px;font:600 13px/1.2 inherit;font-family:inherit;max-width:100%}
.gpk-btn.blue{background:var(--accent);border-color:var(--accent);color:#fff}
.gpk-pp{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;font-size:12px;color:var(--muted);margin-top:-2px}
.gpk-pp label{display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:700;color:var(--ink)}
.gpk-pp input{width:16px;height:16px;margin:0;accent-color:var(--accent)}
.gpk-ppopt{border:1px solid var(--accent);color:var(--accent);background:transparent;border-radius:999px;padding:4px 10px;font:700 12px/1.2 inherit;font-family:inherit;cursor:pointer;white-space:nowrap}
.gpk-ppopt:hover{background:var(--accent);color:#fff}.gpk-ppopt:disabled{opacity:.45;cursor:default;background:transparent;color:var(--accent)}
.gpk-link{border:0;background:none;color:var(--accent);font:700 12px/1.2 inherit;font-family:inherit;cursor:pointer;padding:2px 0}
.gpk-ppok{color:#12a05c;font-weight:800}.gpk-pperr{color:var(--red);font-weight:600}
.gpk-row.gpk-order{border-radius:12px;padding-left:12px;padding-right:12px;margin-bottom:6px;border:1px solid transparent;border-bottom-color:var(--line)}
.gpk-row.gpk-order.can{background:rgba(18,183,106,.09);border-color:rgba(18,183,106,.35);box-shadow:inset 5px 0 0 #12b76a}
.gpk-row.gpk-order.cannot{background:rgba(240,68,56,.08);border-color:rgba(240,68,56,.32);box-shadow:inset 5px 0 0 #f04438}
.gpk-row.sel{outline:2px solid rgba(0,122,255,.55);outline-offset:-2px}
.gpk-ppyes{color:#0f8a50;font-weight:700}.gpk-ppno{color:var(--red);font-weight:700}
.gpk-grp{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;margin:16px 2px 8px;font-size:15px;font-weight:800}
.gpk-grp:first-child{margin-top:4px}.gpk-grp .n{color:var(--muted);font-size:13px;font-weight:700}
.gpk-grp.yes>span:first-child{color:#0f8a50}.gpk-grp.no>span:first-child{color:var(--red)}
.gpk-bulk{font-weight:700}
.gpk-chip-can.on{background:#12b76a;border-color:#12b76a;color:#fff}.gpk-chip-cannot.on{background:#f04438;border-color:#f04438;color:#fff}
.gpk-ppedit{color:var(--ink);font-weight:700}
.gpk-ppedit select{border:1px solid var(--accent);background:var(--card);color:var(--ink);border-radius:9px;padding:6px 9px;font:600 13px/1.2 inherit;font-family:inherit}
.gpk-ppedit .gpk-btn{padding:6px 11px}
.gpk-setup{flex:1 1 100%;line-height:1.5}.gpk-setup ol{margin:6px 0 4px;padding-left:20px}.gpk-setup li{margin:3px 0}
.gpk-setup code{background:var(--card);border:1px solid var(--line);border-radius:6px;padding:1px 6px;font:600 12px ui-monospace,Menlo,monospace}
.gpk-setup.flash{animation:gpkFlash 1.2s ease 2}@keyframes gpkFlash{50%{box-shadow:0 0 0 3px var(--accent)}}
.gpk-extst{display:inline-block;padding:2px 8px;border-radius:999px;font-weight:800;font-size:12px;background:var(--orange-bg);color:var(--orange)}.gpk-extst.ok{background:rgba(18,183,106,.14);color:#12a05c}
.gpk-lb{position:fixed;inset:0;z-index:2147483600;background:rgba(0,0,0,.82);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;cursor:zoom-out}
.gpk-lb img{max-width:min(92vw,760px);max-height:82vh;object-fit:contain;border-radius:14px;background:#fff}
.gpk-lb div{color:#fff;font:600 14px/1.4 Inter,Arial,sans-serif;text-align:center;max-width:760px}
@media(max-width:900px){.gpk-row.gpk-order{grid-template-columns:minmax(0,1fr) auto;gap:8px 12px}.gpk-order .gpk-sum{grid-row:1;grid-column:2}.gpk-order .gpk-items,.gpk-order .gpk-when{grid-column:1/-1}
  .gpk-order .gpk-when{display:flex;flex-wrap:wrap;gap:2px 6px;align-items:baseline;font-size:12px}.gpk-order .gpk-when small{display:inline;margin:0}.gpk-order .gpk-when small+small:before{content:"·  "}}
@media(max-width:760px){.gpk-head{padding:10px 12px}.gpk-title{font-size:20px}.gpk-body{padding:12px 12px 50px}.gpk-stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.gpk-stat{padding:8px 10px}.gpk-stat b{font-size:18px}.gpk-dayhead h2{font-size:18px}
  .gpk-row{grid-template-columns:80px minmax(0,1fr) auto;gap:10px}.gpk-ph{width:80px;height:80px}.gpk-items .mini{width:60px;height:60px;flex-basis:60px}.gpk-qty{font-size:20px}.gpk-day{min-width:100px;padding:9px 10px}.gpk-day .dd{font-size:16px}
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
// День открывается в два шага: сразу строки заказов без товаров (lite, из списка) — по ним
// параллельно спрашиваем даты переноса, — затем товары и фото. Соседние дни грузятся заранее.
const inflight=new Map();
function fetchFullDay(day){
  if(!inflight.has(day))inflight.set(day,api('day',{day}).finally(()=>inflight.delete(day)));
  return inflight.get(day);
}
async function loadDay(day){
  if(!day)return;
  const have=S.days.get(day);
  if(have&&!have.lite){renderMain();return}
  const seq=++S.seq,gen=S.gen;S.dayError='';
  if(!have){
    S.dayLoading=day;renderMain();
    try{const lite=await api('day',{day,lite:1});if(gen===S.gen&&!S.days.has(day))S.days.set(day,{...lite,lite:true})}catch{}
    if(seq===S.seq){S.dayLoading=S.days.has(day)?'':day;renderMain()}
  }else renderMain();
  try{
    const data=await fetchFullDay(day);
    if(gen!==S.gen)return;
    S.days.set(day,data);
    if(data.summary)S.list={...(S.list||{}),summary:data.summary,count:(S.list&&S.list.count)};
    if(S.day===day)setTimeout(prefetchNext,800);
  }catch(e){
    if(S.day===day){const d=S.days.get(day);if(d&&d.lite)d.itemsError=e.message;else S.dayError=e.message}
  }
  finally{if(S.day===day){S.dayLoading='';renderDays();renderMain()}}
}
let prefetching=false;
async function prefetchNext(){
  if(prefetching||!S.open||!S.list||!S.list.summary)return;
  prefetching=true;
  try{
    const s=S.list.summary;
    const keys=[...(s.overdue&&s.overdue.count?['overdue']:[]),...(s.days||[]).filter(d=>d.count).map(d=>d.date)];
    const at=keys.indexOf(S.day);
    const next=[...keys.slice(at+1,at+3),...(at>0?[keys[at-1]]:[])].filter(k=>{const d=S.days.get(k);return !d||d.lite});
    const gen=S.gen;
    for(const k of next){
      if(!S.open||S.ppBusy||gen!==S.gen)break;
      let data;try{data=await fetchFullDay(k)}catch{continue}
      if(gen!==S.gen)break;
      const d=S.days.get(k);if(!d||d.lite)S.days.set(k,data);
      if(canMove()&&!S.autoChecked.has(k)){S.autoChecked.add(k);await checkDates(data.orders.map(o=>o.code).filter(c=>ppOf(c).state==='idle'),{quiet:true})}
    }
  }finally{prefetching=false}
}
function selectDay(day){if(day===S.day&&(S.days.has(day)||S.dayLoading===day))return;if(S.ppBusy){toast('Дождитесь окончания переноса','warn');return}S.day=day;S.q='';S.group='all';S.sel.clear();S.ppFilter='all';S.editing='';renderDays();loadDay(day);
  const chip=root&&root.querySelector(`[data-day="${day}"]`);if(chip&&chip.scrollIntoView)chip.scrollIntoView({block:'nearest',inline:'nearest',behavior:'smooth'})}
async function refresh(){
  if(S.ppBusy){toast('Дождитесь окончания переноса','warn');return}
  const b=$('#gpkRefresh',root);if(b){b.disabled=true;b.textContent='Обновляю…'}
  S.gen++;inflight.clear();S.days.clear();S.pp.clear();S.sel.clear();S.ppFilter='all';S.editing='';S.autoChecked.clear();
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
    if(S.ppFilter!=='all'){const g=ppGroup(o.code);if(g!==S.ppFilter&&!(g==='done'&&ppOf(o.code).fromGroup===S.ppFilter))return false}
    return matches([o.code,o.city,...items.flatMap(it=>[it.name,it.sku])].join(' '));
  });
}
// Фото: из «Прайс KASPI» (сервер), иначе из общей базы фото сайта (window.GB_PHOTOS, ключ — артикул заглавными).
function photoOf(sku,url){if(url)return url;const m=window.GB_PHOTOS;const k=String(sku||'').trim().toUpperCase();return (m&&k&&m[k])||''}
function photo(url,alt,cls,caption){
  return url?`<div class="${cls}" data-zoom="${esc(url)}" data-cap="${esc(caption||alt)}" title="Нажмите, чтобы увеличить"><img src="${esc(url)}" alt="${esc(alt)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"></div>`:`<div class="${cls}">нет фото</div>`;
}
function zoom(url,caption){
  const lb=document.createElement('div');lb.className='gpk-lb';lb.setAttribute('role','dialog');
  lb.innerHTML=`<img src="${esc(url)}" alt="" referrerpolicy="no-referrer"><div>${esc(caption||'')}</div>`;
  const close=()=>{lb.remove();document.removeEventListener('keydown',onKey,true)};
  const onKey=e=>{if(e.key==='Escape'){e.stopPropagation();close()}};
  lb.onclick=close;document.addEventListener('keydown',onKey,true);document.body.appendChild(lb);
}
function productRow(p){
  const codes=p.orders.map(c=>`<a href="${KASPI_ORDER+encodeURIComponent(c)}" target="_blank" rel="noopener">${esc(c)}</a>`).join('');
  return `<div class="gpk-row">${photo(photoOf(p.sku,p.photo),p.sku||p.name,'gpk-ph',p.name)}
    <div><div class="gpk-name">${esc(p.name)}</div>
      <div class="gpk-meta">${p.sku?`<span class="gpk-sku">${esc(p.sku)}</span>`:''}<span class="gpk-badge">${esc(p.group)}</span>${p.wbUrl?`<a href="${esc(p.wbUrl)}" target="_blank" rel="noopener">WB ↗</a>`:''}</div>
      <details class="gpk-orders"><summary>${esc(inOrders(p.orders.length))}</summary><div>${codes}</div></details></div>
    <div class="gpk-qty">${nf.format(p.quantity)}<small>шт</small></div></div>`;
}
function orderRow(o,today){
  const items=(o.items||[]);
  const list=!o.items?((S.days.get(S.day)||{}).itemsError?'<span class="gpk-badge err">Товары не загрузились — нажмите «Обновить»</span>':`<span class="gpk-spin" style="padding:0">Загружаю товары…</span>`):items.length?items.map(it=>`<div class="it">${photo(photoOf(it.sku,it.photo),it.sku||it.name,'mini',it.name)}<div><b>${esc(it.name)}</b>${Number(it.quantity)>1?` <b>×${esc(it.quantity)}</b>`:''}<div class="gpk-sku" style="color:var(--muted)">${esc(it.sku||'')}</div></div></div>`).join('')
    :`<span class="gpk-badge err">${esc(o.itemsError?'Товары не загрузились':'Нет позиций')}</span>`;
  const late=o.arrivalDate&&o.arrivalDate<today;
  const place=[o.city,MODES[o.deliveryMode]||''].filter(Boolean).join(' · ');
  const kind=ppKind(o.code);
  return `<div class="gpk-row gpk-order${kind?' '+kind:''}${S.sel.has(o.code)?' sel':''}">
    <div class="gpk-oc"><a href="${KASPI_ORDER+encodeURIComponent(o.code)}" target="_blank" rel="noopener" title="Открыть заказ в кабинете Kaspi">${esc(o.code)} ↗</a><small>${esc(place||'—')}</small></div>
    <div class="gpk-items">${list}</div>
    <div class="gpk-when${late?' late':''}"><small>Прибытие</small>${o.arrivalDate?esc(shortDate(o.arrivalDate)):'—'}<small>Передача курьеру</small>${esc(fmtTime(o.transmissionPlanned))}</div>
    <div class="gpk-sum">${money(o.totalPrice)}</div>${ppLine(o)}</div>`;
}
function ppLine(o){
  const x=ppOf(o.code),c=esc(o.code),open=`<button type="button" class="gpk-link" data-pp-open="${c}">📅 Изменить дату</button>`;
  if(!canMove())return `<div class="gpk-pp"><button type="button" class="gpk-link" data-pp-setup>📅 Изменить дату</button></div>`;
  if(x.state==='idle')return `<div class="gpk-pp">${open}</div>`;
  if(x.state==='loading')return '<div class="gpk-pp">Спрашиваю Kaspi, на какие даты можно перенести…</div>';
  if(x.state==='saving')return '<div class="gpk-pp">Сохраняю новую дату в Kaspi…</div>';
  if(x.state==='done')return `<div class="gpk-pp"><span class="gpk-ppok">✓ Новая дата прибытия: ${esc(longDate(x.movedTo))}</span></div>`;
  if(x.state==='error')return `<div class="gpk-pp"><span class="gpk-pperr">${esc(x.error||'Ошибка')}</span><button type="button" class="gpk-link" data-pp-open="${c}">Повторить</button></div>`;
  if(!x.options.length)return '<div class="gpk-pp"><span class="gpk-ppno">🔴 Kaspi не даёт перенести дату прибытия этого заказа</span></div>';
  const busy=!!S.ppBusy;
  if(S.editing===o.code&&!busy){
    return `<div class="gpk-pp gpk-ppedit"><span>Новая дата прибытия:</span><select data-pp-select="${c}" aria-label="Новая дата прибытия"><option value="">Выберите дату</option>${x.options.map(op=>`<option value="${op.days}|${esc(op.date)}">${esc(longDate(op.date))} (+${op.days} ${plural(op.days,'день','дня','дней')})</option>`).join('')}</select><button type="button" class="gpk-btn blue" data-pp-save="${c}" disabled>Сохранить</button><button type="button" class="gpk-btn" data-pp-cancel>Отмена</button></div>`;
  }
  const last=x.options[x.options.length-1].date;
  return `<div class="gpk-pp"><label title="Для переноса нескольких заказов сразу"><input type="checkbox" data-pp-sel="${c}"${S.sel.has(o.code)?' checked':''}${busy?' disabled':''}>Выбрать</label>${busy?'':open}<span class="gpk-ppyes">🟢 можно перенести ${maxDays(o.code)===1?'на 1 день':'на 1–'+esc(daysWord(maxDays(o.code)))} (до ${esc(shortDate(last))})</span></div>`;
}
function setupCard(){
  const v=extVersion(),phone=/iPhone|iPad|Android/i.test(navigator.userAgent);
  const status=v?(verGte(v,EXT_MIN)?`<span class="gpk-extst ok">подключено ${esc(v)}</span>`:`<span class="gpk-extst">стоит ${esc(v)} — нужно обновить</span>`):'<span class="gpk-extst">не найдено в этом Chrome</span>';
  const ext=phone?'':`<details style="margin-top:8px"><summary class="gpk-link" style="display:inline">Нужно прямо сейчас — через расширение GRANTS BOOK в Chrome</summary>
    <div style="margin-top:6px">Расширение: ${status}<ol>
      <li><a href="${EXT_ZIP}" download>Скачайте расширение</a> и распакуйте ZIP в постоянную папку (если GRANTS BOOK уже стоял — поверх старой папки).</li>
      <li>Откройте <code>chrome://extensions</code> <button type="button" class="gpk-link" id="gpkCopyExt">скопировать</button>, включите «Режим разработчика».</li>
      <li>«Загрузить распакованное расширение» → выберите папку (или ↻ «Обновить» у GRANTS BOOK).</li>
      <li>Войдите в <a href="https://kaspi.kz/mc/" target="_blank" rel="noopener">kaspi.kz/mc</a> в этом Chrome — раздел подхватит расширение сам.</li>
    </ol></div></details>`;
  return `<div class="gpk-setup" id="gpkSetup"><b>📅 Менять дату прибытия на сайте будет сервер входа в кабинет Kaspi</b> — тот же, что отвечает покупателям в чатах. Kaspi разрешает перенос только из кабинета продавца, поэтому сайту нужен этот сервер. Он ещё не подключён: на Vercel нет <code>KASPI_WORKER_URL</code>.
    <ol>
      <li>Запустите сервер из папки <code>kaspi-cabinet-worker</code> на Railway (Root Directory <code>kaspi-cabinet-worker</code>, Volume <code>/data</code>) с переменными <code>KASPI_LOGIN</code>, <code>KASPI_PASSWORD</code>, <code>GMAIL_USER</code>, <code>GMAIL_APP_PASSWORD</code>, <code>GB_ACCESS_CODE</code>.</li>
      <li>Railway → Settings → Networking → Generate Domain. Этот адрес впишите на Vercel в <code>KASPI_WORKER_URL</code> и сделайте Redeploy.</li>
      <li>Готово: «📅 Изменить дату» заработает здесь — с компьютера и с телефона, без расширения.</li>
    </ol>${ext}</div>`;
}
function ppBar(data){
  const codes=data.orders.map(o=>o.code);
  if(!canMove())return `<div class="gpk-ppbar" id="gpkPPBar">${setupCard()}</div>`;
  const st=codes.map(ppOf),loading=st.filter(x=>x.state==='loading').length,checked=st.filter(x=>x.state!=='idle'&&x.state!=='loading').length;
  const mov=codes.filter(movable),sel=[...S.sel].filter(c=>codes.includes(c)&&movable(c));
  const parts=[];
  if(loading)parts.push(`<span class="gpk-spin" style="padding:0">Спрашиваю Kaspi, какие даты можно выбрать (${esc(ordersWord(loading))})…</span>`);
  else parts.push(`<button type="button" class="gpk-btn" id="gpkCheck">↻ ${checked?'Обновить даты из Kaspi':'Узнать даты из Kaspi'}</button>`);
  if(checked&&!loading){
    const counts=new Map();for(const c of codes){const g=ppGroup(c);if(g)counts.set(g,(counts.get(g)||0)+1)}
    if(S.ppFilter!=='all'&&!counts.has(S.ppFilter))counts.set(S.ppFilter,0);
    for(const g of [...counts.keys()].sort((a,b)=>groupRank(a)-groupRank(b))){
      parts.push(`<button type="button" class="gpk-chip ${g==='0'?'gpk-chip-cannot':'gpk-chip-can'}${S.ppFilter===g?' on':''}" data-ppf="${esc(g)}" title="Показать только эти">${esc(groupChip(g))} · ${nf.format(counts.get(g))}</button>`);
    }
    if(S.ppFilter!=='all')parts.push(`<button type="button" class="gpk-link" data-ppf="all">Показать все</button>`);
  }
  if(S.ppBusy)parts.push(`<b>${esc(S.ppBusy)}</b><button type="button" class="gpk-btn" id="gpkStop">Стоп</button>`);
  else if(sel.length){
    const count=new Map();for(const c of sel)for(const op of ppOf(c).options)count.set(op.days,(count.get(op.days)||0)+1);
    const days=[...count.keys()].sort((a,b)=>a-b);
    parts.push(`<span class="gpk-bulk">Выбрано <b>${sel.length}</b> — перенести на</span><select id="gpkBulkDays" aria-label="На сколько дней перенести">${days.map(d=>`<option value="${d}">+${esc(daysWord(d))} — ${count.get(d)} из ${sel.length}</option>`).join('')}</select><button type="button" class="gpk-btn blue" id="gpkBulkGo">Перенести</button><button type="button" class="gpk-link" id="gpkSelNone">Снять выбор</button>`);
  }else if(mov.length>1)parts.push(`<button type="button" class="gpk-link" id="gpkSelAll">Выбрать все показанные с переносом</button>`);
  return `<div class="gpk-ppbar" id="gpkPPBar">${parts.join('')}</div>`;
}
function stat(label,value){return `<div class="gpk-stat"><small>${esc(label)}</small><b>${value}</b></div>`}

function renderMain(){
  const a=document.activeElement,keep=a&&a.id==='gpkSearch'?[a.selectionStart,a.selectionEnd]:null;
  renderMainInner();
  if(keep){const n=root&&$('#gpkSearch',root);if(n){n.focus();try{n.setSelectionRange(keep[0],keep[1])}catch{}}}
}
function renderMainInner(){
  const main=root&&$('#gpkMain',root);if(!main)return;
  if(S.listError&&!S.list){main.innerHTML=`<div class="gpk-alert err">Не удалось получить предзаказы: ${esc(S.listError)}</div>`;return}
  const s=S.list&&S.list.summary;
  if(!s){main.innerHTML='';return}
  const today=s.today,day=S.day||today,data=S.days.get(day);
  const [title,sub]=dayTitle(day,today);
  const bucket=day==='overdue'?s.overdue:day==='undated'?s.undated:(s.days.find(d=>d.date===day)||{count:0,total:0});
  const head=`<div class="gpk-card"><div class="gpk-dayhead"><h2>${esc(title)}</h2><span class="gpk-sub">${esc(sub)}</span></div>
    <div class="gpk-stats">${stat('Заказов',nf.format(data?data.totals.orders:bucket.count))}${stat('Товаров, шт',data&&!data.lite?nf.format(data.totals.units):'…')}${stat('Позиций',data&&!data.lite?nf.format(data.products.length):'…')}${stat('Сумма',money(data?data.totals.sum:bucket.total))}</div></div>`;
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
    <div class="gpk-seg" role="tablist"><button type="button" data-view="products" class="${S.view==='products'?'on':''}">По товарам · ${data.lite?"…":nf.format(data.products.length)}</button><button type="button" data-view="orders" class="${S.view==='orders'?'on':''}">По заказам · ${nf.format(data.orders.length)}</button></div>
    ${groups.length>1?['all',...groups].map(g=>`<button type="button" class="gpk-chip${S.group===g?' on':''}" data-group="${esc(g)}">${g==='all'?'Все':esc(g)}</button>`).join(''):''}
    <input class="gpk-search" id="gpkSearch" type="search" placeholder="Поиск: название, артикул, № заказа" value="${esc(S.q)}" autocomplete="off">
    <button class="gpk-btn" type="button" id="gpkCopy" title="Номера заказов по текущему фильтру — по одному в строке">📋 Номера заказов</button></div>`;
  const note=S.view==='products'?'<div class="gpk-note" style="margin-top:8px">Сколько штук каждого товара должно прийти за день — сумма по всем заказам. Нажмите «в N заказах», чтобы увидеть номера.</div>':'';
  main.innerHTML=head+warnHtml+`<div class="gpk-card">${tools}<div id="gpkPPBox"></div><div class="gpk-list" id="gpkList" style="margin-top:10px"></div>${note}</div>`;
  const current=()=>S.view==='products'?filteredProducts(data):filteredOrders(data);
  // «По заказам»: когда Kaspi ответил — группы по переносу: нельзя → 1 день → … → 5 дней → уже перенесены.
  const ordersHtml=rows=>{
    const known=rows.some(o=>ppGroup(o.code));
    if(!known)return rows.map(o=>orderRow(o,today)).join('');
    const sorted=rows.map((o,i)=>({o,i,g:ppGroup(o.code)})).sort((a,b)=>groupRank(a.g)-groupRank(b.g)||a.i-b.i);
    const size=new Map();for(const x of sorted)size.set(x.g,(size.get(x.g)||0)+1);
    let last=null;const out=[];
    for(const x of sorted){
      if(x.g!==last){
        last=x.g;const can=x.g!==''&&x.g!=='0'&&x.g!=='done';
        out.push(`<div class="gpk-grp ${x.g==='0'?'no':can?'yes':''}"><span>${esc(groupTitle(x.g))}</span><span class="n">${esc(ordersWord(size.get(x.g)))}</span>${can&&!S.ppBusy?`<button type="button" class="gpk-link" data-selgrp="${esc(x.g)}">Выбрать группу</button>`:''}</div>`);
      }
      out.push(orderRow(x.o,today));
    }
    return out.join('');
  };
  const renderList=()=>{
    const rows=current();
    $('#gpkList',main).innerHTML=S.view==='products'&&data.lite
      ?(data.itemsError?`<div class="gpk-alert err">Товары не загрузились: ${esc(data.itemsError)}. Нажмите «Обновить».</div>`:'<div class="gpk-spin">Загружаю товары и фото…</div>')
      :rows.length
      ?(S.view==='products'?rows.map(productRow).join(''):ordersHtml(rows))
      :'<div class="gpk-empty">Ничего не найдено</div>';
  };
  const renderBar=()=>{
    const box=$('#gpkPPBox',main);if(!box)return;
    box.innerHTML=S.view==='orders'?ppBar(data):'';
    const on=(id,fn)=>{const b=$('#'+id,box);if(b)b.onclick=fn};
    on('gpkCheck',()=>checkDates(data.orders.map(o=>o.code)));
    box.querySelectorAll('[data-ppf]').forEach(b=>b.onclick=()=>{const f=b.dataset.ppf;S.ppFilter=S.ppFilter===f?'all':f;renderBar();renderList()});
    on('gpkSelAll',()=>{filteredOrders(data).forEach(o=>{if(movable(o.code))S.sel.add(o.code)});renderBar();renderList()});
    on('gpkSelNone',()=>{S.sel.clear();renderBar();renderList()});
    on('gpkStop',()=>{S.ppStop=true;S.ppBusy='Останавливаю после текущего заказа…';renderBar()});
    on('gpkBulkGo',()=>bulkMove(($('#gpkBulkDays',box)||{}).value));
    on('gpkCopyExt',async()=>{try{await navigator.clipboard.writeText('chrome://extensions');toast('Адрес скопирован — вставьте его в адресную строку Chrome','ok')}catch{toast('Не удалось скопировать','err')}});
  };
  S.rerender=()=>{if(S.days.get(S.day)===data&&$('#gpkList',main)){renderBar();renderList()}};
  renderBar();renderList();
  $('#gpkList',main).onclick=e=>{
    const z=e.target.closest('[data-zoom]');if(z){zoom(z.dataset.zoom,z.dataset.cap);return}
    const sg=e.target.closest('[data-selgrp]');
    if(sg){filteredOrders(data).forEach(o=>{if(ppGroup(o.code)===sg.dataset.selgrp&&movable(o.code))S.sel.add(o.code)});renderBar();renderList();return}
    if(e.target.closest('[data-pp-setup]')){const card=$('#gpkSetup',main);if(card){card.scrollIntoView({block:'center',behavior:'smooth'});card.classList.remove('flash');void card.offsetWidth;card.classList.add('flash')}return}
    const op=e.target.closest('[data-pp-open]');
    if(op){const code=op.dataset.ppOpen;S.editing=code;if(['idle','error'].includes(ppOf(code).state))checkDates([code]);else rerender();return}
    if(e.target.closest('[data-pp-cancel]')){S.editing='';rerender();return}
    const sv=e.target.closest('[data-pp-save]');
    if(sv){
      const code=sv.dataset.ppSave,sel=main.querySelector(`[data-pp-select="${code}"]`),[days,date]=String(sel&&sel.value||'').split('|');
      const o=data.orders.find(x=>x.code===code),opt=o&&ppOf(code).options.find(x=>x.days===Number(days)&&x.date===date);
      if(!o||!opt)return;
      S.editing='';
      postponeOne(o,opt,false).then(ok=>{if(ok){toast(`Заказ ${o.code}: прибытие ${longDate(opt.date)}`,'ok','Дата изменена');afterMoves()}});
    }
  };
  $('#gpkList',main).onchange=e=>{
    const sel=e.target.closest('[data-pp-select]');
    if(sel){const b=main.querySelector(`[data-pp-save="${sel.dataset.ppSelect}"]`);if(b)b.disabled=!sel.value;return}
    const c=e.target.closest('[data-pp-sel]');if(!c)return;if(c.checked)S.sel.add(c.dataset.ppSel);else S.sel.delete(c.dataset.ppSel);renderBar();
    const row=c.closest('.gpk-row');if(row)row.classList.toggle('sel',c.checked);
  };
  // products view: zoom photos
  if(S.view==='products')$('#gpkList',main).onclick=e=>{const z=e.target.closest('[data-zoom]');if(z)zoom(z.dataset.zoom,z.dataset.cap)};
  // Расширение готово — сразу узнаём у Kaspi даты для заказов дня (один раз на день).
  if(S.view==='orders'&&canMove()&&!S.autoChecked.has(S.day)){
    S.autoChecked.add(S.day);
    const idle=data.orders.map(o=>o.code).filter(c=>ppOf(c).state==='idle');
    if(idle.length)setTimeout(()=>checkDates(idle),0);
  }
  main.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{S.view=b.dataset.view;try{localStorage.setItem(VIEW_KEY,S.view)}catch{}renderMain()});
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
// Пока раздел открыт: подхватываем расширение, как только оно появилось/обновилось, и фото из общей базы.
setInterval(()=>{if(!S.open)return;const v=extVersion();if(v!==S.extSeen){S.extSeen=v;renderMain()}},1500);
if(window.GB_PHOTO_READY&&typeof window.GB_PHOTO_READY.then==='function')window.GB_PHOTO_READY.then(()=>{if(S.open)rerender()}).catch(()=>{});
let tries=0;const boot=setInterval(()=>{tries++;if(nav(tries>40)||tries>240)clearInterval(boot)},250);
if(new URLSearchParams(location.search).get('priemka')==='1')setTimeout(()=>open(),700);
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&S.open)close()});
})();
