import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isTvPath, readTvKey, tvKey } from "@/lib/auth/tv-link";
import { passcodeSettings } from "@/lib/auth/passcode";
import type { Board } from "@/lib/metrics/board";
import { latestTvSlot, nextTvSlot, nextUpdateText, tvClock, tvSlotsOn, type TvCalendar } from "@/lib/tv/schedule";
import { readTvState, snapshotFromBoard, type TvState } from "@/lib/tv/snapshot";

/**
 * The office TV scoreboard: it updates at 8, 10, 12, 2 and 4 Eastern on
 * working days, shows the same saved results between updates, builds each
 * update once however many TVs are on, keeps the last results when an
 * update fails, and its link opens the scoreboard and nothing else.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/session", () => ({ getViewer: async () => null }));

const CAL: TvCalendar = { workDays: [1, 2, 3, 4, 5], holidays: ["2026-12-25"] };
const at = (iso: string) => new Date(iso);

describe("TV update times", () => {
  it("are 8, 10, 12, 2 and 4 Eastern, in winter and in summer time", () => {
    // Thursday Dec 17, 2026: Eastern is UTC-5.
    expect(tvSlotsOn("2026-12-17", CAL).map((d) => d.toISOString())).toEqual([
      "2026-12-17T13:00:00.000Z",
      "2026-12-17T15:00:00.000Z",
      "2026-12-17T17:00:00.000Z",
      "2026-12-17T19:00:00.000Z",
      "2026-12-17T21:00:00.000Z",
    ]);
    // Wednesday Jul 15, 2026: daylight saving, UTC-4.
    expect(tvSlotsOn("2026-07-15", CAL)[0].toISOString()).toBe("2026-07-15T12:00:00.000Z");
    expect(tvSlotsOn("2026-07-15", CAL).map(tvClock)).toEqual(["8:00 AM", "10:00 AM", "12:00 PM", "2:00 PM", "4:00 PM"]);
  });

  it("skip weekends and holidays", () => {
    expect(tvSlotsOn("2026-12-19", CAL)).toEqual([]); // Saturday
    expect(tvSlotsOn("2026-12-25", CAL)).toEqual([]); // Christmas
  });

  it("a TV switched on at 11:30 shows the 10:00 update", () => {
    expect(tvClock(latestTvSlot(at("2026-12-17T16:30:00Z"), CAL)!)).toBe("10:00 AM");
  });

  it("before 8 AM the latest update is the previous working day's 4 PM", () => {
    const s = latestTvSlot(at("2026-12-21T12:00:00Z"), CAL)!; // Monday 7:00 AM
    expect(s.toISOString()).toBe("2026-12-18T21:00:00.000Z"); // Friday 4:00 PM
  });

  it("after 4 PM the next update is 8 AM the next working day", () => {
    const now = at("2026-12-17T22:00:00Z"); // Thursday 5:00 PM
    const next = nextTvSlot(at("2026-12-17T21:00:00Z"), CAL)!;
    expect(next.toISOString()).toBe("2026-12-18T13:00:00.000Z");
    expect(nextUpdateText(next, now)).toBe("8:00 AM");
  });

  it("on Friday afternoon the next update says Monday", () => {
    const now = at("2026-12-18T22:00:00Z");
    const next = nextTvSlot(at("2026-12-18T21:00:00Z"), CAL)!;
    expect(next.toISOString()).toBe("2026-12-21T13:00:00.000Z");
    expect(nextUpdateText(next, now)).toBe("MON 8:00 AM");
  });

  it("skips a holiday when finding the next update", () => {
    const next = nextTvSlot(at("2026-12-24T21:00:00Z"), CAL)!; // Thursday Dec 24, 4 PM
    expect(next.toISOString()).toBe("2026-12-28T13:00:00.000Z"); // Monday Dec 28, 8 AM
  });
});

const PASSCODES = passcodeSettings({ TEAM_PASSCODE: "blue barn sunrise", ADMIN_PASSCODE: "red silo midnight" });

describe("TV link", () => {
  it("opens with its own key and gives back its version", async () => {
    const key = (await tvKey(3, PASSCODES))!;
    expect(key).toMatch(/^tv\.3\./);
    expect(await readTvKey(key, PASSCODES)).toBe(3);
  });

  it("can't be forged, altered or carried to another version", async () => {
    const key = (await tvKey(3, PASSCODES))!;
    const sig = key.split(".")[2];
    expect(await readTvKey(`tv.4.${sig}`, PASSCODES)).toBeNull();
    expect(await readTvKey(key.slice(0, -1) + (key.endsWith("A") ? "B" : "A"), PASSCODES)).toBeNull();
    expect(await readTvKey("tv.3.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", PASSCODES)).toBeNull();
    expect(await readTvKey("", PASSCODES)).toBeNull();
    expect(await readTvKey(null, PASSCODES)).toBeNull();
  });

  it("stops working when the administrator passcode changes", async () => {
    const key = (await tvKey(3, PASSCODES))!;
    const changed = passcodeSettings({ TEAM_PASSCODE: "blue barn sunrise", ADMIN_PASSCODE: "green field noon" });
    expect(await readTvKey(key, changed)).toBeNull();
  });

  it("isn't made before the passcodes are set", async () => {
    expect(await tvKey(1, passcodeSettings({}))).toBeNull();
    expect(await tvKey(0, PASSCODES)).toBeNull();
  });

  it("covers the TV page and its update address only", () => {
    expect(isTvPath("/tv")).toBe(true);
    expect(isTvPath("/api/tv/snapshot")).toBe(true);
    for (const p of ["/", "/reps/abc", "/action-center", "/settings", "/metrics/follow_up", "/api/reports/x", "/tvx", "/api/tvx"]) {
      expect(isTvPath(p)).toBe(false);
    }
  });
});

describe("the sign-in gate with a TV link", () => {
  beforeEach(() => {
    vi.stubEnv("DATA_MODE", "live");
    vi.stubEnv("TEAM_PASSCODE", "blue barn sunrise");
    vi.stubEnv("ADMIN_PASSCODE", "red silo midnight");
  });
  afterEach(() => vi.unstubAllEnvs());

  const visit = async (path: string, cookie?: string) => {
    const { proxy } = await import("@/proxy");
    return proxy(new NextRequest(`https://dash.example${path}`, { headers: cookie ? { cookie } : {} }));
  };

  it("lets the TV see the scoreboard and its updates", async () => {
    const cookie = `hz_tv=${await tvKey(1, PASSCODES)}`;
    const page = await visit("/tv", cookie);
    expect(page.headers.get("location")).toBeNull();
    expect(page.status).toBe(200);
    expect((await visit("/api/tv/snapshot", cookie)).status).toBe(200);
  });

  it("sends the TV to the passcode page anywhere else", async () => {
    const cookie = `hz_tv=${await tvKey(1, PASSCODES)}`;
    for (const p of ["/", "/reps/r1", "/action-center", "/settings", "/metrics/follow_up"]) {
      const res = await visit(p, cookie);
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/login");
    }
    expect((await visit("/api/reports/export", cookie)).status).toBe(401);
  });

  it("refuses a made-up TV key", async () => {
    const res = await visit("/tv", "hz_tv=tv.1.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(res.headers.get("location")).toContain("/login");
  });
});

// ---------------------------------------------------------------------------
// Building and saving updates
// ---------------------------------------------------------------------------

function board(percent: number): Board {
  return {
    columns: [],
    rows: [
      { repId: "r1", name: "Ashley", points: 5, eligible: 6, percent: 83.3, color: "green" },
      { repId: "r2", name: "Nate", points: 2, eligible: 5, percent: 40, color: "red" },
      { repId: "r3", name: "Joni", points: 0, eligible: 0, percent: null, color: "gray" },
    ],
    team: { percent, earned: 7, eligible: 11, goal: 90, remaining: 3, achieved: false, color: "yellow" },
  } as unknown as Board;
}

describe("a saved TV update", () => {
  it("keeps the board's order and only names, points and colors", () => {
    const snap = snapshotFromBoard(board(63.6), { slotAt: at("2026-12-17T15:00:00Z"), builtAt: at("2026-12-17T15:02:00Z"), period: "Dec 1 – Dec 17, 2026", isDemo: false });
    expect(snap.reps.map((r) => r.name)).toEqual(["Ashley", "Nate", "Joni"]);
    for (const r of snap.reps) expect(Object.keys(r).sort()).toEqual(["color", "eligible", "id", "name", "percent", "points"]);
    expect(snap.team).toEqual({ percent: 63.6, earned: 7, eligible: 11, goal: 90, remaining: 3, achieved: false, color: "yellow" });
  });

  it("reads back an empty state from anything unexpected", () => {
    expect(readTvState(null)).toEqual({ latest: null, attempt: null });
    expect(readTvState({ latest: { v: 2 } })).toEqual({ latest: null, attempt: null });
    expect(readTvState("nonsense")).toEqual({ latest: null, attempt: null });
  });
});

// A stand-in for the database: stored values and the one-at-a-time claim.
const stored = new Map<string, unknown>();
const jobs = new Map<string, number>();
let lastSalesforceSuccess: string | null = null;
const repo = {
  mode: "live" as const,
  getRules: async () => ({ workDays: CAL.workDays, holidays: CAL.holidays }),
  getStoredValue: async (k: string) => stored.get(k) ?? null,
  setStoredValue: async (k: string, v: unknown) => void stored.set(k, structuredClone(v)),
  claimJob: async (name: string, now: Date, hold: number) => {
    const held = jobs.get(name);
    if (held !== undefined && held > now.getTime() - hold * 60_000) return false;
    jobs.set(name, now.getTime());
    return true;
  },
  releaseJob: async (name: string) => void jobs.delete(name),
  getSyncStatus: async () => ({ sources: [{ source: "salesforce", state: "ok", lastSuccessAt: lastSalesforceSuccess }] }),
};
const runSalesforceSync = vi.fn();
let teamPercent = 70;
let behind = false;

vi.mock("@/lib/data", () => ({ getRepository: () => repo }));
vi.mock("@/lib/integrations/salesforce/sync", () => ({ runSalesforceSync: (...a: unknown[]) => runSalesforceSync(...a) }));
vi.mock("@/lib/services/world", () => ({
  clearDatasetCache: () => undefined,
  warmDatasetCache: async () => true,
  loadWorld: async () => ({ isDemo: false, figuresBehind: behind }),
}));
vi.mock("@/lib/services/scorecard", () => ({ teamBoardForTv: () => ({ board: board(teamPercent), period: "Dec 1 – Dec 17, 2026" }) }));

describe("TV updates", () => {
  beforeEach(() => {
    stored.clear();
    jobs.clear();
    runSalesforceSync.mockReset();
    runSalesforceSync.mockImplementation(async () => {
      lastSalesforceSuccess = new Date().toISOString();
      return { status: "success", read: 0, written: 0 };
    });
    lastSalesforceSuccess = "2026-12-17T12:00:00.000Z";
    teamPercent = 70;
    behind = false;
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => vi.useRealTimers());

  async function service() {
    return import("@/lib/services/tv");
  }
  const state = () => readTvState(stored.get("tv.scoreboard")) as TvState;

  it("the first update is shown at once, without waiting for a sync", async () => {
    const { ensureTvSnapshot, getTvView } = await service();
    vi.setSystemTime(at("2026-12-17T15:20:00Z")); // 10:20 AM
    expect(await ensureTvSnapshot(new Date())).toBe("built");
    expect(runSalesforceSync).not.toHaveBeenCalled();
    const view = await getTvView(new Date());
    expect(view.snapshot?.slotAt).toBe("2026-12-17T15:00:00.000Z");
    expect(view.updated).toBe("10:20 AM");
    expect(view.next).toBe("12:00 PM");
    expect(view.due).toBe(false);
  });

  it("builds each update once, with one sync, however many TVs ask", async () => {
    const { ensureTvSnapshot } = await service();
    vi.setSystemTime(at("2026-12-17T13:05:00Z")); // 8:05 AM
    await ensureTvSnapshot(new Date());
    teamPercent = 75;
    vi.setSystemTime(at("2026-12-17T15:01:00Z")); // 10:01 AM: the 10:00 update is due
    const results = await Promise.all([1, 2, 3, 4].map(() => ensureTvSnapshot(new Date())));
    expect(results.filter((r) => r === "built")).toHaveLength(1);
    expect(results.filter((r) => r === "built" || r === "busy" || r === "current")).toHaveLength(4);
    expect(runSalesforceSync).toHaveBeenCalledTimes(1);
    expect(state().latest?.team.percent).toBe(75);
    expect(state().latest?.slotAt).toBe("2026-12-17T15:00:00.000Z");
  });

  it("does nothing between updates, so the screen doesn't change", async () => {
    const { ensureTvSnapshot, getTvView } = await service();
    vi.setSystemTime(at("2026-12-17T15:02:00Z"));
    await ensureTvSnapshot(new Date());
    teamPercent = 99;
    vi.setSystemTime(at("2026-12-17T16:30:00Z")); // 11:30 AM
    expect(await ensureTvSnapshot(new Date())).toBe("current");
    const view = await getTvView(new Date());
    expect(view.snapshot?.team.percent).toBe(70);
    expect(view.updated).toBe("10:02 AM");
    expect(view.due).toBe(false);
  });

  it("keeps the last results when an update fails, retries later, and says it is delayed", async () => {
    const { ensureTvSnapshot, getTvView } = await service();
    vi.setSystemTime(at("2026-12-17T15:02:00Z"));
    await ensureTvSnapshot(new Date());
    runSalesforceSync.mockResolvedValue({ status: "failed", read: 0, written: 0, message: "Salesforce is down" });
    teamPercent = 10;
    vi.setSystemTime(at("2026-12-17T17:01:00Z")); // 12:01 PM
    expect(await ensureTvSnapshot(new Date())).toBe("failed");
    expect(state().latest?.team.percent).toBe(70);
    expect(state().attempt?.ok).toBe(false);
    // Other TVs asking a minute later don't pile on; a few minutes later it tries again.
    vi.setSystemTime(at("2026-12-17T17:02:00Z"));
    expect(await ensureTvSnapshot(new Date())).toBe("busy");
    vi.setSystemTime(at("2026-12-17T17:25:00Z"));
    const view = await getTvView(new Date());
    expect(view.snapshot?.team.percent).toBe(70);
    expect(view.late).toBe(true);
    expect(view.due).toBe(true);
    runSalesforceSync.mockImplementation(async () => {
      lastSalesforceSuccess = new Date().toISOString();
      return { status: "success", read: 0, written: 0 };
    });
    teamPercent = 72;
    expect(await ensureTvSnapshot(new Date())).toBe("built");
    const after = await getTvView(new Date());
    expect(after.snapshot?.team.percent).toBe(72);
    expect(after.updated).toBe("12:25 PM");
    expect(after.late).toBe(false);
  });

  it("doesn't save results from out-of-date records", async () => {
    const { ensureTvSnapshot } = await service();
    vi.setSystemTime(at("2026-12-17T15:02:00Z"));
    await ensureTvSnapshot(new Date());
    behind = true;
    vi.setSystemTime(at("2026-12-17T17:01:00Z"));
    expect(await ensureTvSnapshot(new Date())).toBe("failed");
    expect(state().latest?.slotAt).toBe("2026-12-17T15:00:00.000Z");
  });

  it("uses a sync that already finished after the update time", async () => {
    const { ensureTvSnapshot } = await service();
    vi.setSystemTime(at("2026-12-17T15:02:00Z"));
    await ensureTvSnapshot(new Date());
    lastSalesforceSuccess = "2026-12-17T17:00:30.000Z"; // the daytime refresh just ran
    vi.setSystemTime(at("2026-12-17T17:01:00Z"));
    expect(await ensureTvSnapshot(new Date())).toBe("built");
    expect(runSalesforceSync).not.toHaveBeenCalled();
  });
});
