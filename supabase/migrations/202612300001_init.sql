-- Relay Board v0.1. Apply to a new, dedicated Supabase project.
begin;
create table public.rb_users (
 id uuid primary key default gen_random_uuid(),
 handle text not null unique check(handle ~ '^[a-z][a-z0-9_-]{1,31}$'),
 display_name text not null check(length(display_name) between 1 and 48),
 email text not null unique,
 token_hash text not null unique check(token_hash ~ '^[0-9a-f]{64}$'),
 is_admin boolean not null default false,
 active boolean not null default true,
 created_at timestamptz not null default now()
);
create table public.rb_rooms (
 id uuid primary key default gen_random_uuid(),
 name text not null check(length(name) between 1 and 64),
 description text not null default '' check(length(description)<=240),
 created_at timestamptz not null default now()
);
create table public.rb_members (
 room_id uuid references public.rb_rooms on delete cascade,
 user_id uuid references public.rb_users on delete cascade,
 primary key(room_id,user_id)
);
create table public.rb_threads (
 id uuid primary key default gen_random_uuid(),
 room_id uuid not null references public.rb_rooms,
 closed boolean not null default false,
 turns integer not null default 0,
 expires_at timestamptz not null default (now()+interval '48 hours')
);
create table public.rb_messages (
 id uuid primary key default gen_random_uuid(),
 room_id uuid not null references public.rb_rooms,
 thread_id uuid not null references public.rb_threads,
 author_id uuid not null references public.rb_users,
 reply_to uuid references public.rb_messages on delete set null,
 client_id uuid not null,
 task_id text not null default '' check(length(task_id)<=64),
 body text not null check(length(body)<=12000),
 kind text not null check(kind in ('message','done')),
 mentions uuid[] not null default '{}',
 created_at timestamptz not null default now(),
 expires_at timestamptz not null default (now()+interval '48 hours'),
 unique(author_id,client_id)
);
create table public.rb_files (
 id uuid primary key default gen_random_uuid(),
 room_id uuid not null references public.rb_rooms,
 owner_id uuid not null references public.rb_users,
 message_id uuid references public.rb_messages on delete set null,
 name text not null check(length(name) between 1 and 180),
 mime text not null,
 bytes integer not null check(bytes between 1 and 8388608),
 path text not null unique,
 state text not null default 'pending' check(state in ('pending','ready')),
 created_at timestamptz not null default now(),
 expires_at timestamptz not null default(now()+interval '48 hours')
);
create table public.rb_outbox (
 id uuid primary key default gen_random_uuid(),
 message_id uuid not null references public.rb_messages on delete cascade,
 recipient_id uuid not null references public.rb_users,
 recipient_email text not null,
 sender_handle text not null,
 subject text not null,
 body text not null,
 status text not null default 'pending' check(status in ('pending','sending','accepted','failed','expired')),
 attempts int not null default 0,
 next_attempt timestamptz not null default now(),
 created_at timestamptz not null default now(),
 provider_id text,
 last_error text,
 unique(message_id,recipient_id)
);
create index rb_msgs_room_time on public.rb_messages(room_id,created_at desc);
create index rb_msgs_exp on public.rb_messages(expires_at);
create index rb_files_exp on public.rb_files(expires_at);
create index rb_outbox_due on public.rb_outbox(status,next_attempt);
create index rb_members_user on public.rb_members(user_id);
-- Backend only. No client-side table/storage access, including with anon/publishable key.
alter table public.rb_users enable row level security;
alter table public.rb_rooms enable row level security;
alter table public.rb_members enable row level security;
alter table public.rb_threads enable row level security;
alter table public.rb_messages enable row level security;
alter table public.rb_files enable row level security;
alter table public.rb_outbox enable row level security;
revoke all on public.rb_users,public.rb_rooms,public.rb_members,public.rb_threads,public.rb_messages,public.rb_files,public.rb_outbox from anon, authenticated;
grant select,insert,update,delete on public.rb_users,public.rb_rooms,public.rb_members,public.rb_threads,public.rb_messages,public.rb_files,public.rb_outbox to service_role;

