import { describe, expect, it } from "vitest";
import { createLimiter, fetchAllAfterId, timeSlices } from "@/lib/supabase/paging";
import { cachePlan, lastDataChange } from "@/lib/services/cache-plan";

describe("timeSlices", () => {
  it("covers every instant exactly once, ending open", () => {
    const s = timeSlices("2024-01-01T05:00:00.000Z", 3, new Date("2024-12-15T12:00:00Z"));
    expect(s).toEqual([
      { from: "2024-01-01T05:00:00.000Z", to: "2024-04-01T05:00:00.000Z" },
      { from: "2024-04-01T05:00:00.000Z", to: "2024-07-01T05:00:00.000Z" },
      { from: "2024-07-01T05:00:00.000Z", to: "2024-10-01T05:00:00.000Z" },
      { from: "2024-10-01T05:00:00.000Z", to: null },
    ]);
  });

  it("gives one open slice when the start is recent or in the future", () => {
    expect(timeSlices("2026-12-01T05:00:00.000Z", 3, new Date("2026-12-15T12:00:00Z"))).toEqual([{ from: "2026-12-01T05:00:00.000Z", to: null }]);
    expect(timeSlices("2027-01-01T05:00:00.000Z", 3, new Date("2026-12-15T12:00:00Z"))).toEqual([{ from: "2027-01-01T05:00:00.000Z", to: null }]);
  });
});

describe("fetchAllAfterId", () => {
  const rows = Array.from({ length: 2500 }, (_, i) => ({ id: `R${String(i).padStart(5, "0")}` }));
  const build = (after: string | null, size: number) =>
    Promise.resolve({ data: rows.filter((r) => after === null || r.id > after).slice(0, size), error: null });

  it("reads every row once, page by page", async () => {
    const out = await fetchAllAfterId(build, 1000);
    expect(out.map((r) => r.id)).toEqual(rows.map((r) => r.id));
  });

  it("stops after an exactly full last page", async () => {
    let calls = 0;
    const out = await fetchAllAfterId((a, s) => {
      calls++;
      return build(a, s);
    }, 500);
    expect(out).toHaveLength(2500);
    expect(calls).toBe(6);
  });

  it("reports a database error", async () => {
    await expect(fetchAllAfterId(() => Promise.resolve({ data: null, error: { message: "boom" } }))).rejects.toThrow("boom");
  });
});

describe("createLimiter", () => {
  it("never runs more than the limit at once and returns each result", async () => {
    const run = createLimiter(3);
    let active = 0;
    let peak = 0;
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        run(async () => {
          active++;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 5));
          active--;
          return i * 2;
        }),
      ),
    );
    expect(results).toEqual(Array.from({ length: 10 }, (_, i) => i * 2));
    expect(peak).toBe(3);
  });

  it("keeps going after a job fails", async () => {
    const run = createLimiter(1);
    const a = run(() => Promise.reject(new Error("first fails")));
    const b = run(() => Promise.resolve("second runs"));
    await expect(a).rejects.toThrow("first fails");
    await expect(b).resolves.toBe("second runs");
  });
});

describe("data cache plan", () => {
  const loaded = Date.parse("2026-12-15T15:00:00Z");
  const min = 60_000;
  it("uses a fresh copy", () => expect(cachePlan(loaded, loaded + 4 * min, null)).toBe("use"));
  it("uses an older copy and refreshes it in the background", () => expect(cachePlan(loaded, loaded + 10 * min, loaded - min)).toBe("use_and_refresh"));
  it("reloads after 30 minutes", () => expect(cachePlan(loaded, loaded + 31 * min, null)).toBe("reload"));
  it("after a sync, shows the copy and refreshes it in the background (nobody waits)", () =>
    expect(cachePlan(loaded, loaded + min, loaded + 30_000)).toBe("use_and_refresh"));
  it("reloads first when the copy is over 30 minutes old, sync or not", () => expect(cachePlan(loaded, loaded + 31 * min, loaded + 30 * min)).toBe("reload"));
  it("takes the latest start or finish of any sync", () => {
    const src = (lastAttemptAt: string | null, lastSuccessAt: string | null) => ({ lastAttemptAt, lastSuccessAt }) as never;
    expect(lastDataChange({ sources: [] })).toBeNull();
    expect(
      lastDataChange({ sources: [src("2026-12-15T14:00:00Z", "2026-12-15T14:02:00Z"), src("2026-12-15T14:30:00Z", null), src(null, "2026-12-15T08:00:00Z")] }),
    ).toBe(Date.parse("2026-12-15T14:30:00Z"));
  });
});
