/* ============ UI ============ */
const S={step:0,sources:[],sel:[],cols:{},flt:{},limit:50,raw:{},err:{},errInfo:{},tf:{trim:1,proper:1,date:1,dateFmt:"mdy",dedupe:1,fill:1,fillText:"N/A",fillNumber:""},maps:{},join:"inner",saved:[],view:"flow",tab:"postgrest",done:0,pendingFile:null,busy:0,conns:[]};
const TF0={trim:1,proper:1,date:1,dateFmt:"mdy",dedupe:1,fill:1,fillText:"N/A",fillNumber:""};
const STEPS=["Sources","Request","Preview","Mapping","Cleaning","Integration","Export"];
const $=s=>document.querySelector(s),sr=id=>S.sources.find(x=>x.id==id),v=id=>{const e=$("#"+id);return e?e.value.trim():""};
/* Escape anything that comes from data or the user before it goes into HTML */
const esc=x=>String(x??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const js=x=>esc(JSON.stringify(String(x)));/* safe string literal inside an onclick="" attribute */
let toastT;const toast=(m,ms)=>{const t=$("#toast");t.textContent=m;t.className="on";clearTimeout(toastT);toastT=setTimeout(()=>t.className="",ms||Math.max(2400,Math.min(7000,m.length*45)))};
const LS={get(k,d){try{return JSON.parse(localStorage.getItem(k)||"null")??d}catch(e){return d}},set(k,x){try{localStorage.setItem(k,JSON.stringify(x));return true}catch(e){return false}}};
/* ---------- Storage: the analyst's account (server with accounts) or this browser (otherwise) ---------- */
const API={on:false,me:null,async call(method,path,body){
 const r=await fetch("/api"+path,{method,headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined});
 const j=await r.json().catch(()=>({}));
 if(r.status==401){toast("Your session ended. Taking you to sign in…");setTimeout(()=>location.href="/login",1500)}
 if(!r.ok)throw Error(j.message||"Server error "+r.status);return j}};
const persist=()=>{if(API.on)return true;const ok=LS.set("retrivio_sources",S.sources)&LS.set("retrivio_saved",S.saved);if(!ok)toast("Browser storage is full: this works now, but large uploaded files will be gone after a reload. Remove unused file sources, or load big data through PostgREST.",9000);return ok};
const fromServerCfg=r=>({...r.body,n:r.name,id:r.id,shared:r.shared,mine:r.mine,by:r.owner_email,at:r.created_at});
const rekey=(o,map)=>Object.fromEntries(Object.entries(o||{}).map(([k,x])=>[map[k]||k,x]));
/* Copy of a source stored inside a saved configuration, so teammates can open it. API keys in headers are never shared. */
const nrows=s=>s.rows?s.rows.length:(s.row_count??null);
/* Pointer to a source, stored inside a saved configuration. File rows are NOT copied (stored once, in the source);
   teammates read the owner's file while the configuration is shared. API keys in headers are never included. */
const snapshot=s=>({id:s.id,name:s.name,type:s.type,cfg:{...(s.cfg||{}),headers:undefined},cols:s.cols,row_count:nrows(s)});
/* Rows of uploaded files are downloaded only when needed (not at sign-in) */
async function ensureRows(s){if(API.on&&s.type=="file"&&!s.rows){const full=await API.call("GET","/sources/"+s.id);s.rows=full.rows||[];s.row_count=s.rows.length}return s}
async function addSource(s){
 if(API.on){const row=await API.call("POST","/sources",{name:s.name,type:s.type,cfg:s.cfg||{},cols:s.cols||[],rows:s.rows||null});row.rows=s.rows||null;S.sources.push(row);return row}
 s.id=slug(s.id||s.type+"_"+s.name);if(S.sources.some(x=>x.id==s.id))s.id+="_"+Date.now()%100000;S.sources.push(s);persist();return s}
async function init(){
 if(location.protocol.startsWith("http")){try{const r=await fetch("/api/me");const j=r.ok?await r.json():{};if(j.email){API.me=j;API.on=true}}catch(e){}}
 if(API.on){
  document.querySelector("header").insertAdjacentHTML("beforeend",`<span class="me"><span class="hint" style="margin:0">${esc(API.me.email)}</span> <a class="btn g s" href="/logout">Sign out</a></span>`);
  try{const[src,cf,cn]=await Promise.all([API.call("GET","/sources"),API.call("GET","/configs"),API.me.connections?API.call("GET","/connections"):[]]);S.sources=src;S.saved=cf.map(fromServerCfg);S.conns=cn}
  catch(e){toast("Could not load your saved work: "+e.message,8000)}
 }else{
  S.sources=LS.get("retrivio_sources",[]);S.saved=LS.get("retrivio_saved",[]);
  /* Drop sample sources (and configs using them) left over from the old demo */
  const demo=s=>/^file_sample_/.test(s.id);if(S.sources.some(demo)){S.sources=S.sources.filter(s=>!demo(s));S.saved=S.saved.filter(c=>!(c.sel||[]).some(id=>/^file_sample_/.test(id)));persist()}
 }
 draw()}
/* Work saved in this browser before accounts existed: offer to move it into the account once */
const localWork=()=>{if(!API.on||S.hideImport||LS.get("retrivio_imported_"+API.me.email,0))return null;
 const s=LS.get("retrivio_sources",[]).filter(x=>!/^file_sample_/.test(x.id)),c=LS.get("retrivio_saved",[]);return s.length||c.length?{s,c}:null};
async function importLocal(){const w=localWork();if(!w)return;const map={};let nc=0;S.busy=1;draw();
 let skipped=0;
 try{for(const s of w.s){try{let cfg=s.cfg||{};
   /* external PostgREST/REST: becomes a secure connection, so keys are never stored as plain text */
   const url=s.type=="postgrest"?cfg.base:s.type=="rest"?cfg.url:null;
   if(viaConn()&&url&&!String(url).startsWith(location.origin)){const{conn}=await newConn(s.type,url,cfg.headers);
    cfg=s.type=="postgrest"?{base:connUrl(conn.id),table:cfg.table,conn:conn.id}:{url:connUrl(conn.id),path:cfg.path,conn:conn.id}}
   const n=await addSource({name:s.name,type:s.type,cfg,cols:s.cols,rows:s.rows});map[s.id]=n.id}
  catch(e){skipped++}}
  if(skipped)toast(`${skipped} source(s) could not be moved (for example, a localhost address the server can't reach).`,8000);
  for(const c of w.c){if(!(c.sel||[]).length||c.sel.some(id=>!map[id]))continue;
   const{n,at,...rest}=c,body={...rest,sel:c.sel.map(id=>map[id]),cols:rekey(c.cols,map),maps:rekey(c.maps,map),flt:rekey(c.flt,map)};
   body.sources=body.sel.map(id=>snapshot(sr(id)));S.saved.push(fromServerCfg(await API.call("POST","/configs",{name:n||"Imported configuration",body})));nc++}
  LS.set("retrivio_imported_"+API.me.email,1);toast(`Moved ${w.s.length-skipped} source(s) and ${nc} configuration(s) into your account.`)}
 catch(e){toast("Import stopped: "+e.message,8000)}
 S.busy=0;draw()}
/* Served by the Express server: use its same-origin /pg proxy. Opened as a file: talk to PostgREST directly. */
const PG_DEFAULT=location.protocol.startsWith("http")?location.origin+"/pg":"http://localhost:3000";
const TYPE={postgrest:"PostgREST",rest:"REST API",file:"File"};
/* ---------- Own connections (Phase 2): the server keeps the URL + encrypted keys and makes the requests ---------- */
const viaConn=()=>API.on&&API.me.connections;
const connUrl=id=>location.origin+"/c/"+id;
const connOf=s=>s&&s.cfg&&s.cfg.conn?S.conns.find(c=>c.id==s.cfg.conn):null;
const shown=(s,u)=>{const c=connOf(s);return c?String(u).replace(connUrl(c.id),c.base_url.replace(/\/+$/,"")):u};
async function newConn(kind,url,headers){
 const h=headers&&Object.keys(headers).length?headers:{};
 const same=!Object.keys(h).length&&S.conns.find(c=>c.kind==kind&&c.base_url.replace(/\/+$/,"")==url.replace(/\/+$/,"")&&!c.header_names.length);
 if(same)return{conn:same,isNew:false};
 let host=url;try{host=new URL(url).host}catch(e){}
 const conn=await API.call("POST","/connections",{name:host,kind,base_url:url,headers:h});S.conns.push(conn);return{conn,isNew:true}}
async function dropConn(id){try{await API.call("DELETE","/connections/"+id)}catch(e){}S.conns=S.conns.filter(c=>c.id!=id)}
async function rmConn(id){const using=S.sources.filter(s=>s.cfg&&s.cfg.conn==id);
 if(S.confirmRm!=id){S.confirmRm=id;return draw()}S.confirmRm=null;
 await busy(async()=>{try{for(const s of using)await API.call("DELETE","/sources/"+s.id);await API.call("DELETE","/connections/"+id);
  S.conns=S.conns.filter(c=>c.id!=id);S.sources=S.sources.filter(s=>!(s.cfg&&s.cfg.conn==id));S.sel=S.sel.filter(sr);S.raw={};toast("Connection removed")}catch(e){toast("Could not remove: "+e.message)}})}
function connCard(){if(!viaConn()||!S.conns.length)return "";
 return `<div class="card"><h3>Your connections</h3><p class="hint">Keys are encrypted on the server. Only you can use these; teammates add their own.</p>${S.conns.map(c=>{const n=S.sources.filter(s=>s.cfg&&s.cfg.conn==c.id).length;return `<div class="row" style="justify-content:space-between;border-top:1px solid var(--bd);padding-top:8px"><div style="min-width:0"><b>${esc(c.name)}</b> <span class="tag">${TYPE[c.kind]}</span>${c.header_names.map(h=>`<span class="tag ok">🔒 ${esc(h)}</span>`).join("")}<div class="hint" style="margin:0;word-break:break-all">${esc(c.base_url)} · ${n} source(s)</div></div><button class="btn g s" onclick="rmConn(${js(c.id)})" ${S.busy?"disabled":""}>${S.confirmRm==c.id?`Click again: remove${n?" + "+n+" source(s)":""}`:"Remove"}</button></div>`}).join("")}</div>`}
const tf=id=>Core.transform(S.raw[id],S.tf);
const got=()=>S.sel.length>=2&&S.sel.every(i=>S.raw[i]);
const colsOk=()=>S.sel.every(x=>S.cols[x]&&S.cols[x].length);
const reqOf=id=>{const s=sr(id),via=connOf(s)?"   (via your secure connection)":"";return s.type=="postgrest"?"GET "+shown(s,Core.adapters.postgrest.url(s,S.cols[id],S.flt[id],S.limit))+via:s.type=="rest"?"GET "+shown(s,Core.adapters.rest.buildUrl(s.cfg))+"   (filtered inside Retrivio)"+via:"File: "+s.name+"   (read in the browser)"};
const SHOW=200;/* rows drawn per table; downloads and joins always use every row */
function tbl(rows,cols,fx){const all=rows||[];cols=cols||Object.keys(all[0]||{});if(!all.length)return `<p class="hint">No rows.</p>`;rows=all.slice(0,SHOW);return `${all.length>SHOW?`<p class="hint">Showing the first ${SHOW} of ${all.length} rows. Downloads include all rows.</p>`:""}<div class="ov"><table><tr>${cols.map(c=>`<th>${esc(c)}</th>`).join("")}</tr>${rows.map((r,i)=>`<tr>${cols.map(c=>r[c]==null||r[c]===""?`<td class="nl">null</td>`:`<td class="${fx&&fx(i,c,r[c])?"fx":""}">${esc(typeof r[c]=="object"?JSON.stringify(r[c]):r[c])}</td>`).join("")}</tr>`).join("")}</table></div>`}
const canGo=i=>i==0||(S.sel.length>=2&&(i==1||(colsOk()&&(i==2||got()))));
function go(i){if(!canGo(i))return;S.view="flow";S.step=i;S.done=Math.max(S.done,i);draw();scrollTo(0,0)}
const REASON=["Select at least two data sources.","Choose at least one field per source.","Retrieve the data from every source to continue."];
function chrome(){$("#sv").textContent=S.view=="saved"?"← Back to workflow":`★ Saved configs (${S.saved.length})`;
 $("#stp").innerHTML=S.view=="saved"?"":STEPS.map((t,i)=>`<button class="st ${S.step==i?"on":i<S.done?"done":""}" ${canGo(i)?"":"disabled"} onclick="go(${i})"><small>${i<S.done&&S.step!=i?"✓ Done":"Step "+(i+1)}</small><b>${t}</b></button>`).join("");
 if(S.view=="saved"){$("#foot").innerHTML="";return}
 const i=S.step,dis=(i==0&&S.sel.length<2)||(i==1&&!colsOk())||(i==2&&!got());
 $("#foot").innerHTML=`<button class="btn g" ${i?`onclick="go(${i-1})"`:"disabled"}>← Back</button><span>${dis?REASON[i]:"Step "+(i+1)+" of 7 · "+STEPS[i]}</span>${i<6?`<button class="btn" ${dis?"disabled":""} onclick="go(${i+1})">Continue →</button>`:"<span></span>"}`}

/* ---------- Step 1: sources ---------- */
function addForm(){const T=S.tab,tabs=Object.keys(TYPE).map(k=>`<button class="${T==k?"on":""}" onclick="S.tab='${k}';draw()">${TYPE[k]}</button>`).join("");
 const pgOff=API.on&&!API.me.pgAllowed;
 const f={postgrest:`<p class="hint">Enter your PostgREST base URL. Retrivio reads its OpenAPI description and lists every exposed table.</p>${pgOff?`<p class="hint" style="color:#a15c00">Your account can't use this server's shared database. Enter your own PostgREST URL, or ask the admin to add your email.</p>`:""}<div class="row"><input id="pu" type="text" value="${esc(pgOff?"":PG_DEFAULT)}" placeholder="https://your-project.supabase.co/rest/v1"><button class="btn" onclick="addPg()" ${S.busy?"disabled":""}>${S.busy?"Connecting…":"Connect &amp; discover tables"}</button></div><div class="row"><input id="ph" type="text" placeholder='Headers JSON, e.g. {"apikey":"…"} or {"Authorization":"Bearer <JWT>"} (optional)'></div>${viaConn()?`<p class="hint">🔒 Your own URL and keys are saved as a secure connection: keys are encrypted on the server and never stored in your browser.</p>`:""}`,
 rest:`<p class="hint">Any REST endpoint that returns JSON records.</p><div class="row"><input id="ru" type="text" placeholder="https://api.example.com/records"><input id="rn" type="text" placeholder="Name"></div><div class="row"><input id="rp" type="text" placeholder="Array path, e.g. data.items (optional)"><input id="rh" type="text" placeholder='Headers JSON, e.g. {"Authorization":"Bearer …"} (optional)'></div>${viaConn()?`<p class="hint">🔒 Saved as a secure connection: keys are encrypted on the server, and requests go through the server (no CORS problems).</p>`:""}<button class="btn" onclick="addRest()" ${S.busy?"disabled":""}>${S.busy?"Testing…":"Test &amp; add"}</button>`,
 file:`<p class="hint">Upload a CSV, JSON or Excel (.xlsx / .xls) file, or paste CSV/JSON text.</p><div class="row"><input type="file" accept=".csv,.json,.txt,.xlsx,.xls" onchange="readF(this)"><input id="fn" type="text" placeholder="Source name"></div>${S.pendingFile?`<div class="row"><span class="tag ok">Excel loaded: ${esc(S.pendingFile.file)}</span>${S.pendingFile.sheetNames.length>1?`<label class="hint" style="margin:0">Sheet <select id="fs" onchange="pickSheet(this.value)">${S.pendingFile.sheetNames.map(n=>`<option ${n==S.pendingFile.sheetName?"selected":""}>${esc(n)}</option>`).join("")}</select></label>`:""}<span class="tag">${S.pendingFile.rows.length} rows · ${S.pendingFile.cols.length} fields</span><button class="btn g s" onclick="S.pendingFile=null;draw()">Clear</button></div>`:`<textarea id="ft" rows="4" style="width:100%;font:12.5px ui-monospace,monospace" placeholder="Paste CSV or JSON"></textarea>`}<div class="row"><button class="btn" onclick="addFile()">Add source</button></div>`}[T];
 return `<div class="card"><h3>Add a data source</h3><div class="tabs">${tabs}</div>${f}</div>`}
function p0(){const w=localWork();return `<h1>Select data sources</h1><p class="lead">Connect your own sources, then pick two or more to combine.</p>
${w?`<div class="card"><b>Saved in this browser</b><p class="hint">${w.s.length} source(s) and ${w.c.length} configuration(s) from before accounts are still in this browser. Move them into your account so they're available on any computer.</p><div class="row"><button class="btn" onclick="importLocal()" ${S.busy?"disabled":""}>${S.busy?"Moving…":"Move to my account"}</button><button class="btn g" onclick="S.hideImport=1;draw()">Not now</button></div></div>`:""}
${S.sources.length?`<div class="grid">${S.sources.map(s=>`<div class="src ${S.sel.includes(s.id)?"sel":""}" onclick="pick(${js(s.id)})"><div class="ck">${S.sel.includes(s.id)?(S.sel.indexOf(s.id)+1):""}</div><b>${esc(s.name)}</b><div class="hint" style="margin:2px 0 8px;word-break:break-all">${esc(s.type=="postgrest"?shown(s,s.cfg.base):s.type=="rest"?shown(s,s.cfg.url):"Uploaded file")}${connOf(s)?" 🔒":""}</div><span class="tag ok">${TYPE[s.type]}</span><span class="tag">${s.cols.length} fields</span>${nrows(s)!=null?`<span class="tag">${nrows(s)} rows</span>`:""}${s.shared?`<span class="tag wr">Shared by a teammate</span>`:""}<button class="btn g s" onclick="event.stopPropagation();rm(${js(s.id)})">Remove</button></div>`).join("")}</div>
${S.sel.length?`<p class="hint" style="margin-top:10px">Selection order matters: source #1 is the base table, every other source is joined onto it.</p>`:""}`:`<div class="empty">No data sources yet. Connect your PostgREST database, a REST API, or upload a file below.</div>`}
<div style="height:14px"></div>${connCard()}${addForm()}`}
function pick(id){const i=S.sel.indexOf(id);i>=0?S.sel.splice(i,1):S.sel.push(id);S.sel.forEach(x=>S.cols[x]=S.cols[x]||[...sr(x).cols]);S.raw={};S.err={};draw()}
async function rm(id){if(API.on&&!sr(id)?.shared){try{await API.call("DELETE","/sources/"+encodeURIComponent(id))}catch(e){return toast("Could not remove: "+e.message)}}
 S.sources=S.sources.filter(x=>x.id!=id);S.sel=S.sel.filter(x=>x!=id);delete S.cols[id];delete S.flt[id];delete S.maps[id];S.raw={};persist();draw()}
const slug=x=>String(x).toLowerCase().replace(/\W+/g,"_").replace(/^_|_$/g,"")||"src";
const clr=(...ids)=>ids.forEach(id=>{const e=$("#"+id);if(e)e.value=""});
const parseHeaders=id=>{const t=v(id);if(!t)return undefined;const h=JSON.parse(t);if(!h||typeof h!="object"||Array.isArray(h))throw Error();return h};
async function busy(fn){S.busy=1;draw();try{await fn()}finally{S.busy=0;draw()}}
async function addPg(){const base=v("pu").replace(/\/+$/,"");if(!base)return toast("Enter the PostgREST base URL");let headers;try{headers=parseHeaders("ph")}catch(e){return toast("Headers must be a JSON object")}
 await busy(async()=>{let made=null;try{
  const own=viaConn()&&base!=PG_DEFAULT.replace(/\/+$/,"");
  if(own)made=await newConn("postgrest",base,headers);
  const at=own?connUrl(made.conn.id):base,t=await Core.adapters.postgrest.discover(at,own?undefined:headers);made=null;
  let n=0;for(const x of t){if(!S.sources.some(s=>s.type=="postgrest"&&s.cfg.base==at&&s.cfg.table==x.table)){await addSource({id:"pg_"+x.table,name:x.table,type:"postgrest",cfg:own?{base:at,table:x.table,conn:at.split("/c/")[1]}:{base,table:x.table,headers},cols:x.cols});n++}}
  clr("ph");toast(`Connected. ${n} new table(s) added`)}
 catch(e){if(made&&made.isNew)await dropConn(made.conn.id);toast(e.message)}})}
async function addRest(){const u=v("ru");if(!u)return toast("Enter the endpoint URL");try{new URL(u)}catch(e){return toast("That is not a valid URL")}let h;try{h=parseHeaders("rh")}catch(e){return toast("Headers must be a JSON object")}const name=v("rn"),path=v("rp");
 await busy(async()=>{let made=null;try{let cfg={url:u,path,headers:h};
  if(viaConn()){made=await newConn("rest",u,h);cfg={url:connUrl(made.conn.id),path,conn:made.conn.id}}
  const d=await Core.adapters.rest.discover(cfg);made=null;await addSource({id:"rest_"+(name||Date.now()%100000),name:name||new URL(u).pathname.split("/").filter(Boolean).pop()||"rest_source",type:"rest",cfg,cols:d.cols});clr("ru","rn","rp","rh");toast("Source added")}catch(e){if(made&&made.isNew)await dropConn(made.conn.id);toast(e.message)}})}
let excelBuf=null;
function readF(i){const f=i.files[0];if(!f)return;const isX=/\.xlsx?$/i.test(f.name),r=new FileReader(),nm=f.name.replace(/\.\w+$/,"");
 r.onload=()=>{if(isX){try{excelBuf=r.result;const d=Core.parseExcel(excelBuf);S.pendingFile={file:f.name,...d};draw();if(!v("fn"))$("#fn").value=nm}catch(e){S.pendingFile=null;toast("Could not read Excel file: "+e.message)}}
  else{S.pendingFile=null;if(!$("#ft"))draw();$("#ft").value=r.result;if(!v("fn"))$("#fn").value=nm}};
 isX?r.readAsArrayBuffer(f):r.readAsText(f)}
function pickSheet(n){try{const nm=v("fn"),d=Core.parseExcel(excelBuf,{sheetName:n});S.pendingFile={file:S.pendingFile.file,...d};draw();$("#fn").value=nm}catch(e){toast(e.message)}}
async function addFile(){let d,n;try{n=v("fn")||(S.pendingFile?S.pendingFile.file.replace(/\.\w+$/,""):"file_source");
 if(S.pendingFile)d=S.pendingFile;else{const t=v("ft");if(!t)return toast("Choose a file or paste data");d=Core.parseData(t)}}catch(e){return toast("Could not read data: "+e.message)}
 await busy(async()=>{try{await addSource({id:"file_"+n,name:n,type:"file",cfg:{},cols:d.cols,rows:d.rows});S.pendingFile=null;excelBuf=null;clr("fn","ft");toast("Source added")}catch(e){toast("Could not save the file: "+e.message)}})}

/* ---------- Step 2: request ---------- */
const OPS=[["eq","equals"],["neq","not equal"],["gt","greater than"],["gte","greater or equal"],["lt","less than"],["lte","less or equal"],["ilike","contains"]];
function p1(){return `<h1>Build the request</h1><p class="lead">Choose fields and an optional filter. For PostgREST sources, Retrivio writes the request URL for you.</p>
${S.sel.map(id=>{const f=S.flt[id]||{},s=sr(id);return `<div class="card"><h3>${esc(s.name)} <span class="tag">${TYPE[s.type]}</span></h3><p class="hint">Fields (${S.cols[id].length} of ${s.cols.length}) · <a href="#" onclick="event.preventDefault();allCols(${js(id)},1)">all</a> · <a href="#" onclick="event.preventDefault();allCols(${js(id)},0)">none</a></p>${s.cols.map(c=>`<span class="chip ${S.cols[id].includes(c)?"on":""}" onclick="tg(${js(id)},${js(c)})">${esc(c)}</span>`).join("")}
<div class="row"><small class="hint" style="margin:0">Filter</small><select onchange="setF(${js(id)},'col',this.value)">${s.cols.map(c=>`<option value="${esc(c)}" ${f.col==c?"selected":""}>${esc(c)}</option>`).join("")}</select><select onchange="setF(${js(id)},'op',this.value)">${OPS.map(([k,l])=>`<option value="${k}" ${f.op==k?"selected":""}>${l}</option>`).join("")}</select><input type="text" style="flex:0 1 200px;min-width:120px" placeholder="value (optional)" value="${esc(f.val||"")}" onchange="setF(${js(id)},'val',this.value)">${f.val?`<button class="btn g s" onclick="delete S.flt[${js(id)}];S.raw={};draw()">Clear filter</button>`:""}</div><div class="code">${esc(reqOf(id)).replace(/^GET/,"<b>GET</b>")}</div></div>`}).join("")}
<div class="card"><label>Row limit <input type="number" min="1" max="10000" value="${S.limit}" style="width:100px" onchange="S.limit=Math.min(10000,Math.max(1,+this.value||50));S.raw={};draw()"></label></div>`}
function allCols(id,on){S.cols[id]=on?[...sr(id).cols]:[];S.raw={};draw()}
function tg(id,c){const a=S.cols[id],i=a.indexOf(c);i>=0?a.splice(i,1):a.push(c);S.raw={};draw()}
function setF(id,k,x){S.flt[id]=S.flt[id]||{col:sr(id).cols[0],op:"eq",val:""};S.flt[id][k]=x;S.raw={};draw()}

/* ---------- Step 3: retrieve ---------- */
/* only: ids to fetch again (e.g. just the failed sources); without it every selected source is fetched fresh */
async function fetchAll(only){const ids=only&&only.length?only:S.sel;
 if(ids===S.sel){S.raw={};S.err={};S.errInfo={}}else ids.forEach(id=>{delete S.err[id];delete S.raw[id]});
 S.busy=1;draw();
 await Promise.all(ids.map(async id=>{const s=sr(id);try{await ensureRows(s);S.raw[id]=await Core.adapters[s.type].fetch(s,S.cols[id],S.flt[id],S.limit)}catch(e){S.err[id]=e.message;S.errInfo[id]=e.detail||""}}));
 S.busy=0;draw();const nf=Object.keys(S.err).length;
 if(nf)toast(nf<S.sel.length?"Some sources failed. The others are ready; use “Retry failed sources only”.":"The sources could not be reached. See details below.");
 else if(only)toast("Retried sources loaded")}
/* Short network problems are retried automatically by the framework core; tell the analyst while it happens */
Core.retry.onRetry=({attempt,of})=>toast(`Connection problem, retrying (${attempt}/${of})…`,2500);
function p2(){return `<h1>Retrieve &amp; preview</h1><p class="lead">Send the requests and inspect the raw data. Quality checks flag what needs cleaning.</p><div class="row"><button class="btn" onclick="fetchAll()" ${S.busy?"disabled":""}>${S.busy?"Retrieving…":got()?"↻ Re-run requests":Object.keys(S.err).length?"↻ Re-run all":"▶ Retrieve data"}</button>${!S.busy&&Object.keys(S.err).length&&Object.keys(S.raw).length?`<button class="btn g" onclick="fetchAll(Object.keys(S.err))">↻ Retry failed sources only (${Object.keys(S.err).length})</button>`:""}</div>
${S.sel.map(id=>S.err[id]?`<div class="card"><h3>${esc(sr(id).name)}</h3><span class="tag er">Failed</span> <span>${esc(S.err[id])}</span>${S.errInfo[id]?`<details class="hint" style="margin-top:8px"><summary style="cursor:pointer">Technical details</summary><div style="word-break:break-all;margin-top:4px;font:12px ui-monospace,Consolas,monospace">${esc(S.errInfo[id])}</div></details>`:""}</div>`:S.raw[id]?(q=>`<div class="card"><div class="row" style="justify-content:space-between"><h3 style="margin:0">${esc(sr(id).name)}</h3><span class="tag ok">${S.raw[id].length} rows retrieved</span></div><div class="row"><span class="tag ${q.n?"wr":"ok"}">${q.n} nulls</span><span class="tag ${q.w?"wr":"ok"}">${q.w} padded text</span><span class="tag ${q.d?"wr":"ok"}">${q.d} non-ISO dates</span><span class="tag ${q.u?"wr":"ok"}">${q.u} duplicates</span></div>${tbl(S.raw[id],S.cols[id])}</div>`)(Core.quality(S.raw[id])):"").join("")}`}

/* ---------- Step 4: mapping (every extra source maps onto source #1) ---------- */
const guessKey=(ca,cb)=>{const both=ca.filter(c=>cb.includes(c));return both.find(c=>/(^|_)id$/i.test(c))||both[0]||null};
function mapOf(id){const a=S.sel[0],ca=S.cols[a],cb=S.cols[id],m=S.maps[id]||{};
 if(!ca.includes(m.l)||!cb.includes(m.r)){const g=guessKey(ca,cb);m.l=ca.includes(m.l)?m.l:(g||ca[0]);m.r=cb.includes(m.r)?m.r:(g&&cb.includes(g)?g:cb[0])}
 return S.maps[id]=m}
function p3(){const a=S.sel[0],A=tf(a);
 return `<h1>Map key fields</h1><p class="lead">Tell Retrivio which fields identify the same record. Every source is matched against <b>${esc(sr(a).name)}</b> (source #1).</p>
${S.sel.slice(1).map(b=>{const m=mapOf(b),B=tf(b),keys=new Set(B.map(y=>String(y[m.r]))),n=A.filter(x=>keys.has(String(x[m.l]))).length,p=A.length?Math.round(n/A.length*100):0;
 return `<div class="card"><div class="map"><label><small class="hint">${esc(sr(a).name)}</small><select style="width:100%" onchange="S.maps[${js(b)}].l=this.value;draw()">${S.cols[a].map(c=>`<option value="${esc(c)}" ${c==m.l?"selected":""}>${esc(c)}</option>`).join("")}</select></label><span>⇄</span><label><small class="hint">${esc(sr(b).name)}</small><select style="width:100%" onchange="S.maps[${js(b)}].r=this.value;draw()">${S.cols[b].map(c=>`<option value="${esc(c)}" ${c==m.r?"selected":""}>${esc(c)}</option>`).join("")}</select></label></div>
<p style="margin:14px 0 0"><b>${p}% match</b> <span class="hint">· ${n} of ${A.length} rows in ${esc(sr(a).name)} have a partner in ${esc(sr(b).name)} (after cleaning)</span></p><div class="bar"><i style="width:${p}%"></i></div></div>`}).join("")}
<div class="grid">${S.sel.map(id=>`<div class="card"><h3>${esc(sr(id).name)}</h3>${tbl(S.raw[id].slice(0,4),S.cols[id])}</div>`).join("")}</div>`}

/* ---------- Step 5: cleaning ---------- */
const setTf=(k,x)=>{S.tf[k]=x;draw()};
function p4(){const T=S.tf,fmt=T.dateFmt=="dmy"?"DD/MM/YYYY":"MM/DD/YYYY";
 const o=[["trim","Trim whitespace","Removes spaces before and after text"],["proper","Proper-case name columns","Columns with “name” in the title: “  maria SANTOS” → “Maria Santos”"],["date","Standardize dates to YYYY-MM-DD",`Reads d/m/yyyy-style dates as ${fmt}. Impossible dates are left unchanged for review.`],["fill","Fill empty values",`Text columns get “${esc(T.fillText??"N/A")}”. Number columns ${String(T.fillNumber??"").trim()?"get "+esc(T.fillNumber):"stay empty, so totals and averages stay correct"}.`],["dedupe","Remove duplicate rows","Removes rows that are exactly the same; keeps the first one"]];
 const extra={date:`<div class="row" style="margin:-4px 0 8px 30px"><label class="hint" style="margin:0">Dates in the source are <select onchange="setTf('dateFmt',this.value)"><option value="mdy" ${T.dateFmt!="dmy"?"selected":""}>MM/DD/YYYY (US: 03/04 = March 4)</option><option value="dmy" ${T.dateFmt=="dmy"?"selected":""}>DD/MM/YYYY (03/04 = April 3)</option></select></label></div>`,
  fill:`<div class="row" style="margin:-4px 0 8px 30px"><label class="hint" style="margin:0">Text <input type="text" style="width:110px" value="${esc(T.fillText??"N/A")}" onchange="setTf('fillText',this.value)"></label><label class="hint" style="margin:0">Numbers <input type="text" style="width:110px" placeholder="leave empty" value="${esc(T.fillNumber??"")}" onchange="setTf('fillNumber',this.value.trim())"></label></div>`};
 return `<h1>Clean &amp; transform</h1><p class="lead">Toggle operations and watch the tables update. Highlighted cells show what changed.</p><div class="card">${o.map(([k,t,d])=>`<label class="opt"><input type="checkbox" ${T[k]?"checked":""} onchange="setTf('${k}',this.checked?1:0)"><span><b>${t}</b><small>${d}</small></span></label>${T[k]&&extra[k]?extra[k]:""}`).join("")}</div>
${S.sel.map(id=>{const raw=S.raw[id],t=tf(id),before=Core.transform(raw,{...S.tf,dedupe:0});return `<div class="card"><div class="row" style="justify-content:space-between"><h3 style="margin:0">${esc(sr(id).name)}</h3><span class="tag ok">${raw.length} → ${t.length} rows</span></div>${tbl(before,S.cols[id],(i,c,x)=>String(raw[i][c]??"")!==String(x))}${t.length<raw.length?`<p class="hint" style="margin-top:8px">${raw.length-t.length} duplicate row(s) will be removed.</p>`:""}${(q=>T.date&&q?`<p class="hint" style="margin-top:8px">⚠ ${q} date value(s) don't fit ${fmt} and were left unchanged. Check the date format above.</p>`:"")(Core.quality(t).d)}</div>`}).join("")}`}

/* ---------- Step 6: integrate (chained joins onto source #1) ---------- */
function integ(){let acc=tf(S.sel[0]),res={rows:acc,cols:S.cols[S.sel[0]],ua:0,ub:0},per=[];
 S.sel.slice(1).forEach(b=>{const m=mapOf(b);res=Core.join(acc,tf(b),m.l,m.r,S.join);per.push({id:b,ua:res.ua,ub:res.ub});acc=res.rows});
 return {...res,per}}
function p5(){const r=integ(),a=esc(sr(S.sel[0]).name);return `<h1>Integrate</h1><p class="lead">Combine the datasets using the mapped keys.</p><div class="card"><div class="row"><label>Join type <select onchange="S.join=this.value;draw()"><option value="inner" ${S.join=="inner"?"selected":""}>Inner: matching rows only</option><option value="left" ${S.join=="left"?"selected":""}>Left: keep every ${a} row</option></select></label></div>
<div class="stat"><div><b>${r.rows.length}</b>output rows</div><div><b>${r.cols.length}</b>fields</div>${r.per.map(x=>`<div><b>${x.ua}</b>rows with no match in ${esc(sr(x.id).name)}</div><div><b>${x.ub}</b>${esc(sr(x.id).name)} rows unused</div>`).join("")}</div>${tbl(r.rows,r.cols)}</div>`}

/* ---------- Step 7: save & export ---------- */
const cfg=()=>({sources:S.sel.map(id=>({source:sr(id).name,type:sr(id).type,request:reqOf(id)})),mapping:Object.fromEntries(S.sel.slice(1).map(b=>{const m=mapOf(b);return [sr(S.sel[0]).name+"."+m.l,sr(b).name+"."+m.r]})),transforms:["trim","proper","date","fill","dedupe"].filter(k=>S.tf[k]),cleaning:{dateFormat:S.tf.dateFmt=="dmy"?"DD/MM/YYYY":"MM/DD/YYYY",fillText:S.tf.fillText??"N/A",fillNumber:S.tf.fillNumber||null},join:S.join});
const copy=(txt,msg)=>navigator.clipboard.writeText(txt).then(()=>toast(msg),()=>toast("Copy blocked by the browser. Use Download instead."));
function p6(){const r=integ();return `<h1>Save &amp; export</h1><p class="lead">Save this setup to rerun it later, then export the integrated output.</p>
<div class="card"><h3>Reusable configuration</h3><div class="row"><input id="cn" type="text" placeholder="e.g. Customer Sales Report"><button class="btn" onclick="save()">Save configuration</button></div><div class="code">${esc(JSON.stringify(cfg(),null,1))}</div></div>
<div class="card"><h3>Integrated output · ${r.rows.length} rows</h3><div class="row"><button class="btn" onclick="exp('csv')">Download CSV</button><button class="btn g" onclick="exp('json')">Download JSON</button>${typeof XLSX!="undefined"?`<button class="btn g" onclick="exp('xlsx')">Download Excel</button>`:""}<button class="btn g" onclick="copy(Core.toCSV(integ().rows,integ().cols),'CSV copied')">Copy CSV</button><button class="btn g" onclick="copy(JSON.stringify(integ().rows,null,1),'JSON copied')">Copy JSON</button></div>${tbl(r.rows,r.cols)}</div>`}
async function save(){const n=v("cn");if(!n)return toast("Enter a configuration name");
 const body=JSON.parse(JSON.stringify({sel:S.sel,cols:S.cols,tf:S.tf,maps:S.maps,flt:S.flt,join:S.join,limit:S.limit,c:cfg()}));
 if(API.on){body.sources=S.sel.map(id=>snapshot(sr(id)));try{S.saved.push(fromServerCfg(await API.call("POST","/configs",{name:n,body})))}catch(e){return toast("Could not save: "+e.message)}}
 else{S.saved.push({n,...body,at:new Date().toISOString()});persist()}
 clr("cn");toast(API.on?"Configuration saved to your account":"Configuration saved");chrome()}
async function shareCfg(i){const c=S.saved[i];try{const r=await API.call("PATCH","/configs/"+c.id,{shared:!c.shared});c.shared=r.shared;toast(c.shared?"Shared with your team":"No longer shared");draw()}catch(e){toast(e.message)}}
async function delCfg(i){const c=S.saved[i];if(API.on){try{await API.call("DELETE","/configs/"+c.id)}catch(e){return toast(e.message)}}S.saved.splice(i,1);persist();draw()}
function cfgCard(s,i){const mine=!API.on||s.mine;return `<div class="card row" style="justify-content:space-between"><div><b>${esc(s.n)}</b>${API.on&&mine&&s.shared?` <span class="tag ok">Shared with team</span>`:""}<div class="hint" style="margin:0">${esc((s.c?.sources||[]).map(x=>x.source).join(" + "))} · ${esc(s.join)} join · ${(s.c?.transforms||[]).length} transforms${!mine&&s.by?" · by "+esc(s.by):""}${s.at?" · "+esc(new Date(s.at).toLocaleString()):""}</div></div><span><button class="btn" onclick="load(${i})">Load &amp; run</button>${API.on&&mine?` <button class="btn g" onclick="shareCfg(${i})">${s.shared?"Stop sharing":"Share with team"}</button>`:""}${mine?` <button class="btn g" onclick="delCfg(${i})">Delete</button>`:""}</span></div>`}
function saved(){const idx=S.saved.map((s,i)=>[s,i]),mine=idx.filter(([s])=>!API.on||s.mine),team=idx.filter(([s])=>API.on&&!s.mine);
 return `<h1>Saved configurations</h1><p class="lead">Re-run a stored setup in one click. ${API.on?"Saved in your account. Share one and every teammate can run it.":"Saved in this browser."}</p>
${mine.length?mine.map(([s,i])=>cfgCard(s,i)).join(""):`<div class="empty">Nothing saved yet. Finish the workflow and save one in step 7.</div>`}
${API.on?`<h3 style="margin-top:22px">Shared by teammates</h3>${team.length?team.map(([s,i])=>cfgCard(s,i)).join(""):`<p class="hint">No shared configurations yet.</p>`}`:""}`}
/* Sources the configuration needs but this analyst doesn't have (a teammate's config): add copies from its snapshot. */
const sameSource=x=>S.sources.find(s=>s.type==x.type&&s.name==x.name&&JSON.stringify({...(s.cfg||{}),headers:undefined})==JSON.stringify(x.cfg||{})&&(x.type!="file"||nrows(s)==(x.rows?x.rows.length:x.row_count)));
async function load(i){const s=JSON.parse(JSON.stringify(S.saved[i])),missing=s.sel.filter(x=>!sr(x));
 if(missing.length){if(!s.sources)return toast("A source in this configuration was removed");const map={};let added=0;
  try{for(const id of missing){const snap=s.sources.find(x=>x.id==id);if(!snap)return toast("A source in this configuration was removed");
   if(snap.type=="file"){let full=null;try{full=await API.call("GET","/sources/"+id)}catch(e){}
    if(full){S.sources.push({...full,shared:!full.mine});map[id]=id;continue}
    if(snap.rows){S.sources.push({...snap,shared:true});map[id]=id;continue} /* configuration saved before this change */
    return toast("A file in this configuration was removed, or the configuration is no longer shared.")}
   const have=sameSource(snap);map[id]=have?have.id:(added++,(await addSource({name:snap.name,type:snap.type,cfg:snap.cfg,cols:snap.cols})).id)}}
  catch(e){return toast("Could not add the configuration's sources: "+e.message)}
  s.sel=s.sel.map(x=>map[x]||x);s.cols=rekey(s.cols,map);s.maps=rekey(s.maps,map);s.flt=rekey(s.flt,map);
  if(added)toast(`Added ${added} source(s) from this configuration to your list.`)}
 Object.assign(S,{sel:s.sel,cols:s.cols,tf:{...TF0,...s.tf},maps:s.maps||{},join:s.join,limit:s.limit,flt:s.flt||{},view:"flow",step:2});await fetchAll();if(got()){S.done=6;go(5)}else go(2)}
function exp(kind){try{const r=integ();let blob,name="retrivio_output.";
 if(kind=="xlsx"){const ws=XLSX.utils.json_to_sheet(r.rows,{header:r.cols}),wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,"Integrated");return XLSX.writeFile(wb,name+"xlsx")}
 blob=kind=="json"?new Blob([JSON.stringify(r.rows,null,1)],{type:"application/json"}):new Blob([Core.toCSV(r.rows,r.cols)],{type:"text/csv"});
 const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=name+kind;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),4000)}catch(e){toast("Download failed: "+e.message+". Use Copy instead.")}}
function draw(){
 /* keep typed-in form values across re-renders */
 const keep=["pu","ph","ru","rn","rp","rh","fn","ft","cn"].map(id=>[id,$("#"+id)&&$("#"+id).value]);
 if(S.sel.some(id=>!sr(id)))S.sel=S.sel.filter(sr);
 if(S.view=="flow"&&!canGo(S.step))S.step=0;
 chrome();$("#main").innerHTML=S.view=="saved"?saved():[p0,p1,p2,p3,p4,p5,p6][S.step]();
 keep.forEach(([id,x])=>{const e=$("#"+id);if(e&&x!=null&&x!=="")e.value=x})}
init();
