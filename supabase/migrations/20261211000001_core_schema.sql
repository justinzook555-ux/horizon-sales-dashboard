-- Horizon Sales Performance Dashboard: core schema
--
-- Raw records from Salesforce / QuickBooks are stored in normalized form so
-- the dashboard never has to call those systems when someone opens a page.
-- Only the server (service role) writes these tables; see the RLS migration.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Reference data
-- ---------------------------------------------------------------------------

create table public.product_lines (
  name        text primary key,
  sort_order  int not null default 0,
  active      boolean not null default true
);

-- Reporting roster. Identified by Salesforce User Id (15 or 18 characters).
create table public.sales_reps (
  id             text primary key check (id ~ '^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$'),
  name           text not null,
  email          text,
  -- Ordered: the first entry is the rep's primary product line.
  product_lines  text[] not null default '{}',
  active         boolean not null default true,
  -- Permanently excluded from every report (e.g. Mark Zook, Nicole Bucala).
  excluded       boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- How a rep is identified in other systems (e.g. the QuickBooks "Sales Rep" value).
create table public.rep_external_ids (
  source        text not null check (source in ('quickbooks')),
  external_key  text not null,
  rep_id        text not null references public.sales_reps(id) on delete cascade,
  primary key (source, external_key)
);

-- People who can sign in. Linked 1:1 to Supabase Auth users.
create table public.app_users (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text not null,
  name        text not null default '',
  role        text not null check (role in ('admin', 'management', 'rep')),
  -- Required for reps to see their own dashboard; null until mapped.
  rep_id      text references public.sales_reps(id) on delete set null,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Single row holding the configurable business rules (JSON validated by the app).
create table public.business_rules (
  id          int primary key default 1 check (id = 1),
  rules       jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  text
);

-- Integration switches that are not business rules.
create table public.integration_settings (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  text
);

-- ---------------------------------------------------------------------------
-- Targets and benchmarks (append-only history)
-- ---------------------------------------------------------------------------

create table public.metric_targets (
  id              uuid primary key default gen_random_uuid(),
  measure         text not null,
  scope           text not null check (scope in ('company', 'product_line', 'rep')),
  scope_id        text,
  kind            text not null check (kind in ('target', 'benchmark')),
  status          text not null check (status in ('proposed', 'provisional', 'approved', 'unverified', 'verified')),
  value           numeric not null,
  effective_from  date not null,
  effective_to    date,
  source          text not null,
  notes           text,
  created_at      timestamptz not null default now(),
  created_by      text,
  check (effective_to is null or effective_to >= effective_from),
  check ((scope = 'company' and scope_id is null) or (scope <> 'company' and scope_id is not null)),
  check ((kind = 'target' and status in ('proposed', 'provisional', 'approved'))
      or (kind = 'benchmark' and status in ('unverified', 'verified')))
);
create index metric_targets_lookup on public.metric_targets (measure, scope, scope_id, effective_from);

-- History protection: a target can only be ENDED (effective_to set), never
-- edited or deleted. Changing a value or approving a target means adding a
-- new record, so past periods keep being judged against what applied then.
create or replace function public.metric_targets_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Targets are kept as history and cannot be deleted. End them instead.';
  end if;
  if (new.measure, new.scope, new.scope_id, new.kind, new.status, new.value, new.effective_from,
      new.source, new.notes, new.created_at, new.created_by)
     is distinct from
     (old.measure, old.scope, old.scope_id, old.kind, old.status, old.value, old.effective_from,
      old.source, old.notes, old.created_at, old.created_by) then
    raise exception 'Targets are history: add a new record instead of editing this one.';
  end if;
  if old.effective_to is not null and new.effective_to is distinct from old.effective_to
     and new.effective_to > old.effective_to then
    raise exception 'An ended target cannot be re-opened.';
  end if;
  return new;
end $$;

create trigger metric_targets_guard
  before update or delete on public.metric_targets
  for each row execute function public.metric_targets_guard();

-- ---------------------------------------------------------------------------
-- Synchronized source records (normalized)
-- ---------------------------------------------------------------------------

create table public.sf_users (
  id               text primary key,
  name             text,
  email            text,
  is_active        boolean,
  system_modstamp  timestamptz,
  synced_at        timestamptz not null default now()
);

create table public.sf_leads (
  id                        text primary key,
  owner_id                  text not null,
  created_at                timestamptz not null,
  name                      text,
  product_line              text,
  status                    text,
  is_converted              boolean not null default false,
  converted_opportunity_id  text,
  converted_contact_id      text,
  converted_account_id      text,
  is_deleted                boolean not null default false,
  system_modstamp           timestamptz,
  synced_at                 timestamptz not null default now()
);
create index sf_leads_owner_created on public.sf_leads (owner_id, created_at);
create index sf_leads_created on public.sf_leads (created_at);

create table public.sf_opportunities (
  id               text primary key,
  owner_id         text not null,
  name             text,
  account_id       text,
  account_name     text,
  contact_id       text,
  lead_id          text,
  product_line     text,
  stage            text,
  is_closed        boolean not null default false,
  is_won           boolean not null default false,
  closed_at        timestamptz,
  close_date       date,
  created_at       timestamptz not null,
  amount           numeric(14, 2),
  is_deleted       boolean not null default false,
  system_modstamp  timestamptz,
  synced_at        timestamptz not null default now()
);
create index sf_opps_owner on public.sf_opportunities (owner_id, created_at);
create index sf_opps_closed on public.sf_opportunities (closed_at);

create table public.sf_quotes (
  id               text primary key,
  opportunity_id   text not null,
  created_at       timestamptz not null,
  sent_at          timestamptz,
  amount           numeric(14, 2),
  status           text,
  name             text,
  is_deleted       boolean not null default false,
  system_modstamp  timestamptz,
  synced_at        timestamptz not null default now()
);
create index sf_quotes_opp on public.sf_quotes (opportunity_id);
create index sf_quotes_created on public.sf_quotes (created_at);

-- Calls (RingCentral via Salesforce Tasks), emails and logged conversations.
create table public.activities (
  id                 text primary key,
  source             text not null,
  owner_id           text not null,
  occurred_at        timestamptz not null,
  kind               text not null check (kind in ('call', 'email_outbound', 'email_inbound', 'conversation', 'other')),
  lead_id            text,
  opportunity_id     text,
  contact_id         text,
  account_id         text,
  direction          text check (direction in ('inbound', 'outbound')),
  result             text check (result in ('connected', 'missed', 'voicemail', 'unknown')),
  duration_seconds   int,
  call_key           text,
  phone_number       text,
  is_automated       boolean not null default false,
  is_administrative  boolean not null default false,
  subject            text,
  is_deleted         boolean not null default false,
  system_modstamp    timestamptz,
  synced_at          timestamptz not null default now()
);
create index activities_owner_time on public.activities (owner_id, occurred_at);
create index activities_time on public.activities (occurred_at);
create index activities_opp on public.activities (opportunity_id);
create index activities_lead on public.activities (lead_id);
create index activities_contact on public.activities (contact_id);
create index activities_account on public.activities (account_id);
create index activities_call_key on public.activities (call_key);

-- Official sales from QuickBooks: one row per invoice / sales receipt / credit.
create table public.sales_transactions (
  id              text primary key,
  source          text not null check (source in ('quickbooks')),
  rep_id          text,
  -- The raw value QuickBooks uses for the rep (kept even if not yet mapped).
  rep_key         text,
  deal_key        text not null,
  txn_date        date not null,
  txn_type        text not null,
  doc_number      text,
  amount          numeric(14, 2) not null,
  customer_name   text,
  product_line    text,
  opportunity_id  text,
  is_deleted      boolean not null default false,
  last_updated    timestamptz,
  synced_at       timestamptz not null default now()
);
create index sales_txn_rep_date on public.sales_transactions (rep_id, txn_date);
create index sales_txn_deal on public.sales_transactions (deal_key);

-- ---------------------------------------------------------------------------
-- Synchronization bookkeeping
-- ---------------------------------------------------------------------------

create table public.sync_runs (
  id               uuid primary key default gen_random_uuid(),
  source           text not null check (source in ('salesforce', 'quickbooks', 'reconcile')),
  job              text not null,
  status           text not null check (status in ('running', 'success', 'partial', 'failed', 'blocked')),
  started_at       timestamptz not null default now(),
  finished_at      timestamptz,
  records_read     int not null default 0,
  records_written  int not null default 0,
  message          text,
  details          jsonb
);
create index sync_runs_recent on public.sync_runs (source, started_at desc);

-- Incremental sync high-water marks per object.
create table public.sync_state (
  source      text not null,
  object      text not null,
  watermark   timestamptz,
  updated_at  timestamptz not null default now(),
  primary key (source, object)
);

-- OAuth tokens (encrypted by the app before storage). No RLS policies:
-- only the server's service role can read or write this table.
create table public.integration_tokens (
  provider            text primary key,
  realm_id            text,
  access_token_enc    text,
  refresh_token_enc   text,
  access_expires_at   timestamptz,
  refresh_expires_at  timestamptz,
  updated_at          timestamptz not null default now()
);

create table public.data_quality_reports (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  report      jsonb not null
);

create table public.audit_log (
  id      bigserial primary key,
  at      timestamptz not null default now(),
  actor   text not null,
  action  text not null,
  detail  text not null default ''
);
create index audit_log_recent on public.audit_log (at desc);

-- Keep updated_at current.
create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

create trigger sales_reps_touch before update on public.sales_reps
  for each row execute function public.touch_updated_at();
create trigger app_users_touch before update on public.app_users
  for each row execute function public.touch_updated_at();
