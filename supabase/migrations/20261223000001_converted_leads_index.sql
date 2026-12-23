-- Speeds up the sync's "Linking messages of converted leads" step.
--
-- After reading Sequence History, the sync looks up the converted leads
-- saved since its last pass, to link their sequence messages to the
-- opportunity each lead became. Without an index on those columns, the
-- database has to look through every lead to answer. That is the most
-- likely cause of the sequence step failing with the database's time limit
-- ("statement timeout"). This index holds only converted leads, in the order
-- the sync now reads them.
--
-- It changes no data. CONCURRENTLY builds it without blocking the sync or
-- the dashboard; run this statement on its own (not together with other
-- statements, or it fails with "cannot run inside a transaction block").
-- Safe to run more than once. To undo:
--   drop index concurrently if exists public.sf_leads_converted_synced;

create index concurrently if not exists sf_leads_converted_synced
  on public.sf_leads (synced_at, id)
  where is_converted;
