-- Phone numbers on leads and opportunities, for matching calls by number.
--
-- RingCentral sometimes logs a call in Salesforce with no lead, contact or
-- opportunity attached. The dashboard can still credit such a call when the
-- number dialed (or the caller's number) belongs to exactly one customer.
-- These columns hold each lead's and each opportunity's customer phone
-- numbers as 10 digits (Lead Phone and Mobile; the opportunity's Account
-- Phone and Contact Phone and Mobile). The sync fills them; until this has
-- been run, nothing is matched and nothing else changes.
--
-- Also adds the 3-D builder flag from 20261215000001_three_d_builder.sql, in
-- case that update hasn't been run yet. Safe to run more than once.

alter table public.sf_leads add column if not exists phones text[] not null default '{}';
alter table public.sf_opportunities add column if not exists phones text[] not null default '{}';

alter table public.sf_leads add column if not exists is_3d boolean not null default false;
alter table public.sf_opportunities add column if not exists is_3d boolean not null default false;

-- Make the new columns visible to the dashboard straight away.
notify pgrst, 'reload schema';