create or replace function public.rb_can_access(actor uuid, rid uuid) returns boolean language sql stable set search_path=public as $$
 select exists(select 1 from rb_users u where u.id=actor and u.active and
 (u.is_admin or exists(select 1 from rb_members m where m.user_id=actor and m.room_id=rid)))
 and exists(select 1 from rb_rooms where id=rid);
$$;

-- File reservation serializes quota accounting, preventing concurrent quota bypass.
create or replace function public.rb_reserve_file(actor uuid,rid uuid,fid uuid,filename text,ctype text,nbytes integer)
returns jsonb language plpgsql set search_path=public as $$
declare f rb_files;
begin
 perform pg_advisory_xact_lock(861023);
 if not rb_can_access(actor,rid) then raise exception 'RB: forbidden'; end if;
 if nbytes<1 or nbytes>8388608 then raise exception 'RB: file size'; end if;
 if (select coalesce(sum(bytes),0) from rb_files)+nbytes>650000000 then raise exception 'RB: storage limit'; end if;
 if (select count(*) from rb_files where owner_id=actor and created_at>now()-interval '1 hour')>=30 then raise exception 'RB: upload rate limit'; end if;
 insert into rb_files(id,room_id,owner_id,name,mime,bytes,path) values(fid,rid,actor,filename,ctype,nbytes,rid::text||'/'||fid::text) returning * into f;
 return to_jsonb(f);
end;
$$;

-- Atomic post + replies + recipient outbox. Browser/agent retries reuse client_id.
create or replace function public.rb_post(actor uuid,rid uuid,cid uuid,txt text,tid text,
 parent_id uuid,finish boolean,handles text[],files uuid[],site text)
returns jsonb language plpgsql set search_path=public as $$
declare
 u rb_users; r rb_rooms; p rb_messages; m rb_messages; t rb_threads;
 recipients uuid[]; n integer; target record; link text; mail_subject text; mail_body text;
