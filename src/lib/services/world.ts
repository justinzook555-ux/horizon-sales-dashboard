import "server-only";
import { after } from "next/server";
import { cache } from "react";
import type { BusinessRules } from "@/lib/config/business-rules";
import { getRepository } from "@/lib/data";
import type { DataRepository, SyncStatus } from "@/lib/data/repository";
import type { ChecklistOutcome } from "@/lib/data/checklist-types";
import type { Dataset, SalesRep } from "@/lib/domain/types";
import { buildContext, type MetricContext } from "@/lib/metrics/context";
import { SNAPSHOT_VERSION, snapshotSig } from "@/lib/data/snapshot";
import { readSharedCopy, readSharedMeta, writeSharedCopy } from "@/lib/data/supabase/snapshot-store";
import { MAX_AGE_MS, cachePlan, lastDataChange, lastSyncSuccess, sharedCopyUsable } from "./cache-plan";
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
  /** How this page got its records (shown to administrators, to see where time goes). */
  load: LoadInfo;
}

/** How one page view got its records. */
export interface LoadInfo {
  /** How long the page waited for the records and their preparation. */
  ms: number;
  /** The first page this server has shown since it started (and it wasn't woken up first). */
  newServer: boolean;
  /** Where the records came from: this server's memory, the shared copy, or the database. */
  from: "memory" | "shared" | "database" | "demo";
}

// Per-server cache of the records, so every page view doesn't re-read them
// (rules in cache-plan.ts).
// - Up to 5 minutes old, and no sync since: used as is.
// - Up to 30 minutes old: used for this view while a fresh copy loads in the
//   background, so the next view is up to date without anyone waiting. This
//   includes a copy loaded before the latest sync.
// - Older: reloaded before the page is shown, but the page waits at most
//   RELOAD_WAIT_MS; if the reload is slower than that, or fails, the older
//   copy is shown (marked as such) while the reload carries on.
//
// Where a load gets the records: from the shared copy (lib/data/snapshot.ts)
// when it is up to date, which is one download instead of ~170 database
// reads; otherwise from the database, and then this server shares what it
// read. Each sync saves a fresh shared copy as it finishes
// (warmDatasetCache), so a server starting up normally never reads the
// database at all.
interface CacheEntry {
  /** When the database read behind it began: the records are at least this fresh. */
  at: number;
  key: string;
  /** The rules the records were read with (snapshotSig). */
  sig: string;
  data: Dataset;
  /** Where this server got them. */
  from: "shared" | "database";
}
/** What the next load must use: the database (records changed outside a sync), or a copy at least as new as the latest sync (Refresh). */
type Requirement = "database" | "latest";
const g = globalThis as unknown as {
  __hzDataset?: CacheEntry;
  __hzLoading?: { key: string; promise: Promise<CacheEntry> };
  __hzContext?: { data: Dataset; sig: string; ctx: MetricContext };
  __hzSync?: { at: number; promise: Promise<SyncStatus> };
  __hzRequire?: Requirement;
  /** When this server last looked for a newer shared copy. */
  __hzLookedAt?: number;
  /** The stored Action Center items ("Action items done"), with when their read began. */
  __hzOutcomes?: { at: number; since: string; promise: Promise<ChecklistOutcome[] | null>; refreshingAt?: number };
  /** When this server last brought the stored Action Center items up to date. */
  __hzReconciledAt?: number;
  /** Set once this server has shown a page or answered a wake-up call (so a page after a wake-up doesn't count as a new server's). */
  __hzServed?: boolean;
};

/** How long a page waits for an overdue reload before showing the older copy. */
export const RELOAD_WAIT_MS = 4_000;
/** How long one read of the sync status is reused (it is shown, not counted). */
export const SYNC_STATUS_REUSE_MS = 15_000;
/** A server looks for a newer shared copy at most this often (a small request each time). */
export const SHARED_LOOK_EVERY_MS = 60_000;
/** A server re-reads the stored Action Center items at most this often, unless a change on it says to sooner. */
export const OUTCOMES_REUSE_MS = 60_000;
/** A background re-read of those items that hasn't finished after this long is treated as lost, and another starts. */
const OUTCOMES_REFRESH_GIVE_UP_MS = 2 * 60_000;
/** Without anyone opening the Action Center, a server brings its stored items up to date at most this often. */
export const RECONCILE_EVERY_MS = 5 * 60_000;

