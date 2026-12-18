-- Keep the Render API awake from Supabase. Run once in the Supabase SQL editor of the project you choose for this
-- (any project works; it only needs pg_cron and pg_net, and it holds no OLOra data). No secrets are stored: /healthz is public.
-- Render free instances sleep after ~15 minutes without traffic, so we ping every 10 minutes.
-- Replace the URL with your API host if it differs.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- remove an older copy so this file can be re-run safely
select cron.unschedule(jobid) from cron.job where jobname = 'olora-keepalive';

select cron.schedule(
  'olora-keepalive',
  '*/10 * * * *',
  $$ select net.http_get(url := 'https://olora-api.onrender.com/healthz', timeout_milliseconds := 20000); $$
);

-- Check it is running:
--   select jobid, jobname, schedule, active from cron.job where jobname = 'olora-keepalive';
--   select status_code, created from net._http_response order by created desc limit 5;   -- expect 200
-- Stop it:
--   select cron.unschedule('olora-keepalive');
