(()=>{
'use strict';
// GRANTS BOOK · баннер «Нужен код» для воркера входа в кабинет Kaspi (kaspi-cabinet-worker).
// Сайт раз в 30 секунд спрашивает /api/kaspi-login?op=status. Когда Kaspi просит SMS-код,
// сверху появляется поле ввода: код уходит воркеру, и тот продолжает вход.
// Капчу воркер не проходит: баннер объясняет, как войти вручную.
if(window.GB_KASPI_LOGIN_LOADED)return;
window.GB_KASPI_LOGIN_LOADED=true;

const API='/api/kaspi-login';
const SHOW=new Set(['code_needed','checking_code','captcha_needed','login_failed','paused','code_expired','error','offline']);
const FAST=new Set(['code_needed','checking_code','logging_in','checking']);
const state={data:null,busy:false,notice:'',hiddenFor:'',timer:null,stopped:false,fails:0,baseTitle:document.title};

const $=(s,r=document)=>r.querySelector(s);
const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

async function api(op,body){
  const ctrl=new AbortController(),t=setTimeout(()=>ctrl.abort(),20000);
  try{
    const r=await fetch(API+'?op='+op,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,cache:'no-store',signal:ctrl.signal});
    let j={};try{j=await r.json()}catch{}
    if(r.status===401&&j.code==='access_required'){state.stopped=true;return null}
    return {httpOk:r.ok,...j};
  }catch(e){return {ok:false,status:'offline',error:e.name==='AbortError'?'Воркер не ответил вовремя':'Нет связи с сайтом'}}
  finally{clearTimeout(t)}
}

function addStyle(){
  if($('#gbKaspiLoginStyle'))return;
  const st=document.createElement('style');st.id='gbKaspiLoginStyle';st.textContent=`
#gbKaspiLogin{position:fixed;top:calc(var(--gb-topbar,58px) + 10px);left:50%;transform:translateX(-50%);z-index:2147483640;width:min(520px,calc(100vw - 24px));font-family:Inter,-apple-system,Arial,sans-serif;color:#101828;display:none}
#gbKaspiLogin .gkl-card{background:#fff;border:1px solid #fec84b;border-left:5px solid #f79009;border-radius:14px;box-shadow:0 12px 32px rgba(16,24,40,.18);padding:12px 14px;display:grid;gap:8px}
#gbKaspiLogin.err .gkl-card{border-color:#fda29b;border-left-color:#d92d20}
#gbKaspiLogin .gkl-head{display:flex;align-items:center;gap:8px;font-weight:800;font-size:15px}
#gbKaspiLogin .gkl-x{margin-left:auto;border:0;background:none;font-size:18px;cursor:pointer;color:#667085;padding:0 4px}
#gbKaspiLogin .gkl-msg{font-size:13px;color:#475467;line-height:1.4}
#gbKaspiLogin form{display:flex;gap:8px}
#gbKaspiLogin input{flex:1;min-width:0;font:700 20px/1.2 ui-monospace,Menlo,monospace;letter-spacing:.2em;padding:8px 10px;border:1px solid #d0d5dd;border-radius:10px;color:#101828;background:#fff}
#gbKaspiLogin button.gkl-btn{border:0;border-radius:10px;padding:8px 14px;font:800 14px Inter,Arial,sans-serif;cursor:pointer;background:#101828;color:#fff}
#gbKaspiLogin button.gkl-btn.light{background:#f2f4f7;color:#101828}
#gbKaspiLogin button:disabled{opacity:.5;cursor:not-allowed}
#gbKaspiLogin code{background:#f2f4f7;border-radius:6px;padding:1px 5px;font-size:12px}
#gbKaspiLogin .gkl-note{font-size:12px;color:#b42318;font-weight:700}
html[data-gb-theme=dark] #gbKaspiLogin{color:#f5f5f7}
html[data-gb-theme=dark] #gbKaspiLogin .gkl-card{background:#1c1c1e;border-color:#7a4f01}
html[data-gb-theme=dark] #gbKaspiLogin .gkl-msg{color:#c7c7cc}
html[data-gb-theme=dark] #gbKaspiLogin input{background:#2c2c2e;color:#f5f5f7;border-color:#3a3a3c}
html[data-gb-theme=dark] #gbKaspiLogin code,html[data-gb-theme=dark] #gbKaspiLogin button.gkl-btn.light{background:#2c2c2e;color:#f5f5f7}
html[data-gb-theme=dark] #gbKaspiLogin button.gkl-btn{background:#f5f5f7;color:#000}`;
  document.head.appendChild(st);
}

function box(){
  let el=$('#gbKaspiLogin');
  if(!el){el=document.createElement('div');el.id='gbKaspiLogin';el.setAttribute('role','alert');document.body.appendChild(el)}
  return el;
}

function minutesLeft(ms){if(!ms)return '';const m=Math.max(0,Math.ceil((ms-Date.now())/60000));return m?` Осталось около ${m} мин.`:''}

function view(d){
  const s=d.status;
  if(s==='code_needed'||s==='checking_code'){
    return {cls:'',title:'🔑 Нужен код',msg:(d.message||'Kaspi прислал код подтверждения. Введите его здесь.')+minutesLeft(d.expiresAt),form:s==='code_needed'};
  }
  if(s==='captcha_needed')return {cls:'err',title:'🧩 Kaspi просит капчу',msg:'Воркер капчу не проходит. На компьютере в папке kaspi-cabinet-worker выполните <code>npm run login:manual -- --push</code>, войдите в открывшемся окне, затем нажмите «Повторить вход».',relogin:true,raw:true};
  if(s==='login_failed')return {cls:'err',title:'⛔ Вход в Kaspi не удался',msg:d.message||'Kaspi не принял логин или пароль.',relogin:true};
  if(s==='code_expired')return {cls:'',title:'⏱ Код не был введён',msg:d.message||'Нажмите «Повторить вход», когда будете готовы получить новый код.',relogin:true};
  if(s==='paused')return {cls:'',title:'⏸ Вход на паузе',msg:d.message||'Слишком много попыток входа подряд.',relogin:true};
  if(s==='offline')return {cls:'err',title:'📡 Воркер входа не отвечает',msg:d.error||'Проверьте, что сервер воркера запущен.'};
  return {cls:'err',title:'⚠️ Ошибка входа в Kaspi',msg:d.message||d.error||'Неизвестная ошибка',relogin:true};
}

function render(){
  const d=state.data;const el=box();
  const show=d&&SHOW.has(d.status)&&state.hiddenFor!==d.status+':'+d.updatedAt;
  document.title=d&&d.status==='code_needed'?'🔑 Нужен код · '+state.baseTitle:state.baseTitle;
  if(!show){el.style.display='none';el.innerHTML='';return}
  const v=view(d);
  const keepTyping=$('#gklCode',el);
  if(keepTyping&&document.activeElement===keepTyping&&v.form&&!state.busy&&!state.notice)return; // не мешаем вводу
  const typed=keepTyping?keepTyping.value:'';
  el.className=v.cls;el.style.display='block';
  el.innerHTML=`<div class="gkl-card">
    <div class="gkl-head">${esc(v.title)}<button class="gkl-x" type="button" title="Скрыть" data-gkl="hide">×</button></div>
    <div class="gkl-msg">${v.raw?v.msg:esc(v.msg)}</div>
    ${v.form?`<form data-gkl="form" autocomplete="off"><input id="gklCode" name="gklCode" inputmode="numeric" autocomplete="one-time-code" maxlength="12" placeholder="Код" aria-label="Код от Kaspi" ${state.busy?'disabled':''}><button class="gkl-btn" type="submit" ${state.busy?'disabled':''}>${state.busy?'Отправляю…':'Отправить'}</button></form>`:''}
    ${d.status==='checking_code'?'<div class="gkl-msg">Проверяю код в Kaspi…</div>':''}
    ${v.relogin?`<div><button class="gkl-btn light" type="button" data-gkl="relogin" ${state.busy?'disabled':''}>🔄 Повторить вход</button></div>`:''}
    ${state.notice?`<div class="gkl-note">${esc(state.notice)}</div>`:''}
  </div>`;
  const input=$('#gklCode',el);
  if(input&&typed)input.value=typed;
  if(input&&!state.busy&&!typed)setTimeout(()=>input.focus(),0);
}

async function refresh(){
  if(state.stopped)return;
  const d=await api('status');
  if(!d){render();return}
  if(d.configured===false){state.data=null;render();schedule(10*60000);return}
  // Один сбой связи — не повод пугать: «не отвечает» показываем со второго подряд.
  if(d.status==='offline'){state.fails+=1;if(state.fails<2){schedule(15000);return}}else state.fails=0;
  const prev=state.data&&state.data.status;
  state.data=d;
  if(prev!==d.status)state.notice='';
  render();
  schedule(FAST.has(d.status)?5000:30000);
}

function schedule(ms){
  clearTimeout(state.timer);
  if(state.stopped)return;
  state.timer=setTimeout(()=>{if(document.hidden)schedule(ms);else refresh()},ms);
}

async function submitCode(code){
  state.busy=true;state.notice='';render();
  const r=await api('code',{code});
  state.busy=false;
  if(r&&r.ok){state.data={...state.data,...r,status:r.status||'checking_code'};state.notice=''}
  else state.notice=(r&&r.error)||'Код не отправлен';
  render();schedule(3000);
}

async function relogin(){
  state.busy=true;state.notice='';render();
  const r=await api('relogin',{});
  state.busy=false;
  if(r&&r.ok)state.data={...state.data,...r};else state.notice=(r&&r.error)||'Не удалось запустить вход';
  render();schedule(3000);
}

document.addEventListener('submit',e=>{
  const f=e.target.closest&&e.target.closest('#gbKaspiLogin form[data-gkl="form"]');
  if(!f)return;e.preventDefault();
  const v=String(($('#gklCode',f)||{}).value||'').replace(/\s+/g,'');
  if(!/^[0-9A-Za-z]{3,12}$/.test(v)){state.notice='Код должен быть из 3–12 цифр или букв';render();return}
  submitCode(v);
});
document.addEventListener('click',e=>{
  const b=e.target.closest&&e.target.closest('#gbKaspiLogin [data-gkl]');
  if(!b)return;
  if(b.dataset.gkl==='hide'&&state.data){state.hiddenFor=state.data.status+':'+state.data.updatedAt;render()}
  if(b.dataset.gkl==='relogin')relogin();
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});

addStyle();
refresh();
})();
