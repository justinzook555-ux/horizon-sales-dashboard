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
}

// Per-server cache of the records, so every page view doesn't re-read them
// all from the database.
// - Up to 5 minutes old: used as is.
// - 5 to 30 minutes old: used for this view while a fresh copy loads in the
//   background, so the next view is up to date without anyone waiting.
// - Older, or a sync has started since it was loaded: reloaded before the
//   page is shown, so figures never lag behind a sync.
// Cleared by a manual refresh.
interface CacheEntry {
  /** When the load began: the records are at least this fresh. */
  at: number;
  key: string;
  data: Dataset;
}
const g = globalThis as unknown as { __hzDataset?: CacheEntry; __hzLoading?: { key: string; promise: Promise<CacheEntry> } };

export function clearDatasetCache() {
  delete g.__hzDataset;
  delete g.__hzLoading;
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

async function dataset(repo: DataRepository, since: Date, sync: SyncStatus): Promise<Dataset> {
  if (repo.mode !== "live") return repo.getDataset(since);
  const key = since.toISOString();
  const hit = g.__hzDataset;
  if (hit && hit.key === key) {
    const plan = cachePlan(hit.at, Date.now(), lastDataChange(sync));
    if (plan === "use") return hit.data;
    if (plan === "use_and_refresh") {
      // Runs after the page has been sent.
      after(() => loadDataset(repo, since, key).then(
        () => undefined,
        () => undefined,
      ));
      return hit.data;
    }
  }
  return (await loadDataset(repo, since, key)).data;
}

/** Load everything needed to compute metrics, once per request. */
export const loadWorld = cache(async (): Promise<World> => {
  const repo = getRepository();
  const asOf = new Date();
  const [rules, allReps, targets, sync] = await Promise.all([repo.getRules(), repo.getReps(), repo.getTargets(), repo.getSyncStatus()]);
  // Enough history for year-over-year comparisons and 12-month charts.
  const { y } = parseKey(dateKeyInTz(asOf, rules.timezone));
  const since = startOfDayInTz(makeKey(y - 1, 1, 1), rules.timezone);
  const data = await dataset(repo, since, sync);
  const ctx = buildContext(data, allReps, rules, asOf);
  return { repo, asOf, rules, allReps, targets, sync, ctx, isDemo: data.isDemo };
});
