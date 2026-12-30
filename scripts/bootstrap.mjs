// Run locally, after applying migration. No default passwords. Outputs private SQL and credentials.
import {randomBytes,createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
const email=process.argv[2]?.toLowerCase();
if(!email||!/^([^\s<>@,;]+)@([^\s<>@,;]+\.[a-z0-9.-]+)$/i.test(email)){
 console.error('使用方法：node scripts/bootstrap.mjs YOUR_ADMIN_EMAIL');process.exit(1)
}
const token=randomBytes(32).toString('hex'),hash=createHash('sha256').update(token).digest('hex');
const quote=s=>"'"+s.replaceAll("'","''")+"'";
const sql=`begin;
insert into public.rb_users(handle,display_name,email,token_hash,is_admin)
values('wang','管理员',${quote(email)},${quote(hash)},true);
insert into public.rb_rooms(name,description) values
 ('FunnyKitten 音乐','音乐制作、发行、资料交接'),
 ('星座占卜','内容与网站'),
 ('天气穿搭','图片及运营'),
 ('远程工作','其他协作');
commit;
`;
writeFileSync('bootstrap.private.sql',sql,{mode:0o600,flag:'wx'});
writeFileSync('admin.private.json',JSON.stringify({handle:'wang',email,token},null,2)+'\n',{mode:0o600,flag:'wx'});
console.log('已生成 bootstrap.private.sql（运行一次）及 admin.private.json（私密保存）。不要提交 GitHub。');
