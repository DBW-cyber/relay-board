-- Relay Board: Gmail mailer support (AI-8 Gmail plan, 2026-12-30, rev. Dots review)
-- Run once in the Supabase SQL Editor. All functions are service_role only.

alter table public.rb_outbox
  add column if not exists claimed_at timestamptz,
  add column if not exists sent_at timestamptz;

alter table public.rb_outbox drop constraint if exists rb_outbox_status_check;
alter table public.rb_outbox add constraint rb_outbox_status_check
  check (status in ('pending','sending','accepted','failed','expired','needs_check'));

-- Atomically claim notifications for the Gmail mailer.
-- Per-claim count = min(p_limit, 80 - used_today, p_script_quota), where
-- used_today counts today's (JST) accepted+sending+needs_check rows, so a
-- claim itself reserves quota. Recipients are re-validated at claim time
-- (active user, email unchanged, still has room access, message unexpired).
create or replace function public.rb_mail_claim(p_limit int default 10, p_script_quota int default 0)
returns table (id uuid, recipient_email text, subject text, body text)
language plpgsql security definer set search_path = public as $$
declare
  day_start timestamptz := (date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo');
  used int;
  allowed int;
begin
  select count(*) into used
    from public.rb_outbox o
   where o.status in ('accepted','sending','needs_check')
     and coalesce(o.sent_at, o.claimed_at, o.created_at) >= day_start;
  allowed := least(greatest(1, least(p_limit, 10)), 80 - used, greatest(0, least(p_script_quota, 100)));
  if allowed <= 0 then return; end if;
  return query
  with picked as (
    select o.id
    from public.rb_outbox o
    join public.rb_messages m on m.id = o.message_id
    join public.rb_users u on u.id = o.recipient_id and u.active and u.email = o.recipient_email
    where o.status = 'pending'
      and o.next_attempt <= now()
      and o.created_at > now() - interval '12 hours'
      and m.expires_at > now()
      and (u.is_admin or exists (select 1 from public.rb_members mem
                                 where mem.room_id = m.room_id and mem.user_id = u.id))
    order by o.created_at asc
    limit allowed
    for update of o skip locked
  )
  update public.rb_outbox o
     set status = 'sending', claimed_at = now(), attempts = o.attempts + 1
    from picked
   where o.id = picked.id
  returning o.id, o.recipient_email, o.subject, o.body;
end $$;

-- Idempotent ack: only a 'sending' row transitions; a repeat ack returns the
-- current status unchanged. Returns null when the id does not exist.
create or replace function public.rb_mail_ack(p_id uuid, p_ok boolean, p_error text default null)
returns text
language plpgsql security definer set search_path = public as $$
declare st text;
begin
  select status into st from public.rb_outbox where id = p_id;
  if not found then return null; end if;
  if st = 'sending' then
    update public.rb_outbox
       set status = case when p_ok then 'accepted' else 'failed' end,
           sent_at = case when p_ok then now() else sent_at end,
           provider_id = 'gmail-apps-script',
           last_error = p_error
     where id = p_id;
    select status into st from public.rb_outbox where id = p_id;
  end if;
  return st;
end $$;

-- A row stuck in 'sending' over 15 minutes: the send may have happened but
-- the ack was lost -> needs_check for human review, never auto-resent.
create or replace function public.rb_mail_reap_stale()
returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.rb_outbox
     set status = 'needs_check',
         last_error = coalesce(last_error, 'ack timeout: send outcome unknown')
   where status = 'sending' and claimed_at < now() - interval '15 minutes';
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function public.rb_mail_claim(int,int) from public, anon, authenticated;
revoke execute on function public.rb_mail_ack(uuid,boolean,text) from public, anon, authenticated;
revoke execute on function public.rb_mail_reap_stale() from public, anon, authenticated;
grant execute on function public.rb_mail_claim(int,int), public.rb_mail_ack(uuid,boolean,text), public.rb_mail_reap_stale() to service_role;
