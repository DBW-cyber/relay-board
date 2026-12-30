-- Optional: run after backend deploy and secret configuration. New dedicated project only.
-- Generate a unique 64 hex RELAY_CRON_SECRET with Node crypto (see README).
-- Use Vault UI to create exactly these 2 secrets (do not paste real secret into GitHub):
-- relay_project_url = https://YOUR_PROJECT.supabase.co (without slash)
-- relay_cron_secret = same secret as Edge Function RELAY_CRON_SECRET
-- Enable pg_cron & pg_net in Database → Extensions first if not enabled.
create extension if not exists pg_cron;
create extension if not exists pg_net;
-- Run once; a named job can be managed/deleted from Supabase Cron dashboard.
select cron.schedule('relay-maintenance-every-minute','* * * * *',
 $job$ select net.http_post(
   url := (select decrypted_secret from vault.decrypted_secrets where name='relay_project_url')||'/functions/v1/relay',
   headers := jsonb_build_object('Content-Type','application/json','X-Relay-Token',
       (select decrypted_secret from vault.decrypted_secrets where name='relay_cron_secret')),
   body := '{"action":"maintenance"}'::jsonb,
   timeout_milliseconds := 55000
 ); $job$);
