import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import type { SyncStatus } from "@/lib/data/repository";
import type { Dataset } from "@/lib/domain/types";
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
const sync: SyncStatus = { sources: [], lastSuccessfulSync: null, checkedAt: new Date(0).toISOString() } as unknown as SyncStatus;
const repo = {
  mode: "live" as const,
  getRules: async () => DEFAULT_BUSINESS_RULES,
  getReps: async () => REPS,
  getTargets: async () => [],
  getSyncStatus: vi.fn(async () => sync),
  getDataset,
};
vi.mock("@/lib/data", () => ({ getRepository: () => repo }));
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

const { loadWorld, clearDatasetCache, RELOAD_WAIT_MS } = await import("@/lib/services/world");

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
