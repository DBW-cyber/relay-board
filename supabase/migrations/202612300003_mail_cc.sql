-- AI-8: Gmail To/Cc. New notifications only; existing pending mail remains To-only.
begin;
alter table public.rb_outbox add column if not exists cc_enabled boolean not null default false;
alter table public.rb_outbox alter column cc_enabled set default true;
alter table public.rb_outbox add column if not exists cc_emails text[] not null default '{}';
alter table public.rb_outbox add column if not exists recipient_count int not null default 1 check (recipient_count >= 1);

-- Share one transaction lock across v1/v2 claimers. Old Apps Script will not
-- claim CC-enabled rows: they wait safely for the v2 script.
create or replace function public.rb_mail_claim_v2(p_limit int default 10, p_script_quota int default 0, p_enable_cc boolean default true)
returns table (id uuid, recipient_email text, subject text, body text, cc_emails text[])
language plpgsql security definer set search_path=public as $$
declare
  job record; copies text[]; cost int; remaining int; batch_limit int; picked int := 0;
  day_start timestamptz := date_trunc('day',now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo';
begin
  perform pg_advisory_xact_lock(861025);
  -- Count claimed recipients (To+Cc), including uncertain/failed sends
  -- conservatively. Existing v1 rows cost one. Never reset quota on retries.
  select greatest(0,80-coalesce(sum(o.recipient_count),0))::int into remaining
    from rb_outbox o where coalesce(o.claimed_at,o.sent_at) >= day_start;
  remaining := least(remaining,greatest(0,least(coalesce(p_script_quota,0),100)));
  batch_limit := greatest(0,least(coalesce(p_limit,0),10));
  if remaining=0 or batch_limit=0 then return; end if;
  for job in
    select o.id as job_id,o.recipient_email as to_email,o.subject as mail_subject,o.body as mail_body,
           o.cc_enabled,m.author_id,m.room_id,u.handle as to_handle
    from rb_outbox o join rb_messages m on m.id=o.message_id
    join rb_users u on u.id=o.recipient_id and u.active and u.email=o.recipient_email
    where o.status='pending' and o.next_attempt<=now()
      and o.created_at>now()-interval '12 hours' and m.expires_at>now()
      and (p_enable_cc or not o.cc_enabled)
      and rb_can_access(u.id,m.room_id)
    order by o.created_at,o.id
    for update of o skip locked
  loop
    copies := '{}'::text[];
    if job.cc_enabled and p_enable_cc then
      select coalesce(array_agg(distinct lower(c.email) order by lower(c.email)),'{}'::text[])
        into copies
        from rb_users c
        where c.active and (c.id=job.author_id or c.is_admin)
          and rb_can_access(c.id,job.room_id)
          and lower(c.email)<>lower(job.to_email)
          and c.email ~ '^[^[:space:]<>@,;]+@[^[:space:]<>@,;]+\.[a-zA-Z0-9.-]+$';
    end if;
    cost := 1+cardinality(copies);
    if cost>remaining then exit; end if; -- keep pending; never partially send envelope
    update rb_outbox o set status='sending',claimed_at=now(),attempts=o.attempts+1,
      cc_emails=copies,recipient_count=cost where o.id=job.job_id;
    id:=job.job_id; recipient_email:=job.to_email; subject:=job.mail_subject;
    body:='主送成员：@'||job.to_handle||chr(10)||
      '抄送仅供留档：只有主送成员处理留言；抄送成员不得自动回帖。'||chr(10)||job.mail_body;
    cc_emails:=copies;
    return next;
    remaining:=remaining-cost; picked:=picked+1;
    exit when remaining<=0 or picked>=batch_limit;
  end loop;
end $$;

create or replace function public.rb_mail_claim(p_limit int default 10,p_script_quota int default 0)
returns table (id uuid, recipient_email text, subject text, body text)
language sql security definer set search_path=public as $$
 select v.id,v.recipient_email,v.subject,v.body
 from rb_mail_claim_v2(p_limit,p_script_quota,false) v
$$;
revoke execute on function public.rb_mail_claim_v2(int,int,boolean) from public,anon,authenticated;
grant execute on function public.rb_mail_claim_v2(int,int,boolean) to service_role;
revoke execute on function public.rb_mail_claim(int,int) from public,anon,authenticated;
grant execute on function public.rb_mail_claim(int,int) to service_role;
commit;
