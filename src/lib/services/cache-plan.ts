import type { SyncStatus } from "@/lib/data/repository";

// Rules for the per-server copy of the records kept in world.ts.
export const FRESH_MS = 5 * 60_000;
export const MAX_AGE_MS = 30 * 60_000;

/** Latest moment any sync or reconciliation started or finished. */
export function lastDataChange(sync: Pick<SyncStatus, "sources">): number | null {
  let latest: number | null = null;
  for (const s of sync.sources) {
    for (const t of [s.lastAttemptAt, s.lastSuccessAt]) {
      const ms = t ? Date.parse(t) : NaN;
      if (!Number.isNaN(ms) && (latest === null || ms > latest)) latest = ms;
    }
  }
  return latest;
}

/** Latest moment any sync finished successfully (the time pages call "Last sync"). */
export function lastSyncSuccess(sync: Pick<SyncStatus, "sources">): number | null {
  let latest: number | null = null;
  for (const s of sync.sources) {
    const ms = s.lastSuccessAt ? Date.parse(s.lastSuccessAt) : NaN;
    if (!Number.isNaN(ms) && (latest === null || ms > latest)) latest = ms;
  }
  return latest;
}

/**
 * What to do with a cached copy: use it, use it and refresh it, or reload
 * first. A sync since the copy was loaded doesn't make anyone wait: syncs run
 * every 15 minutes in the daytime and reloading takes several seconds, so the
 * copy is shown while a fresh one loads in the background (and each sync
 * pre-loads one when it finishes). Only a copy over 30 minutes old is
 * reloaded first.
 */
export function cachePlan(entryAt: number, now: number, lastChange: number | null): "use" | "use_and_refresh" | "reload" {
  const age = now - entryAt;
  if (age >= MAX_AGE_MS) return "reload";
  if (lastChange !== null && lastChange >= entryAt) return "use_and_refresh";
  if (age < FRESH_MS) return "use";
  return "use_and_refresh";
}


/**
 * How far behind the latest sync activity a shared copy may be and still be
 * used: a sync that is still running, or whose copy is still being saved.
 * Past that, saving copies has evidently stopped working, so the database is
 * read instead.
 */
export const SHARED_GRACE_MS = 20 * 60_000;

/**
 * Whether the shared copy of the records (lib/data/snapshot.ts) can stand in
 * for reading the database: made for the same time window and rules, and not
 * left behind by syncs since. `latest` (the Refresh button): it must be at
 * least as new as the latest successful sync.
 */
export function sharedCopyUsable(
  meta: { since: string; sig: string; at: number },
  want: { key: string; sig: string },
  sync: Pick<SyncStatus, "sources" | "lastSuccessfulSync">,
  latest = false,
): boolean {
  if (meta.since !== want.key || meta.sig !== want.sig) return false;
  if (latest) {
    const last = sync.lastSuccessfulSync ? Date.parse(sync.lastSuccessfulSync) : NaN;
    return Number.isNaN(last) || meta.at >= last;
  }
  const change = lastDataChange(sync);
  return change === null || meta.at >= change - SHARED_GRACE_MS;
}
