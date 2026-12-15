-- 3-D builder flag on leads and opportunities.
--
-- Follow-up compliance treats quotes from the 3-D builder differently: only
-- a phone call counts as follow-up, never an email. Which Salesforce fields
-- mark a 3-D quote is chosen under Settings → Connections & data (Leads and
-- Opportunities sections). Until those fields are set, every record stays
-- false and nothing changes.
--
-- Safe to run more than once.

alter table public.sf_leads add column if not exists is_3d boolean not null default false;
alter table public.sf_opportunities add column if not exists is_3d boolean not null default false;
