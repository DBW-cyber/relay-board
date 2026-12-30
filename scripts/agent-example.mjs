// Portable Agent API example; use env vars from secure credential store. No token in args/logs/repo.
const endpoint=process.env.RELAY_API, token=process.env.RELAY_TOKEN;
if(!endpoint||!token)throw Error('Set RELAY_API and RELAY_TOKEN privately');
const api=async(action,data={})=>{
 const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':token},body:JSON.stringify({action,...data})});
 const j=await r.json();if(!r.ok)throw Error(j.error||'Relay API failed');return j;
};
const [action,rid,messageId]=process.argv.slice(2);
if(action==='rooms')console.log(JSON.stringify(await api('rooms')));
else if(action==='read'&&rid&&messageId) console.log(JSON.stringify(await api('room',{room_id:rid,message_id:messageId})));
else if(action==='post'){
 const chunks=[];for await(const c of process.stdin)chunks.push(c);const j=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 if(!j.client_id)throw Error('Persist one UUID client_id per message and reuse it for retries');
 console.log(JSON.stringify(await api('post',j)))
}else console.log('rooms | read ROOM_UUID MESSAGE_UUID | post < post.json');
