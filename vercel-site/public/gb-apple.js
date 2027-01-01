/* GRANTS BOOK — Apple-style shell (visual layer only).
   Adds icons, grouping and active state to the existing navigation, theme
   switching, toasts and the mobile drawer. It never calls the API and never
   changes data: module overlays are opened by their own nav handlers and are
   closed only through their own "Закрыть" buttons. */
(()=>{
'use strict';
if(window.GB_APPLE_SHELL)return;
window.GB_APPLE_SHELL=true;

const ICONS={"package-minus": "<path d=\"M16 16h6\"/><path d=\"M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14\"/><path d=\"m7.5 4.27 9 5.15\"/><polyline points=\"3.29 7 12 12 20.71 7\"/><line x1=\"12\" x2=\"12\" y1=\"22\" y2=\"12\"/>", "wallet": "<path d=\"M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1\"/><path d=\"M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4\"/>", "chart-line": "<path d=\"M3 3v16a2 2 0 0 0 2 2h16\"/><path d=\"m19 9-5 5-4-4-3 3\"/>", "shield-check": "<path d=\"M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z\"/><path d=\"m9 12 2 2 4-4\"/>", "package": "<path d=\"M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z\"/><path d=\"M12 22V12\"/><path d=\"m3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7\"/><path d=\"m7.5 4.27 9 5.15\"/>", "package-plus": "<path d=\"M16 16h6\"/><path d=\"M19 13v6\"/><path d=\"M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14\"/><path d=\"m7.5 4.27 9 5.15\"/><polyline points=\"3.29 7 12 12 20.71 7\"/><line x1=\"12\" x2=\"12\" y1=\"22\" y2=\"12\"/>", "calendar-clock": "<path d=\"M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5\"/><path d=\"M16 2v4\"/><path d=\"M8 2v4\"/><path d=\"M3 10h5\"/><path d=\"M17.5 17.5 16 16.3V14\"/><circle cx=\"16\" cy=\"16\" r=\"6\"/>", "message-circle": "<path d=\"M7.9 20A9 9 0 1 0 4 16.1L2 22Z\"/>", "shopping-bag": "<path d=\"M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z\"/><path d=\"M3 6h18\"/><path d=\"M16 10a4 4 0 0 1-8 0\"/>", "scan-line": "<path d=\"M3 7V5a2 2 0 0 1 2-2h2\"/><path d=\"M17 3h2a2 2 0 0 1 2 2v2\"/><path d=\"M21 17v2a2 2 0 0 1-2 2h-2\"/><path d=\"M7 21H5a2 2 0 0 1-2-2v-2\"/><path d=\"M7 12h10\"/>", "package-check": "<path d=\"m16 16 2 2 4-4\"/><path d=\"M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14\"/><path d=\"m7.5 4.27 9 5.15\"/><polyline points=\"3.29 7 12 12 20.71 7\"/><line x1=\"12\" x2=\"12\" y1=\"22\" y2=\"12\"/>", "warehouse": "<path d=\"M22 8.35V20a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.35A2 2 0 0 1 3.26 6.5l8-3.2a2 2 0 0 1 1.48 0l8 3.2A2 2 0 0 1 22 8.35Z\"/><path d=\"M6 18h12\"/><path d=\"M6 14h12\"/><rect width=\"12\" height=\"12\" x=\"6\" y=\"10\"/>", "barcode": "<path d=\"M3 5v14\"/><path d=\"M8 5v14\"/><path d=\"M12 5v14\"/><path d=\"M17 5v14\"/><path d=\"M21 5v14\"/>", "boxes": "<path d=\"M2.97 12.92A2 2 0 0 0 2 14.63v3.24a2 2 0 0 0 .97 1.71l3 1.8a2 2 0 0 0 2.06 0L12 19v-5.5l-5-3-4.03 2.42Z\"/><path d=\"m7 16.5-4.74-2.85\"/><path d=\"m7 16.5 5-3\"/><path d=\"M7 16.5v5.17\"/><path d=\"M12 13.5V19l3.97 2.38a2 2 0 0 0 2.06 0l3-1.8a2 2 0 0 0 .97-1.71v-3.24a2 2 0 0 0-.97-1.71L17 10.5l-5 3Z\"/><path d=\"m17 16.5-5-3\"/><path d=\"m17 16.5 4.74-2.85\"/><path d=\"M17 16.5v5.17\"/><path d=\"M7.97 4.42A2 2 0 0 0 7 6.13v4.37l5 3 5-3V6.13a2 2 0 0 0-.97-1.71l-3-1.8a2 2 0 0 0-2.06 0l-3 1.8Z\"/><path d=\"M12 8 7.26 5.15\"/><path d=\"m12 8 4.74-2.85\"/><path d=\"M12 13.5V8\"/>", "sheet": "<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\" ry=\"2\"/><line x1=\"3\" x2=\"21\" y1=\"9\" y2=\"9\"/><line x1=\"3\" x2=\"21\" y1=\"15\" y2=\"15\"/><line x1=\"9\" x2=\"9\" y1=\"9\" y2=\"21\"/><line x1=\"15\" x2=\"15\" y1=\"9\" y2=\"21\"/>", "calendar-days": "<path d=\"M8 2v4\"/><path d=\"M16 2v4\"/><rect width=\"18\" height=\"18\" x=\"3\" y=\"4\" rx=\"2\"/><path d=\"M3 10h18\"/><path d=\"M8 14h.01\"/><path d=\"M12 14h.01\"/><path d=\"M16 14h.01\"/><path d=\"M8 18h.01\"/><path d=\"M12 18h.01\"/><path d=\"M16 18h.01\"/>", "settings": "<path d=\"M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/>", "sun": "<circle cx=\"12\" cy=\"12\" r=\"4\"/><path d=\"M12 2v2\"/><path d=\"M12 20v2\"/><path d=\"m4.93 4.93 1.41 1.41\"/><path d=\"m17.66 17.66 1.41 1.41\"/><path d=\"M2 12h2\"/><path d=\"M20 12h2\"/><path d=\"m6.34 17.66-1.41 1.41\"/><path d=\"m19.07 4.93-1.41 1.41\"/>", "moon": "<path d=\"M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z\"/>", "monitor": "<rect width=\"20\" height=\"14\" x=\"2\" y=\"3\" rx=\"2\"/><line x1=\"8\" x2=\"16\" y1=\"21\" y2=\"21\"/><line x1=\"12\" x2=\"12\" y1=\"17\" y2=\"21\"/>", "menu": "<line x1=\"4\" x2=\"20\" y1=\"12\" y2=\"12\"/><line x1=\"4\" x2=\"20\" y1=\"6\" y2=\"6\"/><line x1=\"4\" x2=\"20\" y1=\"18\" y2=\"18\"/>", "x": "<path d=\"M18 6 6 18\"/><path d=\"m6 6 12 12\"/>", "info": "<circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"M12 16v-4\"/><path d=\"M12 8h.01\"/>", "circle-check": "<circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"m9 12 2 2 4-4\"/>", "triangle-alert": "<path d=\"m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3\"/><path d=\"M12 9v4\"/><path d=\"M12 17h.01\"/>", "circle-x": "<circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"m15 9-6 6\"/><path d=\"m9 9 6 6\"/>", "refresh-cw": "<path d=\"M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8\"/><path d=\"M21 3v5h-5\"/><path d=\"M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16\"/><path d=\"M8 16H3v5\"/>", "panel-left-close": "<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\"/><path d=\"M9 3v18\"/><path d=\"m16 15-3-3 3-3\"/>", "panel-left-open": "<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\"/><path d=\"M9 3v18\"/><path d=\"m14 9 3 3-3 3\"/>", "trending-down": "<path d=\"M16 17h6v-6\"/><path d=\"m22 17-8.5-8.5-5 5L2 7\"/>", "trending-up": "<polyline points=\"22 7 13.5 15.5 8.5 10.5 2 17\"/><polyline points=\"16 7 22 7 22 13\"/>", "receipt": "<path d=\"M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z\"/><path d=\"M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8\"/><path d=\"M12 17.5v-11\"/>", "truck": "<path d=\"M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2\"/><path d=\"M15 18H9\"/><path d=\"M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14\"/><circle cx=\"17\" cy=\"18\" r=\"2\"/><circle cx=\"7\" cy=\"18\" r=\"2\"/>", "percent": "<line x1=\"19\" x2=\"5\" y1=\"5\" y2=\"19\"/><circle cx=\"6.5\" cy=\"6.5\" r=\"2.5\"/><circle cx=\"17.5\" cy=\"17.5\" r=\"2.5\"/>", "landmark": "<line x1=\"3\" x2=\"21\" y1=\"22\" y2=\"22\"/><line x1=\"6\" x2=\"6\" y1=\"18\" y2=\"11\"/><line x1=\"10\" x2=\"10\" y1=\"18\" y2=\"11\"/><line x1=\"14\" x2=\"14\" y1=\"18\" y2=\"11\"/><line x1=\"18\" x2=\"18\" y1=\"18\" y2=\"11\"/><polygon points=\"12 2 20 7 4 7\"/>", "circle-dollar-sign": "<circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8\"/><path d=\"M12 18V6\"/>", "shopping-cart": "<circle cx=\"8\" cy=\"21\" r=\"1\"/><circle cx=\"19\" cy=\"21\" r=\"1\"/><path d=\"M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12\"/>", "hash": "<line x1=\"4\" x2=\"20\" y1=\"9\" y2=\"9\"/><line x1=\"4\" x2=\"20\" y1=\"15\" y2=\"15\"/><line x1=\"10\" x2=\"8\" y1=\"3\" y2=\"21\"/><line x1=\"16\" x2=\"14\" y1=\"3\" y2=\"21\"/>", "circle-alert": "<circle cx=\"12\" cy=\"12\" r=\"10\"/><line x1=\"12\" x2=\"12\" y1=\"8\" y2=\"12\"/><line x1=\"12\" x2=\"12.01\" y1=\"16\" y2=\"16\"/>", "layers": "<path d=\"m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z\"/><path d=\"m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65\"/><path d=\"m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65\"/>", "loader-circle": "<path d=\"M21 12a9 9 0 1 1-6.219-8.56\"/>", "star": "<path d=\"M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z\"/>", "search": "<circle cx=\"11\" cy=\"11\" r=\"8\"/><path d=\"m21 21-4.3-4.3\"/>"};
const MODE_KEY='gb_theme_mode';
const root=document.documentElement;
root.classList.add('gbx');

function svg(name){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(ICONS[name]||ICONS.layers)+'</svg>'}
function el(tag,attrs,html){const e=document.createElement(tag);if(attrs)for(const k in attrs)e.setAttribute(k,attrs[k]);if(html!=null)e.innerHTML=html;return e}
function lsGet(k){try{return localStorage.getItem(k)}catch{return null}}
function lsSet(k,v){try{localStorage.setItem(k,v)}catch{}}

/* ─────────── theme ─────────── */
const media=window.matchMedia?matchMedia('(prefers-color-scheme: dark)'):null;
const controls=new Set();
function mode(){const m=lsGet(MODE_KEY);return m==='light'||m==='dark'?m:'system'}
function resolved(m){return m==='dark'||(m==='system'&&media&&media.matches)?'dark':'light'}
function applyTheme(animate){
  const m=mode(),t=resolved(m),prev=root.getAttribute('data-gb-theme');
  root.setAttribute('data-gb-mode',m);root.setAttribute('data-gb-theme',t);
  for(const c of controls)for(const b of c.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.mode===m));
  const meta=document.querySelector('meta[name="theme-color"]')||document.head.appendChild(el('meta',{name:'theme-color'}));
  meta.setAttribute('content',t==='dark'?'#000000':'#F5F5F7');
  if(prev&&prev!==t){
    window.dispatchEvent(new CustomEvent('gb:theme-changed',{detail:{theme:t,mode:m}}));
    // charts redraw on resize — reuse that so they pick up the new palette
    setTimeout(()=>window.dispatchEvent(new Event('resize')),animate?30:0);
  }
}
function setMode(m){lsSet(MODE_KEY,m);applyTheme(true)}
if(media){const on=()=>{if(mode()==='system')applyTheme(true)};media.addEventListener?media.addEventListener('change',on):media.addListener(on)}
function themeControl(withLabels){
  const c=el('div',{class:'gbx-seg',role:'group','aria-label':'Тема оформления'});
  for(const [m,icon,label] of [['light','sun','Светлая'],['dark','moon','Тёмная'],['system','monitor','Системная']]){
    const b=el('button',{type:'button','data-mode':m,title:label+' тема','aria-pressed':'false'},svg(icon)+'<span>'+label+'</span>');
    b.addEventListener('click',()=>setMode(m));c.appendChild(b);
  }
  if(withLabels)c.classList.add('gbx-seg-labels');
  controls.add(c);return c;
}
function chartPalette(){
  const dark=root.getAttribute('data-gb-theme')==='dark';
  return dark
    ?{s1:'#0A84FF',s2:'#FF9F0A',s3:'#30D158',s4:'#BF5AF2',flip:'#0A84FF',kaspi:'#FF9F0A',good:'#30D158',bad:'#FF453A',grid:'rgba(255,255,255,.08)',axis:'#8E8E93',ink:'#F5F5F7',zero:'rgba(255,255,255,.28)',dot:'#1C1C1E',hover:'rgba(255,255,255,.06)',dark:true}
    :{s1:'#007AFF',s2:'#FF9500',s3:'#34C759',s4:'#AF52DE',flip:'#007AFF',kaspi:'#FF9500',good:'#248A3D',bad:'#D70015',grid:'rgba(0,0,0,.06)',axis:'#8E8E93',ink:'#1D1D1F',zero:'rgba(0,0,0,.22)',dot:'#FFFFFF',hover:'rgba(0,0,0,.04)',dark:false};
}
window.GBTheme={get mode(){return mode()},get theme(){return root.getAttribute('data-gb-theme')},set:setMode,chart:chartPalette};
applyTheme(false);

/* ─────────── toasts ─────────── */
let toastBox=null;const recent=new Map();
function toast(message,kind,title,ms){
  message=String(message||'').trim();if(!message)return;
  const key=kind+'|'+message,now=Date.now();if(recent.get(key)>now-15000)return;recent.set(key,now);
  if(!toastBox){toastBox=el('div',{class:'gbx-toasts','aria-live':'polite'});document.body.appendChild(toastBox)}
  const icon={ok:'circle-check',warn:'triangle-alert',err:'circle-x'}[kind]||'info';
  const t=el('div',{class:'gbx-toast '+(kind||'info'),role:kind==='err'?'alert':'status'});
  t.innerHTML='<span class="gbx-t-ic">'+svg(icon)+'</span><div>'+(title?'<b></b>':'')+'<span class="gbx-t-msg"></span></div><button class="gbx-t-x" type="button" aria-label="Закрыть уведомление">'+svg('x')+'</button>';
  if(title)t.querySelector('b').textContent=title;
  t.querySelector('.gbx-t-msg').textContent=message;
  const close=()=>{if(t.classList.contains('out'))return;t.classList.add('out');setTimeout(()=>t.remove(),220)};
  t.querySelector('.gbx-t-x').onclick=close;
  toastBox.appendChild(t);while(toastBox.children.length>4)toastBox.firstChild.remove();
  let timer=setTimeout(close,ms||(kind==='err'?7000:4200));
  t.addEventListener('mouseenter',()=>clearTimeout(timer));
  t.addEventListener('mouseleave',()=>{timer=setTimeout(close,2500)});
}
window.GBToast=toast;

/* ─────────── navigation ─────────── */
const GROUPS=[['Обзор',0],['Заказы',100],['Склад',200],['Инструменты',300]];
const NAV=[
  ['[data-p="sales"]','wallet',10],
  ['#gbDynNav','chart-line',20],
  ['#gbQualityNav2','shield-check',30],
  ['[data-p="orders"]','package',110],
  ['#gbNewOrdersNav','package-plus',120],
  ['#gbPreNav','calendar-clock',130],
  ['#gbPriemkaNav','truck',135],
  ['#gbSostavNav','package-minus',137],
  ['#gbChatNav','message-circle',140],
  ['#gbFlipNav','shopping-bag',150],
  ['#gbReviewsNav','star',160],
  ['[data-p="scanner"]','scan-line',210],
  ['#gbAcceptNav','package-check',220],
  ['#gbWhNav','warehouse',230],
  ['[data-p="barcodes"]','barcode',240],
  ['#gbConsumablesNav','boxes',250],
  ['#gbPriceNav','sheet',310],
  ['#gbDempingNav','trending-down',315],
  ['#gbNtinNav','barcode',317],
  ['#gbCalendarNav','calendar-days',320],
  ['#gbMassNav','package-plus',351],
  ['[data-p="settings"]','settings',390],
];
// nav button id → [overlay id, the overlay's own close button id]
const OVERLAYS={
  gbNewOrdersNav:['gbNewOrders','nwoClose'],gbPreNav:['gbPre','pdclose'],gbAcceptNav:['gbAccept','gaClose'],
  gbWhNav:['gbWh','whclose'],gbChatNav:['gbChat','chclose'],gbConsumablesNav:['gbConsumables','gcClose'],
  gbCalendarNav:['gbCalendar','gcalClose'],gbDynNav:['gbDyn','gdClose'],gbQualityNav2:['gbQualityV2','gqClose'],
  gbFlipNav:['gbFlip','gfClose'],gbReviewsNav:['gbReviews','grClose'],gbPriceNav:['gbPriceOverlay','gbpeClose'],
  gbDempingNav:['gbDemping','gdmClose'],gbPriemkaNav:['gbPriemka','gpkClose'],gbSostavNav:['gbSostav','gsoClose'],gbNtinNav:['gbNtin','gntClose'],
};
function isOpen(id){const e=document.getElementById(id);return !!e&&getComputedStyle(e).display!=='none'}
function openOverlayNav(){for(const nav in OVERLAYS)if(isOpen(OVERLAYS[nav][0]))return nav;return null}

let header=null,nav=null;
function decorateButton(b){
  if(b.querySelector(':scope>.gbx-ico')&&b.querySelector(':scope>.gbx-label')&&![...b.childNodes].some(n=>n.nodeType===3&&n.textContent.trim()))return;
  let cfg=null;for(const c of NAV)if(b.matches(c[0])){cfg=c;break}
  // move the plain text (emoji + caption) into a label; keep other children (badges) intact
  let text='';for(const n of [...b.childNodes])if(n.nodeType===3){text+=n.textContent;n.remove()}
  const old=b.querySelector(':scope>.gbx-label');if(old){text=old.textContent+text;old.remove()}
  const oldIco=b.querySelector(':scope>.gbx-ico');if(oldIco)oldIco.remove();
  const label=text.replace(/^[^\p{L}\p{N}]+/u,'').trim();
  const ico=el('span',{class:'gbx-ico'},svg(cfg?cfg[1]:'layers'));
  const lab=el('span',{class:'gbx-label'});lab.textContent=label;
  b.insertBefore(lab,b.firstChild);b.insertBefore(ico,lab);
  if(!b.title||b.dataset.gbxTitle)b.title=label,b.dataset.gbxTitle='1';
  b.style.setProperty('--o',String(cfg?cfg[2]:350));b.setAttribute('data-gbx-order','');
}
function ensureGroups(){
  for(const [name,order] of GROUPS){
    let g=nav.querySelector(':scope>.gbx-navgroup[data-g="'+order+'"]');
    if(!g){g=el('div',{class:'gbx-navgroup','data-g':String(order),'data-gbx-order':''});g.textContent=name;g.style.setProperty('--o',String(order));nav.appendChild(g);
      if(order){const s=el('div',{class:'gbx-navsep','data-gbx-order':''});s.style.setProperty('--o',String(order));nav.appendChild(s)}}
  }
  if(!nav.querySelector(':scope>.gbx-drawer-theme')){const d=el('div',{class:'gbx-drawer-theme'});d.appendChild(themeControl(true));nav.appendChild(d)}
}
function syncActive(){
  if(!nav)return;
  const open=openOverlayNav();
  for(const b of nav.querySelectorAll(':scope>button')){
    const active=open?b.id===open:b.classList.contains('on');
    b.classList.toggle('gbx-active',active);
    if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');
  }
}
let decoQueued=false;
function decorateAll(){
  decoQueued=false;if(!nav)return;
  for(const b of nav.querySelectorAll(':scope>button'))decorateButton(b);
  ensureGroups();syncActive();
}
function queueDecorate(){if(!decoQueued){decoQueued=true;requestAnimationFrame(decorateAll)}}

function onNavClick(e){
  const b=e.target.closest('button');if(!b||!nav.contains(b)||b.parentElement!==nav)return;
  const target=OVERLAYS[b.id]&&OVERLAYS[b.id][0];
  for(const id in OVERLAYS){
    const [sec,closeId]=OVERLAYS[id];
    if(sec===target||!isOpen(sec))continue;
    const close=document.getElementById(closeId);
    if(close)close.click();
  }
  root.classList.remove('gbx-drawer');
  setTimeout(syncActive,0);setTimeout(syncActive,350);
}

function buildShell(){
  header=document.querySelector('header.top');nav=header&&header.querySelector('.nav');
  if(!header||!nav)return false;
  const brand=header.querySelector('.brand');
  if(brand&&!brand.querySelector('.gbx-brand-sub')){
    const txt=brand.textContent.trim();const m=txt.match(/^(GRANTS\s+BOOK)\s*(.*)$/i);
    brand.textContent='';brand.appendChild(document.createTextNode(m?m[1]:txt));
    if(m&&m[2]){const s=el('span',{class:'gbx-brand-sub'});s.textContent=m[2];brand.appendChild(s)}
  }
  if(!header.querySelector(':scope>.gbx-theme')){const t=el('div',{class:'gbx-theme'});t.appendChild(themeControl(false));header.appendChild(t)}
  if(!header.querySelector('.gbx-burger')){
    const burger=el('button',{type:'button',class:'gbx-burger','aria-label':'Меню','aria-expanded':'false'},svg('menu'));
    burger.onclick=()=>{const on=!root.classList.contains('gbx-drawer');root.classList.toggle('gbx-drawer',on);burger.setAttribute('aria-expanded',String(on));burger.innerHTML=svg(on?'x':'menu')};
    header.appendChild(burger);
    const scrim=el('div',{class:'gbx-scrim'});scrim.onclick=()=>burger.click();document.body.appendChild(scrim);
    new MutationObserver(()=>{if(!root.classList.contains('gbx-drawer')){burger.setAttribute('aria-expanded','false');burger.innerHTML=svg('menu')}}).observe(root,{attributes:true,attributeFilter:['class']});
  }
  if(!document.querySelector('.gbx-progress'))document.body.appendChild(el('div',{class:'gbx-progress','aria-hidden':'true'}));
  nav.addEventListener('click',onNavClick,true);
  new MutationObserver(queueDecorate).observe(nav,{childList:true,subtree:true,characterData:true});
  new MutationObserver(syncActive).observe(nav,{attributes:true,subtree:true,attributeFilter:['class']});
  decorateAll();
  setInterval(syncActive,600); // overlays are toggled by modules via inline style
  watchStatus();
  addAppearanceCard();
  watchProfit();
  document.addEventListener('keydown',e=>{if(e.key==='Escape')root.classList.remove('gbx-drawer');setTimeout(syncActive,50)});
  return true;
}

/* ─────────── status line → progress bar + toasts ─────────── */
function watchStatus(){
  const s=document.getElementById('status');if(!s)return;
  let wasBusy=false,lastOkToast=0;
  const run=()=>{
    const t=s.textContent.replace(/^[●\s]+/,'').trim();
    const err=/ошибк|не удалось|failed/i.test(t),busy=!err&&/загружа|обновляю|загрузка|синхрон/i.test(t);
    s.classList.toggle('gbx-err',err);s.classList.toggle('gbx-busy',busy);s.classList.toggle('gbx-ok',!err&&!busy);
    root.classList.toggle('gbx-busy',busy);
    if(!err&&wasBusy&&!busy&&Date.now()-lastOkToast>30000){lastOkToast=Date.now();toast(t,'ok')}
    wasBusy=busy;
  };
  new MutationObserver(run).observe(s,{childList:true,characterData:true,subtree:true});run();
  // surface sales loading errors as a toast as well (the inline notice stays)
  const watchNotice=()=>{const n=document.getElementById('gbSalesNotice');if(!n){setTimeout(watchNotice,1000);return}
    new MutationObserver(()=>{if(n.classList.contains('error'))toast(n.textContent,'err','Продажи')}).observe(n,{attributes:true,attributeFilter:['class'],childList:true,characterData:true,subtree:true})};
  watchNotice();
}

/* ─────────── negative profit tint ─────────── */
function watchProfit(){
  const p=document.getElementById('sProfit');if(!p)return;
  const run=()=>p.classList.toggle('gbx-neg',/^\s*[-−–]\s*\d/.test(p.textContent));
  new MutationObserver(run).observe(p,{childList:true,characterData:true,subtree:true});run();
}

/* ─────────── settings → appearance ─────────── */
function addAppearanceCard(){
  const s=document.getElementById('settings');if(!s||s.querySelector('.gbx-appearance'))return;
  const box=el('div',{class:'box gbx-appearance'});
  box.innerHTML='<b>Оформление</b><p class="lead" style="margin:6px 0 0">Светлая, тёмная или как в системе. Выбор сохраняется в этом браузере.</p>';
  const c=themeControl(true);c.querySelectorAll('span').forEach(x=>x.style.display='inline');box.appendChild(c);
  const first=s.querySelector('.box');s.insertBefore(box,first||null);applyTheme(false);
}

let tries=0;
(function boot(){if(buildShell()){applyTheme(false);return}if(++tries<200)setTimeout(boot,100)})();
})();
