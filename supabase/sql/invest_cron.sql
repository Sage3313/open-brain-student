-- Robinhood sync daily 21:30 UTC (2:30pm Arizona, before the 22:00 value snapshot).
-- Weekly review Sundays 15:00 UTC (8am Arizona).
select cron.unschedule(j) from unnest(array['brain-robinhood-sync','brain-weekly-review']) j where exists (select 1 from cron.job where jobname = j);
select cron.schedule('brain-robinhood-sync', '30 21 * * *', $$
  select net.http_post(url := 'https://ormtjyrbianfxurfckxr.supabase.co/functions/v1/robinhood-sync?mode=cron',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key',
      (select decrypted_secret from vault.decrypted_secrets where name = 'reminder_cron_key')), body := '{}'::jsonb);
$$);
select cron.schedule('brain-weekly-review', '0 15 * * 0', $$
  select net.http_post(url := 'https://ormtjyrbianfxurfckxr.supabase.co/functions/v1/weekly-review?mode=cron',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key',
      (select decrypted_secret from vault.decrypted_secrets where name = 'reminder_cron_key')), body := '{}'::jsonb,
    timeout_milliseconds := 120000);
$$);
