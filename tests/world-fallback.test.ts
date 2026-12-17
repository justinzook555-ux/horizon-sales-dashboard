import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import type { SyncStatus } from "@/lib/data/repository";
import type { ChecklistOutcome } from "@/lib/data/checklist-types";
import type { Dataset } from "@/lib/domain/types";
import { SNAPSHOT_VERSION, snapshotSig, type SnapshotMeta } from "@/lib/data/snapshot";
import { dataset, et, lead, REP_A, REPS } from "./helpers";

/**
 * Loading the records can be slow or fail when the database is busy. A page
 * must then show the copy it already has (marked as older) rather than an
 * error, and must not wait long for an overdue reload. Preparing the records
 * (buildContext) is done once per copy, not on every click.
 */

vi.mock("server-only", () => ({}));
const afterJobs: (() => unknown)[] = [];
vi.mock("next/server", () => ({ after: (fn: () => unknown) => afterJobs.push(fn) }));

let loads: (() => Promise<Dataset>)[] = [];
const getDataset = vi.fn(() => {
  const next = loads.shift();
  if (!next) throw new Error("unexpected load");
  return next();
});
const noSync = { sources: [], lastSuccessfulSync: null, checkedAt: new Date(0).toISOString() } as unknown as SyncStatus;
let sync: SyncStatus = noSync;
const outcome = (key: string): ChecklistOutcome => ({
  key,
  repId: REP_A,
  action: "first_contact",
  recordType: "Lead",
  recordId: key,
  dueAt: "2026-12-14T14:00:00.000Z",
  firstSeenAt: "2026-12-14T14:00:00.000Z",
  state: "done",
  verification: "verified",
  review: null,
  snoozeUntil: null,
  closedReason: null,
  evidenceKind: "call",
});
let outcomes: () => Promise<ChecklistOutcome[]> = async () => [];
const repo = {
  mode: "live" as const,
  getRules: async () => DEFAULT_BUSINESS_RULES,
  getReps: async () => REPS,
  getTargets: async () => [],
  getSyncStatus: vi.fn(async () => sync),
  getDataset,
  getChecklistOutcomes: vi.fn((_since: Date) => outcomes()),
};
vi.mock("@/lib/data", () => ({ getRepository: () => repo }));
// Bringing the Action Center up to date in the background (its own tests are in checklist.test.ts).
const reconciles = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/services/checklist", () => ({
  reconcileChecklist: async () => {
    reconciles.count++;
    return { tasks: [], stored: new Map() };
  },
}));

// The shared copy in Supabase Storage (snapshot-store.ts), kept in memory here.
type Shared = { meta: SnapshotMeta; data: Dataset };
const store = vi.hoisted(() => ({ copy: null as unknown, saved: [] as unknown[], metaReads: 0, copyReads: 0, down: false }));
vi.mock("@/lib/data/supabase/snapshot-store", () => ({
  readSharedMeta: async () => {
    store.metaReads++;
    if (store.down) throw new Error("storage unavailable");
    return (store.copy as Shared | null)?.meta ?? null;
  },
  readSharedCopy: async () => {
    store.copyReads++;
    if (store.down) throw new Error("storage unavailable");
    return store.copy ? structuredClone(store.copy as Shared) : null;
  },
  writeSharedCopy: async (meta: SnapshotMeta, data: Dataset) => {
    store.saved.push({ meta, data });
    const cur = store.copy as Shared | null;
    if (cur && cur.meta.at >= meta.at) return "newer_exists";
    store.copy = { meta, data };
    return "saved";
  },
}));
const builds = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/metrics/context", async (orig) => {
  const real = (await orig()) as typeof import("@/lib/metrics/context");
  return {
    ...real,
    buildContext: (...args: Parameters<typeof real.buildContext>) => {
      builds.count++;
      return real.buildContext(...args);
    },
  };
});

const { loadWorld, clearDatasetCache, warmDatasetCache, forgetChecklistOutcomes, prepareServer, RELOAD_WAIT_MS, OUTCOMES_REUSE_MS, RECONCILE_EVERY_MS } = await import(
  "@/lib/services/world"
);
/** Make this test's server count as just started. */
const newServer = () => delete (globalThis as { __hzServed?: boolean }).__hzServed;

