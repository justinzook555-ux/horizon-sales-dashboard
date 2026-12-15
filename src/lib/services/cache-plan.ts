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

/** What to do with a cached copy: use it, use it and refresh it, or reload first. */
export function cachePlan(entryAt: number, now: number, lastChange: number | null): "use" | "use_and_refresh" | "reload" {
  if (lastChange !== null && lastChange >= entryAt) return "reload";
  const age = now - entryAt;
  if (age < FRESH_MS) return "use";
  if (age < MAX_AGE_MS) return "use_and_refresh";
  return "reload";
}

