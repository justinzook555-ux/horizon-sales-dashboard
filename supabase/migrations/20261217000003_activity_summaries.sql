-- One-sentence summaries of the last email (or logged call notes) with a
-- customer, shown on the Action Center's "Last email" line.
--
-- The dashboard reads the email's text from Salesforce (read-only), asks
-- Claude for one plain sentence, and keeps only that sentence here: the
-- email itself is never stored. Each email is summarized once.
--
-- status:
--   pending  - being summarized right now (claimed by one server)
--   done     - summary is the sentence to show
--   no_text  - Salesforce had no text to summarize (subject line is shown)
--   failed   - couldn't be summarized; tried again later, a few times at most
--
-- Only the dashboard's server can read or write this table.
-- Safe to run more than once.

create table if not exists public.activity_summaries (
  activity_id text primary key,
  status text not null check (status in ('pending', 'done', 'no_text', 'failed')),
  summary text,
  model text,
  attempts integer not null default 1,
  updated_at timestamptz not null default now()
);

alter table public.activity_summaries enable row level security;
revoke all on public.activity_summaries from anon, authenticated;
grant all on public.activity_summaries to service_role;

-- Make the new table visible to the dashboard straight away.
notify pgrst, 'reload schema';
