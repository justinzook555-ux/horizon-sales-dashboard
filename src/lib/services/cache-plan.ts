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

