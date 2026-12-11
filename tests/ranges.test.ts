import { describe, expect, it } from "vitest";
import { previousComparableRange, resolveRange, trendBuckets } from "@/lib/time/ranges";

// Friday, Dec 11 2026, 2pm Eastern
const now = new Date("2026-12-11T19:00:00Z");
const opts = { now, timezone: "America/New_York", weekStartsOn: 1 };
const keys = (r: { startKey: string; endKey: string }) => [r.startKey, r.endKey];

describe("date range presets", () => {
  it.each([
    ["today", ["2026-12-11", "2026-12-11"]],
    ["yesterday", ["2026-12-10", "2026-12-10"]],
    ["this_week", ["2026-12-07", "2026-12-11"]],
    ["last_week", ["2026-11-30", "2026-12-06"]],
    ["this_month", ["2026-12-01", "2026-12-11"]],
    ["last_month", ["2026-11-01", "2026-11-30"]],
    ["last_30_days", ["2026-11-12", "2026-12-11"]],
    ["last_90_days", ["2026-09-13", "2026-12-11"]],
    ["this_quarter", ["2026-10-01", "2026-12-11"]],
    ["ytd", ["2026-01-01", "2026-12-11"]],
  ] as const)("%s", (preset, expected) => {
    expect(keys(resolveRange(preset, opts))).toEqual(expected);
  });

  it("uses the business timezone for 'today' late in the evening", () => {
    // 11:30pm Eastern on Dec 11 is already Dec 12 in UTC.
    const late = resolveRange("today", { ...opts, now: new Date("2026-12-12T04:30:00Z") });
    expect(keys(late)).toEqual(["2026-12-11", "2026-12-11"]);
  });

  it("range end is exclusive midnight Eastern", () => {
    const r = resolveRange("today", opts);
    expect(r.start.toISOString()).toBe("2026-12-11T05:00:00.000Z");
    expect(r.end.toISOString()).toBe("2026-12-12T05:00:00.000Z");
  });

  it("custom ranges are validated and ordered", () => {
    const r = resolveRange("custom", { ...opts, customStart: "2026-10-31", customEnd: "2026-10-01" });
    expect(keys(r)).toEqual(["2026-10-01", "2026-10-31"]);
    const bad = resolveRange("custom", { ...opts, customStart: "not-a-date" });
    expect(bad.endKey).toBe("2026-12-11");
  });
});

describe("previous comparable period", () => {
  it.each([
    ["today", ["2026-12-10", "2026-12-10"]],
    ["this_week", ["2026-11-30", "2026-12-04"]],
    ["this_month", ["2026-11-01", "2026-11-11"]],
    ["last_month", ["2026-10-01", "2026-10-31"]],
    ["last_30_days", ["2026-10-13", "2026-11-11"]],
    ["this_quarter", ["2026-07-01", "2026-09-10"]],
    ["ytd", ["2025-01-01", "2025-12-11"]],
  ] as const)("%s", (preset, expected) => {
    expect(keys(previousComparableRange(resolveRange(preset, opts), 1))).toEqual(expected);
  });

  it("month-to-date on the 31st compares with a shorter month correctly", () => {
    const r = resolveRange("this_month", { ...opts, now: new Date("2026-03-31T16:00:00Z") });
    expect(keys(previousComparableRange(r, 1))).toEqual(["2026-02-01", "2026-02-28"]);
  });
});

describe("trend buckets", () => {
  it("monthly buckets for long ranges, last one clipped to the range end", () => {
    const b = trendBuckets(resolveRange("this_month", opts), 3, 1);
    expect(b.map(keys)).toEqual([
      ["2026-10-01", "2026-10-31"],
      ["2026-11-01", "2026-11-30"],
      ["2026-12-01", "2026-12-11"],
    ]);
  });

  it("weekly buckets for short ranges", () => {
    const b = trendBuckets(resolveRange("this_week", opts), 2, 1);
    expect(b.map(keys)).toEqual([
      ["2026-11-30", "2026-12-06"],
      ["2026-12-07", "2026-12-11"],
    ]);
  });
});
