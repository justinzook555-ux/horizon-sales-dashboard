-- Row-level security.
--
-- The app's server enforces permissions on every page and API route. These
-- policies enforce the same rules again inside the database, so even a
-- signed-in user calling Supabase directly with their own session can only
-- read what their role allows:
--   admin       everything
--   management  every rep's records
--   rep         only records they own; reference data (roster, targets, rules)
-- Nobody but the server's service role can write synchronized data.

alter table public.product_lines         enable row level security;
alter table public.sales_reps            enable row level security;
alter table public.rep_external_ids      enable row level security;
alter table public.app_users             enable row level security;
alter table public.business_rules        enable row level security;
alter table public.integration_settings  enable row level security;
alter table public.metric_targets        enable row level security;
alter table public.sf_users              enable row level security;
alter table public.sf_leads              enable row level security;
alter table public.sf_opportunities      enable row level security;
alter table public.sf_quotes             enable row level security;
alter table public.activities            enable row level security;
alter table public.sales_transactions    enable row level security;
alter table public.sync_runs             enable row level security;
alter table public.sync_state            enable row level security;
alter table public.integration_tokens    enable row level security;
alter table public.data_quality_reports  enable row level security;
alter table public.audit_log             enable row level security;

-- Helper functions (security definer so they can read app_users under RLS).
create or replace function public.current_app_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.app_users where id = auth.uid() and active
$$;

create or replace function public.current_rep_id() returns text
language sql stable security definer set search_path = public as $$
  select rep_id from public.app_users where id = auth.uid() and active and role = 'rep'
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.current_app_role() = 'admin', false)
$$;

create or replace function public.is_manager() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.current_app_role() in ('admin', 'management'), false)
$$;

create or replace function public.is_app_user() returns boolean
language sql stable security definer set search_path = public as $$
  select public.current_app_role() is not null
$$;

revoke all on function public.current_app_role() from public;
revoke all on function public.current_rep_id() from public;
grant execute on function public.current_app_role(), public.current_rep_id(), public.is_admin(),
  public.is_manager(), public.is_app_user() to authenticated;

-- Reference data: readable by any active user, writable by administrators.
create policy product_lines_read on public.product_lines for select to authenticated using (public.is_app_user());
create policy product_lines_admin on public.product_lines for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy sales_reps_read on public.sales_reps for select to authenticated using (public.is_app_user());
create policy sales_reps_admin on public.sales_reps for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy rep_external_ids_admin on public.rep_external_ids for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy business_rules_read on public.business_rules for select to authenticated using (public.is_app_user());
create policy business_rules_admin on public.business_rules for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy integration_settings_admin on public.integration_settings for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy metric_targets_read on public.metric_targets for select to authenticated using (public.is_app_user());
create policy metric_targets_insert on public.metric_targets for insert to authenticated with check (public.is_admin());
-- Updates are limited further by the history trigger (only ending a record).
create policy metric_targets_update on public.metric_targets for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- Users: everyone can read their own row; administrators manage all.
create policy app_users_self on public.app_users for select to authenticated using (id = auth.uid());
create policy app_users_admin on public.app_users for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Customer-level records: managers read all, reps read only their own.
create policy sf_leads_read on public.sf_leads for select to authenticated
  using (public.is_manager() or owner_id = public.current_rep_id());
create policy sf_opps_read on public.sf_opportunities for select to authenticated
  using (public.is_manager() or owner_id = public.current_rep_id());
create policy sf_quotes_read on public.sf_quotes for select to authenticated
  using (public.is_manager() or exists (
    select 1 from public.sf_opportunities o
    where o.id = sf_quotes.opportunity_id and o.owner_id = public.current_rep_id()));
create policy activities_read on public.activities for select to authenticated
  using (public.is_manager() or owner_id = public.current_rep_id());
create policy sales_txn_read on public.sales_transactions for select to authenticated
  using (public.is_manager() or rep_id = public.current_rep_id());

-- Integration and sync internals: administrators only.
create policy sf_users_admin on public.sf_users for select to authenticated using (public.is_admin());
create policy sync_runs_admin on public.sync_runs for select to authenticated using (public.is_admin());
create policy sync_state_admin on public.sync_state for select to authenticated using (public.is_admin());
create policy dq_admin on public.data_quality_reports for select to authenticated using (public.is_admin());
create policy audit_admin on public.audit_log for select to authenticated using (public.is_admin());
-- integration_tokens: intentionally no policies (service role only).

-- Never expose anything to anonymous visitors.
revoke all on all tables in schema public from anon;