/** Forget this server's copy of the stored Action Center items (after a check-off, an approval or a reconcile). */
export function forgetChecklistOutcomes() {
  delete g.__hzOutcomes;
}

/** Note that the stored Action Center items were just brought up to date on this server. */
export function noteChecklistReconciled() {
  g.__hzReconciledAt = Date.now();
}

/**
 * Forget this server's copy. By default (the Refresh button) the next view
 * uses a copy at least as new as the latest sync; with "database" (records
 * changed outside a sync), it reads the database and shares the result.
 */
export function clearDatasetCache(require: Requirement = "latest") {
  delete g.__hzDataset;
  delete g.__hzLoading;
  delete g.__hzContext;
  delete g.__hzSync;
  delete g.__hzLookedAt;
  delete g.__hzOutcomes;
  delete g.__hzReconciledAt;
  if (g.__hzRequire !== "database") g.__hzRequire = require;
}

/** Run a job after the reply is sent; outside a request (or if that isn't possible), just start it. */
function afterReply(job: () => Promise<unknown>) {
  try {
    after(job);
  } catch {
    void job();
  }
}

/** Save a copy for the other servers. Never throws. */
async function share(entry: CacheEntry): Promise<boolean> {
  try {
    await writeSharedCopy({ v: SNAPSHOT_VERSION, at: entry.at, since: entry.key, sig: entry.sig }, entry.data);
    return true;
  } catch (e) {
    console.error("Could not save the shared copy of the dashboard records:", e);
    return false;
  }
}

/**
 * The shared copy, if it can stand in for the database and is newer than
 * this server's own. When this server already has a copy, a few-byte
 * description is checked first and the records are only downloaded if they
 * are newer. `null` means: read the database.
 */
async function fromSharedCopy(key: string, sig: string, sync: SyncStatus, latest: boolean): Promise<CacheEntry | null> {
  const want = { key, sig };
  const own = g.__hzDataset && g.__hzDataset.key === key && g.__hzDataset.sig === sig ? g.__hzDataset : undefined;
  const now = Date.now();
  const change = lastDataChange(sync);
  // This server's own copy: still allowed (the same rule as a shared copy), and
  // whether it is current (nothing synced since, and not past the age at
  // which the database is checked again anyway).
  const ownOk = own !== undefined && sharedCopyUsable({ since: own.key, sig: own.sig, at: own.at }, want, sync, latest);
  const ownCurrent = ownOk && (change === null || own.at >= change) && now - own.at < MAX_AGE_MS;
  try {
    if (own) {
      if (!latest && ownOk && g.__hzLookedAt !== undefined && now - g.__hzLookedAt < SHARED_LOOK_EVERY_MS) return own;
      g.__hzLookedAt = now;
      const meta = await readSharedMeta();
      // No usable shared copy: keep ours only if nothing has changed since.
      if (!meta || !sharedCopyUsable(meta, want, sync, latest)) return ownCurrent ? own : null;
      // The shared copy is no newer than ours: a sync's copy is still on its way.
      if (meta.at <= own.at) return ownOk ? own : null;
    }
    const shared = await readSharedCopy();
    if (!shared || !sharedCopyUsable(shared.meta, want, sync, latest)) return ownCurrent ? own! : null;
    if (own && shared.meta.at <= own.at) return ownOk ? own : null;
    return { at: shared.meta.at, key, sig, data: shared.data, from: "shared" };
  } catch (e) {
    console.error("Could not read the shared copy of the dashboard records; reading the database:", e);
    return null;
  }
}

