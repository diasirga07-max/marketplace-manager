(()=>{
'use strict';
// GRANTS BOOK · «Открыть в ChatGPT» (раздел «Копирование карточек с МП»).
// Без API OpenAI: фото кладётся в буфер обмена (или в «Поделиться» на телефоне), ChatGPT открывается
// обычной вкладкой, вставляет и отправляет сам пользователь. Диалог вызывает gb-cards.js.
const CHAT='https://chatgpt.com/?hints=picture_v2';
const MAX_URL=6000,MAX_SIDE=2000;
const BOOK_LINE='\n\nКнига: «{название}». Автор: {автор}.';

// ---------- prompt: {название} / {автор} ↔ text of this book ----------
// The field shows the finished text. `tokens` remember where the title and the author stand in it, so an
// edited prompt is saved as a template again and the next book gets its own title.
function baseTemplate(settings){
  const s=settings||{};
  if(s.chatgptTemplate)return s.chatgptTemplate;
  const d=String(s.designTemplate||'').trim();
  return /\{название\}/i.test(d)?d:(d+BOOK_LINE).trim();
}
function renderPrompt(template,{title='',author=''}={}){
  const tokens=[];let text='',at=0;const src=String(template||'');
  // no author → the whole «Автор: {автор}.» is hidden (and still kept in the template)
  const re=author?/\{название\}|\{автор\}/gi:/[ \t]*Автор:[ \t]*\{автор\}\.?|\{название\}|\{автор\}/gi;
  for(let m;(m=re.exec(src));){
    text+=src.slice(at,m.index);
    const v=/^\{название\}$/i.test(m[0])?title:/^\{автор\}$/i.test(m[0])?author:'';
    tokens.push({raw:m[0],start:text.length,end:text.length+v.length});
    text+=v;at=m.index+m[0].length;
  }
  return {text:text+src.slice(at),tokens};
}
function editPrompt(state,next,{title='',author=''}={}){
  const prev=state.text;let p=0,tail=0;
  while(p<prev.length&&p<next.length&&prev[p]===next[p])p++;
  while(tail<prev.length-p&&tail<next.length-p&&prev[prev.length-1-tail]===next[next.length-1-tail])tail++;
  const oldEnd=prev.length-tail,newEnd=next.length-tail,d=newEnd-oldEnd;
  if(p===oldEnd&&p===newEnd)return state;
  const out=[];
  for(const t of state.tokens){
    if(t.end<=p)out.push(t);
    else if(t.start>=oldEnd)out.push({...t,start:t.start+d,end:t.end+d});
    else if(p<=t.start&&oldEnd>=t.end)continue; // deleted completely
    else out.push({...t,start:Math.min(t.start,p),end:Math.max(t.end,oldEnd)+d}); // retyped for this book only
  }
  // a pasted text that contains the title / author of this book
  for(const [raw,v] of [['{название}',title],['{автор}',author]]){
    if(v.length<3||out.some(t=>t.raw.toLowerCase()===raw))continue;
    const i=next.slice(p,newEnd).indexOf(v);if(i<0)continue;
    const start=p+i,end=start+v.length;
    if(!out.some(t=>t.start<end&&t.end>start))out.push({raw,start,end});
  }
  out.sort((a,b)=>a.start-b.start);
  return {text:next,tokens:out.filter((t,i)=>!i||t.start>=out[i-1].end)};
}
function toTemplate({text,tokens}){
  let out='',at=0;
  for(const t of tokens){out+=text.slice(at,t.start)+t.raw;at=t.end}
  return out+text.slice(at);
}
function chatUrl(prompt){
  const full=`${CHAT}&q=${encodeURIComponent(String(prompt||'').toWellFormed?String(prompt||'').toWellFormed():String(prompt||''))}`;
  return full.length>MAX_URL?{url:CHAT,long:true,length:full.length}:{url:full,long:false,length:full.length};
}

const pure={baseTemplate,renderPrompt,editPrompt,toTemplate,chatUrl,MAX_URL};
if(typeof module!=='undefined'&&module.exports){module.exports=pure;return}
if(window.GBChatGPT)return;

// ---------- browser ----------
const $=(s,r)=>r.querySelector(s);
const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ua=navigator.userAgent||'';
const IPAD=/Macintosh/.test(ua)&&navigator.maxTouchPoints>1;
const PHONE=/iPhone|iPod|iPad|Android/i.test(ua)||IPAD;
const MAC=/Macintosh/.test(ua)&&!IPAD;
const PASTE=MAC?'⌘V':'Ctrl+V';

function toPng(blob){
  return new Promise((resolve,reject)=>{
    const img=new Image(),url=URL.createObjectURL(blob);
    const end=(fn,v)=>{URL.revokeObjectURL(url);fn(v)};
    img.onload=()=>{
      const k=Math.min(1,MAX_SIDE/Math.max(img.naturalWidth,img.naturalHeight));
      const cv=document.createElement('canvas');cv.width=Math.max(1,Math.round(img.naturalWidth*k));cv.height=Math.max(1,Math.round(img.naturalHeight*k));
      cv.getContext('2d').drawImage(img,0,0,cv.width,cv.height);
      cv.toBlob(b=>b?end(resolve,b):end(reject,new Error('Не удалось подготовить PNG')),'image/png');
    };
    img.onerror=()=>end(reject,new Error('Не удалось прочитать изображение'));
    img.src=url;
  });
}
async function fetchPhoto(url,signal){
  let r;
  try{r=await fetch('/api/cards?'+new URLSearchParams({op:'chatgpt-photo',url}),{cache:'no-store',signal})}
  catch(e){if(e.name==='AbortError')throw e;throw new Error('Нет связи с сервером — проверьте интернет')}
  if(!r.ok){let j={};try{j=await r.json()}catch{}throw new Error(j.error||`Фото не загрузилось (HTTP ${r.status})`)}
  return r.blob();
}
async function copyText(text,near){
  try{await navigator.clipboard.writeText(text);return true}catch{}
  try{near.focus();near.select();return document.execCommand('copy')}catch{return false}
}

let D=null; // the open dialog
// o: {src|file, name, title, author, settings, canReturn, saveTemplate(text) → settings, addResult(file), onLaunch()}
function open(o){
  close();
  const book={title:String(o.title||'').trim(),author:String(o.author||'').trim()};
  const m=document.createElement('div');m.className='gc-modal';m.id='gcGpt';
  const d=D={m,o,book,settings:o.settings||{},png:null,file:null,pngUrl:'',job:0,abort:null,timer:0,saved:Promise.resolve(),dirty:false,launched:false,working:false};
  d.prompt=renderPrompt(baseTemplate(d.settings),book);
  m.innerHTML=`<div class="gc-modal-box" style="width:min(760px,100%)" role="dialog" aria-modal="true" aria-label="Открыть в ChatGPT">
    <div class="gc-row"><b style="font-size:18px;margin-right:auto">Открыть в ChatGPT</b><button class="gc-btn sm" data-g="close" aria-label="Закрыть">✕</button></div>
    <div class="gc-gpt-grid"><div><div class="gc-gpt-pv" id="ggPv"></div>
      <label class="gc-btn sm" style="margin-top:8px;justify-content:center;width:100%">🖼 Своё фото<input type="file" accept="image/*" hidden id="ggOwn"></label></div>
      <div class="gc-f" style="align-content:start"><div class="gc-row"><label for="ggPrompt" style="margin-right:auto">Промт</label><button class="gc-btn sm" data-g="reset">Вернуть стандартный</button></div>
      <textarea class="gc-ta" id="ggPrompt" style="min-height:230px;font-size:13px"></textarea>
      <div class="hint" id="ggHint"></div></div></div>
    <div id="ggMsg" role="status" aria-live="polite" style="display:grid;gap:8px"></div>
    <div class="gc-row" id="ggActs" style="justify-content:flex-end"></div>
    <div id="ggReturn"></div></div>`;
  document.body.appendChild(m);
  $('#ggPrompt',m).value=d.prompt.text;
  m.addEventListener('click',onClick);
  $('#ggOwn',m).onchange=e=>{const f=e.target.files[0];e.target.value='';if(f)load({file:f})};
  $('#ggPrompt',m).oninput=e=>{d.prompt=editPrompt(d.prompt,e.target.value,book);d.dirty=true;hint('Сохраняем правки…');clearTimeout(d.timer);d.timer=setTimeout(()=>flush(d),1200)};
  hint();load(o.file?{file:o.file}:{src:o.src});
}
function close(){
  const d=D;if(!d)return;
  flush(d);D=null;d.job++;if(d.abort)d.abort.abort();if(d.pngUrl)URL.revokeObjectURL(d.pngUrl);d.m.remove();
}

function hint(status){
  const d=D;if(!d)return;const u=chatUrl(d.prompt.text);
  $('#ggHint',d.m).innerHTML=`${status?`<b>${esc(status)}</b> `:''}Правки сохраняются для всех книг: название и автор подставятся сами. На «Дизайн по шаблону» (Agnes AI) они не влияют.${u.long&&!share()?` <span style="color:#b54708">Промт длинный (ссылка ${u.length} из ${MAX_URL} символов) — ChatGPT откроется без текста, промт нужно будет скопировать.</span>`:''}`;
}
// One write at a time, always with the latest text.
function flush(d){
  clearTimeout(d.timer);if(!d.dirty)return d.saved;d.dirty=false;
  const tpl=toTemplate(d.prompt),value=tpl.trim()===baseTemplate({designTemplate:d.settings.designTemplate}).trim()?'':tpl;
  d.saved=d.saved.then(()=>d.o.saveTemplate(value)).then(s=>{if(s)d.settings=s;if(D===d&&!d.dirty)hint('Сохранено.')},e=>{if(D===d){d.dirty=true;hint('Правки не сохранены: '+e.message+'.')}else d.o.notice('Промт не сохранён: '+e.message,'err')});
  return d.saved;
}

function share(){
  const d=D;if(!PHONE||!d||!d.file||!navigator.share||!navigator.canShare)return false;
  try{return navigator.canShare({files:[d.file]})}catch{return false}
}
function acts(){
  const d=D,on=d.png&&!d.working?'':'disabled';
  const copy='<button class="gc-btn" data-g="copy">📋 Скопировать промт</button>';
  $('#ggActs',d.m).innerHTML=share()
    ?`${copy}<button class="gc-btn green" data-g="share" ${on}>⬆️ Поделиться</button>`
    :`${PHONE?copy:''}<button class="gc-btn green" data-g="go" ${on}>${d.png||d.failed?'':'<span class="gc-spin"></span> '}Открыть в ChatGPT</button>`;
}
function msg(html){$('#ggMsg',D.m).innerHTML=html}
const note=(kind,html)=>`<div class="gc-note ${kind}">${html}</div>`;

// The PNG is ready before the click: the clipboard and «Поделиться» work only right inside it.
async function load({src,file}){
  const d=D,job=++d.job;if(d.abort)d.abort.abort();d.abort=new AbortController();
  d.png=null;d.file=null;d.failed=false;if(d.pngUrl)URL.revokeObjectURL(d.pngUrl);d.pngUrl='';
  const pv=$('#ggPv',d.m);
  pv.innerHTML='<span class="gc-spin"></span>';msg('');acts();
  try{
    const png=await toPng(file||await fetchPhoto(src,d.abort.signal));
    if(D!==d||d.job!==job)return;
    d.png=png;d.file=new File([png],'photo.png',{type:'image/png'});d.pngUrl=URL.createObjectURL(png);
    pv.innerHTML=`<img src="${d.pngUrl}" alt="Выбранное фото">`;
    if(share())msg(note('info','1. Нажмите «Скопировать промт». 2. Нажмите «Поделиться» и выберите ChatGPT. 3. В ChatGPT вставьте промт и отправьте.'));
  }catch(e){
    if(D!==d||d.job!==job)return;
    d.failed=true;pv.innerHTML='<span style="color:var(--muted);font-size:13px">Нет фото</span>';msg(note('err',esc(e.message)));
  }
  acts();hint();
}

const link=u=>`<a class="gc-btn" href="${esc(u)}" target="_blank" rel="noopener noreferrer">Открыть ChatGPT ↗</a>`;
const dl=d=>`<a class="gc-btn" href="${d.pngUrl}" download="photo.png">⬇️ Скачать фото</a>`;
const COPY='<button class="gc-btn" data-g="copy">📋 Скопировать промт</button>';

async function go(){
  const d=D;if(!d.png||d.working)return;
  const u=chatUrl(d.prompt.text);d.working=true;acts();
  let copied=false,win=null;
  try{await navigator.clipboard.write([new ClipboardItem({'image/png':d.png})]);copied=true}catch{}
  // No 'noopener' here: with it window.open always returns null and a blocked tab cannot be noticed.
  if(copied){try{win=window.open(u.url,'_blank');if(win)win.opener=null}catch{}}
  d.working=false;if(D!==d)return;
  const text=u.long?(copied?' Промт слишком длинный для ссылки: сначала вставьте фото, потом вернитесь сюда, скопируйте промт и вставьте его.':' Промт слишком длинный для ссылки — скопируйте его отдельно.'):'';
  if(copied)msg(note('ok',`Фото скопировано. В ChatGPT нажмите ${PASTE}, дождитесь загрузки и нажмите Enter.${text}`)+(win?'':note('warn','Браузер не открыл новую вкладку — нажмите на ссылку.'))+(win&&!u.long?'':`<div class="gc-row">${win?'':link(u.url)}${u.long?COPY:''}</div>`));
  else msg(note('warn',`Браузер не дал скопировать фото. Скачайте его, откройте ChatGPT и прикрепите файл.${text}`)+`<div class="gc-row">${dl(d)}${link(u.url)}${u.long?COPY:''}</div>`);
  launched();acts();
}
async function doShare(){
  const d=D;if(!d.file||d.working)return;d.working=true;acts();
  try{
    await navigator.share({files:[d.file]});
    if(D===d){msg(note('ok','Фото передано. В ChatGPT вставьте промт и отправьте.'));launched()}
  }catch(e){if(D===d&&e.name!=='AbortError')msg(note('warn','Не удалось поделиться фото. Скачайте его и прикрепите в ChatGPT.')+`<div class="gc-row">${dl(d)}${link(chatUrl(d.prompt.text).url)}</div>`)}
  finally{d.working=false;if(D===d)acts()}
}
function launched(){const d=D;d.launched=true;flush(d);if(d.o.canReturn){d.o.onLaunch();$('#ggReturn',d.m).innerHTML=d.o.zone()}}

async function onClick(e){
  const d=D;if(!d)return;
  if(e.target===d.m)return close();
  const t=e.target.closest('[data-g]');if(!t)return;
  switch(t.dataset.g){
    case 'close':return close();
    case 'go':return go();
    case 'share':return doShare();
    case 'copy':{const ok=await copyText(d.prompt.text,$('#ggPrompt',d.m));const b=t.textContent;t.textContent=ok?'✓ Промт скопирован':'Выделите промт и скопируйте вручную';setTimeout(()=>{t.textContent=b},2500);return}
    case 'reset':if(!confirm('Вернуть промт из «Дизайн по шаблону»? Ваши правки промта удалятся.'))return;
      d.prompt=renderPrompt(baseTemplate({designTemplate:d.settings.designTemplate}),d.book);$('#ggPrompt',d.m).value=d.prompt.text;d.dirty=true;return flush(d);
  }
}

window.GBChatGPT={...pure,open,close,isOpen:()=>Boolean(D),launched:()=>Boolean(D&&D.launched),refresh(){if(D&&D.launched&&D.o.canReturn)$('#ggReturn',D.m).innerHTML=D.o.zone()}};
})();
