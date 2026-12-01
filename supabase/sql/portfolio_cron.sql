-- Daily portfolio value snapshot, weekdays 22:00 UTC (3pm Arizona, after US market close).
select cron.unschedule('brain-portfolio-snapshot') where exists (select 1 from cron.job where jobname = 'brain-portfolio-snapshot');
select cron.schedule('brain-portfolio-snapshot', '0 22 * * 1-5', $$
  select net.http_post(
    url := 'https://ormtjyrbianfxurfckxr.supabase.co/functions/v1/portfolio?mode=snapshot',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key',
      (select decrypted_secret from vault.decrypted_secrets where name = 'reminder_cron_key')),
    body := '{}'::jsonb);
$$);
