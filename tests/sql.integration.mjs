// Real PostgreSQL semantics via PGlite WASM; Supabase roles and storage.buckets are fixture stubs.
// Run: npm install && npm run test:sql. This is not a live Supabase integration.
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
const db=new PGlite();
await db.exec(`create role anon;create role authenticated;create role service_role;create schema storage;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);`);
await db.exec(await readFile(new URL('../supabase/migrations/202612300001_init.sql',import.meta.url),'utf8'));
const A=randomUUID(),B=randomUUID(),C=randomUUID(),R=randomUUID(),X=randomUUID(),F=randomUUID();
await db.query("insert into rb_users(id,handle,display_name,email,token_hash,is_admin) values ($1,'wang','王','admin@example.invalid',$4,true),($2,'muse','Muse','muse@example.invalid',$5,false),($3,'dots','Dots','dots@example.invalid',$6,false)",[A,B,C,'a'.repeat(64),'b'.repeat(64),'c'.repeat(64)]);
await db.query("insert into rb_rooms(id,name) values($1,'音乐'),($2,'其他')",[R,X]);
await db.query("insert into rb_members(room_id,user_id) values($1,$2),($1,$3),($4,$3)",[R,B,C,X]);
const q=async(sql,args=[])=>await db.query(sql,args);
const rpc=async(actor,rid,cid,body,task='',parent=null,done=false,handles=[],files=[])=> (await q('select rb_post($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as result',[actor,rid,cid,body,task,parent,done,handles,files,'https://example.github.io/relay/'])).rows[0].result;
// RLS / direct API grants
const grants=(await q("select has_table_privilege('anon','public.rb_messages','select') as anon,has_table_privilege('authenticated','public.rb_files','select') as member,has_function_privilege('anon','public.rb_post(uuid,uuid,uuid,text,text,uuid,boolean,text[],uuid[],text)','execute') as call")).rows[0];
assert.deepEqual(grants,{anon:false,member:false,call:false});
assert.equal((await q('select rb_can_access($1,$2) as ok',[B,X])).rows[0].ok,false);
await assert.rejects(()=>rpc(B,X,randomUUID(),'no'),/forbidden/);
const client=randomUUID(),first=await rpc(A,R,client,'@muse 请读','AI-3',null,false,['muse']);
assert.equal(first.notifications,1);
assert.equal((await rpc(A,R,client,'@muse 请读','AI-3',null,false,['muse'])).duplicate,true);
assert.equal((await q('select count(*)::int as n from rb_messages')).rows[0].n,1);
assert.equal((await q("select count(*)::int as n from rb_outbox where recipient_id=$1",[B])).rows[0].n,1);
const jobs=(await q('select * from rb_claim_jobs(5)')).rows;assert.equal(jobs.length,1);assert.ok(jobs[0].body.includes(first.id));assert.equal(jobs[0].attempts,1);
assert.equal((await q('select * from rb_claim_jobs(5)')).rows.length,0);
const second=await rpc(B,R,randomUUID(),'@wang 已收到','',first.id,false,['wang']);
assert.equal(second.notifications,1);assert.equal(second.thread_id,first.thread_id);
assert.equal((await q('select task_id from rb_messages where id=$1',[second.id])).rows[0].task_id,'AI-3');
const file=(await q('select rb_reserve_file($1,$2,$3,$4,$5,$6) as f',[C,R,F,'note.txt','text/plain',10])).rows[0].f;
assert.equal(file.path,R+'/'+F);await q("update rb_files set state='ready' where id=$1",[F]);
await assert.rejects(()=>rpc(B,R,randomUUID(),'盗用附件','',null,false,[],[F]),/attachment unavailable/);
await assert.rejects(()=>rpc(B,R,randomUUID(),'@notmember','',null,false,['notmember']),/unknown or unauthorized mention/);
const third=await rpc(C,R,randomUUID(),'@muse 完成','',second.id,true,['muse'],[F]);
assert.equal(third.kind,'done');assert.equal(third.notifications,1);assert.equal((await q('select message_id from rb_files where id=$1',[F])).rows[0].message_id,third.id);
await assert.rejects(()=>rpc(B,R,randomUUID(),'循环','',third.id),/thread closed/);
await q("update rb_messages set expires_at=now()-interval '1 second' where id=$1",[first.id]);
await assert.rejects(()=>rpc(A,R,randomUUID(),'过期','',first.id),/expired/);
let head=await rpc(A,R,randomUUID(),'new');
for(let i=0;i<7;i++){head=await rpc(i%2===0?B:A,R,randomUUID(),'turn','',head.id)}
assert.equal(head.kind,'done');await assert.rejects(()=>rpc(B,R,randomUUID(),'over limit','',head.id),/thread closed/);
await db.close();
console.log('PASS: actual PostgreSQL/WASM migration, grants, room authorization, idempotency, outbox leases, reply/dedupe, attachments, task ID, terminal thread, expiry, 8-turn cap');
