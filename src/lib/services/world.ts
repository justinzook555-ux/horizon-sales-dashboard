import "server-only";
import { after } from "next/server";
import { cache } from "react";
import type { BusinessRules } from "@/lib/config/business-rules";
import { getRepository } from "@/lib/data";
import type { DataRepository, SyncStatus } from "@/lib/data/repository";
import type { Dataset, SalesRep } from "@/lib/domain/types";
import { buildContext, type MetricContext } from "@/lib/metrics/context";
import { cachePlan, lastDataChange } from "./cache-plan";
import type { TargetRecord } from "@/lib/metrics/targets";
import { dateKeyInTz, makeKey, parseKey, startOfDayInTz } from "@/lib/time/calendar";

export interface World {
  repo: DataRepository;
  asOf: Date;
  rules: BusinessRules;
  /** Every roster entry, including inactive and excluded (for settings). */
  allReps: SalesRep[];
  targets: TargetRecord[];
  sync: SyncStatus;
  ctx: MetricContext;
  isDemo: boolean;
  /** When the figures on the page were read from the database (live only). */
  figuresAt: Date | null;
  /** True when a refresh was slow or failed and older figures are shown. */
  figuresBehind: boolean;
}

// Per-server cache of the records, so every page view doesn't re-read them
// all from the database (rules in cache-plan.ts).
// - Up to 5 minutes old, and no sync since: used as is.
// - Up to 30 minutes old: used for this view while a fresh copy loads in the
//   background, so the next view is up to date without anyone waiting. This
//   includes a copy loaded before the latest sync.
// - Older: reloaded before the page is shown, but the page waits at most
//   RELOAD_WAIT_MS; if the reload is slower than that, or fails, the older
//   copy is shown (marked as such) while the reload carries on.
// Each scheduled sync pre-loads a fresh copy when it finishes
// (warmDatasetCache). Cleared when an administrator's Sync now finishes or on
// a manual refresh, so they see the new figures straight away.
interface CacheEntry {
  /** When the load began: the records are at least this fresh. */
  at: number;
  key: string;
  data: Dataset;
}
const g = globalThis as unknown as {
  __hzDataset?: CacheEntry;
  __hzLoading?: { key: string; promise: Promise<CacheEntry> };
  __hzContext?: { data: Dataset; sig: string; ctx: MetricContext };
  __hzSync?: { at: number; promise: Promise<SyncStatus> };
};

/** How long a page waits for an overdue reload before showing the older copy. */
export const RELOAD_WAIT_MS = 4_000;
/** How long one read of the sync status is reused (it is shown, not counted). */
export const SYNC_STATUS_REUSE_MS = 15_000;

export function clearDatasetCache() {
  delete g.__hzDataset;
  delete g.__hzLoading;
  delete g.__hzContext;
  delete g.__hzSync;
}

/** Start a load, or join the one already running for the same key. */
function loadDataset(repo: DataRepository, since: Date, key: string): Promise<CacheEntry> {
  if (g.__hzLoading?.key === key) return g.__hzLoading.promise;
  const at = Date.now();
  const promise: Promise<CacheEntry> = repo.getDataset(since).then((data) => {
    const entry = { at, key, data };
    // Skip if a manual refresh cleared the cache while this was loading.
    if (g.__hzLoading?.promise === promise) g.__hzDataset = entry;
    return entry;
  });
  g.__hzLoading = { key, promise };
  const done = () => {
    if (g.__hzLoading?.promise === promise) delete g.__hzLoading;
  };
  promise.then(done, done);
  return promise;
}

interface Figures {
  data: Dataset;
  at: number | null;
  behind: boolean;
}

const pause = (ms: number) =>
  new Promise<null>((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    (t as { unref?: () => void }).unref?.();
  });

