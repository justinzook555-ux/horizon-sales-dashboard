-- Daytime data refresh, started by Supabase's own scheduler (pg_cron).
--
-- Run this ONCE in Supabase → SQL Editor → New query → Run. Running it again
-- is safe: it replaces the job instead of adding a second one.
--
-- Every 15 minutes on weekdays, 11:00–23:45 UTC (about 7 am–7 pm Eastern in
-- summer, 6 am–6 pm in winter), it asks the dashboard to sync Salesforce and
-- QuickBooks. No secret is needed: the dashboard only starts a sync that is
-- due by its schedule (see src/lib/integrations/daytime.ts).
--
-- Keep the schedule in step with src/lib/integrations/schedule.ts. If the
-- dashboard's address changes, change both addresses below and run it again.
--
-- To check it: Supabase → Integrations → Cron → Jobs shows
-- "dashboard-daytime-sync" and its recent runs; the dashboard shows
-- "Daytime refresh: Last started …" in Settings → Connections & data.
-- To stop it: select cron.unschedule('dashboard-daytime-sync');

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'dashboard-daytime-sync',
  '*/15 11-23 * * 1-5',
  $$
    select
      net.http_get(url := 'https://horizon-sales-dashboard.vercel.app/api/cron/daytime?source=salesforce', timeout_milliseconds := 20000),
      net.http_get(url := 'https://horizon-sales-dashboard.vercel.app/api/cron/daytime?source=quickbooks', timeout_milliseconds := 20000);
  $$
);
