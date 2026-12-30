// No npm dependencies. Shared production handler, exercised by node:test with fake adapters.
const MAX_FILE = 8 * 1024 * 1024;
const MAX_JSON = Math.ceil(MAX_FILE * 4 / 3) + 8192;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN = /^[a-f0-9]{64}$/;
const HANDLE = /^[a-z][a-z0-9_-]{1,31}$/;
class HttpError extends Error { constructor(code,message){ super(message); this.code=code; } }
const fail=(code,message)=>{throw new HttpError(code,message)};
const mustUUID=(v)=>{if(typeof v!=='string'||!UUID.test(v))fail(400,'无效 ID');return v.toLowerCase()};
const txt=(v,max,min=0)=>{if(typeof v!=='string'||v.length>max||v.trim().length<min)fail(400,'文字长度不合规');return v.trim()};
const now=()=>new Date().toISOString();
const safeName=(name)=>{const n=txt(name,180,1).replace(/[\x00-\x1f\x7f/\\]/g,'_').replace(/^\.+/,'_');return n||'attachment'};
const safeMail=(v)=>{const x=txt(v,254,3).toLowerCase();if(!/^[^\s<>@,;]+@[^\s<>@,;]+\.[a-z0-9.-]+$/i.test(x))fail(400,'邮箱格式无效');return x};
const parseMentions=(v)=>[...new Set(Array.from(v.matchAll(/(?:^|[^\p{L}\p{N}_@.])@([a-z][a-z0-9_-]{1,31})(?![a-z0-9_-])/giu),m=>m[1].toLowerCase()))];
async function sha256(s){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('')}
const randomToken=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
const equal=(a,b)=>{if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;let x=0;for(let i=0;i<a.length;i++)x|=a.charCodeAt(i)^b.charCodeAt(i);return x===0};
function fileType(name,data){
 const bytes=new Uint8Array(data), ext=name.toLowerCase().split('.').pop();
 const at=(arr,i=0)=>arr.every((x,j)=>bytes[i+j]===x);
 if(ext==='pdf'&&at([37,80,68,70,45]))return 'application/pdf';
 if(ext==='png'&&at([137,80,78,71,13,10,26,10]))return 'image/png';
 if(['jpg','jpeg'].includes(ext)&&at([255,216,255]))return 'image/jpeg';
 if(ext==='webp'&&at([82,73,70,70])&&at([87,69,66,80],8))return 'image/webp';
 if(ext==='gif'&&(at([71,73,70,56,55,97])||at([71,73,70,56,57,97])))return 'image/gif';
 if(ext==='zip'&&(at([80,75,3,4])||at([80,75,5,6])))return 'application/zip';
 if(['txt','md','csv','json'].includes(ext)){try{const v=new TextDecoder('utf-8',{fatal:true}).decode(bytes);if(!v.includes('\0'))return 'text/plain'}catch{}}
 fail(400,'只支持有效的 PDF、PNG、JPEG、WebP、GIF、ZIP、UTF-8 文本；禁止执行文件/HTML/SVG');
}
function decodeFile(value){
 if(typeof value!=='string'||value.length>Math.ceil(MAX_FILE*4/3)+4)fail(413,'单文件上限 8 MiB');
 if(value.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(value))fail(400,'Base64 无效');
 if(typeof Uint8Array.fromBase64==='function'){
   let out;try{out=Uint8Array.fromBase64(value)}catch{fail(400,'Base64 无效')}
   if(!out.length||out.length>MAX_FILE)fail(413,'单文件上限 8 MiB');return out;
 }
 let binary;try{binary=atob(value)}catch{fail(400,'Base64 无效')}
 if(!binary.length||binary.length>MAX_FILE)fail(413,'单文件上限 8 MiB');
 const out=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)out[i]=binary.charCodeAt(i);return out;
}
async function readJSON(req){
 const declared=Number(req.headers.get('content-length')||0);
 if(declared>MAX_JSON)fail(413,'请求太大');
 if(!req.body)fail(400,'请求为空');
 const rd=req.body.getReader();let chunks=[],len=0;
 try {for(;;){const {done,value}=await rd.read();if(done)break;len+=value.length;if(len>MAX_JSON){await rd.cancel();fail(413,'请求太大')}chunks.push(value)}}finally{rd.releaseLock()}
 const bytes=new Uint8Array(len);let at=0;for(const c of chunks){bytes.set(c,at);at+=c.length}
 try{const j=JSON.parse(new TextDecoder().decode(bytes));if(!j||typeof j!=='object'||Array.isArray(j))throw Error();return j}catch{fail(400,'JSON 无效')}
}
function makeHandler({db,storage,sendEmail,config,clock=Date.now}){
 const site=new URL(config.site);
 if(!['https:','http:'].includes(site.protocol)||site.hash||site.search)throw Error('Invalid RELAY_SITE_URL');
 if(!config.cronSecret||!TOKEN.test(config.cronSecret))throw Error('Invalid RELAY_CRON_SECRET');
 const allowedOrigin=site.origin;
 const gmailMode=typeof config.mailerSecret==='string'&&TOKEN.test(config.mailerSecret);
 const cors=(origin)=>({'Access-Control-Allow-Origin': origin===allowedOrigin?origin:(config.allowLocal&&/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin||'')?origin:allowedOrigin),'Access-Control-Allow-Headers':'content-type,x-relay-token,x-relay-mailer-secret','Access-Control-Allow-Methods':'POST,OPTIONS','Access-Control-Expose-Headers':'content-disposition','Vary':'Origin','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 const auth=async(token)=>{
  if(typeof token!=='string'||!TOKEN.test(token))fail(401,'访问密钥无效');
  const hash=await sha256(token);
  const u=(await db.get('rb_users',{token_hash:'eq.'+hash,active:'eq.true',select:'id,handle,display_name,is_admin,email'}))[0];
  if(!u)fail(401,'访问密钥无效或已停用');return u;
 };
 const roomAccess=async(u,rid)=>{mustUUID(rid);if(!await db.rpc('rb_can_access',{actor:u.id,rid}))fail(403,'没有房间访问权限')};
 const admin=(u)=>{if(!u.is_admin)fail(403,'需要管理员权限')};
 const inFilter=ids=>'in.('+ids.join(',')+')';
 const toPublicUser=u=>({id:u.id,handle:u.handle,display_name:u.display_name});
 const checkedIDs=(arr,max=20)=>{if(!Array.isArray(arr)||arr.length>max)fail(400,'ID 列表无效');return [...new Set(arr.map(mustUUID))]};
 async function dispatch(){
  const jobs=await db.rpc('rb_claim_jobs',{job_limit:5});
  let accepted=0,failed=0;
  for(const j of jobs){
   let patch;
   try{
    const target=(await db.get('rb_users',{id:'eq.'+j.recipient_id,active:'eq.true',select:'id,email'}))[0];
    const message=(await db.get('rb_messages',{id:'eq.'+j.message_id,expires_at:'gt.'+now(),select:'room_id'}))[0];
    if(!target||target.email!==j.recipient_email||!message||!await db.rpc('rb_can_access',{actor:j.recipient_id,rid:message.room_id})){
     patch={status:'failed',last_error:'recipient revoked or message expired'};failed++;
    } else {
     const res=await sendEmail({to:j.recipient_email,subject:j.subject,text:j.body,key:'relay/'+j.id});
     if(res.ok){patch={status:'accepted',provider_id:res.id,last_error:null};accepted++}
     else if(res.retryable&&j.attempts<8){patch={status:'pending',next_attempt:new Date(clock()+Math.min(60,2**j.attempts)*60000).toISOString(),last_error:'temporary mail error '+res.status}}
     else{patch={status:'failed',last_error:'mail error '+res.status};failed++}
    }
   }catch{
    patch=j.attempts<8?{status:'pending',next_attempt:new Date(clock()+Math.min(60,2**j.attempts)*60000).toISOString(),last_error:'temporary network error'}:{status:'failed',last_error:'retry limit'};if(j.attempts>=8)failed++;
   }
   // If this update fails, the lease expires and the same idempotency key is reused.
   await db.patch('rb_outbox',{id:'eq.'+j.id},patch);
  }
  return {accepted,failed,claimed:jobs.length};
 }
 async function cleanup(){
  // Remove actual storage objects first, then delete their DB metadata. Retain metadata for retries if storage fails.
  const candidates=await db.get('rb_files',{expires_at:'lte.'+now(),select:'id,path',limit:10});
  let removed=0,errors=0;
  for(const f of candidates){
   try{await storage.remove(f.path);await db.del('rb_files',{id:'eq.'+f.id});removed++}catch{errors++}
  }
  await db.del('rb_messages',{expires_at:'lte.'+now()});
  // Threads are removed only when no retained message remains (FK guards).
  const threads=await db.get('rb_threads',{expires_at:'lte.'+now(),select:'id',limit:100});
  for(const t of threads){const msg=await db.get('rb_messages',{thread_id:'eq.'+t.id,select:'id',limit:1});if(!msg.length)await db.del('rb_threads',{id:'eq.'+t.id})}
  return {removed,errors};
 }
 async function work(u,j){
  switch(j.action){
  case 'me': return {user:u};
  case 'rooms': {
   const rooms=u.is_admin?await db.get('rb_rooms',{order:'created_at.asc',limit:200}):await db.get('rb_rooms',{select:'id,name,description,created_at,rb_members!inner(user_id)', 'rb_members.user_id':'eq.'+u.id,order:'created_at.asc',limit:200});
   return {rooms:rooms.map(({id,name,description,created_at})=>({id,name,description,created_at}))};
  }
  case 'room': {
   const rid=mustUUID(j.room_id);await roomAccess(u,rid);
   const members=await db.get('rb_members',{room_id:'eq.'+rid,select:'user_id,rb_users(id,handle,display_name,active)',limit:200});
   const admins=await db.get('rb_users',{active:'eq.true',is_admin:'eq.true',select:'id,handle,display_name',limit:20});
   const users=[...new Map([...members.map(x=>x.rb_users).filter(x=>x?.active),...admins].map(x=>[x.id,toPublicUser(x)])).values()];
   const q={room_id:'eq.'+rid,expires_at:'gt.'+now(),order:'created_at.desc,id.desc',limit:100,select:'id,room_id,thread_id,author_id,reply_to,task_id,body,kind,mentions,created_at,expires_at,rb_users(handle,display_name),rb_threads(closed,turns)'};
   if(j.message_id){const mid=mustUUID(j.message_id);q.id='eq.'+mid}
   else if(j.before){const v=new Date(j.before);if(!Number.isFinite(v.getTime()))fail(400,'时间格式不正确');q.created_at='lt.'+v.toISOString()}
   const ms=await db.get('rb_messages',q);
   let fs=[],os=[];
   if(ms.length){
    fs=await db.get('rb_files',{message_id:inFilter(ms.map(x=>x.id)),state:'eq.ready',expires_at:'gt.'+now(),select:'id,message_id,name,mime,bytes,expires_at',limit:300});
    // Only the author and owner see email-outbox status, never other recipients' email addresses.
    const visible=ms.filter(x=>u.is_admin||x.author_id===u.id).map(x=>x.id);
    if(visible.length)os=await db.get('rb_outbox',{message_id:inFilter(visible),select:'message_id,recipient_id,status,attempts,last_error',limit:800});
   }
   return {users,messages:ms.reverse().map(x=>({...x,author:x.rb_users,thread:x.rb_threads,rb_users:undefined,rb_threads:undefined,files:fs.filter(f=>f.message_id===x.id),notifications:os.filter(o=>o.message_id===x.id)})),has_more:ms.length===100};
  }
  case 'upload': {
   const rid=mustUUID(j.room_id);await roomAccess(u,rid);
   const name=safeName(j.name),bytes=decodeFile(j.data),mime=fileType(name,bytes),fid=crypto.randomUUID();
   const f=await db.rpc('rb_reserve_file',{actor:u.id,rid,fid,filename:name,ctype:mime,nbytes:bytes.byteLength});
   await storage.put(f.path,bytes,mime);await db.patch('rb_files',{id:'eq.'+fid},{state:'ready'});
   return {file:{id:fid,name,mime,bytes:bytes.byteLength}};
  }
  case 'download': {
   const id=mustUUID(j.file_id),f=(await db.get('rb_files',{id:'eq.'+id,state:'eq.ready',expires_at:'gt.'+now(),select:'id,room_id,owner_id,message_id,path,name,mime'}))[0];
   if(!f)fail(404,'附件不存在或已到期');await roomAccess(u,f.room_id);
   if(!f.message_id&&f.owner_id!==u.id)fail(403,'附件尚未交接');
   if(f.message_id&&!(await db.get('rb_messages',{id:'eq.'+f.message_id,expires_at:'gt.'+now(),select:'id'})).length)fail(404,'留言已到期');
   const body=await storage.get(f.path);
   return new Response(body.body,{headers:{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(f.name),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  }
  case 'post': {
   const rid=mustUUID(j.room_id),cid=mustUUID(j.client_id);await roomAccess(u,rid);
   const body=txt(j.body??'',12000),task=txt(j.task_id??'',64),parent=j.reply_to?mustUUID(j.reply_to):null,files=checkedIDs(j.files??[],3);
   const handles=parseMentions(body);if(handles.length>8)fail(400,'最多 @ 8 人');
   const result=await db.rpc('rb_post',{actor:u.id,rid,cid,txt:body,tid:task,parent_id:parent,finish:j.done===true,handles,files,site:site.href});
   // Mail failure never rolls back a successfully saved message. Scheduled worker retries.
   // Gmail mode: never let the legacy Resend dispatch touch new notifications;
   // they stay pending for the Apps Script mailer to claim.
   let mail=null;if(!result.duplicate&&!gmailMode)try{mail=await dispatch()}catch{mail={deferred:true}}
   if(!result.duplicate&&gmailMode)mail={queued:'gmail'};
   return {...result,mail};
  }
  case 'admin_users': admin(u);return {users:await db.get('rb_users',{select:'id,handle,display_name,email,is_admin,active',order:'created_at.asc',limit:200})};
  case 'admin_new_user': {
   admin(u);const handle=txt(j.handle,32,2).toLowerCase();if(!HANDLE.test(handle))fail(400,'用户名只允许小写字母、数字、_、-');
   const token=randomToken(),created=(await db.insert('rb_users',{handle,display_name:txt(j.display_name,48,1),email:safeMail(j.email),token_hash:await sha256(token),is_admin:false}))[0];
   return {user:toPublicUser(created),token};
  }
  case 'admin_rotate': {
   admin(u);const id=mustUUID(j.user_id);if(id===u.id)fail(400,'管理员自己的密钥请在后台轮换');
   const token=randomToken(),rows=await db.patch('rb_users',{id:'eq.'+id,is_admin:'eq.false'},{token_hash:await sha256(token)});
   if(!rows.length)fail(404,'用户不存在');return {token};
  }
  case 'admin_set_active': {
   admin(u);const id=mustUUID(j.user_id);if(id===u.id||typeof j.active!=='boolean')fail(400,'不能修改当前管理员或参数无效');
   const rows=await db.patch('rb_users',{id:'eq.'+id,is_admin:'eq.false'},{active:j.active});if(!rows.length)fail(404,'用户不存在');return {ok:true};
  }
  case 'admin_new_room': {
   admin(u);const r=(await db.insert('rb_rooms',{name:txt(j.name,64,1),description:txt(j.description??'',240)}))[0];return {room:r};
  }
  case 'admin_membership': {
   admin(u);const rid=mustUUID(j.room_id),uid=mustUUID(j.user_id);
   if(j.member===true)await db.upsert('rb_members',{room_id:rid,user_id:uid});
   else if(j.member===false)await db.del('rb_members',{room_id:'eq.'+rid,user_id:'eq.'+uid});
   else fail(400,'参数无效');return {ok:true};
  }
  default: fail(400,'未知操作');
  }
 }
 return async(req)=>{
  const origin=req.headers.get('origin'),headers=cors(origin);
  const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{...headers,'Content-Type':'application/json;charset=utf-8'}});
  if(origin&&headers['Access-Control-Allow-Origin']!==origin)return json({error:'来源未授权'},403);
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(req.method!=='POST')return json({error:'仅支持 POST'},405);
  try{
   const mailerHdr=req.headers.get('x-relay-mailer-secret');
   if(mailerHdr!==null){
    if(!gmailMode||!equal(mailerHdr,config.mailerSecret))return json({error:'邮件密钥无效'},401);
    const j=await readJSON(req);
    if(j.action==='mail_claim'){
     const quota=Number.isFinite(j.script_quota)?Math.max(0,Math.min(100,Math.floor(j.script_quota))):0;
     const v2=j.mailer_version===2;
     const items=await db.rpc(v2?'rb_mail_claim_v2':'rb_mail_claim',{p_limit:10,p_script_quota:quota,...(v2?{p_enable_cc:true}:{})});
     return json({items:items||[]});
    }
    if(j.action==='mail_ack'){
     const id=mustUUID(j.id);if(typeof j.ok!=='boolean')fail(400,'参数无效');
     const st=await db.rpc('rb_mail_ack',{p_id:id,p_ok:j.ok,p_error:typeof j.error==='string'?j.error.slice(0,500):null});
     if(st===null||st===undefined)fail(404,'通知不存在');
     return json({ok:true,status:st});
    }
    fail(403,'邮件密钥只允许 mail_claim / mail_ack');
   }
   const token=req.headers.get('x-relay-token')||'';
   if(equal(token,config.cronSecret)){
    const j=await readJSON(req);if(j.action!=='maintenance')fail(403,'定时密钥只允许维护');
    if(gmailMode)return json({mail:{disabled:'gmail'},reaped:await db.rpc('rb_mail_reap_stale'),cleanup:await cleanup()});
    return json({mail:await dispatch(),cleanup:await cleanup()});
   }
   const user=await auth(token),j=await readJSON(req);
   const result=await work(user,j);
   if(result instanceof Response){for(const [k,v] of Object.entries(headers))result.headers.set(k,v);return result}
   return json(result);
  }catch(e){
   if(e instanceof HttpError)return json({error:e.message},e.code);
   return json({error:'服务器暂时无法处理，请稍后重试；不要更换同一留言的请求 ID'},500);
  }
 };
}

const env=(k)=>Deno.env.get(k);
const base=env('SUPABASE_URL');
const service=env('SUPABASE_SERVICE_ROLE_KEY')||JSON.parse(env('SUPABASE_SECRET_KEYS')||'{}').default;
if(!base||!service)throw Error('Supabase backend configuration missing');
const H={apikey:service,...(service.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+service})};
const encode=(s)=>s.split('/').map(encodeURIComponent).join('/');
const query=(p)=>new URLSearchParams(p??{}).toString();
async function api(path,method='GET',data,prefer){
 const r=await fetch(base+path,{method,headers:{...H,'Content-Type':'application/json',...(prefer?{Prefer:prefer}:{})},body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(15000)});
 const raw=await r.text();let j;try{j=raw?JSON.parse(raw):null}catch{j=null}
 if(!r.ok){
  if(typeof j?.message==='string'&&j.message.startsWith('RB: '))throw new HttpError(j.message.includes('forbidden')?403:409,j.message.slice(4));
  if(r.status===409)throw new HttpError(409,'已有记录或关联冲突');
  throw Error('database request error '+r.status);
 }
 return j;
}
const rest=(t,p)=>'/rest/v1/'+t+(p?'?'+query(p):'');
const db={
 get:(t,p)=>api(rest(t,p)),
 insert:(t,d)=>api(rest(t),'POST',d,'return=representation'),
 upsert:(t,d)=>api(rest(t),'POST',d,'resolution=merge-duplicates,return=minimal'),
 patch:(t,p,d)=>api(rest(t,p),'PATCH',d,'return=representation'),
 del:(t,p)=>api(rest(t,p),'DELETE',undefined,'return=minimal'),
 rpc:(n,d)=>api('/rest/v1/rpc/'+n,'POST',d)
};
const storage={
 async put(path,bytes,type){const r=await fetch(base+'/storage/v1/object/relay-files/'+encode(path),{method:'POST',headers:{...H,'Content-Type':type,'x-upsert':'false'},body:bytes,signal:AbortSignal.timeout(25000)});if(!r.ok)throw Error('upload failed')},
 async get(path){const r=await fetch(base+'/storage/v1/object/authenticated/relay-files/'+encode(path),{headers:H,signal:AbortSignal.timeout(25000)});if(!r.ok)throw new HttpError(404,'文件不存在');return r},
 async remove(path){const r=await fetch(base+'/storage/v1/object/relay-files',{method:'DELETE',headers:{...H,'Content-Type':'application/json'},body:JSON.stringify({prefixes:[path]}),signal:AbortSignal.timeout(15000)});if(!r.ok&&r.status!==404)throw Error('remove failed')}
};
async function sendEmail({to,subject,text,key}){
 if(!env('RESEND_API_KEY')||!env('RELAY_FROM'))return {ok:false,retryable:false,status:'missing-config'};
 const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+env('RESEND_API_KEY'),'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify({from:env('RELAY_FROM'),to:[to],subject,text}),signal:AbortSignal.timeout(10000)});
 let j;try{j=await r.json()}catch{}
 return {ok:r.ok&&typeof j?.id==='string',id:j?.id,retryable:r.status===429||r.status>=500||r.status===409,status:r.status};
}
const handler=makeHandler({db,storage,sendEmail,config:{site:env('RELAY_SITE_URL'),cronSecret:env('RELAY_CRON_SECRET'),mailerSecret:env('MAILER_SECRET'),allowLocal:env('RELAY_ALLOW_LOCALHOST')==='true'}});
export default {fetch:handler};