const copy = (name: string): Dataset => ({ ...dataset({ leads: [lead({ id: name, ownerId: REP_A, createdAt: et("2026-12-01") })] }), isDemo: false });
const leadIds = (w: Awaited<ReturnType<typeof loadWorld>>) => w.ctx.dataset.leads.map((l) => l.id);

beforeEach(() => {
  vi.useFakeTimers({ now: et("2026-12-15", "10:00"), toFake: ["Date", "setTimeout", "clearTimeout"] });
  clearDatasetCache();
  loads = [];
  afterJobs.length = 0;
  getDataset.mockClear();
  builds.count = 0;
  repo.getSyncStatus.mockClear();
  sync = noSync;
  store.copy = null;
  store.saved = [];
  store.metaReads = 0;
  store.copyReads = 0;
  store.down = false;
  outcomes = async () => [];
  repo.getChecklistOutcomes.mockClear();
  reconciles.count = 0;
});
afterEach(() => vi.useRealTimers());

describe("loading the records", () => {
  it("first load: waits for the records (nothing older to show)", async () => {
    loads.push(async () => copy("first"));
    const w = await loadWorld();
    expect(leadIds(w)).toEqual(["first"]);
    expect(w.figuresBehind).toBe(false);
    expect(w.figuresAt?.toISOString()).toBe(et("2026-12-15", "10:00").toISOString());
  });

  it("first load that fails: the error reaches the page (its Try again screen)", async () => {
    loads.push(async () => {
      throw new Error("canceling statement due to statement timeout");
    });
    await expect(loadWorld()).rejects.toThrow(/statement timeout/);
  });

  it("overdue reload that fails: shows the older copy, marked, instead of an error", async () => {
    loads.push(async () => copy("old"));
    await loadWorld();
    vi.setSystemTime(et("2026-12-15", "10:45"));
    loads.push(async () => {
      throw new Error("canceling statement due to statement timeout");
    });
    const w = await loadWorld();
    expect(leadIds(w)).toEqual(["old"]);
    expect(w.figuresBehind).toBe(true);
    expect(w.figuresAt?.toISOString()).toBe(et("2026-12-15", "10:00").toISOString());
  });

  it("overdue reload that is slow: waits at most a few seconds, then shows the older copy; the next view gets the new one", async () => {
    loads.push(async () => copy("old"));
    await loadWorld();
    vi.setSystemTime(et("2026-12-15", "10:45"));
    let finish!: (d: Dataset) => void;
    loads.push(() => new Promise<Dataset>((r) => (finish = r)));
    const pending = loadWorld();
    await vi.advanceTimersByTimeAsync(RELOAD_WAIT_MS + 10);
    const w = await pending;
    expect(leadIds(w)).toEqual(["old"]);
    expect(w.figuresBehind).toBe(true);

    // Another view while the reload is still running: no second wait, no second load.
    const quick = await loadWorld();
    expect(leadIds(quick)).toEqual(["old"]);
    expect(getDataset).toHaveBeenCalledTimes(2);

    finish(copy("new"));
    await vi.advanceTimersByTimeAsync(0);
    const later = await loadWorld();
    expect(leadIds(later)).toEqual(["new"]);
    expect(later.figuresBehind).toBe(false);
  });

  it("background refresh that fails after a sync: the page is unaffected", async () => {
    loads.push(async () => copy("old"));
    await loadWorld();
    vi.setSystemTime(et("2026-12-15", "10:10"));
    loads.push(async () => {
      throw new Error("fetch failed");
    });
    const w = await loadWorld();
    expect(leadIds(w)).toEqual(["old"]);
    expect(w.figuresBehind).toBe(false);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await Promise.all(afterJobs.map((j) => j()));
    errors.mockRestore();
  });

  it("prepares the records once per copy and reuses them on later views", async () => {
    loads.push(async () => copy("one"));
    const a = await loadWorld();
    vi.setSystemTime(et("2026-12-15", "10:01"));
    const b = await loadWorld();
    expect(builds.count).toBe(1);
    expect(b.ctx.leads).toBe(a.ctx.leads);
    // Each view still has its own clock time.
    expect(b.ctx.asOf.getTime()).toBe(et("2026-12-15", "10:01").getTime());
    expect(a.ctx.asOf.getTime()).toBe(et("2026-12-15", "10:00").getTime());
  });

  it("reads the sync status at most every 15 seconds", async () => {
    loads.push(async () => copy("one"));
    await loadWorld();
    await loadWorld();
    expect(repo.getSyncStatus).toHaveBeenCalledTimes(1);
    vi.setSystemTime(et("2026-12-15", "10:00").getTime() + 16_000);
    await loadWorld();
    expect(repo.getSyncStatus).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------

const SINCE = "2025-01-01T05:00:00.000Z";
const SIG = snapshotSig(DEFAULT_BUSINESS_RULES);
const at = (t: string) => et("2026-12-15", t);
const shareCopy = (name: string, t: string, over: Partial<SnapshotMeta> = {}) => {
  store.copy = { meta: { v: SNAPSHOT_VERSION, at: at(t).getTime(), since: SINCE, sig: SIG, ...over }, data: copy(name) };
};
const synced = (attempt: string | null, success: string | null) => {
  sync = {
    sources: [{ source: "salesforce", label: "Salesforce", lastAttemptAt: attempt && at(attempt).toISOString(), lastSuccessAt: success && at(success).toISOString(), lastStatus: "success", schedule: "", state: "fresh", message: null }],
    lastSuccessfulSync: success && at(success).toISOString(),
    anyStale: false,
  } as SyncStatus;
};
const runAfterJobs = async () => {
  const jobs = afterJobs.splice(0);
  await Promise.all(jobs.map((j) => j()));
};

describe("the shared copy of the records", () => {
  it("a server starting up uses the shared copy instead of reading the database", async () => {
    synced("09:50", "09:52");
    shareCopy("shared", "09:53");
    const w = await loadWorld();
    expect(leadIds(w)).toEqual(["shared"]);
    expect(getDataset).not.toHaveBeenCalled();
    expect(w.figuresAt?.toISOString()).toBe(at("09:53").toISOString());
  });

  it("with no shared copy yet, reads the database and shares what it read", async () => {
    loads.push(async () => copy("db"));
    const w = await loadWorld();
    expect(leadIds(w)).toEqual(["db"]);
    await runAfterJobs();
    expect(store.saved).toHaveLength(1);
    expect((store.copy as Shared).meta).toMatchObject({ since: SINCE, sig: SIG, at: at("10:00").getTime() });
  });

  it("a shared copy that syncs have left behind is not used", async () => {
    synced("09:55", "09:57");
    shareCopy("stale", "09:20");
    loads.push(async () => copy("db"));
    expect(leadIds(await loadWorld())).toEqual(["db"]);
  });

  it("a shared copy made for other rules is not used", async () => {
    shareCopy("other rules", "09:59", { sig: "different" });
    loads.push(async () => copy("db"));
    expect(leadIds(await loadWorld())).toEqual(["db"]);
  });

  it("while a sync's own copy is still being saved, the previous one is used", async () => {
    synced("09:58", "09:45");
    shareCopy("previous", "09:47");
    expect(leadIds(await loadWorld())).toEqual(["previous"]);
    expect(getDataset).not.toHaveBeenCalled();
  });

  it("after a sync, a server swaps in the newer shared copy in the background, without reading the database", async () => {
    synced("09:50", "09:52");
    shareCopy("before", "09:53");
    await loadWorld();
    vi.setSystemTime(at("10:07"));
    synced("10:03", "10:05");
    shareCopy("after", "10:05");
    const w = await loadWorld();
    expect(leadIds(w)).toEqual(["before"]);
    // Shown at once, but labelled with its own time: it doesn't include the 10:05 sync.
    expect(w.figuresBehind).toBe(true);
    expect(w.figuresAt).toEqual(at("09:53"));
    await runAfterJobs();
    const after = await loadWorld();
    expect(leadIds(after)).toEqual(["after"]);
    expect(after.figuresBehind).toBe(false);
    expect(getDataset).not.toHaveBeenCalled();
  });

  it("records that swap in after a sync get their figures prepared in the background, not on the next view", async () => {
    synced("09:50", "09:52");
    shareCopy("before", "09:53");
    await loadWorld();
    vi.setSystemTime(at("10:07"));
    synced("10:03", "10:05");
    shareCopy("after", "10:05");
    await loadWorld();
    expect(builds.count).toBe(1);
    await runAfterJobs();
    expect(builds.count).toBe(2);
    const next = await loadWorld();
    expect(leadIds(next)).toEqual(["after"]);
    expect(builds.count).toBe(2);
  });

  it("the wake-up call after a sync loads the copy that sync saved and prepares it, so the next view waits for neither", async () => {
    newServer();
    synced("09:50", "09:52");
    shareCopy("before", "09:53");
    expect(await prepareServer()).toEqual({ status: "loaded", newServer: true });
    expect(builds.count).toBe(1);
    // Nothing new: nothing to do.
    vi.setSystemTime(at("10:01"));
    expect((await prepareServer()).status).toBe("current");
    // A sync has saved a newer copy: loaded and prepared straight away.
    vi.setSystemTime(at("10:07"));
    synced("10:03", "10:05");
    shareCopy("after", "10:05");
    expect((await prepareServer()).status).toBe("loaded");
    expect(builds.count).toBe(2);
    const w = await loadWorld();
    expect(leadIds(w)).toEqual(["after"]);
    expect(w.figuresBehind).toBe(false);
    expect(w.load).toMatchObject({ from: "memory", newServer: false });
    expect(builds.count).toBe(2);
    expect(getDataset).not.toHaveBeenCalled();
  });

  it("each page records where its records came from, for the administrator's speed note", async () => {
    newServer();
    synced("09:50", "09:52");
    shareCopy("shared", "09:53");
    expect((await loadWorld()).load).toMatchObject({ from: "shared", newServer: true });
    vi.setSystemTime(at("10:01"));
    expect((await loadWorld()).load).toMatchObject({ from: "memory", newServer: false });
    clearDatasetCache("database");
    loads.push(async () => copy("db"));
    const w = await loadWorld();
    expect(w.load).toMatchObject({ from: "database", newServer: false });
    expect(w.load.ms).toBeGreaterThanOrEqual(0);
  });

  it("checks for a newer shared copy at most once a minute, with a small request", async () => {
    shareCopy("one", "09:59");
    await loadWorld();
    vi.setSystemTime(at("10:06"));
    await loadWorld();
    await runAfterJobs();
    expect(store.metaReads).toBe(1);
    expect(store.copyReads).toBe(1);
    vi.setSystemTime(at("10:06").getTime() + 30_000);
    await loadWorld();
    await runAfterJobs();
    expect(store.metaReads).toBe(1);
    vi.setSystemTime(at("10:06").getTime() + 61_000);
    await loadWorld();
    await runAfterJobs();
    expect(store.metaReads).toBe(2);
    expect(store.copyReads).toBe(1);
    expect(getDataset).not.toHaveBeenCalled();
  });

  it("storage unavailable: reads the database instead", async () => {
    store.down = true;
    loads.push(async () => copy("db"));
    expect(leadIds(await loadWorld())).toEqual(["db"]);
  });

  it("Refresh button: uses the shared copy only if it is as new as the latest sync", async () => {
    synced("10:00", "09:58");
    shareCopy("old", "09:50");
    loads.push(async () => copy("db"));
    clearDatasetCache();
    expect(leadIds(await loadWorld())).toEqual(["db"]);

    shareCopy("new", "09:59");
    clearDatasetCache();
    expect(leadIds(await loadWorld())).toEqual(["new"]);
    expect(getDataset).toHaveBeenCalledTimes(1);
  });

  it("records changed outside a sync: the next load reads the database even if a shared copy exists", async () => {
    shareCopy("shared", "09:59");
    clearDatasetCache("database");
    loads.push(async () => copy("db"));
    expect(leadIds(await loadWorld())).toEqual(["db"]);
    // Only once: later views use what was read.
    expect(leadIds(await loadWorld())).toEqual(["db"]);
    expect(getDataset).toHaveBeenCalledTimes(1);
  });

  it("after a sync, the server that ran it reads the database, keeps the copy and shares it", async () => {
    shareCopy("previous", "09:00");
    loads.push(async () => copy("synced"));
    expect(await warmDatasetCache()).toBe(true);
    expect((store.copy as Shared).data.leads.map((l) => l.id)).toEqual(["synced"]);
    expect(leadIds(await loadWorld())).toEqual(["synced"]);
    expect(getDataset).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------

describe("the Action Center items behind the score (Action items done)", () => {
  const keys = (w: Awaited<ReturnType<typeof loadWorld>>) => w.ctx.checklist?.map((o) => o.key) ?? null;

  it("are read with the records and handed to the measures, limited to the records' date range", async () => {
    loads.push(async () => copy("one"));
    outcomes = async () => [outcome("a"), outcome("b")];
    const w = await loadWorld();
    expect(keys(w)).toEqual(["a", "b"]);
    expect(repo.getChecklistOutcomes).toHaveBeenCalledTimes(1);
    expect(repo.getChecklistOutcomes.mock.calls[0][0].toISOString()).toBe(SINCE);
  });

  it("can't be read: the page still loads, and the category shows as missing data", async () => {
    loads.push(async () => copy("one"));
    outcomes = async () => {
      throw new Error("relation action_tasks does not exist");
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const w = await loadWorld();
    errors.mockRestore();
    expect(leadIds(w)).toEqual(["one"]);
    expect(w.ctx.checklist).toBeNull();
    // Not kept: the next view tries again.
    outcomes = async () => [outcome("a")];
    expect(keys(await loadWorld())).toEqual(["a"]);
  });

  it("one read serves a minute; after that the copy is used while a fresh one is read after the reply", async () => {
    loads.push(async () => copy("one"));
    outcomes = async () => [outcome("a")];
    await loadWorld();
    outcomes = async () => [outcome("a"), outcome("b")];
    vi.setSystemTime(et("2026-12-15", "10:00").getTime() + OUTCOMES_REUSE_MS - 1000);
    expect(keys(await loadWorld())).toEqual(["a"]);
    expect(repo.getChecklistOutcomes).toHaveBeenCalledTimes(1);
    vi.setSystemTime(et("2026-12-15", "10:00").getTime() + OUTCOMES_REUSE_MS + 1000);
    expect(keys(await loadWorld())).toEqual(["a"]);
    await runAfterJobs();
    expect(repo.getChecklistOutcomes).toHaveBeenCalledTimes(2);
    expect(keys(await loadWorld())).toEqual(["a", "b"]);
  });

  it("a background read that was lost (never finished) doesn't leave the old copy in place for good", async () => {
    loads.push(async () => copy("one"));
    outcomes = async () => [outcome("a")];
    await loadWorld();
    vi.setSystemTime(et("2026-12-15", "10:00").getTime() + OUTCOMES_REUSE_MS + 1000);
    await loadWorld();
    afterJobs.length = 0; // the background read never runs
    outcomes = async () => [outcome("a"), outcome("b")];
    vi.setSystemTime(et("2026-12-15", "10:04"));
    loads.push(async () => copy("two"));
    expect(keys(await loadWorld())).toEqual(["a"]);
    await runAfterJobs();
    expect(keys(await loadWorld())).toEqual(["a", "b"]);
  });

  it("a check-off, approval or reconcile on this server is counted on the next view", async () => {
    loads.push(async () => copy("one"));
    outcomes = async () => [outcome("a")];
    await loadWorld();
    outcomes = async () => [outcome("a"), outcome("b")];
    forgetChecklistOutcomes();
    expect(keys(await loadWorld())).toEqual(["a", "b"]);
  });

  it("a background read that finishes after a check-off doesn't bring back the older items", async () => {
    loads.push(async () => copy("one"));
    outcomes = async () => [outcome("old")];
    await loadWorld();
    vi.setSystemTime(et("2026-12-15", "10:00").getTime() + OUTCOMES_REUSE_MS + 1000);
    await loadWorld();
    // The check-off happens before the background read finishes.
    forgetChecklistOutcomes();
    outcomes = async () => [outcome("new")];
    expect(keys(await loadWorld())).toEqual(["new"]);
    outcomes = async () => [outcome("stale")];
    await runAfterJobs();
    expect(keys(await loadWorld())).toEqual(["new"]);
  });

  it("are brought up to date after the reply at most every five minutes, without anyone opening the Action Center", async () => {
    loads.push(async () => copy("one"));
    await loadWorld();
    await runAfterJobs();
    expect(reconciles.count).toBe(1);
    vi.setSystemTime(et("2026-12-15", "10:00").getTime() + RECONCILE_EVERY_MS - 1000);
    await loadWorld();
    await runAfterJobs();
    expect(reconciles.count).toBe(1);
    vi.setSystemTime(et("2026-12-15", "10:00").getTime() + RECONCILE_EVERY_MS + 1000);
    loads.push(async () => copy("two"));
    await loadWorld();
    await runAfterJobs();
    expect(reconciles.count).toBe(2);
  });
});