/** Start a load, or join the one already running for the same key. */
function loadDataset(repo: DataRepository, since: Date, key: string, sig: string, sync: SyncStatus): Promise<CacheEntry> {
  if (g.__hzLoading?.key === key) return g.__hzLoading.promise;
  const require = g.__hzRequire;
  const promise: Promise<CacheEntry> = (async () => {
    if (require !== "database") {
      const shared = await fromSharedCopy(key, sig, sync, require === "latest");
      if (shared) return shared;
    }
    const at = Date.now();
    const entry: CacheEntry = { at, key, sig, data: await repo.getDataset(since), from: "database" };
    afterReply(() => share(entry));
    return entry;
  })().then((entry) => {
    // Skip if a manual refresh cleared the cache while this was loading, and
    // never replace a newer copy (one a sync on this server read meanwhile).
    if (g.__hzLoading?.promise === promise) {
      const cur = g.__hzDataset;
      if (!cur || cur.key !== entry.key || cur.sig !== entry.sig || entry.at >= cur.at) g.__hzDataset = entry;
      if (g.__hzRequire === require) delete g.__hzRequire;
    }
    return g.__hzDataset && g.__hzDataset.key === entry.key && g.__hzDataset.sig === entry.sig && g.__hzDataset.at > entry.at ? g.__hzDataset : entry;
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
  from: LoadInfo["from"];
}

const pause = (ms: number) =>
  new Promise<null>((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    (t as { unref?: () => void }).unref?.();
  });

/**
 * The records for this page view. `prepare` gets records that finish
 * loading in the background, so their figures are ready before the next
 * page view instead of during it.
 */
async function dataset(repo: DataRepository, since: Date, sig: string, sync: SyncStatus, prepare: (data: Dataset) => void): Promise<Figures> {
  if (repo.mode !== "live") return { data: await repo.getDataset(since), at: null, behind: false, from: "demo" };
  const background = (load: Promise<CacheEntry>) =>
    load.then((e) => {
      if (g.__hzDataset === e) prepare(e.data);
    });
  const key = since.toISOString();
  const hit = g.__hzDataset;
  if (hit && hit.key === key && hit.sig === sig) {
    const plan = cachePlan(hit.at, Date.now(), lastDataChange(sync));
    // A copy read before the latest sync finished is still shown (a fresh one
    // loads after the reply), but labelled with its own time rather than
    // "Last sync", so two pages showing different figures never claim the
    // same sync time.
    const sync0 = lastSyncSuccess(sync);
    const missesSync = sync0 !== null && sync0 > hit.at;
    if (plan === "use") return { data: hit.data, at: hit.at, behind: missesSync, from: "memory" };
    if (plan === "use_and_refresh") {
      // Runs after the page has been sent.
      after(() =>
        background(loadDataset(repo, since, key, sig, sync)).catch((e) => console.error("Background refresh of dashboard data failed:", e)),
      );
      return { data: hit.data, at: hit.at, behind: missesSync, from: "memory" };
    }
    // Overdue: reload, but don't keep anyone waiting long, and never turn a
    // slow or failed reload into an error page while older figures exist.
    const alreadyLoading = g.__hzLoading?.key === key;
    const load = loadDataset(repo, since, key, sig, sync);
    load.catch((e) => console.error("Reload of dashboard data failed; showing the previous copy:", e));
    if (!alreadyLoading) {
      const got = await Promise.race([load.catch(() => null), pause(RELOAD_WAIT_MS)]);
      if (got) return { data: got.data, at: got.at, behind: false, from: got.from };
    }
    // Still loading: get its figures ready as soon as it arrives.
    afterReply(() => background(load).catch(() => undefined));
    return { data: hit.data, at: hit.at, behind: true, from: "memory" };
  }
  const got = await loadDataset(repo, since, key, sig, sync);
  return { data: got.data, at: got.at, behind: false, from: got.from };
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
 * Read the records from the database into this server's cache and save them
 * as the shared copy, so no server's next page view waits for the database.
 * Called when a sync finishes and when records change outside a sync.
 * Never throws; true when the shared copy was saved.
 */
export async function warmDatasetCache(): Promise<boolean> {
  try {
    const repo = getRepository();
    if (repo.mode !== "live") return true;
    const rules = await repo.getRules();
    const since = datasetSince(rules, new Date());
    const at = Date.now();
    const entry: CacheEntry = { at, key: since.toISOString(), sig: snapshotSig(rules), data: await repo.getDataset(since), from: "database" };
    const cur = g.__hzDataset;
    if (!cur || cur.key !== entry.key || cur.sig !== entry.sig || cur.at <= at) {
      g.__hzDataset = entry;
      delete g.__hzRequire;
    }
    return await share(entry);
  } catch (e) {
    console.error("Could not pre-load dashboard data:", e);
    return false;
  }
}

/**
 * The stored Action Center items, for the "Action items done" score
 * category. Live: one read is reused for a minute; after that the copy is
 * still used while a fresh one is read after the reply. Null when they can't
 * be read: the category then shows as missing data, never as a wrong figure.
 */
async function checklistOutcomes(repo: DataRepository, since: Date): Promise<ChecklistOutcome[] | null> {
  const read = () =>
    repo.getChecklistOutcomes(since).catch((e) => {
      console.error("Could not read the Action Center items for the score:", e);
      return null;
    });
  if (repo.mode !== "live") return read();
  const key = since.toISOString();
  const c = g.__hzOutcomes;
  if (!c || c.since !== key) {
    const entry = { at: Date.now(), since: key, promise: read() };
    g.__hzOutcomes = entry;
    const got = await entry.promise;
    if (got === null && g.__hzOutcomes === entry) delete g.__hzOutcomes;
    return got;
  }
  const now = Date.now();
  if (now - c.at >= OUTCOMES_REUSE_MS && (c.refreshingAt === undefined || now - c.refreshingAt >= OUTCOMES_REFRESH_GIVE_UP_MS)) {
    const started = now;
    c.refreshingAt = started;
    afterReply(async () => {
      const got = await read();
      // Skip if a change on this server cleared the copy meanwhile.
      if (got !== null && g.__hzOutcomes === c) g.__hzOutcomes = { at: started, since: key, promise: Promise.resolve(got) };
      else if (c.refreshingAt === started) delete c.refreshingAt;
    });
  }
  return c.promise;
}

/**
 * Bring the stored Action Center items up to date after the reply (live
 * only, at most every RECONCILE_EVERY_MS per server), so items done in
 * Salesforce, new items and items that aged out count toward "Action items
 * done" even when nobody opens the Action Center.
 */
function reconcileLater(w: World) {
  if (w.repo.mode !== "live") return;
  const last = g.__hzReconciledAt;
  if (last !== undefined && Date.now() - last < RECONCILE_EVERY_MS) return;
  g.__hzReconciledAt = Date.now();
  afterReply(async () => {
    try {
      // Loaded here, not at the top: the checklist service itself uses this file.
      const { reconcileChecklist } = await import("./checklist");
      await reconcileChecklist(w);
    } catch (e) {
      console.error("Could not bring the Action Center items up to date:", e);
    }
  });
}

/** Load everything needed to compute metrics, once per request. */
export const loadWorld = cache(async (): Promise<World> => {
  const started = Date.now();
  const newServer = !g.__hzServed;
  g.__hzServed = true;
  const repo = getRepository();
  const asOf = new Date();
  const [rules, allReps, targets, sync] = await Promise.all([repo.getRules(), repo.getReps(), repo.getTargets(), syncStatus(repo)]);
  const since = datasetSince(rules, asOf);
  const prepare = (data: Dataset) => void contextFor(data, allReps, rules, new Date());
  const [figures, checklist] = await Promise.all([dataset(repo, since, snapshotSig(rules), sync, prepare), checklistOutcomes(repo, since)]);
  const ctx: MetricContext = { ...contextFor(figures.data, allReps, rules, asOf), checklist };
  const w: World = {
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
    load: { ms: Date.now() - started, newServer, from: figures.from },
  };
  reconcileLater(w);
  return w;
});

/**
 * The wake-up call (app/warm/page.tsx, sent after each sync): bring this
 * server's copy of the records up to date, waiting for it, and get its
 * figures ready, so the next person to open a page doesn't wait for either.
 * Reads the shared copy the sync just saved; the database only if there is
 * none. "current" when there was nothing new.
 */
export async function prepareServer(): Promise<{ status: "loaded" | "current"; newServer: boolean }> {
  const newServer = !g.__hzServed;
  g.__hzServed = true;
  const repo = getRepository();
  if (repo.mode !== "live") return { status: "current", newServer };
  const [rules, allReps, sync] = await Promise.all([repo.getRules(), repo.getReps(), syncStatus(repo)]);
  const since = datasetSince(rules, new Date());
  const key = since.toISOString();
  const sig = snapshotSig(rules);
  const hit = g.__hzDataset;
  const current = hit !== undefined && hit.key === key && hit.sig === sig && cachePlan(hit.at, Date.now(), lastDataChange(sync)) === "use";
  const entry = current ? hit : await loadDataset(repo, since, key, sig, sync);
  contextFor(entry.data, allReps, rules, new Date());
  return { status: entry === hit ? "current" : "loaded", newServer };
}
