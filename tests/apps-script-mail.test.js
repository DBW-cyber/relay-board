import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const code=readFileSync(new URL('../apps-script/Code.gs',import.meta.url),'utf8');
test('Gmail v2 claims versioned envelope, sends one To plus Cc, acknowledges',()=>{
 const sent=[],calls=[];const items=[{id:'item',recipient_email:'to@example.invalid',subject:'test',body:'link',cc_emails:['author@example.invalid','admin@example.invalid']}];
 const context={Logger:{log(){}},LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},PropertiesService:{getScriptProperties:()=>({getProperty:()=> 'placeholder'})},MailApp:{getRemainingDailyQuota:()=>3,sendEmail:msg=>sent.push(msg)},UrlFetchApp:{fetch:(url,opts)=>{const data=JSON.parse(opts.payload);calls.push(data);return {getResponseCode:()=>200,getContentText:()=>JSON.stringify(data.action==='mail_claim'?{items}:{ok:true,status:'accepted'})}}}};
 vm.createContext(context);vm.runInContext(code,context);context.relayMailTick();
 assert.equal(calls[0].mailer_version,2);assert.equal(calls[0].script_quota,3);assert.equal(sent.length,1);assert.equal(sent[0].to,'to@example.invalid');assert.equal(sent[0].cc,'author@example.invalid,admin@example.invalid');assert.equal(calls[1].ok,true);
});
import {makeHandler} from '../supabase/functions/relay/core.js';
test('Edge routes only authenticated mailer v2 to CC RPC, v1 preserved',async()=>{
 const calls=[];const secret='d'.repeat(64);
 const handler=makeHandler({db:{rpc:async(name,args)=>{calls.push({name,args});return []}},storage:{},sendEmail:async()=>{throw Error('not expected')},config:{site:'https://example.invalid/',cronSecret:'c'.repeat(64),mailerSecret:secret}});
 const call=(body,key=secret)=>handler(new Request('https://example.invalid/api',{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Mailer-Secret':key},body:JSON.stringify(body)}));
 assert.equal((await call({action:'mail_claim',mailer_version:2,script_quota:3},'x'.repeat(64))).status,401);
 assert.equal(calls.length,0);
 assert.equal((await call({action:'mail_claim',mailer_version:2,script_quota:3})).status,200);
 assert.deepEqual(calls[0],{name:'rb_mail_claim_v2',args:{p_limit:10,p_script_quota:3,p_enable_cc:true}});
 assert.equal((await call({action:'mail_claim',script_quota:3})).status,200);
 assert.deepEqual(calls[1],{name:'rb_mail_claim',args:{p_limit:10,p_script_quota:3}});
});
