(()=>{
'use strict';
// GRANTS BOOK · «Демпинг»: удержание 1-го места по цене на Kaspi для выбранных товаров.
// Только интерфейс: цены конкурентов читает сервер (/api/data?module=demping),
// новая цена уходит в Kaspi через XML-прайс (grants-book-kaspi забирает op=feed).
if(window.GB_DEMPING_LOADED)return;
window.GB_DEMPING_LOADED=true;

const API='/api/data';
const FILTERS=[['all','Все'],['first','1 место'],['notFirst','Не 1 место'],['atMin','На минимуме'],['error','Ошибки'],['off','Выключены']];
const CITIES=[['710000000','Астана'],['750000000','Алматы']];
const ERR=new Set(['kaspiError','kaspiTimeout','noCode','noBase','noMin','invalid','notInPrice']);
const STATUS_CLS={first:'good',notFirst:'warn',atMin:'warn',noOffer:'bad',noCompetitors:'info',kaspiError:'bad',kaspiTimeout:'bad',noCode:'bad',noBase:'bad',noMin:'bad',invalid:'bad',notInPrice:'bad',unchecked:'muted'};
const SAVE_MS=800,TOGGLE_MS=250,CHECK_CHUNK=10,REFRESH_MS=60000; // CHECK_CHUNK: 2 пачки ретранслятора по 5 — один запрос укладывается в его таймаут
const state={open:false,tab:'demping',data:null,loading:false,error:'',filter:'all',q:'',selected:new Set(),overflow:'',busy:'',
  drafts:new Map(),errs:new Map(),timers:new Map(),saving:new Set(),saved:new Set(),progress:'',refreshTimer:null,modal:null};

// ---------- utils ----------
const $=(s,r=document)=>r.querySelector(s);
const $$=(s,r=document)=>[...r.querySelectorAll(s)];
const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const nf=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:0});
const isNum=v=>typeof v==='number'&&Number.isFinite(v);
const money=v=>isNum(v)?nf.format(Math.round(v))+' ₸':'—';
const ago=ms=>{if(!ms)return '';const m=Math.round((Date.now()-ms)/60000);return m<1?'только что':m<60?`${m} мин назад`:m<1440?`${Math.round(m/60)} ч назад`:`${Math.round(m/1440)} дн назад`};
const fmt=ms=>ms?new Date(ms).toLocaleString('ru-RU',{timeZone:'Asia/Almaty',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
const plural=(n,a,b,c)=>{const x=Math.abs(n)%100,y=x%10;if(x>10&&x<20)return c;if(y>1&&y<5)return b;if(y===1)return a;return c};
function toast(msg,kind='info',title){if(window.GBToast)return window.GBToast(msg,kind,title);console.log('[Демпинг]',title||'',msg)}

async function api(op,{params={},body,timeout=120000}={}){
  const q=new URLSearchParams({module:'demping',op});
  for(const [k,v] of Object.entries(params))if(v!==''&&v!=null)q.set(k,v);
  const ctrl=new AbortController(),t=setTimeout(()=>ctrl.abort(),timeout);
  try{
    const r=await fetch(API+'?'+q,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,cache:'no-store',signal:ctrl.signal});
    let j={};try{j=await r.json()}catch{throw new Error(`Сервер вернул HTTP ${r.status} без данных`)}
    if(!r.ok||j.ok===false){if(r.status===401&&j.code==='access_required')throw new Error('Нужен код доступа GRANTS BOOK');throw new Error(j.error||`HTTP ${r.status}`)}
    return j;
  }catch(e){if(e.name==='AbortError')throw new Error('Сервер не ответил вовремя. Попробуйте ещё раз.');throw e}
  finally{clearTimeout(t)}
}

// ---------- styles ----------
function addStyle(){
  if($('#gbDempingStyle'))return;
  const st=document.createElement('style');st.id='gbDempingStyle';st.textContent=`
#gbDemping,.gdm-menu{--bg:var(--gb-bg,#f5f5f7);--card:var(--gb-surface,#fff);--card2:var(--gb-surface-2,#fafafc);--card3:var(--gb-surface-3,#f2f2f5);--line:var(--gb-line,rgba(0,0,0,.08));--line2:var(--gb-line-2,rgba(0,0,0,.14));--ink:var(--gb-text,#1d1d1f);--muted:var(--gb-text-2,#6e6e73);--muted2:var(--gb-text-3,#8e8e93);--fill:var(--gb-fill,rgba(120,120,128,.1));--fill2:var(--gb-fill-2,rgba(120,120,128,.18));--accent:var(--gb-accent,#007aff);--accent-soft:var(--gb-accent-soft,rgba(0,122,255,.1));--accent-text:var(--gb-accent-text,#0066cc);--good:var(--gb-green-text,#248a3d);--good-bg:var(--gb-green-soft,rgba(52,199,89,.13));--green:var(--gb-green,#34c759);--warn:var(--gb-orange-text,#b25000);--warn-bg:var(--gb-orange-soft,rgba(255,149,0,.13));--orange:var(--gb-orange,#ff9500);--bad:var(--gb-red-text,#d70015);--bad-bg:var(--gb-red-soft,rgba(255,59,48,.1));--r:var(--gb-radius-md,14px);--shadow:var(--gb-shadow,0 1px 2px rgba(0,0,0,.04),0 6px 20px rgba(0,0,0,.04));--pop:var(--gb-shadow-pop,0 12px 48px rgba(0,0,0,.16))}
#gbDemping{position:fixed;top:var(--gb-topbar,58px);left:var(--gb-sb,0px);right:0;bottom:0;z-index:2147483250;background:var(--bg);display:none;flex-direction:column;font:14px/1.45 var(--gb-font,Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif);color:var(--ink);overflow:auto}
#gbDemping *{box-sizing:border-box}
:where(#gbDemping) :where(button,input,select){font:inherit;color:inherit}
.gdm-head{position:sticky;top:0;z-index:30;background:var(--card);border-bottom:1px solid var(--line);padding:12px 20px 10px;display:flex;flex-direction:column;gap:8px}
.gdm-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.gdm-title{font-size:24px;font-weight:700;letter-spacing:-.02em;margin-right:auto;line-height:1.15}.gdm-sub{display:block;color:var(--muted);font-size:12px;font-weight:500;letter-spacing:0;margin-top:2px}
.gdm-note{color:var(--muted);font-size:12px}
.gdm-btn{border:1px solid var(--line2);background:var(--card);border-radius:10px;padding:7px 12px;font-weight:600;font-size:13px;cursor:pointer;min-height:36px;white-space:nowrap;display:inline-flex;align-items:center;gap:6px}
.gdm-btn:hover{background:var(--fill)}.gdm-btn:disabled{opacity:.5;cursor:default}
.gdm-btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}.gdm-btn.primary:hover{filter:brightness(1.05);background:var(--accent)}
.gdm-btn.stop{background:var(--bad-bg);border-color:transparent;color:var(--bad)}
.gdm-btn.dark{background:var(--fill);border-color:transparent;color:var(--ink)}.gdm-btn.dark:hover{background:var(--fill2)}
.gdm-btn.danger{color:var(--bad)}
.gdm-bot{display:inline-flex;align-items:center;gap:7px;font-weight:600;font-size:13px;padding:6px 11px;border-radius:999px;background:var(--fill);color:var(--muted)}
.gdm-bot i{width:8px;height:8px;border-radius:50%;background:var(--muted2)}.gdm-bot.on{background:var(--good-bg);color:var(--good)}.gdm-bot.on i{background:var(--green);box-shadow:0 0 0 3px var(--good-bg)}
.gdm-seg{display:inline-flex;background:var(--fill);border-radius:10px;padding:2px;gap:2px}
.gdm-seg button{border:0;background:transparent;border-radius:8px;padding:6px 12px;font-weight:600;font-size:13px;cursor:pointer;color:var(--muted)}
.gdm-seg button.on{background:var(--card);color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.12)}.gdm-seg button.on.live{color:var(--warn)}
.gdm-body{padding:16px 20px 60px;max-width:1560px;width:100%;margin:0 auto}
.gdm-msg{border-radius:12px;padding:10px 14px;margin:0 0 12px;font-size:13.5px}
.gdm-msg.error{background:var(--bad-bg);color:var(--bad)}.gdm-msg.warn{background:var(--warn-bg);color:var(--warn)}.gdm-msg.info{background:var(--accent-soft);color:var(--accent-text)}
.gdm-kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin-bottom:14px}
.gdm-kpi{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:12px 14px;text-align:left;cursor:pointer;box-shadow:var(--shadow);display:flex;flex-direction:column;gap:2px;transition:border-color .15s}
.gdm-kpi:hover{border-color:var(--line2)}.gdm-kpi.on{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
.gdm-kpi span{color:var(--muted);font-size:12.5px;font-weight:600}.gdm-kpi b{font-size:24px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.gdm-kpi.k-good b{color:var(--good)}.gdm-kpi.k-warn b{color:var(--warn)}.gdm-kpi.k-bad b{color:var(--bad)}
.gdm-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
.gdm-search{flex:1 1 240px;min-width:180px;border:1px solid var(--line2);background:var(--card);border-radius:10px;padding:8px 12px;min-height:36px}
.gdm-chips{display:flex;gap:2px;flex-wrap:wrap;background:var(--fill);padding:2px;border-radius:10px}
.gdm-chip{border:0;background:transparent;border-radius:8px;padding:6px 10px;font-weight:600;font-size:12.5px;cursor:pointer;color:var(--muted)}.gdm-chip.on{background:var(--card);color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.12)}
.gdm-chip em{font-style:normal;color:var(--muted2);margin-left:4px;font-variant-numeric:tabular-nums}
.gdm-bulk{display:none;position:sticky;top:var(--gdm-head-h,0px);z-index:20;background:var(--card);border:1px solid var(--accent);border-radius:var(--r);padding:10px 12px;margin-bottom:10px;gap:8px;align-items:center;flex-wrap:wrap;box-shadow:var(--pop)}
.gdm-bulk.on{display:flex}.gdm-bulk b{margin-right:4px}
.gdm-bulk label{display:inline-flex;align-items:center;gap:5px;font-size:12.5px;color:var(--muted);font-weight:600}
.gdm-in,.gdm-sel2{border:1px solid var(--line2);background:var(--card);border-radius:8px;padding:6px 8px;min-height:32px;font-variant-numeric:tabular-nums}
.gdm-in{width:96px}.gdm-in:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}.gdm-in.err,.gdm-in.err:focus{border-color:var(--bad);background:var(--bad-bg);box-shadow:0 0 0 3px var(--bad-bg)}
.gdm-sep{width:1px;height:24px;background:var(--line2);margin:0 2px}
.gdm-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:var(--r);background:var(--card);box-shadow:var(--shadow)}
.gdm-grid{min-width:1090px}
.gdm-th,.gdm-tr{display:grid;grid-template-columns:26px 40px 84px minmax(200px,2.2fr) minmax(140px,1.3fr) 92px 92px 60px 62px 62px 84px 32px;gap:0 8px;align-items:center;padding:10px 12px}
.gdm-th{position:sticky;top:0;z-index:2;background:var(--card2);border-bottom:1px solid var(--line);font-size:11.5px;font-weight:700;color:var(--muted);text-transform:none;padding-top:9px;padding-bottom:9px}
.gdm-tr{border-bottom:1px solid var(--line)}.gdm-tr:last-child{border-bottom:0}
.gdm-tr.off{background:var(--card2)}.gdm-tr.off .c-prod,.gdm-tr.off .c-price{opacity:.65}.gdm-tr.sel{background:var(--accent-soft)}
.gdm-tr .c-det{grid-column:4/-1;font-size:12px;color:var(--muted);display:flex;gap:6px 12px;flex-wrap:wrap;align-items:center;margin-top:4px}
#gbDemping .gdm-lab{display:none}
.c-pos b{display:block;font-variant-numeric:tabular-nums;font-size:13.5px}.c-pos span{display:block;color:var(--muted);font-size:11.5px}
.c-prod{display:flex;gap:10px;align-items:center;min-width:0}
.gdm-ph{width:44px;height:44px;border-radius:10px;object-fit:contain;background:var(--gb-photo-bg,#fff);border:1px solid var(--line);flex:0 0 44px}
.gdm-ph.none{display:grid;place-items:center;color:var(--muted2);font-size:18px}
.c-prod .t{min-width:0}.c-prod .n{font-weight:600;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.c-prod .s{color:var(--muted);font-size:12px;display:flex;gap:8px;flex-wrap:wrap}.c-prod .s code{font:12px var(--gb-mono,ui-monospace,Menlo,monospace)}
.c-prod a{color:var(--accent-text);text-decoration:none}.c-prod a:hover{text-decoration:underline}
.c-price b{display:block;font-size:16px;font-variant-numeric:tabular-nums}.c-price b.base{color:var(--muted)}
.c-price span{display:block;font-size:11.5px;color:var(--muted);line-height:1.35}.c-price span.kaspi{color:var(--warn)}
.c-num .gdm-in{width:100%}
.c-num small{display:block;font-size:11px;color:var(--muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.c-num small.err{color:var(--bad);white-space:normal;line-height:1.25}
.c-prof b{font-variant-numeric:tabular-nums}.c-prof b.neg{color:var(--bad)}.c-prof b.pos{color:var(--good)}
.gdm-sw{position:relative;display:inline-block;width:38px;height:22px;vertical-align:middle;flex:0 0 38px}
.gdm-sw input{position:absolute;inset:0;opacity:0;margin:0;cursor:pointer;z-index:1}
.gdm-sw i{position:absolute;inset:0;border-radius:22px;background:var(--fill2);transition:background .2s}
.gdm-sw i:after{content:"";position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.3);transition:transform .2s}
.gdm-sw input:checked+i{background:var(--green)}.gdm-sw input:checked+i:after{transform:translateX(16px)}
.gdm-sw input:focus-visible+i{outline:2px solid var(--accent);outline-offset:2px}.gdm-sw.err i{box-shadow:0 0 0 2px var(--bad)}
.gdm-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:700;white-space:nowrap}
.gdm-pill.good{background:var(--good-bg);color:var(--good)}.gdm-pill.warn{background:var(--warn-bg);color:var(--warn)}.gdm-pill.bad{background:var(--bad-bg);color:var(--bad)}.gdm-pill.info{background:var(--accent-soft);color:var(--accent-text)}.gdm-pill.muted{background:var(--fill);color:var(--muted)}
.gdm-err{color:var(--bad)}.gdm-ok{color:var(--good)}
.gdm-dots{border:0;background:transparent;border-radius:8px;width:32px;height:32px;cursor:pointer;font-size:18px;line-height:1;color:var(--muted)}.gdm-dots:hover{background:var(--fill)}
.gdm-menu{position:fixed;z-index:2147483400;background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:var(--pop);padding:4px;min-width:210px;display:flex;flex-direction:column}
.gdm-menu button{border:0;background:transparent;text-align:left;padding:9px 12px;border-radius:8px;cursor:pointer;font-weight:500}.gdm-menu button:hover{background:var(--fill)}.gdm-menu button.danger{color:var(--bad)}
.gdm-empty{color:var(--muted);text-align:center;padding:40px 16px}
.gdm-sk{background:linear-gradient(90deg,var(--fill) 25%,var(--fill2) 37%,var(--fill) 63%);background-size:400% 100%;animation:gdmsk 1.3s ease infinite;border-radius:8px}
@keyframes gdmsk{0%{background-position:100% 50%}100%{background-position:0 50%}}
.gdm-modal{position:fixed;inset:0;z-index:2147483450;background:rgba(0,0,0,.35);display:none;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(2px)}
.gdm-modal.on{display:flex}
.gdm-dlg{background:var(--card);color:var(--ink);border-radius:18px;box-shadow:var(--pop);width:min(860px,100%);max-height:min(88vh,900px);display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--line)}
.gdm-dlg.narrow{width:min(520px,100%)}
.gdm-dlg-h{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--line)}.gdm-dlg-h h3{margin:0;font-size:17px;margin-right:auto}
.gdm-dlg-b{padding:14px 18px;overflow:auto;flex:1}.gdm-dlg-f{display:flex;gap:8px;justify-content:flex-end;align-items:center;padding:12px 18px;border-top:1px solid var(--line);flex-wrap:wrap}
.gdm-pick{display:grid;grid-template-columns:28px 44px minmax(0,1fr) 110px 120px;gap:10px;align-items:center;padding:8px 4px;border-bottom:1px solid var(--line)}
.gdm-pick.dis{opacity:.55}.gdm-pick .r{text-align:right;font-variant-numeric:tabular-nums;font-size:13px}.gdm-pick .r small{display:block;color:var(--muted);font-size:11px}
.gdm-hist{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}.gdm-hist th,.gdm-hist td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}.gdm-hist th{color:var(--muted);font-size:12px}
.gdm-form{display:grid;grid-template-columns:150px 1fr;gap:10px 14px;align-items:center}.gdm-form .gdm-in,.gdm-form .gdm-sel2{width:100%;max-width:260px}
.gdm-form small{grid-column:2;color:var(--muted);font-size:12px;margin-top:-6px}
.gdm-pre{background:var(--card3);border-radius:10px;padding:10px;font:12px/1.5 var(--gb-mono,ui-monospace,Menlo,monospace);white-space:pre-wrap;word-break:break-word;max-height:300px;overflow:auto}
.gdm-progress{font-size:12.5px;color:var(--accent-text)}
/* вкладки и ★ ТОП */
.gdm-tabsrow{gap:10px}
.gdm-tabs{display:inline-flex;background:var(--fill);border-radius:10px;padding:2px;gap:2px}
.gdm-tabs button{border:0;background:transparent;border-radius:8px;padding:6px 14px;font-weight:600;font-size:13.5px;cursor:pointer;color:var(--muted)}
.gdm-tabs button.on{background:var(--card);color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.12)}
.gdm-tabs em{font-style:normal;color:var(--muted2);margin-left:6px;font-variant-numeric:tabular-nums}
.gdm-topcnt{font-weight:600;font-size:13px;color:var(--warn)}
.gdm-star{border:0;background:transparent;width:28px;height:28px;border-radius:8px;cursor:pointer;font-size:18px;line-height:1;color:var(--muted2);flex:0 0 28px;padding:0}
.gdm-star:hover{background:var(--fill)}.gdm-star.on{color:var(--orange)}
.gdm-btn.sm{min-height:30px;padding:5px 10px;font-size:12.5px;border-radius:9px}
/* «Все товары» */
.gdm-atools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px}
.gdm-afl{display:contents}.gdm-afl-h,.gdm-afl-bg{display:none}
#gbDemping .gdm-mob{display:none}
.gdm-tog{border:1px solid var(--line2);background:var(--card);border-radius:10px;padding:7px 12px;font-weight:600;font-size:13px;min-height:36px;cursor:pointer;white-space:nowrap}
.gdm-tog:hover{background:var(--fill)}.gdm-tog.on{background:var(--warn-bg);border-color:transparent;color:var(--warn)}
.gdm-tog em{font-style:normal;margin-left:4px;color:var(--muted2)}.gdm-tog.on em{color:inherit}
.gdm-chk{display:inline-flex;align-items:center;gap:6px;font-weight:600;font-size:13px;min-height:36px;padding:0 4px;cursor:pointer;white-space:nowrap}
.gdm-range{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--muted);font-weight:600;white-space:nowrap}.gdm-range .gdm-in{width:84px}
.gdm-cat{position:relative}
.gdm-cat>.gdm-tog{max-width:260px;overflow:hidden;text-overflow:ellipsis}
.gdm-catpanel{position:absolute;top:calc(100% + 6px);left:0;z-index:40;width:340px;max-width:calc(100vw - 32px);background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:var(--pop);padding:8px;display:none}
.gdm-cat.open .gdm-catpanel{display:block}
.gdm-catpanel .gdm-search{width:100%;min-width:0}
.gdm-catbar{display:flex;gap:6px;margin-top:6px}
.gdm-catlist{max-height:320px;overflow:auto;margin-top:6px}
.gdm-catlist label{display:flex;gap:8px;align-items:center;padding:6px 8px;border-radius:8px;cursor:pointer;font-size:13px}
.gdm-catlist label:hover{background:var(--fill)}.gdm-catlist em{margin-left:auto;font-style:normal;color:var(--muted2);font-variant-numeric:tabular-nums}
.gdm-asum{position:sticky;top:var(--gdm-head-h,0px);z-index:20;display:flex;gap:8px;align-items:center;flex-wrap:wrap;background:var(--bg);padding:6px 0 8px;font-size:13px;color:var(--muted);min-height:44px}
.gdm-asum.sel{background:var(--card);border:1px solid var(--accent);border-radius:var(--r);padding:8px 12px;box-shadow:var(--pop);color:var(--ink);margin-bottom:8px}
.gdm-asum b{color:var(--ink)}
.gdm-agrid{min-width:1080px}
.gdm-ath,.gdm-ar{display:grid;grid-template-columns:26px 28px 44px minmax(200px,2.4fr) minmax(100px,1fr) 112px 56px 48px 84px 84px 136px 104px;gap:0 8px;align-items:center;padding:8px 12px}
.gdm-ath{background:var(--card2);border-bottom:1px solid var(--line);font-size:11.5px;font-weight:700;color:var(--muted)}
.gdm-ath [data-sort]{cursor:pointer;user-select:none}.gdm-ath [data-sort]:hover{color:var(--ink)}.gdm-ath .on{color:var(--accent-text)}
.gdm-ar{border-bottom:1px solid var(--line)}.gdm-ar.sel{background:var(--accent-soft)}
.gdm-ar .gdm-ph{width:40px;height:40px;flex-basis:40px}
#gbDemping .a-num{font-variant-numeric:tabular-nums;text-align:right}
.a-prod{min-width:0}.a-prod .n{font-weight:600;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.a-prod .s{color:var(--muted);font-size:12px;display:flex;gap:8px;flex-wrap:wrap}.a-prod .s code{font:12px var(--gb-mono,ui-monospace,Menlo,monospace)}
.a-prod a{color:var(--accent-text);text-decoration:none}.a-prod a:hover{text-decoration:underline}.a-prod .cat-m{display:none}
.a-cat{font-size:12.5px;color:var(--muted);overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.a-price b{display:block;font-variant-numeric:tabular-nums}.a-price span{display:block;font-size:11px;color:var(--muted);line-height:1.3}
.a-prof b.neg{color:var(--bad)}.a-prof b.pos{color:var(--good)}
.a-act{text-align:right}
.gdm-more{padding:14px;text-align:center;color:var(--muted);font-size:12.5px}
@media(max-width:1100px){.gdm-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:760px){
 .gdm-head{padding:10px 14px 8px;position:static}.gdm-title{font-size:20px}.gdm-body{padding:12px 12px 70px}
 .gdm-kpis{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.gdm-kpi b{font-size:20px}.gdm-kpi:first-child{grid-column:1/-1}
 .gdm-wrap{border:0;background:transparent;box-shadow:none;overflow:visible}.gdm-grid{min-width:0}.gdm-th{display:none}
 .gdm-tr{grid-template-columns:28px minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) 34px;grid-template-areas:"chk prod prod prod menu" "pos pos price price price" "min min max max step" "low low rai rai on" "prof prof prof prof prof" "det det det det det";gap:10px 8px;background:var(--card);border:1px solid var(--line);border-radius:var(--r);margin-bottom:10px;padding:12px;box-shadow:var(--shadow)}
 .gdm-tr:last-child{border-bottom:1px solid var(--line)}
 .c-chk{grid-area:chk}.c-on{grid-area:on;display:flex;align-items:center;justify-content:flex-end;gap:6px}.c-pos{grid-area:pos}.c-prod{grid-area:prod}.c-price{grid-area:price;text-align:right}.c-min{grid-area:min}.c-max{grid-area:max}.c-step{grid-area:step}.c-low{grid-area:low}.c-rai{grid-area:rai}.c-prof{grid-area:prof}.c-menu{grid-area:menu}.gdm-tr .c-det{grid-area:det;margin-top:0}
 .c-low,.c-rai{display:flex;align-items:center;gap:8px}.c-prof{display:flex;gap:6px;align-items:baseline}
 #gbDemping .gdm-lab{display:block;font-size:11px;color:var(--muted);font-weight:600;margin-bottom:3px}#gbDemping :is(.c-on,.c-low,.c-rai,.c-prof) .gdm-lab{margin:0}
 .gdm-bulk{border-radius:12px}.gdm-bulk .gdm-in{width:84px}
 .gdm-pick{grid-template-columns:24px 40px minmax(0,1fr) 90px}.gdm-pick .r.rec{display:none}
 .gdm-form{grid-template-columns:1fr}.gdm-form small{grid-column:1}
 .gdm-modal{padding:0;align-items:flex-end}.gdm-dlg{border-radius:18px 18px 0 0;max-height:92vh}
 .gdm-tabs{width:100%}.gdm-tabs button{flex:1}
 #gbDemping .gdm-mob{display:inline-flex}
 .gdm-atools .gdm-search{flex:1 1 100%}
 .gdm-afl{display:flex;flex-direction:column;align-items:stretch;gap:12px;position:fixed;left:0;right:0;bottom:0;z-index:2147483300;background:var(--card);border-radius:18px 18px 0 0;box-shadow:var(--pop);padding:14px 16px calc(16px + env(safe-area-inset-bottom));max-height:85vh;overflow:auto;transform:translateY(105%);transition:transform .2s ease;visibility:hidden}
 .gdm-afl.open{transform:none;visibility:visible}
 .gdm-afl-h{display:flex;align-items:center;justify-content:space-between;font-size:17px}
 .gdm-afl-bg.open{display:block;position:fixed;inset:0;z-index:2147483290;background:rgba(0,0,0,.3)}
 .gdm-afl .gdm-tog,.gdm-afl .gdm-sel2{width:100%;max-width:none;text-align:left}
 .gdm-range .gdm-in{flex:1;width:auto}
 .gdm-catpanel{position:static;width:auto;max-width:none;box-shadow:none;margin-top:6px}
 .gdm-agrid{min-width:0}.gdm-ath{display:none}
 .gdm-ar{grid-template-columns:24px 48px minmax(0,1fr) minmax(0,1fr) 34px;grid-template-areas:"chk ph prod prod star" "price price qty days days" "rec rec prof prof prof" "st st st act act";gap:8px;background:var(--card);border:1px solid var(--line);border-radius:var(--r);margin-bottom:10px;padding:12px;box-shadow:var(--shadow)}
 .a-chk{grid-area:chk}.a-star{grid-area:star;justify-self:end}.a-ph{grid-area:ph}.a-prod{grid-area:prod}.a-cat{display:none}.a-price{grid-area:price}.a-qty{grid-area:qty}.a-days{grid-area:days}.a-rec{grid-area:rec}.a-prof{grid-area:prof}.a-st{grid-area:st}.a-act{grid-area:act;justify-self:end}
 #gbDemping .a-num{text-align:left}
 .a-prod .cat-m{display:inline}
 .gdm-asum{top:0}
}
`;document.head.appendChild(st);
}

// ---------- data helpers ----------
const items=()=>state.data?state.data.items:[];
const bySku=sku=>items().find(i=>i.sku===sku);
function flagsOf(i){const e=ERR.has(i.status&&i.status.code);return{first:i.enabled&&!e&&i.place===1,notFirst:i.enabled&&!e&&!!i.checkedAt&&i.place!==1,atMin:i.enabled&&!e&&!!(i.flags&&i.flags.atMin),error:e}}
function counters(){const l=items().map(i=>({i,f:flagsOf(i)}));return{inDemping:l.filter(x=>x.i.enabled).length,first:l.filter(x=>x.f.first).length,notFirst:l.filter(x=>x.f.notFirst).length,atMin:l.filter(x=>x.f.atMin).length,error:l.filter(x=>x.f.error).length,off:l.filter(x=>!x.i.enabled).length,all:l.length}}
function matches(i){
  const f=flagsOf(i);
  if(state.filter==='first'&&!f.first)return false;
  if(state.filter==='notFirst'&&!f.notFirst)return false;
  if(state.filter==='atMin'&&!f.atMin)return false;
  if(state.filter==='error'&&!f.error)return false;
  if(state.filter==='off'&&i.enabled)return false;
  const q=state.q.trim().toLowerCase();
  if(q&&!q.split(/\s+/).every(t=>(i.sku+' '+(i.name||'')).toLowerCase().includes(t)))return false;
  return true;
}
const visible=()=>items().filter(matches);

// Local check of a numeric field (the server checks again).
function fieldError(item,field,value,draft){
  if(field==='step'){if(value==='')return '';const n=Number(value);if(!/^\d+$/.test(value)||n<=0)return 'Целое > 0';if(item.basePrice&&n>=item.basePrice)return 'Шаг больше цены';return ''}
  if(value===''){if(field==='min'&&(draft.enabled??item.enabled))return 'Нужна мин. цена';return ''}
  if(!/^\d+$/.test(value))return 'Целое число ₸';
  const n=Number(value);if(n<=0)return 'Больше 0';
  const b=item.bounds;if(b&&(n<b.lo||n>b.hi))return `${nf.format(b.lo)}–${nf.format(b.hi)} ₸ (50–150%)`;
  const min=field==='min'?n:numOr(draft.min,item.min),max=field==='max'?n:numOr(draft.max,item.max??item.basePrice);
  if(min!=null&&max!=null&&min>max)return field==='min'?'Больше макс.':'Меньше мин.';
  return '';
}
function numOr(v,fallback){if(v==null)return fallback;if(v==='')return null;return /^\d+$/.test(String(v))?Number(v):fallback}

// ---------- skeleton ----------
function build(){
  addStyle();let root=$('#gbDemping');if(root)return root;
  root=document.createElement('section');root.id='gbDemping';root.setAttribute('aria-label','Демпинг');
  root.innerHTML=`<div class="gdm-head">
  <div class="gdm-row"><div class="gdm-title">Демпинг<span class="gdm-sub">Удержание 1-го места по цене на Kaspi · только выбранные товары</span></div>
    <span class="gdm-bot" id="gdmBot"><i></i><span>Бот остановлен</span></span>
    <button class="gdm-btn primary" id="gdmToggle" type="button">Запустить</button>
    <div class="gdm-seg" id="gdmMode" role="group" aria-label="Режим"><button type="button" data-m="test">Тест</button><button type="button" data-m="live" class="live">Боевой</button></div>
    <button class="gdm-btn" id="gdmSettings" type="button">Настройки</button>
    <button class="gdm-btn dark" id="gdmClose" type="button">Закрыть</button></div>
  <div class="gdm-note" id="gdmNote">Kaspi забирает XML-прайс примерно раз в час — новая цена появится на Kaspi с задержкой</div>
  <div class="gdm-row gdm-tabsrow"><div class="gdm-tabs" id="gdmTabs" role="tablist" aria-label="Вкладки раздела"><button type="button" role="tab" data-tab="demping">В демпинге<em></em></button><button type="button" role="tab" data-tab="all">Все товары<em></em></button></div><span class="gdm-topcnt" id="gdmTopCnt"></span></div>
</div>
<div class="gdm-body">
  <div id="gdmMsg"></div>
  <div id="gdmPaneD" role="tabpanel">
  <div class="gdm-kpis" id="gdmKpis"></div>
  <div class="gdm-tools">
    <input class="gdm-search" id="gdmQ" type="search" placeholder="Поиск по артикулу или названию" autocomplete="off">
    <div class="gdm-chips" id="gdmFilters"></div>
    <button class="gdm-btn primary" id="gdmAdd" type="button">＋ Добавить товары</button>
    <button class="gdm-btn" id="gdmCheck" type="button">Проверить сейчас</button>
    <button class="gdm-btn" id="gdmCsv" type="button">Экспорт CSV</button>
    <span class="gdm-progress" id="gdmProgress"></span>
  </div>
  <div class="gdm-bulk" id="gdmBulk"></div>
  <div id="gdmList"></div>
  </div>
  <div id="gdmPaneA" role="tabpanel" hidden>${allSkeleton()}</div>
</div>
<div class="gdm-modal" id="gdmModal"></div>`;
  document.body.appendChild(root);
  $('#gdmClose',root).onclick=close;
  $('#gdmToggle',root).onclick=toggleBot;
  $$('#gdmMode button',root).forEach(b=>b.onclick=()=>setMode(b.dataset.m));
  $('#gdmSettings',root).onclick=openSettings;
  $('#gdmAdd',root).onclick=openAdd;
  $('#gdmCheck',root).onclick=()=>checkNow([...state.selected]);
  $('#gdmCsv',root).onclick=exportCsv;
  const q=$('#gdmQ',root);let qt=null;q.oninput=()=>{clearTimeout(qt);qt=setTimeout(()=>{state.q=q.value;renderList();renderKpis()},150)};
  const list=$('#gdmList',root);
  list.addEventListener('input',onFieldInput);
  list.addEventListener('change',onFieldChange);
  list.addEventListener('click',onListClick);
  $('#gdmModal',root).addEventListener('click',e=>{if(e.target.id==='gdmModal')closeModal()});
  $$('#gdmTabs button',root).forEach(b=>b.onclick=()=>switchTab(b.dataset.tab));
  wireAll(root);
  return root;
}

// ---------- render ----------
function render(){
  const root=build();
  renderHead();renderTabs();renderMsg();renderKpis();renderFilters();renderBulk();renderList();
  if(state.tab==='all')renderAllTab();
  return root;
}
function renderTabs(){
  const n={demping:state.data?items().length:null,all:catalog.rows?catalog.rows.length:state.data&&state.data.catalog?state.data.catalog.rows:null};
  $$('#gdmTabs button').forEach(b=>{const on=b.dataset.tab===state.tab;b.classList.toggle('on',on);b.setAttribute('aria-selected',String(on));b.querySelector('em').textContent=n[b.dataset.tab]!=null?nf.format(n[b.dataset.tab]):''});
  $('#gdmPaneD').hidden=state.tab!=='demping';$('#gdmPaneA').hidden=state.tab!=='all';
  renderTopCount();
}
function switchTab(tab){
  if(tab!=='all')tab='demping';if(state.tab===tab)return;
  state.tab=tab;closeAllPopups();renderTabs();
  const root=$('#gbDemping');if(root)root.scrollTop=0;
  if(tab==='all')renderAllTab({reset:true});else{renderKpis();renderBulk();renderList()}
}
function syncHeadHeight(){const root=$('#gbDemping'),h=root&&$('.gdm-head',root);if(h)root.style.setProperty('--gdm-head-h',getComputedStyle(h).position==='sticky'?h.offsetHeight+'px':'0px')}
function renderHead(){
  setTimeout(syncHeadHeight,0);
  const s=state.data&&state.data.settings;const bot=$('#gdmBot'),t=$('#gdmToggle');
  const on=!!(s&&s.botEnabled);
  bot.classList.toggle('on',on);bot.querySelector('span').textContent=on?'Бот активен':'Бот остановлен';
  t.textContent=on?'Остановить':'Запустить';t.className='gdm-btn '+(on?'stop':'primary');t.disabled=!s||state.busy==='bot';
  $$('#gdmMode button').forEach(b=>{b.classList.toggle('on',!!s&&s.mode===b.dataset.m);b.disabled=!s||state.busy==='mode'});
  const note=$('#gdmNote');const feed=state.data&&state.data.feed;
  let extra='';
  if(s&&s.mode==='live'&&on)extra=' · Боевой режим: цены демпинга уходят в XML-прайс';
  else if(s&&s.mode==='live')extra=' · Боевой режим, но бот остановлен — цены в Kaspi не уходят';
  else if(s)extra=' · Тест: бот считает цены, но в Kaspi их не отправляет';
  note.textContent='Kaspi забирает XML-прайс примерно раз в час — новая цена появится на Kaspi с задержкой'+extra+(feed&&feed.updatedAt?` · фид обновлён ${ago(Date.parse(feed.updatedAt))}${feed.mode==='live'?`, цен в фиде: ${feed.count}`:''}`:'');
}
function renderMsg(){
  const box=$('#gdmMsg');const d=state.data;const out=[];
  if(state.error)out.push(`<div class="gdm-msg error">${esc(state.error)}</div>`);
  if(d&&d.catalog&&d.catalog.error)out.push(`<div class="gdm-msg error">«Прайс KASPI» не прочитан: ${esc(d.catalog.error)}</div>`);
  else if(d&&d.catalog&&d.catalog.missing&&d.catalog.missing.length){const names={kaspiUrl:'Ссылка товара КASPI',kaspiCode:'Код товара Kaspi',photo:'_PHOTO_URL_FOR_PRINT',basePrice:'Цена Kaspi округл. до 10',quantity:'Количество',deliveryDays:'Дни доставки',tax:'Налог',commission:'Комиссия Kaspi',pack:'Расходы на упаковку',delivery:'Доставка',ads:'Цена за рекламу',cost:'Цена оптовая',name:'Название',category:'Категория',lowPrice:'Низкая цена Kaspi (₸)',place:'Место GRANTS BOOK по цене'};
    out.push(`<div class="gdm-msg warn">В «Прайс KASPI» не найдены колонки: ${esc(d.catalog.missing.map(k=>names[k]||k).join(', '))}</div>`)}
  if(d&&d.catalog&&d.catalog.notes&&d.catalog.notes.length)out.push(`<div class="gdm-msg warn">${esc(d.catalog.notes.join(' · '))}</div>`);
  if(d&&d.storage&&d.storage.lastError)out.push(`<div class="gdm-msg warn">Хранилище: ${esc(d.storage.lastError)}</div>`);
  box.innerHTML=out.join('');
}
function renderKpis(){
  const c=counters();const tiles=[['all','В демпинге',c.inDemping,''],['first','На 1 месте',c.first,'k-good'],['notFirst','Не на 1 месте',c.notFirst,'k-warn'],['atMin','На мин. цене',c.atMin,'k-warn'],['error','Ошибки',c.error,c.error?'k-bad':'']];
  $('#gdmKpis').innerHTML=state.data?tiles.map(([f,l,v,k])=>`<button type="button" class="gdm-kpi ${k} ${state.filter===f&&f!=='all'?'on':''}" data-f="${f}"><span>${l}</span><b>${nf.format(v)}</b></button>`).join(''):Array.from({length:5},()=>`<div class="gdm-kpi"><div class="gdm-sk" style="height:12px;width:60%"></div><div class="gdm-sk" style="height:24px;width:40%;margin-top:6px"></div></div>`).join('');
  $$('#gdmKpis .gdm-kpi[data-f]').forEach(b=>b.onclick=()=>{state.filter=state.filter===b.dataset.f?'all':b.dataset.f;renderFilters();renderList();renderKpis()});
  renderFilters();
}
function renderFilters(){
  const c=counters();const n={all:c.all,first:c.first,notFirst:c.notFirst,atMin:c.atMin,error:c.error,off:c.off};
  $('#gdmFilters').innerHTML=FILTERS.map(([k,l])=>`<button type="button" class="gdm-chip ${state.filter===k?'on':''}" data-f="${k}">${l}<em>${state.data?nf.format(n[k]):''}</em></button>`).join('');
  $$('#gdmFilters .gdm-chip').forEach(b=>b.onclick=()=>{state.filter=b.dataset.f;renderFilters();renderList();renderKpis()});
}

function sw(field,on,label,err){return `<label class="gdm-sw${err?' err':''}" title="${esc(label)}"><input type="checkbox" data-f="${field}" ${on?'checked':''} aria-label="${esc(label)}"><i></i></label>`}
function priceCell(i){
  const shown=i.price!=null?i.price:i.basePrice;
  let html=`<b class="${i.price==null?'base':''}" title="${i.price==null?'Ещё не проверялся — показана базовая цена из прайса':'Цена демпинга'}">${money(shown)}</b>`;
  if(i.firstIsMine&&i.place===1){html+=`<span>1 место: вы${i.leaderPrice!=null?` · конкурент ${money(i.leaderPrice)}${i.leaderName?` (${esc(i.leaderName)})`:''}`:''}</span>`}
  else if(i.firstPrice!=null){html+=`<span>1 место: ${money(i.firstPrice)}${i.firstName?` (${esc(i.firstName)})`:''}</span>`}
  if(i.myKaspiPrice!=null&&shown!=null&&i.myKaspiPrice!==shown)html+=`<span class="kaspi" title="Kaspi ещё не подтянул XML-прайс">На Kaspi сейчас: ${money(i.myKaspiPrice)}</span>`;
  return html;
}
function numCell(i,field,label){
  const d=state.drafts.get(i.sku)||{};const errs=state.errs.get(i.sku)||{};
  const value=field in d?d[field]:(i[field]==null?'':String(i[field]));
  const err=errs[field]||'';
  let hint='';
  if(err)hint=`<small class="err">${esc(err)}</small>`;
  else if(field==='min')hint=`<small>${i.recommendedMin!=null?`рек. ${nf.format(i.recommendedMin)}`:'нет рек.'}</small>`;
  else if(field==='max')hint=`<small>база ${i.basePrice!=null?nf.format(i.basePrice):'—'}</small>`;
  else hint='<small>&nbsp;</small>';
  const ph=field==='max'&&i.basePrice?String(i.basePrice):field==='step'?'10':'';
  return `<div class="c-num c-${field}"><span class="gdm-lab">${label}</span><input class="gdm-in ${err?'err':''}" data-f="${field}" inputmode="numeric" autocomplete="off" value="${esc(value)}" placeholder="${esc(ph)}" title="${esc(err||label)}" aria-label="${esc(label)}">${hint}</div>`;
}
function rowHtml(i){
  const d=state.drafts.get(i.sku)||{};const errs=state.errs.get(i.sku)||{};
  const enabled='enabled' in d?d.enabled:i.enabled,lower='lower' in d?d.lower:i.lower,raise='raise' in d?d.raise:i.raise;
  const pos=i.place!=null?`${i.place} из ${i.total}`:i.status&&i.status.code==='noOffer'?'нет в выдаче':'—';
  const st=i.status||{code:'unchecked',text:'—'};
  const saving=state.saving.has(i.sku)?'<span class="gdm-progress">сохраняю…</span>':state.saved.has(i.sku)?'<span class="gdm-ok">✓ сохранено</span>':'';
  const photo=i.photo?`<img class="gdm-ph" src="${esc(i.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'gdm-ph none',textContent:'📦'}))">`:'<div class="gdm-ph none">📦</div>';
  const det=[];
  if(i.quantity!=null)det.push(`Наличие: ${nf.format(i.quantity)} шт`);
  if(i.deliveryDays!=null)det.push(`Доставка: ${nf.format(i.deliveryDays)} дн`);
  det.push(`<span class="gdm-pill ${STATUS_CLS[st.code]||'muted'}">${esc(st.text)}</span>`);
  if(i.error&&i.error!==st.text)det.push(`<span class="gdm-err">${esc(i.error)}</span>`);
  else if(i.reason)det.push(`<span title="${esc(i.reason)}">${esc(i.reason.length>110?i.reason.slice(0,108)+'…':i.reason)}</span>`);
  if(i.outrankedBy)det.push(`<span class="gdm-pill warn" title="Kaspi ставит этого продавца выше, хотя он дороже. Размер бонуса Kaspi не сообщает — проверьте в приложении Kaspi.kz">Вероятно, бонус у конкурента: ${esc(i.outrankedBy.name)} ${money(i.outrankedBy.price)}</span>`);
  if(errs.enabled)det.push(`<span class="gdm-err">${esc(errs.enabled)}</span>`);
  if(saving)det.push(saving);
  return `<div class="gdm-tr ${enabled?'':'off'} ${state.selected.has(i.sku)?'sel':''}" data-sku="${esc(i.sku)}">
  <div class="c-chk"><input type="checkbox" class="gdm-pickrow" ${state.selected.has(i.sku)?'checked':''} aria-label="Выбрать ${esc(i.sku)}"></div>
  <div class="c-on"><span class="gdm-lab">Включён</span>${sw('enabled',enabled,'Включён в демпинг',!!errs.enabled)}</div>
  <div class="c-pos"><span class="gdm-lab">Позиция</span><b>${pos}</b><span>${i.checkedAt?esc(ago(i.checkedAt)):'не проверялся'}</span></div>
  <div class="c-prod">${starHtml(i.sku)}${photo}<div class="t"><div class="n" title="${esc(i.name)}">${esc(i.name||'(нет в «Прайс KASPI»)')}</div><div class="s"><code>${esc(i.sku)}</code>${i.url?`<a href="${esc(i.url)}" target="_blank" rel="noopener">Kaspi ↗</a>`:''}</div></div></div>
  <div class="c-price"><span class="gdm-lab">Цена демпинга</span>${priceCell(i)}</div>
  ${numCell(i,'min','Мин. цена')}
  ${numCell(i,'max','Макс. цена')}
  ${numCell(i,'step','Шаг')}
  <div class="c-low"><span class="gdm-lab">Снижение</span>${sw('lower',lower,'Снижение')}</div>
  <div class="c-rai"><span class="gdm-lab">Поднятие</span>${sw('raise',raise,'Поднятие')}</div>
  <div class="c-prof"><span class="gdm-lab">Прибыль</span><b class="${isNum(i.profit)?(i.profit<0?'neg':'pos'):''}" title="Прибыль при текущей цене по формуле прайса">${money(i.profit)}</b></div>
  <div class="c-menu"><button type="button" class="gdm-dots" data-menu="1" aria-label="Меню товара">⋯</button></div>
  <div class="c-det">${det.join(' · ')}</div>
</div>`;
}
function renderList(){
  const box=$('#gdmList');if(!box)return;
  if(!state.data){box.innerHTML=state.loading?`<div class="gdm-wrap"><div class="gdm-grid">${Array.from({length:5},()=>`<div class="gdm-tr"><div></div><div></div><div class="gdm-sk" style="height:30px"></div><div class="gdm-sk" style="height:40px"></div><div class="gdm-sk" style="height:30px"></div></div>`).join('')}</div></div>`:'';return}
  const list=visible();
  if(!items().length){box.innerHTML=`<div class="gdm-wrap"><div class="gdm-empty">В демпинге пока нет товаров.<br><br><button class="gdm-btn primary" type="button" onclick="window.GBDemping.add()">＋ Добавить товары из «Прайс KASPI»</button></div></div>`;return}
  const allSel=list.length&&list.every(i=>state.selected.has(i.sku));
  box.innerHTML=`<div class="gdm-wrap"><div class="gdm-grid"><div class="gdm-th"><div><input type="checkbox" id="gdmAll" ${allSel?'checked':''} aria-label="Выбрать все показанные"></div><div>Вкл</div><div>Позиция</div><div>Товар</div><div>Цена демпинга</div><div>Мин. цена</div><div>Макс. цена</div><div>Шаг</div><div>Снижение</div><div>Поднятие</div><div>Прибыль</div><div></div></div>
  ${list.length?list.map(rowHtml).join(''):'<div class="gdm-empty">Ничего не найдено по фильтру</div>'}</div></div>`;
  const all=$('#gdmAll');if(all)all.onchange=()=>{for(const i of list){if(all.checked)state.selected.add(i.sku);else state.selected.delete(i.sku)}renderList();renderBulk()};
}
function rerenderRow(sku){const el=$(`#gdmList .gdm-tr[data-sku="${CSS.escape(sku)}"]`);const i=bySku(sku);if(!el||!i)return;const focus=document.activeElement&&el.contains(document.activeElement)?document.activeElement.dataset.f:null;const pos=focus&&document.activeElement.selectionStart;el.outerHTML=rowHtml(i);if(focus){const n=$(`#gdmList .gdm-tr[data-sku="${CSS.escape(sku)}"] [data-f="${focus}"]`);if(n){n.focus();try{if(pos!=null)n.setSelectionRange(pos,pos)}catch{}}}}

// ---------- bulk ----------
function renderBulk(){
  const bar=$('#gdmBulk');const n=state.selected.size;bar.classList.toggle('on',n>0);
  if(!n){bar.innerHTML='';return}
  bar.innerHTML=`<b>Выбрано ${nf.format(n)}</b>
  <label>Мин. <select class="gdm-sel2" id="gdmBMinMode"><option value="num">число</option><option value="rec">рек. +</option></select><input class="gdm-in" id="gdmBMin" inputmode="numeric" placeholder="₸"></label>
  <label>Макс. <input class="gdm-in" id="gdmBMax" inputmode="numeric" placeholder="₸"></label>
  <label>Шаг <input class="gdm-in" id="gdmBStep" inputmode="numeric" placeholder="10" style="width:70px"></label>
  <label>Снижение <select class="gdm-sel2" id="gdmBLow"><option value="">—</option><option value="1">вкл</option><option value="0">выкл</option></select></label>
  <label>Поднятие <select class="gdm-sel2" id="gdmBRai"><option value="">—</option><option value="1">вкл</option><option value="0">выкл</option></select></label>
  <button class="gdm-btn primary" id="gdmBApply" type="button">Применить</button><span class="gdm-sep"></span>
  <button class="gdm-btn" id="gdmBOn" type="button">Включить</button><button class="gdm-btn" id="gdmBOff" type="button">Выключить</button>
  <button class="gdm-btn" id="gdmBChk" type="button">Проверить</button><button class="gdm-btn danger" id="gdmBDel" type="button">Убрать</button>
  <button class="gdm-btn" id="gdmBClr" type="button">Снять выбор</button>`;
  $('#gdmBApply').onclick=bulkApply;
  $('#gdmBOn').onclick=()=>bulkSet({enabled:true});
  $('#gdmBOff').onclick=()=>bulkSet({enabled:false});
  $('#gdmBChk').onclick=()=>checkNow([...state.selected]);
  $('#gdmBDel').onclick=()=>removeSkus([...state.selected]);
  $('#gdmBClr').onclick=()=>{state.selected.clear();renderList();renderBulk()};
}
function bulkApply(){
  const fields={};const minMode=$('#gdmBMinMode').value,min=$('#gdmBMin').value.trim(),max=$('#gdmBMax').value.trim(),step=$('#gdmBStep').value.trim(),low=$('#gdmBLow').value,rai=$('#gdmBRai').value;
  if(min!==''){if(minMode==='rec'){if(!/^-?\d+$/.test(min))return toast('Надбавка к рекомендованной — целое число ₸','warn');fields.minFromRecommended=Number(min)}else{if(!/^\d+$/.test(min))return toast('Мин. цена — целое число ₸','warn');fields.min=Number(min)}}
  if(max!==''){if(!/^\d+$/.test(max))return toast('Макс. цена — целое число ₸','warn');fields.max=Number(max)}
  if(step!==''){if(!/^\d+$/.test(step)||Number(step)<=0)return toast('Шаг — целое число больше 0','warn');fields.step=Number(step)}
  if(low!=='')fields.lower=low==='1';if(rai!=='')fields.raise=rai==='1';
  if(!Object.keys(fields).length)return toast('Задайте хотя бы одно значение','warn');
  bulkSet(fields);
}
async function bulkSet(fields){
  const skus=[...state.selected];if(!skus.length)return;
  setBusy('bulk');
  try{
    const r=await api('update',{body:{items:skus.map(sku=>({sku,...fields}))}});
    const bad=Object.entries(r.errors||{});
    for(const [sku,e] of bad)state.errs.set(sku,e);
    for(const s of r.saved||[])state.errs.delete(s.sku);
    toast(`Сохранено: ${nf.format((r.saved||[]).length)}${bad.length?` · с ошибками: ${nf.format(bad.length)}`:''}`,bad.length?'warn':'ok','Массовое изменение');
    if(bad.length)toast(bad.slice(0,3).map(([s,e])=>`${s}: ${Object.values(e)[0]}`).join('\n'),'warn');
    await load({silent:true});
  }catch(e){toast(e.message,'err','Массовое изменение')}
  finally{setBusy('')}
}

// ---------- autosave ----------
function rowOf(el){const tr=el.closest('.gdm-tr');return tr?tr.dataset.sku:''}
function onFieldInput(e){
  const el=e.target;const f=el.dataset&&el.dataset.f;if(!f||el.type==='checkbox')return;
  const sku=rowOf(el);const item=bySku(sku);if(!item)return;
  const d={...(state.drafts.get(sku)||{}),[f]:el.value.trim()};state.drafts.set(sku,d);
  const errs={...(state.errs.get(sku)||{})};
  for(const k of ['min','max','step'])if(k in d){const m=fieldError(item,k,d[k],d);if(m)errs[k]=m;else delete errs[k]}
  if(Object.keys(errs).length)state.errs.set(sku,errs);else state.errs.delete(sku);
  // min/max are checked together: refresh the marks of the whole row
  const tr=el.closest('.gdm-tr');
  for(const k of ['min','max','step']){const n=tr&&tr.querySelector(`input[data-f="${k}"]`);if(n)markField(n,errs[k]||'')}
  if(!errs.min&&!errs.max&&!errs.step)schedule(sku,SAVE_MS);else clearTimeout(state.timers.get(sku));
}
function markField(el,msg){el.classList.toggle('err',!!msg);el.title=msg||el.getAttribute('aria-label')||'';const small=el.parentElement.querySelector('small');if(small&&msg){small.className='err';small.textContent=msg}else if(small&&!msg&&small.classList.contains('err')){small.className='';small.innerHTML='&nbsp;'}}
function onFieldChange(e){
  const el=e.target;
  if(el.classList.contains('gdm-pickrow')){const sku=rowOf(el);if(el.checked)state.selected.add(sku);else state.selected.delete(sku);el.closest('.gdm-tr').classList.toggle('sel',el.checked);renderBulk();const all=$('#gdmAll');if(all){const list=visible();all.checked=list.length&&list.every(i=>state.selected.has(i.sku))}return}
  const f=el.dataset&&el.dataset.f;if(!f||el.type!=='checkbox')return;
  const sku=rowOf(el);const item=bySku(sku);if(!item)return;
  const d={...(state.drafts.get(sku)||{}),[f]:el.checked};state.drafts.set(sku,d);
  if(f==='enabled'&&el.checked){
    const min=numOr(d.min,item.min);
    if(min==null){const errs={...(state.errs.get(sku)||{}),enabled:'Сначала задайте мин. цену'};state.errs.set(sku,errs);el.checked=false;delete d.enabled;rerenderRow(sku);return toast(`${sku}: без мин. цены товар не включить`,'warn')}
  }
  if(f==='enabled'){const errs={...(state.errs.get(sku)||{})};delete errs.enabled;if(Object.keys(errs).length)state.errs.set(sku,errs);else state.errs.delete(sku);el.closest('.gdm-tr').classList.toggle('off',!el.checked)}
  const errs=state.errs.get(sku)||{};
  if(!errs.min&&!errs.max&&!errs.step)schedule(sku,TOGGLE_MS);
}
function schedule(sku,ms){clearTimeout(state.timers.get(sku));state.timers.set(sku,setTimeout(()=>save(sku),ms))}
async function save(sku){
  state.timers.delete(sku);
  const d=state.drafts.get(sku);const item=bySku(sku);if(!d||!item)return;
  if(state.saving.has(sku)){schedule(sku,400);return}
  const payload={sku};
  for(const [k,v] of Object.entries(d)){
    if(['min','max','step'].includes(k)){const cur=item[k]==null?'':String(item[k]);if(String(v)!==cur)payload[k]=v===''?'':Number(v)}
    else if(v!==item[k])payload[k]=v;
  }
  if(Object.keys(payload).length===1){state.drafts.delete(sku);return}
  state.saving.add(sku);state.saved.delete(sku);rerenderRow(sku);
  try{
    const r=await api('update',{body:{items:[payload]}});
    const errs=(r.errors||{})[sku];
    if(errs){state.errs.set(sku,errs);toast(`${sku}: ${Object.values(errs)[0]}`,'warn','Не сохранено')}
    else{
      const saved=(r.saved||[]).find(s=>s.sku===sku);
      if(saved)Object.assign(item,saved.fields);
      const cur=state.drafts.get(sku)||{};
      for(const k of Object.keys(payload))if(k!=='sku'&&String(cur[k])===String(d[k]))delete cur[k];
      if(Object.keys(cur).length)state.drafts.set(sku,cur);else state.drafts.delete(sku);
      state.errs.delete(sku);state.saved.add(sku);setTimeout(()=>{state.saved.delete(sku);rerenderRow(sku)},2500);
      renderKpis();
    }
  }catch(e){toast(e.message,'err','Не сохранено');state.errs.set(sku,{...(state.errs.get(sku)||{}),enabled:e.message})}
  finally{state.saving.delete(sku);rerenderRow(sku)}
}
const pendingEdits=()=>state.timers.size>0||state.saving.size>0||[...state.drafts.values()].some(d=>Object.keys(d).length);

// ---------- row menu ----------
function onListClick(e){
  const star=e.target.closest('[data-star]');if(star){e.stopPropagation();toggleStar(star.dataset.star);return}
  const b=e.target.closest('[data-menu]');if(!b)return;
  e.stopPropagation();openMenu(b,rowOf(b));
}
let menuOpenedAt=0;
function closeMenu(){const m=$('.gdm-menu');if(m)m.remove()}
function openMenu(btn,sku){
  closeMenu();menuOpenedAt=Date.now();const m=document.createElement('div');m.className='gdm-menu';
  m.innerHTML=`<button type="button" data-a="history">История цены</button><button type="button" data-a="check">Проверить сейчас</button><button type="button" data-a="probe">Ответ Kaspi (диагностика)</button><button type="button" data-a="remove" class="danger">Убрать из демпинга</button>`;
  document.body.appendChild(m);
  const r=btn.getBoundingClientRect();const w=m.offsetWidth,h=m.offsetHeight;
  m.style.left=Math.max(8,Math.min(window.innerWidth-w-8,r.right-w))+'px';
  m.style.top=(r.bottom+h+8>window.innerHeight?Math.max(8,r.top-h-4):r.bottom+4)+'px';
  m.onclick=ev=>{const a=ev.target.closest('button');if(!a)return;closeMenu();
    if(a.dataset.a==='history')openHistory(sku);if(a.dataset.a==='check')checkNow([sku]);if(a.dataset.a==='probe')openProbe(sku);if(a.dataset.a==='remove')removeSkus([sku])};
}
document.addEventListener('click',e=>{if(!e.target.closest('.gdm-menu'))closeMenu()});
window.addEventListener('scroll',e=>{if(Date.now()-menuOpenedAt>300&&!(e.target&&e.target.closest&&e.target.closest('.gdm-menu')))closeMenu()},true);

// ---------- modals ----------
function modal(html,{narrow=false}={}){const box=$('#gdmModal');box.innerHTML=`<div class="gdm-dlg ${narrow?'narrow':''}" role="dialog" aria-modal="true">${html}</div>`;box.classList.add('on');state.modal=true;const x=box.querySelector('[data-close]');if(x)x.onclick=closeModal;return box}
function closeModal(){const box=$('#gdmModal');if(box){box.classList.remove('on');box.innerHTML=''}state.modal=null}

async function openHistory(sku){
  const i=bySku(sku);
  const box=modal(`<div class="gdm-dlg-h"><h3>История цены · ${esc(sku)}</h3><button class="gdm-btn" data-close type="button">Закрыть</button></div><div class="gdm-dlg-b" id="gdmHist"><div class="gdm-sk" style="height:120px"></div></div>`);
  try{
    const r=await api('history',{params:{sku}});
    const rows=r.items||[];
    box.querySelector('#gdmHist').innerHTML=(i?`<p style="margin:0 0 10px;color:var(--muted)">${esc(i.name)}</p>`:'')+(rows.length?`<table class="gdm-hist"><thead><tr><th>Время</th><th>Было → стало</th><th>Цена 1 места</th><th>Причина</th></tr></thead><tbody>${rows.map(h=>`<tr><td>${esc(fmt(h.at))}${h.mode==='test'?' <span class="gdm-pill muted">тест</span>':''}</td><td><b>${money(h.from)} → ${money(h.to)}</b></td><td>${money(h.leader)}${h.leaderName?`<br><small style="color:var(--muted)">${esc(h.leaderName)}</small>`:''}</td><td>${esc(h.reason||'')}</td></tr>`).join('')}</tbody></table>`:'<div class="gdm-empty">Цена этого товара ещё не менялась</div>');
  }catch(e){box.querySelector('#gdmHist').innerHTML=`<div class="gdm-msg error">${esc(e.message)}</div>`}
}

const TRANSPORT_LABEL={relay:'Ретранслятор Apps Script',fetch:'Прямой запрос (fetch)',impit:'Прямой запрос (impit)',proxy:'Прокси KASPI_OFFERS_PROXY_URL',direct:'Прямой запрос'};
const transportLabel=t=>TRANSPORT_LABEL[t]||(/^wb-proxy#\d+$/.test(t||'')?`Прокси WB ${t.slice(9)}`:String(t||'—'));
async function openProbe(sku){
  const box=modal(`<div class="gdm-dlg-h"><h3>Ответ Kaspi · ${esc(sku)}</h3><button class="gdm-btn" data-close type="button">Закрыть</button></div><div class="gdm-dlg-b" id="gdmProbe"><div class="gdm-sk" style="height:120px"></div><p style="color:var(--muted);font-size:12.5px">Проверяю все транспорты по очереди…</p></div>`);
  try{
    const r=await api('probe',{params:{sku,transport:'all'},timeout:120000});
    const offersHtml=(r.offers||[]).map(o=>`<tr><td>${esc(o.merchantName)}${o.mine?' <span class="gdm-pill good">мой</span>':''}</td><td>${money(o.price)}</td><td><code>${esc(o.merchantId)}</code></td></tr>`).join('');
    const rows=(r.transports||[]).map(t=>`<tr><td>${esc(transportLabel(t.transport))}${t.transport===r.transport?' <span class="gdm-pill info">ответ взят отсюда</span>':''}</td><td>${t.ok?'<span class="gdm-pill good">OK</span>':'<span class="gdm-pill bad">нет</span>'} ${esc(t.httpStatus??'')}</td><td>${esc(t.ms??'—')} мс</td><td>${t.ok?esc(t.offersCount):''}${t.error?`<span class="gdm-err">${esc(t.error)}</span>`:''}</td></tr>`).join('');
    box.querySelector('#gdmProbe').innerHTML=`<p style="margin:0 0 8px">${r.ok?'<span class="gdm-pill good">OK</span>':'<span class="gdm-pill bad">Kaspi не отдал цены</span>'} Транспорт: <b>${esc(transportLabel(r.transport))}</b> · HTTP ${esc(r.httpStatus??'—')}${r.region?` · регион ${esc(r.region)}`:''} · город ${esc(r.cityId||'')} · ретранслятор: ${esc(r.relay||'—')}</p>
    ${rows?`<table class="gdm-hist" style="margin-bottom:12px"><thead><tr><th>Транспорт</th><th>Ответ</th><th>Время</th><th>Предложений / ошибка</th></tr></thead><tbody>${rows}</tbody></table>`:''}
    ${r.error&&!rows?`<div class="gdm-msg error">${esc(r.error)}</div>`:''}
    ${offersHtml?`<table class="gdm-hist"><thead><tr><th>Продавец</th><th>Цена</th><th>merchantId</th></tr></thead><tbody>${offersHtml}</tbody></table>`:''}
    <p style="color:var(--muted);font-size:12px;margin:12px 0 4px">Структура ответа</p><div class="gdm-pre">${esc(JSON.stringify({topKeys:r.topKeys,offersCount:r.offersCount,total:r.total,offerKeys:r.offerKeys,bodyStart:r.bodyStart},null,1))}</div>`;
  }catch(e){box.querySelector('#gdmProbe').innerHTML=`<div class="gdm-msg error">${esc(e.message)}</div>`}
}

function openSettings(){
  const s=(state.data&&state.data.settings)||{};const known=CITIES.some(c=>c[0]===s.cityId);
  const d=state.data||{};
  const box=modal(`<div class="gdm-dlg-h"><h3>Настройки демпинга</h3><button class="gdm-btn" data-close type="button">Закрыть</button></div>
  <div class="gdm-dlg-b"><div class="gdm-form">
    <label for="gdmSetCity">Город цен</label><select class="gdm-sel2" id="gdmSetCity">${CITIES.map(([v,l])=>`<option value="${v}" ${s.cityId===v?'selected':''}>${l} · ${v}</option>`).join('')}<option value="other" ${known?'':'selected'}>Другой код города</option></select>
    <label for="gdmSetCityCode">Код города</label><input class="gdm-in" id="gdmSetCityCode" inputmode="numeric" value="${esc(s.cityId||'')}" ${known?'disabled':''}>
    <small>По этому городу Kaspi показывает цены продавцов (cityId).</small>
    <label for="gdmSetMerchant">Мой merchantId</label><input class="gdm-in" id="gdmSetMerchant" inputmode="numeric" value="${esc(s.merchantId||'')}">
    <small>По нему свой оффер исключается из конкурентов. Если пусто — по имени продавца «GRANTS BOOK».</small>
    <label for="gdmSetProfit">Мин. прибыль, ₸</label><input class="gdm-in" id="gdmSetProfit" inputmode="numeric" value="${esc(s.minProfit??0)}">
    <small>Для рекомендуемой мин. цены: наименьшая цена, кратная 10, с прибылью не ниже этой.</small>
  </div>
  <p style="color:var(--muted);font-size:12.5px;margin:16px 0 0;line-height:1.6">Фид для XML-прайса: ${d.feed?`режим <b>${esc(d.feed.mode)}</b>, цен ${esc(d.feed.count)}, обновлён ${esc(ago(Date.parse(d.feed.updatedAt)))}`:'ещё не формировался'} · проверка цен: cron каждые 15 минут, транспорт: <b>${esc(transportLabel(d.transport))}</b> (ретранслятор Apps Script: ${esc(d.relay||'не настроен')})${d.proxy?' · прокси задан':''}${d.region?` · регион ${esc(d.region)}`:''} · хранилище: лист «${esc(d.storage&&d.storage.sheet||'ДЕМПИНГ')}» и GB_Demping</p>
  </div>
  <div class="gdm-dlg-f"><span class="gdm-err" id="gdmSetErr"></span><button class="gdm-btn" data-close2 type="button">Отмена</button><button class="gdm-btn primary" id="gdmSetSave" type="button">Сохранить</button></div>`,{narrow:true});
  box.querySelector('[data-close2]').onclick=closeModal;
  const city=$('#gdmSetCity'),code=$('#gdmSetCityCode');
  city.onchange=()=>{if(city.value==='other'){code.disabled=false;code.focus()}else{code.disabled=true;code.value=city.value}};
  $('#gdmSetSave').onclick=async()=>{
    const body={cityId:city.value==='other'?code.value.trim():city.value,merchantId:$('#gdmSetMerchant').value.trim(),minProfit:$('#gdmSetProfit').value.trim()||'0'};
    $('#gdmSetSave').disabled=true;$('#gdmSetErr').textContent='';
    try{const r=await api('settings',{body});if(r.settings&&r.settings.minProfit!==catalog.minProfit)catalog.rows=null;closeModal();toast('Настройки сохранены','ok','Демпинг');await load({silent:true})}
    catch(e){$('#gdmSetErr').textContent=e.message}
    finally{const b=$('#gdmSetSave');if(b)b.disabled=false}
  };
}

// ---------- «Добавить товары»: каталог грузится один раз, поиск — в браузере ----------
// op=catalog отдаёт компактный каталог из общего серверного кэша (память → Runtime Cache → Sheets).
// Он живёт в памяти страницы: повторное открытие окна и каждый ввод — без запросов к серверу.
const ADD_RENDER_LIMIT=200;
const catalog={rows:null,builtAt:0,minProfit:null,total:0,loading:null,version:0,bySku:new Map()};
function searchNorm(v){return String(v==null?'':v).normalize('NFKC').toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ').trim()}
// [[sku,name,basePrice,…]] + fields → objects with a precomputed search key.
function catalogRows(resp){
  const f=(resp&&resp.fields)||[];const at=k=>f.indexOf(k);
  const I={};for(const k of ['sku','name','basePrice','kaspiCode','recommendedMin','quantity','deliveryDays','photo','reason','category','lowPrice','place','profit'])I[k]=at(k);
  const v=(r,k)=>I[k]>=0?r[I[k]]:null;
  const n=x=>isNum(x)?x:null;
  return ((resp&&resp.rows)||[]).map(r=>{const o={sku:String(v(r,'sku')??''),name:String(v(r,'name')??''),basePrice:n(v(r,'basePrice')),kaspiCode:String(v(r,'kaspiCode')??''),recommendedMin:n(v(r,'recommendedMin')),quantity:n(v(r,'quantity')),deliveryDays:n(v(r,'deliveryDays')),photo:String(v(r,'photo')??''),reason:String(v(r,'reason')??''),
    category:String(v(r,'category')??'').trim(),lowPrice:n(v(r,'lowPrice')),place:n(v(r,'place')),profit:n(v(r,'profit'))};o.key=searchNorm(o.sku+' '+o.name);return o}).filter(o=>o.sku);
}
// Every word of the query must occur in «артикул + название» (part of an SKU or of a word is enough).
function filterCatalog(rows,q){const t=searchNorm(q).split(' ').filter(Boolean);if(!t.length)return rows.slice();return rows.filter(r=>t.every(w=>r.key.includes(w)))}
function loadCatalog(force){
  if(catalog.rows&&!force)return Promise.resolve(catalog);
  if(catalog.loading)return catalog.loading;
  catalog.loading=api('catalog',{params:{force:force?1:''},timeout:120000})
    .then(r=>{catalog.rows=catalogRows(r);catalog.builtAt=r.builtAt||0;catalog.minProfit=r.minProfit;catalog.total=r.total||catalog.rows.length;catalog.version+=1;catalog.bySku=new Map(catalog.rows.map(p=>[p.sku,p]));return catalog})
    .finally(()=>{catalog.loading=null});
  return catalog.loading;
}

function openAdd(){
  const pick=new Set();let matches=[];
  const box=modal(`<div class="gdm-dlg-h"><h3>Добавить товары из «Прайс KASPI»</h3><button class="gdm-btn" id="gdmAddReload" type="button" title="Перечитать «Прайс KASPI» из Google Sheets">Обновить список</button><button class="gdm-btn" data-close type="button">Закрыть</button></div>
  <div class="gdm-dlg-b"><input class="gdm-search" id="gdmAddQ" type="search" placeholder="Артикул или название" autocomplete="off" style="width:100%;margin-bottom:8px">
  <p style="margin:0 0 8px;color:var(--muted);font-size:12.5px">Добавятся с рекомендованной мин. ценой, макс. = базовая, шаг 10, Снижение и Поднятие включены, демпинг выключен — включите товар, когда проверите цены.</p>
  <div id="gdmAddList"></div></div>
  <div class="gdm-dlg-f"><span id="gdmAddInfo" style="margin-right:auto;color:var(--muted);font-size:12.5px"></span><button class="gdm-btn" id="gdmAddAll" type="button">Выбрать все найденные</button><button class="gdm-btn primary" id="gdmAddGo" type="button" disabled>Добавить выбранные</button></div>`);
  const q=$('#gdmAddQ'),list=$('#gdmAddList'),go=$('#gdmAddGo'),info=$('#gdmAddInfo'),reload=$('#gdmAddReload');
  const sync=()=>{go.disabled=!pick.size;go.textContent=pick.size?`Добавить выбранные (${nf.format(pick.size)})`:'Добавить выбранные'};
  const inTable=()=>new Set(items().map(i=>i.sku)); // «Уже в демпинге» — по загруженной таблице раздела
  const eligible=(p,set)=>!p.reason&&!set.has(p.sku);
  const draw=()=>{
    if(!catalog.rows)return;
    const set=inTable();
    matches=filterCatalog(catalog.rows,q.value);
    const shown=matches.slice(0,ADD_RENDER_LIMIT);
    info.textContent=`Найдено: ${nf.format(matches.length)}${matches.length>ADD_RENDER_LIMIT?` · показаны первые ${ADD_RENDER_LIMIT}, уточните запрос`:''} · в прайсе ${nf.format(catalog.rows.length)}${catalog.builtAt?` · прайс прочитан ${ago(catalog.builtAt)}`:''}`;
    if(!shown.length){list.innerHTML='<div class="gdm-empty">Ничего не найдено</div>';return}
    list.innerHTML=shown.map(p=>{const inD=set.has(p.sku),ok=eligible(p,set),reason=inD?'Уже в демпинге':p.reason;
      return `<label class="gdm-pick ${ok?'':'dis'}"><input type="checkbox" data-sku="${esc(p.sku)}" ${pick.has(p.sku)?'checked':''} ${ok?'':'disabled'}>${p.photo?`<img class="gdm-ph" src="${esc(p.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:'<div class="gdm-ph none">📦</div>'}<div style="min-width:0"><div style="font-weight:600;line-height:1.3">${esc(p.name)}</div><div style="color:var(--muted);font-size:12px"><code>${esc(p.sku)}</code>${reason?` · <span class="${inD?'':'gdm-err'}">${esc(reason)}</span>`:''}${p.quantity!=null&&p.quantity!==''?` · ${nf.format(p.quantity)} шт`:''}</div></div><div class="r">${money(p.basePrice)}<small>базовая</small></div><div class="r rec">${p.recommendedMin!=null?money(p.recommendedMin):'—'}<small>рек. мин.</small></div></label>`}).join('');
  };
  list.addEventListener('change',e=>{const c=e.target;if(!c.dataset||!c.dataset.sku)return;if(c.checked)pick.add(c.dataset.sku);else pick.delete(c.dataset.sku);sync()});
  let frame=0;q.oninput=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(draw)};
  $('#gdmAddAll').onclick=()=>{const set=inTable();for(const p of matches)if(eligible(p,set))pick.add(p.sku);draw();sync()};
  const start=async(force)=>{
    if(!catalog.rows||force){
      list.innerHTML='<div class="gdm-empty">Загружаю прайс…</div>';info.textContent='';reload.disabled=true;
      try{await loadCatalog(force)}catch(e){list.innerHTML=`<div class="gdm-msg error">${esc(e.message)}</div>`;return}
      finally{reload.disabled=false}
    }
    draw();
  };
  reload.onclick=()=>start(true);
  go.onclick=async()=>{
    go.disabled=true;go.textContent='Добавляю…';
    try{
      const r=await api('add',{body:{skus:[...pick]}});
      const added=(r.added||[]).length,skipped=r.skipped||[];
      toast(`Добавлено: ${nf.format(added)}${skipped.length?` · пропущено: ${nf.format(skipped.length)}`:''}`,skipped.length?'warn':'ok','Демпинг');
      if(skipped.length)toast(skipped.slice(0,4).map(s=>`${s.sku}: ${s.reason}`).join('\n'),'warn','Не добавлены');
      if((r.notes||[]).length)toast(r.notes.slice(0,3).map(n=>`${n.sku}: ${n.note}`).join('\n'),'info','Мин. цена');
      closeModal();await load({silent:true});
    }catch(e){toast(e.message,'err','Не добавлено');sync()}
  };
  setTimeout(()=>q.focus(),50);start(false);
}

// ---------- ★ ТОП: одна общая метка на сервере (GB_Demping, ключ topSkus) ----------
// Метка ничего не включает и не добавляет в демпинг, лист «ДЕМПИНГ» не трогает.
const top={set:new Set(),pending:new Map(),seq:0,version:0};
function applyTop(list){
  top.set=new Set(Array.isArray(list)?list:[]);
  for(const [sku,p] of top.pending){if(p.on)top.set.add(sku);else top.set.delete(sku)}
  top.version+=1;
}
const isTop=sku=>top.set.has(sku);
function starHtml(sku){const on=isTop(sku);return `<button type="button" class="gdm-star${on?' on':''}" data-star="${esc(sku)}" aria-pressed="${on}" title="${on?'Убрать из ★ ТОП':'Отметить ★ ТОП'}" aria-label="★ ТОП">${on?'★':'☆'}</button>`}
function renderTopCount(){const el=$('#gdmTopCnt');if(el)el.textContent=state.data||top.set.size?`★ ТОП: ${nf.format(top.set.size)}`:''}
function syncStars(sku){
  const on=isTop(sku);
  $$('#gbDemping [data-star]').forEach(b=>{if(b.dataset.star!==sku)return;b.classList.toggle('on',on);b.textContent=on?'★':'☆';b.setAttribute('aria-pressed',String(on));b.title=on?'Убрать из ★ ТОП':'Отметить ★ ТОП'});
  renderTopCount();
}
async function toggleStar(sku){
  if(!sku)return;
  const on=!isTop(sku),seq=++top.seq;
  top.pending.set(sku,{on,seq});
  if(on)top.set.add(sku);else top.set.delete(sku);
  top.version+=1;syncStars(sku);
  if(state.tab==='all'&&(all.f.top||all.f.sort==='top:1'))renderAllTab();
  try{
    const r=await api('star',{body:{sku,on}});
    if(top.pending.get(sku)&&top.pending.get(sku).seq===seq)top.pending.delete(sku);
    applyTop(r.top);
  }catch(e){
    if(top.pending.get(sku)&&top.pending.get(sku).seq===seq){top.pending.delete(sku);if(on)top.set.delete(sku);else top.set.add(sku);top.version+=1}
    toast(e.message,'err','★ ТОП');
  }
  syncStars(sku);
  if(state.tab==='all'&&(all.f.top||all.f.sort==='top:1'))renderAllTab();
}

// ---------- «Все товары»: весь «Прайс KASPI» из кэшированного каталога, всё — в браузере ----------
// Каталог (op=catalog) грузится один раз; сортировка, фильтры и поиск идут по нему без запросов.
// В демпинг товар попадает только по кнопке «В демпинг» — выключенным, с настройками по умолчанию.
const ALL_PREFS='gbDemping.all.v1',PAGE=100,ADD_CHUNK=200,CONFIRM_OVER=50;
const SORTS=[['name:1','Название А→Я'],['name:-1','Название Я→А'],['category:1','Категория, затем название'],['price:1','Цена: дешевле'],['price:-1','Цена: дороже'],['quantity:-1','Количество: больше'],['quantity:1','Количество: меньше'],['profit:-1','Прибыль: больше'],['profit:1','Прибыль: меньше'],['top:1','Сначала ★ ТОП']];
const SORT_DEFAULT_DIR={name:1,category:1,price:1,quantity:-1,profit:-1,top:1};
const STATUS_OPTS=[['all','Все статусы'],['in','В демпинге'],['not','Не в демпинге'],['cant','Нельзя добавить']];
const ST={on:{code:'in',text:'В демпинге · вкл',cls:'good'},off:{code:'in',text:'В демпинге · выкл',cls:'info'},not:{code:'not',text:'Не в демпинге',cls:'muted'},noCode:{code:'cant',text:'Нельзя: нет кода Kaspi',cls:'bad'},noPrice:{code:'cant',text:'Нельзя: нет цены',cls:'bad'}};
const NO_CAT='Без категории';
const DEFAULT_F=Object.freeze({q:'',cats:[],top:false,status:'all',stock:false,pf:'',pt:'',sort:'name:1'});
const coll=new Intl.Collator('ru',{sensitivity:'base',numeric:true});

function loadPrefs(){
  try{
    const v=JSON.parse(localStorage.getItem(ALL_PREFS)||'null');
    if(v&&typeof v==='object'){
      const f={...DEFAULT_F,...v};
      f.cats=Array.isArray(v.cats)?v.cats.map(String):[];
      f.top=!!f.top;f.stock=!!f.stock;
      if(!STATUS_OPTS.some(o=>o[0]===f.status))f.status='all';
      if(!SORTS.some(o=>o[0]===f.sort))f.sort=DEFAULT_F.sort;
      for(const k of ['q','pf','pt'])f[k]=String(f[k]??'');
      return f;
    }
  }catch{}
  return {...DEFAULT_F,cats:[]};
}
function savePrefs(){try{localStorage.setItem(ALL_PREFS,JSON.stringify(all.f))}catch{}}

const all={f:loadPrefs(),selected:new Set(),adding:new Set(),list:[],shown:PAGE,sorted:null,sortKey:'',counts:null,countsVer:-1,catQ:'',observer:null,busy:false,progress:''};

// Статус товара по таблице раздела (лист «ДЕМПИНГ»): table — Map sku → строка из op=state.
function productStatus(p,table){
  const it=table&&table.get(p.sku);
  if(it)return it.enabled?ST.on:ST.off;
  if(!p.kaspiCode)return ST.noCode;
  if(!isNum(p.basePrice)||p.reason)return ST.noPrice;
  return ST.not;
}
function priceNum(v){const s=String(v??'').replace(/[\s ₸]/g,'');return /^\d+$/.test(s)?Number(s):null}
// Фильтры комбинируются (И). ctx: {top:Set, table:Map}.
function filterAll(rows,f,ctx={}){
  const words=searchNorm(f.q).split(' ').filter(Boolean);
  const cats=f.cats&&f.cats.length?new Set(f.cats):null;
  const topSet=ctx.top||new Set(),table=ctx.table||new Map();
  const pf=priceNum(f.pf),pt=priceNum(f.pt);
  const st=f.status&&f.status!=='all'?f.status:'';
  const out=[];
  for(const p of rows){
    if(cats&&!cats.has(p.category||''))continue;
    if(f.top&&!topSet.has(p.sku))continue;
    if(f.stock&&!(p.quantity>0))continue;
    if(pf!=null&&!(isNum(p.basePrice)&&p.basePrice>=pf))continue;
    if(pt!=null&&!(isNum(p.basePrice)&&p.basePrice<=pt))continue;
    if(st&&productStatus(p,table).code!==st)continue;
    if(words.length&&!words.every(w=>p.key.includes(w)))continue;
    out.push(p);
  }
  return out;
}
// Ранги по названию (localeCompare 'ru') и категории считаются один раз на каталог: дальше сортировка — по числам.
function ensureRanks(rows){
  if(!rows.length||rows[0].nr!=null)return;
  rows.slice().sort((a,b)=>coll.compare(a.name,b.name)||coll.compare(a.sku,b.sku)).forEach((p,i)=>{p.nr=i});
  const cats=[...new Set(rows.map(p=>p.category).filter(Boolean))].sort(coll.compare);
  const rank=new Map(cats.map((c,i)=>[c,i]));
  for(const p of rows)p.cr=p.category?rank.get(p.category):Infinity;
}
function sortAll(rows,sort,ctx={}){
  ensureRanks(rows);
  const [key,d]=String(sort||DEFAULT_F.sort).split(':');const dir=d==='-1'?-1:1;
  const topSet=ctx.top||new Set();
  const byName=(a,b)=>a.nr-b.nr;
  let cmp;
  if(key==='name')cmp=(a,b)=>(a.nr-b.nr)*dir;
  else if(key==='category')cmp=(a,b)=>{if(a.cr!==b.cr){if(a.cr===Infinity)return 1;if(b.cr===Infinity)return -1;return (a.cr-b.cr)*dir}return byName(a,b)};
  else if(key==='top')cmp=(a,b)=>(topSet.has(b.sku)-topSet.has(a.sku))||byName(a,b);
  else{
    const k=key==='price'?'basePrice':key==='quantity'?'quantity':'profit';
    cmp=(a,b)=>{const x=a[k],y=b[k],ax=isNum(x),bx=isNum(y);if(ax!==bx)return ax?-1:1;if(ax&&x!==y)return (x-y)*dir;return byName(a,b)}; // пустые — в конце
  }
  return rows.slice().sort(cmp);
}
// [[категория, количество]] по всему каталогу; «без категории» — последней.
function categoryCounts(rows){
  const m=new Map();for(const p of rows){const c=p.category||'';m.set(c,(m.get(c)||0)+1)}
  return [...m].sort((a,b)=>a[0]===''?1:b[0]===''?-1:coll.compare(a[0],b[0]));
}
function activeFilters(f){return (f.cats&&f.cats.length?1:0)+(f.top?1:0)+(f.status&&f.status!=='all'?1:0)+(f.stock?1:0)+(priceNum(f.pf)!=null?1:0)+(priceNum(f.pt)!=null?1:0)+(searchNorm(f.q)?1:0)}

function tableMap(){return new Map(items().map(i=>[i.sku,i]))}
function allCtx(){return {top:top.set,table:tableMap()}}
function sortedRows(){
  const key=`${catalog.version}|${all.f.sort}|${all.f.sort==='top:1'?top.version:''}`;
  if(all.sortKey!==key||!all.sorted){all.sorted=sortAll(catalog.rows||[],all.f.sort,allCtx());all.sortKey=key}
  return all.sorted;
}

function allSkeleton(){
  return `<div class="gdm-atools">
  <input class="gdm-search" id="gdmAQ" type="search" placeholder="Поиск по артикулу или названию" autocomplete="off">
  <button class="gdm-tog gdm-mob" id="gdmAFilt" type="button">Фильтры<em></em></button>
  <div class="gdm-afl-bg" id="gdmAFlBg"></div>
  <div class="gdm-afl" id="gdmAFl" aria-label="Фильтры">
    <div class="gdm-afl-h"><b>Фильтры и сортировка</b><button class="gdm-btn primary" id="gdmAFlDone" type="button">Готово</button></div>
    <div class="gdm-cat" id="gdmACat"><button class="gdm-tog" id="gdmACatBtn" type="button" aria-haspopup="true">Все категории</button>
      <div class="gdm-catpanel"><input class="gdm-search" id="gdmACatQ" type="search" placeholder="Найти категорию" autocomplete="off">
      <div class="gdm-catbar"><button class="gdm-btn sm" id="gdmACatAll" type="button">Отметить найденные</button><button class="gdm-btn sm" id="gdmACatNone" type="button">Снять все</button></div>
      <div class="gdm-catlist" id="gdmACatList"></div></div></div>
    <button class="gdm-tog" id="gdmATop" type="button" aria-pressed="false">★ Только ТОП</button>
    <select class="gdm-sel2" id="gdmAStatus" aria-label="Статус демпинга">${STATUS_OPTS.map(([v,l])=>`<option value="${v}">${l}</option>`).join('')}</select>
    <label class="gdm-chk"><input type="checkbox" id="gdmAStock"> В наличии</label>
    <label class="gdm-range">Цена <input class="gdm-in" id="gdmAPf" inputmode="numeric" placeholder="от" aria-label="Цена от"> – <input class="gdm-in" id="gdmAPt" inputmode="numeric" placeholder="до" aria-label="Цена до"></label>
    <select class="gdm-sel2" id="gdmASort" aria-label="Сортировка">${SORTS.map(([v,l])=>`<option value="${v}">${l}</option>`).join('')}</select>
    <button class="gdm-btn" id="gdmAReset" type="button">Сбросить фильтры</button>
  </div>
  <button class="gdm-btn" id="gdmAReload" type="button" title="Перечитать «Прайс KASPI» из Google Sheets">Обновить список</button>
</div>
<div class="gdm-asum" id="gdmASum"></div>
<div id="gdmAList"></div>`;
}

function wireAll(root){
  const q=$('#gdmAQ',root);let qt=null;
  q.oninput=()=>{clearTimeout(qt);qt=setTimeout(()=>{all.f.q=q.value;changed()},120)};
  $('#gdmAFilt',root).onclick=()=>openDrawer(true);
  $('#gdmAFlDone',root).onclick=()=>openDrawer(false);
  $('#gdmAFlBg',root).onclick=()=>openDrawer(false);
  $('#gdmACatBtn',root).onclick=e=>{e.stopPropagation();const c=$('#gdmACat');const open=!c.classList.contains('open');c.classList.toggle('open',open);if(open){renderCats();setTimeout(()=>{const i=$('#gdmACatQ');if(i&&window.innerWidth>760)i.focus()},0)}};
  $('#gdmACatQ',root).oninput=e=>{all.catQ=e.target.value;renderCats()};
  $('#gdmACatAll',root).onclick=()=>{const set=new Set(all.f.cats);for(const [c] of visibleCats())set.add(c);all.f.cats=[...set];renderCats();changed()};
  $('#gdmACatNone',root).onclick=()=>{all.f.cats=[];renderCats();changed()};
  $('#gdmACatList',root).addEventListener('change',e=>{const c=e.target;if(!c.matches('input[data-cat]'))return;const set=new Set(all.f.cats);const v=c.dataset.cat;if(c.checked)set.add(v);else set.delete(v);all.f.cats=[...set];changed()});
  $('#gdmATop',root).onclick=()=>{all.f.top=!all.f.top;changed()};
  $('#gdmAStatus',root).onchange=e=>{all.f.status=e.target.value;changed()};
  $('#gdmAStock',root).onchange=e=>{all.f.stock=e.target.checked;changed()};
  for(const id of ['gdmAPf','gdmAPt']){let t=null;$('#'+id,root).oninput=e=>{clearTimeout(t);t=setTimeout(()=>{all.f[id==='gdmAPf'?'pf':'pt']=e.target.value.trim();changed()},250)}}
  $('#gdmASort',root).onchange=e=>{all.f.sort=e.target.value;changed()};
  $('#gdmAReset',root).onclick=()=>{all.f={...DEFAULT_F,cats:[],sort:all.f.sort};all.catQ='';changed()};
  $('#gdmAReload',root).onclick=()=>reloadCatalog();
  $('#gdmASum',root).addEventListener('click',onAllSumClick);
  const list=$('#gdmAList',root);
  list.addEventListener('click',onAllClick);
  list.addEventListener('change',onAllChange);
  document.addEventListener('click',e=>{const c=$('#gdmACat');if(c&&c.classList.contains('open')&&!c.contains(e.target))c.classList.remove('open')});
}
function openDrawer(on){const d=$('#gdmAFl'),bg=$('#gdmAFlBg');if(!d)return;d.classList.toggle('open',on);bg.classList.toggle('open',on);if(!on){const c=$('#gdmACat');if(c)c.classList.remove('open')}}
// Escape: сначала закрываются выпадающие панели вкладки. true — если что-то закрыли.
function closeAllPopups(){
  let closed=false;const c=$('#gdmACat'),d=$('#gdmAFl');
  if(c&&c.classList.contains('open')){c.classList.remove('open');closed=true}
  else if(d&&d.classList.contains('open')){openDrawer(false);closed=true}
  return closed;
}
// Любое изменение фильтра или сортировки: запомнить, показать первые 100, наверх списка.
function changed(){savePrefs();renderAllTab({reset:true})}

function syncControls(){
  const f=all.f;
  const set=(id,prop,v)=>{const el=$('#'+id);if(el&&el[prop]!==v&&document.activeElement!==el)el[prop]=v};
  set('gdmAQ','value',f.q);set('gdmAPf','value',f.pf);set('gdmAPt','value',f.pt);
  set('gdmAStatus','value',f.status);set('gdmASort','value',f.sort);
  const stock=$('#gdmAStock');if(stock)stock.checked=f.stock;
  const t=$('#gdmATop');if(t){t.classList.toggle('on',f.top);t.setAttribute('aria-pressed',String(f.top))}
  const cb=$('#gdmACatBtn');if(cb){cb.classList.toggle('on',f.cats.length>0);cb.textContent=!f.cats.length?'Все категории':f.cats.length===1?(f.cats[0]||NO_CAT):`Категории: ${f.cats.length}`;cb.title=f.cats.map(c=>c||NO_CAT).join(', ')}
  const n=activeFilters(f);
  const fb=$('#gdmAFilt');if(fb){fb.classList.toggle('on',n>0);fb.querySelector('em').textContent=n?String(n):''}
  const rb=$('#gdmAReset');if(rb)rb.disabled=n===0;
}
function visibleCats(){
  if(!catalog.rows)return [];
  if(all.countsVer!==catalog.version){all.counts=categoryCounts(catalog.rows);all.countsVer=catalog.version}
  const q=searchNorm(all.catQ);
  return q?all.counts.filter(([c])=>searchNorm(c||NO_CAT).includes(q)):all.counts;
}
function renderCats(){
  const box=$('#gdmACatList');if(!box)return;
  if(!catalog.rows){box.innerHTML='<div class="gdm-empty">Загружаю прайс…</div>';return}
  const sel=new Set(all.f.cats);const list=visibleCats();
  box.innerHTML=list.length?list.map(([c,n])=>`<label><input type="checkbox" data-cat="${esc(c)}" ${sel.has(c)?'checked':''}><span>${esc(c||NO_CAT)}</span><em>${nf.format(n)}</em></label>`).join(''):'<div class="gdm-empty">Нет такой категории</div>';
}

function allRowHtml(p,table){
  const st=productStatus(p,table);const sel=all.selected.has(p.sku);
  const photo=p.photo?`<img class="gdm-ph" src="${esc(p.photo)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'gdm-ph none',textContent:'📦'}))">`:'<div class="gdm-ph none">📦</div>';
  const link=p.kaspiCode?`<a href="https://kaspi.kz/shop/p/-${encodeURIComponent(p.kaspiCode)}/" target="_blank" rel="noopener">Kaspi ↗</a>`:'';
  const under=(isNum(p.lowPrice)?`<span title="Низкая цена Kaspi">Kaspi от ${money(p.lowPrice)}</span>`:'')+(isNum(p.place)?`<span title="Место GRANTS BOOK по цене">наше место ${nf.format(p.place)}</span>`:'');
  const adding=all.adding.has(p.sku);
  const act=st.code==='not'?`<button type="button" class="gdm-btn sm primary" data-add="${esc(p.sku)}" ${adding||all.busy?'disabled':''}>${adding?'Добавляю…':'В демпинг'}</button>`
    :st.code==='in'?`<button type="button" class="gdm-btn sm" data-goto="${esc(p.sku)}" title="Открыть на вкладке «В демпинге»">Открыть</button>`:'';
  const prof=isNum(p.profit)?`<b class="${p.profit<0?'neg':'pos'}">${money(p.profit)}</b>`:'<b>—</b>';
  return `<div class="gdm-ar${sel?' sel':''}" data-sku="${esc(p.sku)}">
  <div class="a-chk"><input type="checkbox" class="gdm-apick" ${sel?'checked':''} aria-label="Выбрать ${esc(p.sku)}"></div>
  <div class="a-star">${starHtml(p.sku)}</div>
  <div class="a-ph">${photo}</div>
  <div class="a-prod"><div class="n" title="${esc(p.name)}">${esc(p.name||'(без названия)')}</div><div class="s"><code>${esc(p.sku)}</code>${link}<span class="cat-m">${esc(p.category||NO_CAT)}</span></div></div>
  <div class="a-cat" title="${esc(p.category)}">${esc(p.category||'—')}</div>
  <div class="a-price a-num"><span class="gdm-lab">Базовая цена</span><b>${money(p.basePrice)}</b>${under}</div>
  <div class="a-qty a-num"><span class="gdm-lab">Кол-во</span>${isNum(p.quantity)?nf.format(p.quantity):'—'}</div>
  <div class="a-days a-num"><span class="gdm-lab">Дни</span>${isNum(p.deliveryDays)?nf.format(p.deliveryDays):'—'}</div>
  <div class="a-rec a-num"><span class="gdm-lab">Рек. мин.</span>${money(p.recommendedMin)}</div>
  <div class="a-prof a-num"><span class="gdm-lab">Прибыль при базовой</span>${prof}</div>
  <div class="a-st"><span class="gdm-pill ${st.cls}">${esc(st.text)}</span></div>
  <div class="a-act">${act}</div>
</div>`;
}
function headHtml(){
  const [key,d]=all.f.sort.split(':');const arrow=k=>key===k?(d==='-1'?' ↓':' ↑'):'';
  const th=(k,label,cls='')=>`<div class="${cls}${key===k?' on':''}" data-sort="${k}" title="Сортировать">${label}${arrow(k)}</div>`;
  const listed=all.list.length&&all.list.every(p=>all.selected.has(p.sku));
  return `<div class="gdm-ath"><div><input type="checkbox" id="gdmAAll" ${listed?'checked':''} aria-label="Выбрать все по фильтру"></div>${th('top','★')}<div></div>${th('name','Товар')}${th('category','Категория')}${th('price','Базовая цена','a-num')}${th('quantity','Кол-во','a-num')}<div class="a-num">Дни</div><div class="a-num">Рек. мин.</div>${th('profit','Прибыль','a-num')}<div>Статус демпинга</div><div></div></div>`;
}
function renderAllSum(){
  const box=$('#gdmASum');if(!box)return;
  if(!catalog.rows){box.className='gdm-asum';box.innerHTML='';return}
  const n=all.selected.size;
  box.className='gdm-asum'+(n?' sel':'');
  const shown=`Показано <b>${nf.format(all.list.length)}</b> из ${nf.format(catalog.rows.length)}`;
  const age=catalog.builtAt?` · прайс прочитан ${esc(ago(catalog.builtAt))}`:'';
  const pick=all.list.length&&!all.list.every(p=>all.selected.has(p.sku))?`<button class="gdm-btn sm" type="button" data-sel="filter">Выбрать все по фильтру (${nf.format(all.list.length)})</button>`:'';
  box.innerHTML=n
    ?`<b>Выбрано ${nf.format(n)}</b>${pick}<button class="gdm-btn sm primary" type="button" data-sel="add" ${all.busy?'disabled':''}>В демпинг (${nf.format(n)})</button><button class="gdm-btn sm" type="button" data-sel="clear">Снять выбор</button><span class="gdm-progress">${esc(all.progress)}</span><span style="margin-left:auto">${shown}</span>`
    :`<span>${shown}${age}</span>${pick}<span class="gdm-progress">${esc(all.progress)}</span>`;
}
// opts.reset — новый фильтр/сортировка: снова первые 100 строк и наверх; иначе — сохранить, сколько уже показано.
function renderAllTab(opts={}){
  if(!$('#gdmPaneA'))return;
  syncControls();
  const box=$('#gdmAList');
  if(!catalog.rows){
    renderAllSum();
    box.innerHTML=`<div class="gdm-wrap"><div class="gdm-empty">Загружаю «Прайс KASPI»…</div></div>`;
    (catalog.loading||loadCatalog(false))
      .then(()=>{renderTabs();if(state.tab==='all'&&catalog.rows)renderAllTab({reset:true})})
      .catch(e=>{if(state.tab==='all')box.innerHTML=`<div class="gdm-msg error">«Прайс KASPI» не загрузился: ${esc(e.message)} <button class="gdm-btn sm" type="button" data-retry="1">Повторить</button></div>`});
    return;
  }
  const t0=performance.now();
  all.list=filterAll(sortedRows(),all.f,allCtx());
  if(opts.reset){all.shown=PAGE;const root=$('#gbDemping'),pane=$('#gdmPaneA');if(root&&pane&&root.scrollTop>pane.offsetTop)root.scrollTop=pane.offsetTop}
  const shown=Math.min(all.list.length,Math.max(PAGE,all.shown));all.shown=shown;
  const table=tableMap();
  box.innerHTML=`<div class="gdm-wrap"><div class="gdm-grid gdm-agrid" id="gdmARows">${headHtml()}${all.list.length?all.list.slice(0,shown).map(p=>allRowHtml(p,table)).join(''):`<div class="gdm-empty">Ничего не найдено${activeFilters(all.f)?' — <button class="gdm-btn sm" type="button" data-reset="1">Сбросить фильтры</button>':''}</div>`}</div>${moreHtml()}</div>`;
  all.ms=Math.round(performance.now()-t0);
  renderAllSum();watchMore();
  const head=$('#gdmAAll');if(head)head.onchange=()=>{for(const p of all.list){if(head.checked)all.selected.add(p.sku);else all.selected.delete(p.sku)}renderAllTab()};
}
function moreHtml(){const left=all.list.length-all.shown;return left>0?`<div class="gdm-more" id="gdmAMore"><button class="gdm-btn" type="button" data-more="1">Показать ещё ${nf.format(Math.min(PAGE,left))} · осталось ${nf.format(left)}</button></div>`:''}
// Подгрузка по 100 строк, когда низ списка появляется на экране.
function showMore(){
  const rows=$('#gdmARows'),more=$('#gdmAMore');if(!rows||all.shown>=all.list.length)return;
  const next=all.list.slice(all.shown,all.shown+PAGE);all.shown+=next.length;
  const table=tableMap();rows.insertAdjacentHTML('beforeend',next.map(p=>allRowHtml(p,table)).join(''));
  if(more)more.outerHTML=moreHtml();
  watchMore();
}
function watchMore(){
  if(all.observer){all.observer.disconnect();all.observer=null}
  const more=$('#gdmAMore');if(!more||typeof IntersectionObserver!=='function')return;
  all.observer=new IntersectionObserver(es=>{if(es.some(e=>e.isIntersecting))showMore()},{root:$('#gbDemping'),rootMargin:'600px 0px'});
  all.observer.observe(more);
}
function onAllClick(e){
  const star=e.target.closest('[data-star]');if(star){e.stopPropagation();toggleStar(star.dataset.star);return}
  const add=e.target.closest('[data-add]');if(add){addToDemping([add.dataset.add]);return}
  const go=e.target.closest('[data-goto]');if(go){openInDemping(go.dataset.goto);return}
  if(e.target.closest('[data-more]')){showMore();return}
  if(e.target.closest('[data-retry]')){renderAllTab({reset:true});return}
  if(e.target.closest('[data-reset]')){all.f={...DEFAULT_F,cats:[],sort:all.f.sort};changed();return}
  const th=e.target.closest('[data-sort]');
  if(th){const k=th.dataset.sort;const [key,d]=all.f.sort.split(':');all.f.sort=key===k&&k!=='top'?`${k}:${d==='-1'?1:-1}`:`${k}:${SORT_DEFAULT_DIR[k]||1}`;changed()}
}
function onAllChange(e){
  const c=e.target;if(!c.classList||!c.classList.contains('gdm-apick'))return;
  const row=c.closest('.gdm-ar');const sku=row&&row.dataset.sku;if(!sku)return;
  if(c.checked)all.selected.add(sku);else all.selected.delete(sku);
  row.classList.toggle('sel',c.checked);
  const head=$('#gdmAAll');if(head)head.checked=all.list.length>0&&all.list.every(p=>all.selected.has(p.sku));
  renderAllSum();
}
function onAllSumClick(e){
  const b=e.target.closest('[data-sel]');if(!b)return;
  if(b.dataset.sel==='filter'){for(const p of all.list)all.selected.add(p.sku);renderAllTab()}
  else if(b.dataset.sel==='clear'){all.selected.clear();renderAllTab()}
  else if(b.dataset.sel==='add')addToDemping([...all.selected],{bulk:true});
}
function openInDemping(sku){state.q=sku;state.filter='all';const q=$('#gdmQ');if(q)q.value=sku;switchTab('demping')}
async function reloadCatalog(){
  const b=$('#gdmAReload');if(b)b.disabled=true;
  try{await loadCatalog(true);all.sorted=null;renderTabs();renderAllTab();toast(`Прайс перечитан: ${nf.format(catalog.rows.length)} товаров`,'ok','Все товары')}
  catch(e){toast(e.message,'err','Все товары')}
  finally{if(b)b.disabled=false}
}
// «В демпинг»: только по действию пользователя, выключенными (как в окне «Добавить товары»).
// Уже добавленные (лист «ДЕМПИНГ») пропускаются без изменений; больше 50 — с подтверждением.
async function addToDemping(skus,{bulk=false}={}){
  if(all.busy||!skus.length)return;
  const table=tableMap();const eligible=[],already=[],cant=[];
  for(const sku of new Set(skus)){
    if(table.has(sku)){already.push(sku);continue}
    const p=catalog.bySku.get(sku);
    if(!p||productStatus(p,table).code!=='not')cant.push(sku);else eligible.push(sku);
  }
  const tail=`${already.length?` · уже в демпинге: ${nf.format(already.length)}`:''}${cant.length?` · нельзя добавить: ${nf.format(cant.length)}`:''}`;
  if(!eligible.length)return toast(`Нечего добавлять${tail}`,'warn','В демпинг');
  if(eligible.length>CONFIRM_OVER&&!confirm(`Добавить в демпинг ${nf.format(eligible.length)} ${plural(eligible.length,'товар','товара','товаров')}?\n\nОни добавятся ВЫКЛЮЧЕННЫМИ: рек. мин. цена, макс. = базовая, шаг 10. Включить можно будет на вкладке «В демпинге».${already.length?`\nУже в демпинге (не меняются): ${nf.format(already.length)}.`:''}${cant.length?`\nНельзя добавить (нет кода Kaspi или цены): ${nf.format(cant.length)}.`:''}`))return;
  all.busy=true;for(const s of eligible)all.adding.add(s);renderAllTab();
  let added=0,alreadyServer=0;const skipped=[],notes=[];
  try{
    for(let k=0;k<eligible.length;k+=ADD_CHUNK){
      const part=eligible.slice(k,k+ADD_CHUNK);
      if(eligible.length>ADD_CHUNK){all.progress=`Добавляю ${nf.format(Math.min(k+part.length,eligible.length))} из ${nf.format(eligible.length)}…`;renderAllSum()}
      const r=await api('add',{body:{skus:part},timeout:180000});
      added+=(r.added||[]).length;alreadyServer+=r.already||0;
      for(const x of r.skipped||[])if(x.reason!=='Уже в демпинге')skipped.push(x);
      for(const n of r.notes||[])notes.push(n);
      for(const s of r.added||[])all.selected.delete(s);
    }
    for(const s of [...already,...cant,...eligible])all.selected.delete(s); // выбор обработан целиком
    const alreadyTotal=already.length+alreadyServer;
    const msg=!bulk&&eligible.length===1&&added===1?`${eligible[0]} добавлен в демпинг выключенным`:`Добавлено: ${nf.format(added)} (выключены)${alreadyTotal?` · уже в демпинге: ${nf.format(alreadyTotal)}`:''}${cant.length+skipped.length?` · не добавлены: ${nf.format(cant.length+skipped.length)}`:''}`;
    toast(msg,skipped.length?'warn':'ok','В демпинг');
    if(skipped.length)toast(skipped.slice(0,4).map(x=>`${x.sku}: ${x.reason}`).join('\n'),'warn','Не добавлены');
    if(notes.length&&!bulk)toast(notes.slice(0,2).map(n=>`${n.sku}: ${n.note}`).join('\n'),'info','Мин. цена');
  }catch(e){toast(`${e.message}${added?` · успели добавить: ${nf.format(added)}`:''}`,'err','В демпинг')}
  finally{all.busy=false;all.adding.clear();all.progress='';await load({silent:true});if(state.tab==='all')renderAllTab()}
}

// ---------- actions ----------
function setBusy(v){state.busy=v;renderHead();$$('#gdmBulk button').forEach(b=>b.disabled=!!v)}
async function toggleBot(){
  const s=state.data&&state.data.settings;if(!s)return;
  const next=!s.botEnabled;
  if(next&&!counters().inDemping&&!confirm('Нет включённых товаров. Всё равно запустить бота?'))return;
  if(next&&s.mode==='live'&&!confirm('Режим «Боевой»: после запуска цены демпинга начнут уходить в Kaspi через XML-прайс. Запустить?'))return;
  setBusy('bot');
  try{const r=await api('settings',{body:{botEnabled:next}});state.data.settings=r.settings;if(r.feed)state.data.feed=r.feed;toast(next?'Бот запущен: проверка цен каждые 15 минут':'Бот остановлен','ok','Демпинг')}
  catch(e){toast(e.message,'err','Демпинг')}
  finally{setBusy('');renderHead()}
}
async function setMode(m){
  const s=state.data&&state.data.settings;if(!s||s.mode===m)return;
  if(m==='live'&&!confirm('Включить боевой режим? '+(s.botEnabled?'Цены демпинга сразу начнут уходить в Kaspi через XML-прайс.':'Цены начнут уходить в Kaspi, когда бот будет запущен.')))return;
  setBusy('mode');
  try{const r=await api('settings',{body:{mode:m}});state.data.settings=r.settings;if(r.feed)state.data.feed=r.feed;toast(m==='live'?'Боевой режим включён':'Тестовый режим: цены в Kaspi не уходят','ok','Демпинг')}
  catch(e){toast(e.message,'err','Демпинг')}
  finally{setBusy('');renderHead()}
}
async function checkNow(skus){
  let list=skus&&skus.length?skus:items().filter(i=>i.enabled).map(i=>i.sku);
  if(!list.length)return toast('Выберите товары или включите хотя бы один','warn','Проверка');
  if(list.length>90&&!confirm(`Проверить ${list.length} ${plural(list.length,'товар','товара','товаров')}? Это займёт несколько минут.`))return;
  if(state.busy==='check')return;
  setBusy('check');const prog=$('#gdmProgress');let done=0,changed=0,errors=0,left=0;
  try{
    for(let k=0;k<list.length;k+=CHECK_CHUNK){
      const part=list.slice(k,k+CHECK_CHUNK);
      prog.textContent=`Проверяю ${nf.format(Math.min(k+part.length,list.length))} из ${nf.format(list.length)}…`;
      const r=await api('check',{body:{skus:part},timeout:290000});
      done+=r.checked||0;changed+=r.changed||0;errors+=r.errors||0;left+=r.deferred||0;
      if(r.items){state.data={...state.data,...r,results:undefined};renderAll()}
    }
    toast(`Проверено: ${nf.format(done)} · цена изменена: ${nf.format(changed)}${errors?` · Kaspi не отдал цены: ${nf.format(errors)}`:''}${left?` · не успели: ${nf.format(left)} (данные не менялись)`:''}`,errors||left?'warn':'ok','Проверка');
  }catch(e){toast(e.message,'err','Проверка')}
  finally{prog.textContent='';setBusy('')}
}
async function removeSkus(skus){
  if(!skus.length)return;
  if(!confirm(skus.length===1?`Убрать ${skus[0]} из демпинга? Строка будет удалена из листа «ДЕМПИНГ».`:`Убрать из демпинга ${skus.length} ${plural(skus.length,'товар','товара','товаров')}?`))return;
  setBusy('remove');
  try{const r=await api('remove',{body:{skus}});for(const s of r.removed||[])state.selected.delete(s);toast(`Убрано: ${nf.format((r.removed||[]).length)}`,'ok','Демпинг');await load({silent:true})}
  catch(e){toast(e.message,'err','Демпинг')}
  finally{setBusy('')}
}
function exportCsv(){
  const list=visible();if(!list.length)return toast('Нечего выгружать','warn');
  const head=['Артикул','Название','Включён','Позиция','Всего продавцов','Цена демпинга','Цена на Kaspi','Цена 1 места','Кто на 1 месте','Мин. цена','Макс. цена','Шаг','Снижение','Поднятие','Прибыль','Базовая цена','Рек. мин. цена','Наличие','Дни доставки','Статус','Проверено','Код товара Kaspi'];
  const yn=v=>v?'ДА':'НЕТ';
  const rows=list.map(i=>[i.sku,i.name,yn(i.enabled),i.place??'',i.total??'',i.price??'',i.myKaspiPrice??'',i.firstPrice??'',i.firstName,i.min??'',i.max??'',i.step??'',yn(i.lower),yn(i.raise),i.profit??'',i.basePrice??'',i.recommendedMin??'',i.quantity??'',i.deliveryDays??'',i.status?i.status.text:'',i.checkedAt?fmt(i.checkedAt):'',i.kaspiCode]);
  const csv='﻿'+[head,...rows].map(r=>r.map(v=>{const s=String(v??'');return /[";\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s}).join(';')).join('\r\n');
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  a.download=`demping-${new Date().toISOString().slice(0,10)}.csv`;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},500);
}

// ---------- load / open / close ----------
function renderAll(){if(!state.open)return;renderHead();renderTabs();renderMsg();renderKpis();renderBulk();renderList();if(state.tab==='all')renderAllTab()}
async function load({force=false,silent=false}={}){
  if(state.loading)return;state.loading=true;if(!silent){state.error='';renderList()}
  try{
    const d=await api('state',{params:{force:force?1:''},timeout:120000});
    state.data=d;state.error='';applyTop(d.top);
    const skus=new Set(d.items.map(i=>i.sku));for(const s of [...state.selected])if(!skus.has(s))state.selected.delete(s);
  }catch(e){state.error=e.message;if(!silent)toast(e.message,'err','Демпинг')}
  finally{state.loading=false;renderAll()}
}
function ensureNav(){
  if($('#gbDempingNav'))return true;
  const all=[...document.querySelectorAll('button,a')];
  const ref=$('#gbPriceNav')||all.find(el=>/Прайс Kaspi/i.test(el.textContent||''))||$('#gbCalendarNav')||all.find(el=>/Настройки/i.test(el.textContent||''));
  if(!ref||!ref.parentElement)return false;
  const b=document.createElement('button');b.id='gbDempingNav';b.type='button';b.className=ref.className.replace(/\b(on|gbx-active)\b/g,'').trim();b.textContent='📉 Демпинг';b.onclick=open;
  ref.parentElement.insertBefore(b,ref.nextSibling);return true;
}
function writeUrl(){try{const q=new URLSearchParams(location.search);if(state.open)q.set('demping','1');else q.delete('demping');const s=q.toString();history.replaceState(history.state,'',location.pathname+(s?'?'+s:'')+location.hash)}catch{}}
function open(){
  const root=build();if(!state.open)state.overflow=document.body.style.overflow;
  state.open=true;document.body.style.overflow='hidden';root.style.display='flex';writeUrl();
  render();load({force:!state.data});
  clearInterval(state.refreshTimer);
  state.refreshTimer=setInterval(()=>{if(state.open&&!document.hidden&&!pendingEdits()&&!state.busy&&!state.modal)load({silent:true})},REFRESH_MS);
}
function close(){
  state.open=false;closeMenu();closeModal();clearInterval(state.refreshTimer);
  const root=$('#gbDemping');if(root)root.style.display='none';document.body.style.overflow=state.overflow;writeUrl();
}

addStyle();
const autoOpen=new URLSearchParams(location.search).get('demping');
let tries=0;const boot=setInterval(()=>{if(ensureNav()||++tries>120){clearInterval(boot);if(autoOpen)open()}},300);
window.addEventListener('keydown',e=>{if(e.key!=='Escape')return;if($('.gdm-menu')){closeMenu();return}if(state.modal){closeModal();return}if(closeAllPopups())return;if(state.open)close()});
window.addEventListener('resize',()=>{if(state.open)syncHeadHeight()});
window.addEventListener('beforeunload',e=>{if(state.open&&pendingEdits()){e.preventDefault();e.returnValue=''}});
window.GBDemping={open,close,reload:()=>load({force:true}),add:openAdd,tab:switchTab,__test:{catalogRows,filterCatalog,searchNorm,filterAll,sortAll,productStatus,categoryCounts,activeFilters,loadPrefs,DEFAULT_F,lastRenderMs:()=>all.ms}};
})();
