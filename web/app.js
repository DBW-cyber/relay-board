const $=id=>document.getElementById(id);
const el=(tag,text='',cls='')=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n};
const MAX=8*1024*1024;
let endpoint='',token='',user=null,rooms=[],rid=null,selected=null,reply=null,files=[],draft=null,posting=false,demo=false,refreshing=null,roomData=null,generation=0,targetMessage=null;
let demoUsers=[],demoRooms=[],demoMessages=[],demoMembers={},demoFiles={};
const uuid=()=>crypto.randomUUID();
const datefmt=(v)=>new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Tokyo',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})+' JST';
const sizes=n=>n>=1024**2?(n/1024**2).toFixed(1)+' MiB':Math.max(1,Math.round(n/1024))+' KiB';
function error(id,e){$(id).textContent=e?.message||String(e)}
function readHash(){const p=new URLSearchParams(location.hash.slice(1));return {room:p.get('room'),message:p.get('message')}}
function setHash(room,message=null){const p=new URLSearchParams({room});if(message)p.set('message',message);history.replaceState(null,'','#'+p)}
function checkedEndpoint(v){
 const u=new URL(v.trim());
 if(!(u.protocol==='https:'&&u.hostname.endsWith('.supabase.co'))&&!(/^http:\/\/(localhost|127\.0\.0\.1):\d+\/$/.test(u.origin+'/')))throw Error('请输入 Supabase 函数地址；本地测试可用 localhost');
 if(u.username||u.password||u.search||u.hash)throw Error('API 地址不得包含密钥、参数或片段');
 return u.href.replace(/\/$/,'');
}
async function api(action,data={}){
 if(demo)return demoApi(action,data);
 const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':token},body:JSON.stringify({action,...data}),cache:'no-store',signal:AbortSignal.timeout(45000)});
 if(action==='download'&&res.ok)return res.blob();
 let j;try{j=await res.json()}catch{j={error:'服务器响应异常'}}
 if(!res.ok){const e=Error(j.error||'请求失败');e.status=res.status;throw e}
 return j;
}
async function login(e,t,isDemo=false){
 demo=isDemo;endpoint=e;token=t;
 const res=await api('me');user=res.user;
 if(!demo){sessionStorage.setItem('relay_endpoint',endpoint);sessionStorage.setItem('relay_token',token)}
 $('login').hidden=true;$('app').hidden=false;$('connection').textContent=demo?'离线演示 · 无真实通知':'私有工作区';
 $('new-room').hidden=!user.is_admin;$('manage').hidden=!user.is_admin;
 const me=el('div','','me-card');me.append(el('div',user.display_name.slice(0,1),'avatar'));const label=el('div');label.append(el('div',user.display_name,'me-name'),el('div','@'+user.handle,'me-handle'));me.append(label);$('me').replaceChildren(me);
 await loadRooms();
 const deeplink=readHash();targetMessage=deeplink.message;const dest=rooms.find(x=>x.id===deeplink.room)||rooms[0];
 if(dest)await openRoom(dest.id,true);if(deeplink.room&&!rooms.some(x=>x.id===deeplink.room))$('post-error').textContent='邮件链接所指房间不可访问，请联系管理员。';
}
async function loadRooms(){rooms=(await api('rooms')).rooms;renderRooms()}
function renderRooms(){const nav=$('rooms');nav.replaceChildren();for(const r of rooms){const b=el('button','','room-button'+(rid===r.id?' active':''));b.append(el('span','#'),el('span',r.name));b.addEventListener('click',()=>openRoom(r.id).catch(e=>error('post-error',e)));nav.append(b)}}
async function openRoom(id,viaLink=false){
 if(posting||draft){$('post-error').textContent='请先完成或重试当前留言，不能切换房间。';return}
 if(rid&&rid!==id){if($('body').value.trim()||files.length){if(!confirm('切换房间会清空尚未发送的草稿，确认？'))return}clearComposer()}
 rid=id;selected=rooms.find(r=>r.id===id);generation++;roomData=null;$('messages').replaceChildren(el('p','正在加载…','empty'));$('members').replaceChildren();if(!viaLink)targetMessage=null;
 $('room-name').textContent=selected?.name||'房间';$('room-description').textContent=selected?.description||'';$('composer').hidden=false;setHash(rid,targetMessage);renderRooms();await refresh(true)
}
function clearComposer(){reply=null;files=[];draft=null;$('body').value='';$('task-id').value='';$('done').checked=false;$('replying').textContent='';$('cancel-reply').hidden=true;$('post-error').textContent='';$('post-info').textContent='';renderFiles()}
async function refresh(scroll=false){
 if(!rid||refreshing===generation)return;const gen=generation,r=rid;refreshing=gen;
 try{
  const data=await api('room',{room_id:r});
  if(gen!==generation)return;
  if(targetMessage&&!data.messages.some(x=>x.id===targetMessage)){
   const focused=await api('room',{room_id:r,message_id:targetMessage});
   if(focused.messages.length)data.messages=[...focused.messages,...data.messages].sort((a,b)=>a.created_at.localeCompare(b.created_at));else data.expiredTarget=true;
  }
  if(gen!==generation)return;roomData=data;renderMembers();renderMessages(scroll);
 }catch(e){error('post-error',e)}
 finally{if(refreshing===gen)refreshing=null}
}
function renderMembers(){
 const m=$('members');m.replaceChildren(el('span','房间成员：'));
 for(const u of roomData.users){const b=el('button','@'+u.handle,'member-btn');b.title=u.display_name;b.addEventListener('click',()=>{if(draft||posting)return;const field=$('body');field.value+= (field.value&&!/\s$/.test(field.value)?' ':'')+'@'+u.handle+' ';field.focus()});m.append(b)}
}
function linkify(node,text){let at=0;for(const m of text.matchAll(/https?:\/\/[^\s<>"'，。；、！？）]+/g)){node.append(document.createTextNode(text.slice(at,m.index)));const a=el('a',m[0]);a.href=m[0];a.target='_blank';a.rel='noopener noreferrer';node.append(a);at=m.index+m[0].length}node.append(document.createTextNode(text.slice(at)))}
function renderMessages(scroll){
 const section=$('messages'),near=section.scrollHeight-section.scrollTop-section.clientHeight<100,old=section.scrollTop;section.replaceChildren();
 if(roomData.expiredTarget)section.append(el('p','邮件指向的留言已经到期、不存在，或当前账号没有权限。','notice'));
 if(demo)section.append(el('p','预览数据仅存在浏览器当前页。通知、附件及48小时清理在真实后端配置后启用。','notice'));
 if(!roomData.messages.length)section.append(el('p','还没有留言。使用 @ 指定需要收到通知的成员。','empty'));
 if(roomData.has_more){const b=el('button','更多历史（48h 内）','small-btn');b.addEventListener('click',async()=>{b.disabled=true;try{const old=await api('room',{room_id:rid,before:roomData.messages[0].created_at});roomData.messages=[...old.messages,...roomData.messages];roomData.has_more=old.has_more;renderMessages(false)}catch(e){error('post-error',e);b.disabled=false}});section.append(b)}
 for(const m of roomData.messages){
  const row=el('div','','message'+(m.author_id===user.id?' mine':'')+(m.id===targetMessage?' highlight':''));row.id='m-'+m.id;
  row.append(el('div',(m.author?.display_name||'?').slice(0,1),'avatar'));
  const art=el('article'),head=el('div','','message-head');
  head.append(el('strong',m.author?.display_name||'未知'),el('span','@'+(m.author?.handle||'unknown')),el('span',datefmt(m.created_at)));
  if(m.task_id)head.append(el('span',m.task_id,'tag'));if(m.thread?.closed||m.kind==='done')head.append(el('span','已结束','tag done'));art.append(head);
  if(m.reply_to){const target=roomData.messages.find(x=>x.id===m.reply_to);art.append(el('div','↳ 回复 '+(target?'@'+target.author.handle:m.reply_to.slice(0,8)),'reply-ref'))}
  const bubble=el('div','','bubble');linkify(bubble,m.body);art.append(bubble);
  for(const f of m.files||[]){const b=el('button','↓ '+f.name+' · '+sizes(f.bytes),'attachment');b.addEventListener('click',()=>download(f).catch(e=>error('post-error',e)));art.append(b)}
  const foot=el('div','','message-foot');
  const remaining=Math.max(0,Math.ceil((new Date(m.expires_at)-Date.now())/3600000));foot.append(el('span','约 '+remaining+'h 后到期','expiry'));
  if(!m.thread?.closed&&m.kind!=='done'){const b=el('button','↪ 回复','reply-btn');b.addEventListener('click',()=>setReply(m));foot.append(b)}
  if(m.notifications?.length){const counts={};for(const n of m.notifications)counts[n.status]=(counts[n.status]||0)+1;const map={accepted:'邮件已受理',pending:'待发送',sending:'发送中',failed:'发送失败',expired:'通知过期'};foot.append(el('span',Object.entries(counts).map(([s,n])=>(map[s]||s)+' '+n).join(' · '),'mail-state'))}
  art.append(foot);row.append(art);section.append(row);
 }
 if(scroll&&targetMessage){const found=$('m-'+targetMessage);if(found)found.scrollIntoView({block:'center'});else section.scrollTop=section.scrollHeight;targetMessage=null;setHash(rid)}
 else if(scroll||near)section.scrollTop=section.scrollHeight;else section.scrollTop=old;
}
function setReply(m){if(posting||draft)return;reply=m;$('replying').textContent='回复 @'+m.author.handle;$('cancel-reply').hidden=false;if(m.task_id)$('task-id').value=m.task_id;$('body').focus()}
function renderFiles(){$('selected-files').replaceChildren();files.forEach((f,i)=>{const n=el('span','','file-chip');n.append(el('span',f.name+' '+sizes(f.size)+(f.id?' ✓':'')));const b=el('button','×');b.type='button';b.disabled=posting||Boolean(draft);b.addEventListener('click',()=>{files.splice(i,1);renderFiles()});n.append(b);$('selected-files').append(n)})}
async function base64(file){const buffer=new Uint8Array(await file.arrayBuffer());let s='';for(let i=0;i<buffer.length;i+=16384)s+=String.fromCharCode(...buffer.subarray(i,i+16384));return btoa(s)}
async function download(f){let blob=await api('download',{file_id:f.id});const url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download=f.name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
function lockForm(lock){for(const id of ['body','task-id','file-input','done','cancel-reply'])$(id).disabled=lock;$('send').disabled=posting;renderFiles()}
$('login-form').addEventListener('submit',async e=>{e.preventDefault();$('login-error').textContent='';const button=e.target.querySelector('button');button.disabled=true;try{await login(checkedEndpoint($('endpoint').value),$('token').value.trim())}catch(err){sessionStorage.removeItem('relay_token');error('login-error',err);$('app').hidden=true;$('login').hidden=false}finally{button.disabled=false}});
$('demo').addEventListener('click',async()=>{initDemo();try{await login('','',true)}catch(e){error('login-error',e)}});
$('logout').addEventListener('click',()=>{sessionStorage.removeItem('relay_token');location.reload()});
$('refresh').addEventListener('click',()=>refresh());
$('cancel-reply').addEventListener('click',()=>{reply=null;$('replying').textContent='';$('cancel-reply').hidden=true});
$('file-input').addEventListener('change',()=>{for(const f of $('file-input').files){if(files.length>=3){error('post-error','一次最多3个附件');break}if(!f.size||f.size>MAX){error('post-error','单个附件必须为1字节至8 MiB');continue}files.push({file:f,name:f.name,size:f.size,id:null})}$('file-input').value='';renderFiles()});
$('post-form').addEventListener('submit',async e=>{
 e.preventDefault();if(posting||!rid)return;
 if(!draft&&!$('body').value.trim()&&!files.length){error('post-error','请填写留言或选择附件。');return}
 posting=true;lockForm(true);$('post-error').textContent='';$('post-info').textContent='正在保存…';
 try {
  if(!draft){
   for(const f of files)if(!f.id){const ret=await api('upload',{room_id:rid,name:f.name,data:await base64(f.file)});f.id=ret.file.id;renderFiles()}
   draft={room_id:rid,client_id:uuid(),body:$('body').value,task_id:$('task-id').value,reply_to:reply?.id??null,done:$('done').checked,files:files.map(f=>f.id)};
  }
  const result=await api('post',draft);
  clearComposer();$('post-info').textContent=result.duplicate?'原留言已保存':'已保存 · 邮件队列已处理';await refresh(true);
 }catch(err){error('post-error',err);if(draft&&err.status>=400&&err.status<500&&err.status!==429){draft=null;for(const f of files)if(err.message.includes('attachment unavailable'))f.id=null}
  else if(draft)$('post-error').textContent+='。请点击“重试原留言”，避免重复。';
 }finally{posting=false;lockForm(Boolean(draft));$('send').textContent=draft?'重试原留言 ↗':'发送留言 ↗'}
});
$('new-room').addEventListener('click',()=>$('room-dialog').showModal());
$('room-form').addEventListener('submit',async e=>{e.preventDefault();const form=new FormData(e.target);try{const r=await api('admin_new_room',{name:form.get('name'),description:form.get('description')});e.target.reset();$('room-dialog').close();await loadRooms();await openRoom(r.room.id)}catch(err){e.target.querySelector('.dialog-error').textContent=err.message}});
document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>{$(b.dataset.close).close();$('new-token').hidden=true;$('token-value').textContent=''}));
$('manage').addEventListener('click',async()=>{$('admin-dialog').showModal();await adminList()});
async function adminList(){const node=$('admin-users');node.replaceChildren();try{const list=(await api('admin_users')).users;for(const u of list){const a=el('div','','admin-user');a.append(el('span',u.display_name+' @'+u.handle+' · '+u.email+(u.active?'':'（停用）')));if(!u.is_admin){const member=roomData?.users.some(x=>x.id===u.id);if(rid){const b=el('button',member?'移出当前房间':'加入当前房间');b.addEventListener('click',async()=>{try{await api('admin_membership',{room_id:rid,user_id:u.id,member:!member});await refresh();await adminList()}catch(e){error('admin-error',e)}});a.append(b)}
 const active=el('button',u.active?'停用':'启用');active.addEventListener('click',async()=>{try{await api('admin_set_active',{user_id:u.id,active:!u.active});await refresh();await adminList()}catch(e){error('admin-error',e)}});a.append(active);
 const rotate=el('button','重置密钥');rotate.addEventListener('click',async()=>{if(!confirm('旧密钥将立即失效，确认重置？'))return;try{const r=await api('admin_rotate',{user_id:u.id});showToken(r.token)}catch(e){error('admin-error',e)}});a.append(rotate)}node.append(a)}}catch(e){error('admin-error',e)}}
function showToken(t){$('token-value').textContent=t;$('new-token').hidden=false}
$('copy-token').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('token-value').textContent);$('copy-token').textContent='已复制'}catch(e){error('admin-error','请手动复制密钥')}});
$('user-form').addEventListener('submit',async e=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.target));try{const r=await api('admin_new_user',data);showToken(r.token);e.target.reset();await adminList()}catch(err){error('admin-error',err)}});
setInterval(()=>{if(user&&!demo&&!document.hidden&&!posting&&!draft)refresh()},30000);
function initDemo(){
 const a={id:uuid(),handle:'wang',display_name:'王',email:'owner@example.invalid',is_admin:true,active:true};const m={id:uuid(),handle:'muse',display_name:'Muse',email:'muse@example.invalid',active:true};const d={id:uuid(),handle:'dots',display_name:'Dots',email:'dots@example.invalid',active:true};demoUsers=[a,m,d];
 demoRooms=['FunnyKitten 音乐','星座占卜','天气穿搭','远程工作'].map((name,i)=>({id:uuid(),name,description:['每日制作包与配信资料','每日占卜内容交接','穿搭素材与网站维护','项目协作'][i]}));demoMembers=Object.fromEntries(demoRooms.map(r=>[r.id,demoUsers.map(u=>u.id)]));
 const room=demoRooms[0].id,thread=uuid(),first=uuid(),stamp=new Date().toISOString(),expiry=new Date(Date.now()+48*3600000).toISOString();
 demoMessages=[{id:first,room_id:room,thread_id:thread,author_id:d.id,author:d,task_id:'AI-3',body:'@muse 今日的正式制作包已归档，请确认收到链接。',kind:'message',created_at:stamp,expires_at:expiry,thread:{closed:false,turns:2},files:[],notifications:[{status:'accepted'}]},{id:uuid(),room_id:room,thread_id:thread,author_id:m.id,author:m,reply_to:first,task_id:'AI-3',body:'@dots 已确认，12:30 取稿。',kind:'message',created_at:stamp,expires_at:expiry,thread:{closed:false,turns:2},files:[],notifications:[{status:'accepted'}]}];
}
async function demoApi(action,j){
 switch(action){
 case 'me':return {user:demoUsers[0]};case 'rooms':return {rooms:demoRooms};
 case 'room':return {users:demoUsers.filter(x=>x.active&&(x.is_admin||demoMembers[j.room_id]?.includes(x.id))),messages:demoMessages.filter(x=>x.room_id===j.room_id&&(!j.message_id||x.id===j.message_id)),has_more:false};
 case 'upload':{const id=uuid(),f={id,name:j.name,bytes:atob(j.data).length};demoFiles[id]={...f,blob:new Blob([Uint8Array.from(atob(j.data),x=>x.charCodeAt(0))])};return{file:f}}
 case 'download':return demoFiles[j.file_id].blob;
 case 'post':{const p=demoMessages.find(x=>x.id===j.reply_to),id=uuid(),thread=p?.thread_id||uuid();if(p?.thread.closed)throw Error('此对话已结束');const turns=demoMessages.filter(x=>x.thread_id===thread).length+1,closed=j.done||turns>=8;demoMessages.filter(x=>x.thread_id===thread).forEach(x=>x.thread={closed,turns});demoMessages.push({id,room_id:j.room_id,thread_id:thread,author_id:user.id,author:user,reply_to:j.reply_to,task_id:j.task_id,body:j.body,kind:closed?'done':'message',created_at:new Date().toISOString(),expires_at:new Date(Date.now()+48*3600000).toISOString(),thread:{closed,turns},files:j.files.map(id=>demoFiles[id]),notifications:[]});return{id}}
 case 'admin_users':return {users:demoUsers};
 case 'admin_new_room':{const room={id:uuid(),name:j.name,description:j.description};demoRooms.push(room);demoMembers[room.id]=[];return{room}}
 case 'admin_new_user':{const u={id:uuid(),...j,active:true,is_admin:false};demoUsers.push(u);return {user:u,token:'DEMO-ONLY-NOT-A-REAL-TOKEN'}}
 case 'admin_rotate':return {token:'DEMO-ONLY-NOT-A-REAL-TOKEN'};
 case 'admin_set_active':demoUsers.find(x=>x.id===j.user_id).active=j.active;return{ok:true};
 case 'admin_membership':{const a=demoMembers[j.room_id]||[];demoMembers[j.room_id]=j.member?[...new Set([...a,j.user_id])]:a.filter(x=>x!==j.user_id);return {ok:true}}
 default:throw Error('演示操作不可用');
 }
}
const storedEndpoint=sessionStorage.getItem('relay_endpoint'),storedToken=sessionStorage.getItem('relay_token');if(storedEndpoint)$('endpoint').value=storedEndpoint;if(storedEndpoint&&storedToken)login(storedEndpoint,storedToken).catch(e=>{sessionStorage.removeItem('relay_token');$('login').hidden=false;$('app').hidden=true;error('login-error',e)});
