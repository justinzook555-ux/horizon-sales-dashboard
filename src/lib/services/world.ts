import "server-only";
import { cache } from "react";
import type { BusinessRules } from "@/lib/config/business-rules";
import { getRepository } from "@/lib/data";
import type { DataRepository, SyncStatus } from "@/lib/data/repository";
import type { Dataset, SalesRep } from "@/lib/domain/types";
import { buildContext, type MetricContext } from "@/lib/metrics/context";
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

// Short-lived per-instance cache so every page view doesn't re-read every
// record from the database (data syncs every 30 minutes at most). Cleared by
// a manual refresh.
const TTL_MS = 5 * 60_000;
const g = globalThis as unknown as { __hzDataset?: { at: number; key: string; data: Dataset } };

export function clearDatasetCache() {
  delete g.__hzDataset;
}

async function dataset(repo: DataRepository, since: Date): Promise<Dataset> {
  const key = `${repo.mode}|${since.toISOString()}`;
  const hit = g.__hzDataset;
  if (repo.mode === "live" && hit && hit.key === key && Date.now() - hit.at < TTL_MS) return hit.data;
  const data = await repo.getDataset(since);
  if (repo.mode === "live") g.__hzDataset = { at: Date.now(), key, data };
  return data;
}

/** Load everything needed to compute metrics, once per request. */
export const loadWorld = cache(async (): Promise<World> => {
  const repo = getRepository();
  const asOf = new Date();
  const [rules, allReps, targets, sync] = await Promise.all([repo.getRules(), repo.getReps(), repo.getTargets(), repo.getSyncStatus()]);
  // Enough history for year-over-year comparisons and 12-month charts.
  const { y } = parseKey(dateKeyInTz(asOf, rules.timezone));
  const since = startOfDayInTz(makeKey(y - 1, 1, 1), rules.timezone);
  const data = await dataset(repo, since);
  const ctx = buildContext(data, allReps, rules, asOf);
  return { repo, asOf, rules, allReps, targets, sync, ctx, isDemo: data.isDemo };
});
