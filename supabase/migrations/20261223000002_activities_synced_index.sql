-- Keeps the dashboard's figures current after each sync.
--
-- After a sync, the dashboard reads only the rows saved since its last read
-- ("synced_at"). The activities table had no index on that column, so the
-- database answered by going through the whole table, which hit its time
-- limit ("statement timeout") and left the figures a sync behind ("Figures
-- from … · Updating"). The dashboard now reads changed activities in this
-- index's order (saved time, then id), so the database starts at the cutoff
-- and reads only the rows saved since.
--
-- It changes no data. CONCURRENTLY builds it without blocking the sync or
-- the dashboard; run this statement on its own (not together with other
-- statements, or it fails with "cannot run inside a transaction block").
-- Safe to run more than once. To undo:
--   drop index concurrently if exists public.activities_synced;

create index concurrently if not exists activities_synced
  on public.activities (synced_at, id);
