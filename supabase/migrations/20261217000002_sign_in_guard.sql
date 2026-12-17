-- Limit on wrong personal-passcode tries.
--
-- Personal passcodes are six digits and the sign-in screen has no name
-- field, so the team shares one count of tries per hour. The dashboard takes
-- a try before checking a personal passcode and gives it back when the
-- passcode was right; after 10 wrong tries in an hour, personal passcodes
-- pause until the hour is up. The team and admin passcodes are never paused.
--
-- One table with a single row (no names, no addresses, just a time and a
-- count) and one function. Only the dashboard's server can use either.
-- Safe to run more than once.

create table if not exists public.sign_in_guard (
  id smallint primary key default 1 check (id = 1),
  window_start timestamptz not null default now(),
  tries integer not null default 0
);

insert into public.sign_in_guard (id) values (1) on conflict (id) do nothing;

alter table public.sign_in_guard enable row level security;
revoke all on public.sign_in_guard from anon, authenticated;

-- delta 1 takes a try, -1 gives one back. Returns the tries used this hour.
-- The single row is locked while it changes, so tries sent at the same
-- moment are each counted.
create or replace function public.sign_in_try(delta integer) returns integer
language sql
set search_path = ''
as $$
  update public.sign_in_guard
     set window_start = case when window_start < now() - interval '1 hour' then now() else window_start end,
         tries = greatest(0, case when window_start < now() - interval '1 hour' then 0 else tries end + sign(delta)::integer)
   where id = 1
  returning tries;
$$;

revoke all on function public.sign_in_try(integer) from public, anon, authenticated;
grant execute on function public.sign_in_try(integer) to service_role;

-- Make the new function visible to the dashboard straight away.
notify pgrst, 'reload schema';