async function dataset(repo: DataRepository, since: Date, sync: SyncStatus): Promise<Figures> {
  if (repo.mode !== "live") return { data: await repo.getDataset(since), at: null, behind: false };
  const key = since.toISOString();
  const hit = g.__hzDataset;
  if (hit && hit.key === key) {
    const plan = cachePlan(hit.at, Date.now(), lastDataChange(sync));
    if (plan === "use") return { data: hit.data, at: hit.at, behind: false };
    if (plan === "use_and_refresh") {
      // Runs after the page has been sent.
      after(() => loadDataset(repo, since, key).then(
        () => undefined,
        (e) => console.error("Background refresh of dashboard data failed:", e),
      ));
      return { data: hit.data, at: hit.at, behind: false };
    }
    // Overdue: reload, but don't keep anyone waiting long, and never turn a
    // slow or failed reload into an error page while older figures exist.
    const alreadyLoading = g.__hzLoading?.key === key;
    const load = loadDataset(repo, since, key);
    load.catch((e) => console.error("Reload of dashboard data failed; showing the previous copy:", e));
    if (!alreadyLoading) {
      const got = await Promise.race([load.catch(() => null), pause(RELOAD_WAIT_MS)]);
      if (got) return { data: got.data, at: got.at, behind: false };
    }
    return { data: hit.data, at: hit.at, behind: true };
  }
  const got = await loadDataset(repo, since, key);
  return { data: got.data, at: got.at, behind: false };
}

/**
 * Preparing the records for the measures (buildContext) takes a noticeable
 * moment, so it is done once per copy of the records and reused by every page
 * until the copy, the business rules or the roster change. Only the clock
 * time differs between requests, and buildContext just stores it.
 */
function contextFor(data: Dataset, allReps: SalesRep[], rules: BusinessRules, asOf: Date): MetricContext {
  const sig = JSON.stringify([rules, allReps]);
  const c = g.__hzContext;
  if (c && c.data === data && c.sig === sig) return { ...c.ctx, asOf };
  const ctx = buildContext(data, allReps, rules, asOf);
  if (!data.isDemo) g.__hzContext = { data, sig, ctx };
  return ctx;
}

/** The sync status, read at most once every 15 seconds per server (live only). */
function syncStatus(repo: DataRepository): Promise<SyncStatus> {
  if (repo.mode !== "live") return repo.getSyncStatus();
  const now = Date.now();
  const s = g.__hzSync;
  if (s && now - s.at < SYNC_STATUS_REUSE_MS) return s.promise;
  const promise = repo.getSyncStatus();
  g.__hzSync = { at: now, promise };
  promise.catch(() => {
    if (g.__hzSync?.promise === promise) delete g.__hzSync;
  });
  return promise;
}

/** Enough history for year-over-year comparisons and 12-month charts: from 1 January last year. */
function datasetSince(rules: BusinessRules, asOf: Date): Date {
  const { y } = parseKey(dateKeyInTz(asOf, rules.timezone));
  return startOfDayInTz(makeKey(y - 1, 1, 1), rules.timezone);
}

/**
 * Load a fresh copy of the records into this server's cache, after a sync,
 * so the next page view doesn't wait for it. Never throws.
 */
export async function warmDatasetCache(): Promise<void> {
  try {
    const repo = getRepository();
    if (repo.mode !== "live") return;
    const since = datasetSince(await repo.getRules(), new Date());
    await loadDataset(repo, since, since.toISOString());
  } catch (e) {
    console.error("Could not pre-load dashboard data:", e);
  }
}

/** Load everything needed to compute metrics, once per request. */
export const loadWorld = cache(async (): Promise<World> => {
  const repo = getRepository();
  const asOf = new Date();
  const [rules, allReps, targets, sync] = await Promise.all([repo.getRules(), repo.getReps(), repo.getTargets(), syncStatus(repo)]);
  const since = datasetSince(rules, asOf);
  const figures = await dataset(repo, since, sync);
  const ctx = contextFor(figures.data, allReps, rules, asOf);
  return {
    repo,
    asOf,
    rules,
    allReps,
    targets,
    sync,
    ctx,
    isDemo: figures.data.isDemo,
    figuresAt: figures.at === null ? null : new Date(figures.at),
    figuresBehind: figures.behind,
  };
});
