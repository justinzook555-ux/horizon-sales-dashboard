-- Action Center daily checklist and personal passcodes.
--
-- Three new tables, all in this application's own database. Nothing here is
-- ever written to Salesforce, and the performance scores never read them.
--
--   action_tasks        where each checklist item stands now: open,
--                       postponed, completed (proved by the data, or
--                       explained by the salesperson), reopened, closed.
--   action_task_events  the permanent history: every check-off,
--                       explanation, postponement and management decision,
--                       with who did it and when. Entries can never be
--                       changed or deleted, by anyone.
--   rep_passcodes       each salesperson's personal passcode, stored only as
--                       a salted hash (the passcode itself is never kept).
--
-- Only the dashboard's server can read or write these tables (row-level
-- security on, no policies for the public key). Safe to run more than once.

create table if not exists public.action_tasks (
  key text primary key,
  rep_id text not null,
  action text not null check (action in ('first_contact', 'return_call', 'follow_up', 'conversation', 'check_in')),
  milestone text,
  record_type text not null,
  record_id text not null,
  customer_name text not null,
  title text not null,
  detail text not null default '',
  due_at timestamptz,
  first_seen_at timestamptz not null default now(),
  state text not null check (state in ('open', 'snoozed', 'done', 'reopened', 'clarification', 'closed')),
  verification text check (verification in ('verified', 'manual')),
  auto_detected boolean not null default false,
  review text check (review in ('pending', 'pending_sync', 'clarified', 'approved', 'verified_later')),
  evidence jsonb,
  completed_at timestamptz,
  completed_by text,
  completed_by_name text,
  reason text,
  explanation text,
  snooze_until date,
  snooze_count integer not null default 0,
  snooze_reason text,
  snooze_acknowledged integer not null default 0,
  verify_note text,
  manager_note text,
  closed_reason text,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);

create index if not exists action_tasks_rep_state on public.action_tasks (rep_id, state);
create index if not exists action_tasks_active on public.action_tasks (state) where state <> 'done' and state <> 'closed';
create index if not exists action_tasks_review on public.action_tasks (review) where review in ('pending', 'pending_sync', 'clarified');
create index if not exists action_tasks_completed on public.action_tasks (completed_at desc) where completed_at is not null;

create table if not exists public.action_task_events (
  id bigint generated always as identity primary key,
  task_key text not null references public.action_tasks (key),
  rep_id text not null,
  at timestamptz not null default now(),
  actor_id text not null,
  actor_name text not null,
  actor_role text not null,
  type text not null,
  reason text,
  body text,
  snooze_until date,
  evidence jsonb
);

create index if not exists action_task_events_recent on public.action_task_events (at desc);
create index if not exists action_task_events_task on public.action_task_events (task_key, at);
create index if not exists action_task_events_rep on public.action_task_events (rep_id, at desc);

-- The history is permanent: refuse every change and removal, whoever asks.
create or replace function public.action_history_is_permanent() returns trigger
language plpgsql as $$
begin
  raise exception 'Action Center history is permanent: entries cannot be changed or deleted.';
end
$$;

drop trigger if exists action_task_events_permanent on public.action_task_events;
create trigger action_task_events_permanent before update or delete on public.action_task_events
  for each row execute function public.action_history_is_permanent();
drop trigger if exists action_task_events_no_truncate on public.action_task_events;
create trigger action_task_events_no_truncate before truncate on public.action_task_events
  for each statement execute function public.action_history_is_permanent();

-- Checklist items are never deleted either (they move to "closed").
drop trigger if exists action_tasks_permanent on public.action_tasks;
create trigger action_tasks_permanent before delete on public.action_tasks
  for each row execute function public.action_history_is_permanent();
drop trigger if exists action_tasks_no_truncate on public.action_tasks;
create trigger action_tasks_no_truncate before truncate on public.action_tasks
  for each statement execute function public.action_history_is_permanent();

create table if not exists public.rep_passcodes (
  rep_id text primary key,
  salt text not null,
  hash text not null,
  -- Goes up every time the passcode is created or reset, so older devices
  -- are signed out. Never reused, even after a passcode is turned off.
  version bigint not null default 1,
  set_at timestamptz not null default now(),
  set_by text not null
);

alter table public.action_tasks enable row level security;
alter table public.action_task_events enable row level security;
alter table public.rep_passcodes enable row level security;
revoke all on public.action_tasks, public.action_task_events, public.rep_passcodes from anon, authenticated;

-- Make the new tables visible to the dashboard straight away.
notify pgrst, 'reload schema';