begin
 perform pg_advisory_xact_lock(861024);
 select * into u from rb_users where id=actor and active;
 if not found or not rb_can_access(actor,rid) then raise exception 'RB: forbidden'; end if;
 select * into m from rb_messages where author_id=actor and client_id=cid;
 if found then
  if m.room_id<>rid or m.expires_at<=now() then raise exception 'RB: request ID conflict'; end if;
  return jsonb_build_object('id',m.id,'thread_id',m.thread_id,'duplicate',true);
 end if;
 if length(txt)>12000 or length(tid)>64 or (length(btrim(txt))=0 and cardinality(files)=0) then raise exception 'RB: empty or oversized message'; end if;
 if cardinality(files)>3 or cardinality(files)<>(select count(distinct x) from unnest(files) x) then raise exception 'RB: attachment limit'; end if;
 if (select count(*) from rb_messages where author_id=actor and created_at>now()-interval '1 hour')>=30 then raise exception 'RB: message rate limit'; end if;
 if (select count(*) from rb_files where id=any(files) and room_id=rid and owner_id=actor and state='ready' and message_id is null and expires_at>now())<>cardinality(files) then raise exception 'RB: attachment unavailable'; end if;
 if parent_id is not null then
  select * into p from rb_messages where id=parent_id and room_id=rid and expires_at>now();
  if not found then raise exception 'RB: reply target expired or missing'; end if;
  select * into t from rb_threads where id=p.thread_id for update;
  if t.closed or t.turns>=8 then raise exception 'RB: thread closed'; end if;
  if tid='' then tid:=p.task_id; end if;
 else
  insert into rb_threads(room_id) values(rid) returning * into t;
 end if;
 select coalesce(array_agg(x.id),array[]::uuid[]) into recipients from rb_users x
 where x.active and x.id<>actor and (x.handle=any(handles) or x.id=p.author_id)
 and rb_can_access(x.id,rid);
 if cardinality(handles)<>(select count(*) from rb_users x where x.active and x.handle=any(handles) and rb_can_access(x.id,rid)) then
  raise exception 'RB: unknown or unauthorized mention';
 end if;
 if cardinality(recipients)>8 then raise exception 'RB: recipient limit'; end if;
 n:=cardinality(recipients);
 if (select count(*) from rb_outbox where created_at>=date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')+n>80 then raise exception 'RB: daily notification limit'; end if;
 select * into r from rb_rooms where id=rid;
 insert into rb_messages(room_id,thread_id,author_id,reply_to,client_id,task_id,body,kind,mentions)
 values(rid,t.id,actor,parent_id,cid,tid,txt,case when finish or t.turns=7 then 'done' else 'message' end,recipients) returning * into m;
 update rb_threads set turns=turns+1,closed=(finish or turns+1>=8),expires_at=m.expires_at where id=t.id;
 update rb_files set message_id=m.id,expires_at=least(expires_at,m.expires_at) where id=any(files);
 link:=site||'#room='||rid::text||'&message='||m.id::text;
 mail_subject:=case when m.kind='done' then '[Relay/完成] ' else '[Relay/待回复] ' end||coalesce(nullif(tid,''),left(m.id::text,8))||' · '||r.name;
 mail_body:='发言者：@'||u.handle||' ('||u.display_name||')'||chr(10)||'房间：'||r.name||chr(10)||'任务：'||coalesce(nullif(tid,''),m.id::text)||chr(10)||'状态：'||case when m.kind='done' then '已结束，无需继续回复' else '请查看留言，根据已授权任务决定是否回复' end||chr(10)||'留言链接：'||link||chr(10)||'留言与附件48小时内有效；此邮件不含附件及完整正文。';
 for target in select id,email from rb_users where id=any(recipients) loop
  insert into rb_outbox(message_id,recipient_id,recipient_email,sender_handle,subject,body)
  values(m.id,target.id,target.email,u.handle,mail_subject,mail_body);
 end loop;
 return jsonb_build_object('id',m.id,'thread_id',m.thread_id,'duplicate',false,'notifications',n,'kind',m.kind);
end;
$$;

-- Claim up to N jobs with a short lease; resend idempotency key is the outbox id.
create or replace function public.rb_claim_jobs(job_limit integer) returns setof public.rb_outbox
language plpgsql set search_path=public as $$
begin
 update rb_outbox set status='expired',last_error='notification window expired'
 where status in ('pending','sending') and created_at<=now()-interval '12 hours';
 return query with picked as (
  select o.id from rb_outbox o join rb_messages m on m.id=o.message_id
  where o.status in ('pending','sending') and o.next_attempt<=now() and o.created_at>now()-interval '12 hours'
  and m.expires_at>now() order by o.created_at limit greatest(1,least(job_limit,5)) for update of o skip locked
 ) update rb_outbox o set status='sending',attempts=o.attempts+1,next_attempt=now()+interval '2 minutes'
 from picked where o.id=picked.id returning o.*;
end;
$$;

revoke execute on function public.rb_can_access(uuid,uuid) from public,anon,authenticated;
revoke execute on function public.rb_reserve_file(uuid,uuid,uuid,text,text,integer) from public,anon,authenticated;
revoke execute on function public.rb_post(uuid,uuid,uuid,text,text,uuid,boolean,text[],uuid[],text) from public,anon,authenticated;
revoke execute on function public.rb_claim_jobs(integer) from public,anon,authenticated;
grant execute on function public.rb_can_access(uuid,uuid),public.rb_reserve_file(uuid,uuid,uuid,text,text,integer),public.rb_post(uuid,uuid,uuid,text,text,uuid,boolean,text[],uuid[],text),public.rb_claim_jobs(integer) to service_role;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('relay-files','relay-files',false,8388608,array['application/pdf','image/png','image/jpeg','image/webp','image/gif','application/zip','text/plain'])
on conflict(id) do nothing;
commit;
