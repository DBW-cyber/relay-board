import test from 'node:test';
import assert from 'node:assert/strict';
import {makeHandler,parseMentions,fileType,decodeFile,sha256,MAX_FILE,HttpError,randomToken} from '../supabase/functions/relay/core.js';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',R='33333333-3333-4333-8333-333333333333',X='44444444-4444-4444-8444-444444444444',M='55555555-5555-4555-8555-555555555555',T='66666666-6666-4666-8666-666666666666',F='77777777-7777-4777-8777-777777777777';
const adminToken='a'.repeat(64),agentToken='b'.repeat(64),cron='c'.repeat(64);
const admin={id:A,handle:'wang',display_name:'王',email:'owner@example.invalid',is_admin:true,active:true};
const agent={id:B,handle:'muse',display_name:'Muse',email:'muse@example.invalid',is_admin:false,active:true};
async function setup(){
 const hashA=await sha256(adminToken),hashB=await sha256(agentToken);
 const rec={posts:[],jobs:[],sent:[],patched:[],deleted:[],stored:new Map(),rooms:[{id:R,name:'音乐',description:''}],files:[],messages:[],access:[],removeFail:false,mailFail:false};
 const db={
 async get(t,q){
  if(t==='rb_users'){
    if(q.token_hash)return q.token_hash==='eq.'+hashA?[admin]:q.token_hash==='eq.'+hashB?[agent]:[];
    if(q.id)return [admin,agent].filter(x=>'eq.'+x.id===q.id);
    return q.is_admin?[admin]:[admin,agent];
  }
  if(t==='rb_rooms')return rec.rooms;
  if(t==='rb_members')return [{user_id:B,rb_users:agent}];
  if(t==='rb_files')return rec.files.filter(f=>!q.id||q.id==='eq.'+f.id);
  if(t==='rb_messages')return rec.messages.filter(m=>!q.id||q.id==='eq.'+m.id).filter(m=>!q.room_id||q.room_id==='eq.'+m.room_id);
  if(t==='rb_outbox')return rec.jobs;
  if(t==='rb_threads')return [];
  return [];
 },
 async rpc(n,d){
  if(n==='rb_can_access'){rec.access.push(d);return d.rid===R}
  if(n==='rb_reserve_file'){const f={id:d.fid,room_id:d.rid,owner_id:d.actor,path:d.rid+'/'+d.fid,name:d.filename,mime:d.ctype,bytes:d.nbytes};rec.files.push(f);return f}
  if(n==='rb_post'){
   const prior=rec.posts.find(x=>x.actor===d.actor&&x.cid===d.cid);if(prior)return{id:M,thread_id:T,duplicate:true};
   rec.posts.push(d);return {id:M,thread_id:T,duplicate:false,notifications:d.handles.length}
  }
  if(n==='rb_claim_jobs'){const j=rec.jobs.filter(x=>x.status==='pending');j.forEach(x=>x.status='sending');return j}
  throw Error('Unexpected function '+n)
 },
 async patch(t,q,v){rec.patched.push({t,q,v});if(t==='rb_files')Object.assign(rec.files.find(x=>'eq.'+x.id===q.id),v);if(t==='rb_outbox')Object.assign(rec.jobs.find(x=>'eq.'+x.id===q.id),v);return [{}]},
 async insert(t,d){return [{id:crypto.randomUUID(),...d}]},
 async upsert(){return null},
 async del(t,q){rec.deleted.push({t,q});return null}
 };
 const storage={async put(path,bytes,mime){rec.stored.set(path,{bytes,mime})},async get(path){return new Response(rec.stored.get(path)?.bytes||new Uint8Array([1]))},async remove(path){if(rec.removeFail)throw Error('failed');rec.stored.delete(path)}};
 const handler=makeHandler({db,storage,sendEmail:async m=>{rec.sent.push(m);return rec.mailFail?{ok:false,retryable:true,status:429}:{ok:true,id:'mail-1'}},config:{site:'https://example.github.io/relay/',cronSecret:cron}});
 const call=(action,body={},token=adminToken,origin='https://example.github.io')=>handler(new Request('https://project.supabase.co/functions/v1/relay',{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':token,Origin:origin},body:JSON.stringify({action,...body})}));
 return {rec,call,db};
}
test('mentions exact, unique, case-insensitive, email address not an @ mention',()=>assert.deepEqual(parseMentions('@muse @DOTS @muse owner@example.invalid，@wang。'),['muse','dots','wang']));
test('valid magics and unsafe file refused',()=>{assert.equal(fileType('test.pdf',new TextEncoder().encode('%PDF-1.7')),'application/pdf');assert.equal(fileType('a.txt',new TextEncoder().encode('你好')),'text/plain');assert.throws(()=>fileType('x.pdf',new TextEncoder().encode('<html>')),HttpError);assert.throws(()=>fileType('x.svg',new TextEncoder().encode('<svg>')),HttpError);assert.throws(()=>decodeFile('invalid'),HttpError)});
test('8 MiB file decoded and oversized file refused',()=>{const a=new Uint8Array(MAX_FILE);let raw=Buffer.from(a).toString('base64');assert.equal(decodeFile(raw).length,MAX_FILE);assert.throws(()=>decodeFile(Buffer.alloc(MAX_FILE+1).toString('base64')),HttpError)});
test('random token is 256 bits and hash differs',async()=>{const tok=randomToken();assert.match(tok,/^[0-9a-f]{64}$/);assert.notEqual(await sha256(tok),tok);assert.notEqual(randomToken(),tok)});
test('invalid key and cross-origin refused',async()=>{const {call}=await setup();assert.equal((await call('me',{},'wrong')).status,401);assert.equal((await call('me',{},adminToken,'https://evil.invalid')).status,403)});
test('ordinary user cannot manage accounts',async()=>{const {call}=await setup();assert.equal((await call('admin_users',{},agentToken)).status,403)});
test('room access enforced including post',async()=>{const {call,rec}=await setup();assert.equal((await call('room',{room_id:X},agentToken)).status,403);assert.equal((await call('post',{room_id:X,client_id:F,body:'no'},agentToken)).status,403);assert.equal(rec.posts.length,0)});
test('same client id dedup and authenticated actor assigned server-side',async()=>{const {call,rec}=await setup();const body={room_id:R,client_id:F,body:'@muse hi',task_id:'AI-3',actor:B};assert.equal((await call('post',body)).status,200);const r=await (await call('post',body)).json();assert.equal(r.duplicate,true);assert.equal(rec.posts.length,1);assert.equal(rec.posts[0].actor,A);assert.deepEqual(rec.posts[0].handles,['muse'])});
test('file reservation/storage/upload and wrong mime rejected',async()=>{const {call,rec}=await setup();const r=await (await call('upload',{room_id:R,name:'a.pdf',data:btoa('%PDF-1.7')})).json();assert.equal(r.file.mime,'application/pdf');assert.equal(rec.stored.size,1);assert.equal(rec.files[0].state,'ready');assert.equal((await call('upload',{room_id:R,name:'x.pdf',data:btoa('<html>')})).status,400)});
test('unauthorized or unattached download blocked',async()=>{const {call,rec}=await setup();rec.files.push({id:F,room_id:R,owner_id:A,message_id:null,name:'a.pdf',state:'ready',path:R+'/'+F});assert.equal((await call('download',{file_id:F},agentToken)).status,403);assert.equal((await call('download',{file_id:F},adminToken)).status,200);rec.files[0].room_id=X;assert.equal((await call('download',{file_id:F},adminToken)).status,403)});
test('cron secret limited to maintenance; ordinary token cannot maintain',async()=>{const {call}=await setup();assert.equal((await call('rooms',{},cron)).status,403);assert.equal((await call('maintenance')).status,400)});
test('queued email accepted with immutable idempotency key and no CC',async()=>{const {call,rec}=await setup();rec.messages.push({id:M,room_id:R});rec.jobs.push({id:F,message_id:M,recipient_id:B,recipient_email:agent.email,subject:'[Relay] AI-3',body:'link',attempts:1,status:'pending'});const r=await(await call('maintenance',{},cron)).json();assert.equal(r.mail.accepted,1);assert.equal(rec.sent[0].key,'relay/'+F);assert.equal(rec.sent[0].to,agent.email);assert.equal('cc' in rec.sent[0],false);assert.equal(rec.jobs[0].status,'accepted')});
test('temporary failure deferred and cleanup retries failed storage deletion',async()=>{const {call,rec}=await setup();rec.mailFail=true;rec.removeFail=true;rec.messages.push({id:M,room_id:R});rec.jobs.push({id:F,message_id:M,recipient_id:B,recipient_email:agent.email,subject:'s',body:'b',attempts:1,status:'pending'});rec.files.push({id:F,path:R+'/'+F});const r=await(await call('maintenance',{},cron)).json();assert.equal(rec.jobs[0].status,'pending');assert.equal(r.cleanup.errors,1);assert.equal(rec.deleted.some(x=>x.t==='rb_files'),false);rec.removeFail=false;await call('maintenance',{},cron);assert.equal(rec.deleted.some(x=>x.t==='rb_files'),true)});
