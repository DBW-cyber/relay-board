import {makeHandler,HttpError} from './core.js';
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
