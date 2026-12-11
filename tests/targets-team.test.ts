import { describe, expect, it } from "vitest";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import { computeLeaderboard } from "@/lib/metrics/leaderboard";
import {
  evaluateStatus,
  monthlyTargetForRange,
  resolveTarget,
  teamMonthlySalesTarget,
  type TargetRecord,
} from "@/lib/metrics/targets";
import { computeTeamTable } from "@/lib/metrics/team-table";
import { calendarFromRules } from "@/lib/time/calendar";
import { ALL, MARK, REPS, REP_A, REP_B, ctx, et, opp, quote, range, rep, won, lost } from "./helpers";

let n = 0;
function t(p: Partial<TargetRecord> & Pick<TargetRecord, "measure" | "scope" | "value">): TargetRecord {
  return {
    id: `t${++n}`,
    scopeId: null,
    kind: "target",
    status: "approved",
    effectiveFrom: "2026-01-01",
    effectiveTo: null,
    source: "test",
    notes: null,
    createdAt: "2026-01-01T00:00:00Z",
    createdBy: null,
    ...p,
  };
}

describe("target precedence and history", () => {
  const records = [
    t({ measure: "win_rate_count", scope: "company", value: 10 }),
    t({ measure: "win_rate_count", scope: "product_line", scopeId: "Kennels", value: 15 }),
    t({ measure: "win_rate_count", scope: "rep", scopeId: REP_A, value: 8, effectiveTo: "2026-06-30" }),
    t({ measure: "win_rate_count", scope: "rep", scopeId: REP_A, value: 9, effectiveFrom: "2026-07-01" }),
    t({ measure: "win_rate_count", scope: "company", value: 99, kind: "benchmark", status: "unverified" }),
  ];

  it("individual overrides product line, which overrides company", () => {
    expect(resolveTarget(records, "win_rate_count", { repId: REP_A, repProductLines: ["Kennels"] }, "2026-12-01")?.value).toBe(9);
    expect(resolveTarget(records, "win_rate_count", { repId: REP_B, repProductLines: ["Kennels"] }, "2026-12-01")?.value).toBe(15);
    expect(resolveTarget(records, "win_rate_count", { repId: "other", repProductLines: ["Coops"] }, "2026-12-01")?.value).toBe(10);
  });

  it("uses the target that was in effect on the date being reported", () => {
    expect(resolveTarget(records, "win_rate_count", { repId: REP_A }, "2026-03-15")?.value).toBe(8);
    expect(resolveTarget(records, "win_rate_count", { repId: REP_A }, "2026-07-01")?.value).toBe(9);
  });

  it("benchmarks never act as targets", () => {
    expect(resolveTarget([records[4]], "win_rate_count", {}, "2026-12-01")).toBeNull();
  });

  it("team revenue target is the sum of rep targets, or unknown if any rep lacks one", () => {
    const rev = [
      t({ measure: "monthly_sales_dollars", scope: "rep", scopeId: REP_A, value: 400000 }),
      t({ measure: "monthly_sales_dollars", scope: "product_line", scopeId: "Kennels", value: 100000 }),
    ];
    const both = teamMonthlySalesTarget(rev, REPS.slice(0, 2), null, "2026-12-01");
    expect(both.value).toBe(500000);
    const missing = teamMonthlySalesTarget(rev.slice(0, 1), REPS.slice(0, 2), null, "2026-12-01");
    expect(missing.value).toBeNull();
    expect(missing.missing).toEqual(["Rep B"]);
  });
});

describe("status colors", () => {
  it("higher is better: green at/above, amber within the band, red below", () => {
    expect(evaluateStatus(25, 25, "higher_is_better", 10)).toBe("good");
    expect(evaluateStatus(23, 25, "higher_is_better", 10)).toBe("warning");
    expect(evaluateStatus(22, 25, "higher_is_better", 10)).toBe("critical");
  });
  it("lower is better is inverted", () => {
    expect(evaluateStatus(35, 40, "lower_is_better", 10)).toBe("good");
    expect(evaluateStatus(43, 40, "lower_is_better", 10)).toBe("warning");
    expect(evaluateStatus(50, 40, "lower_is_better", 10)).toBe("critical");
  });
  it("gray when there is no value, no target, or the measure is informational", () => {
    expect(evaluateStatus(null, 10, "higher_is_better", 10)).toBe("none");
    expect(evaluateStatus(10, null, "higher_is_better", 10)).toBe("none");
    expect(evaluateStatus(10, 5, "informational", 10)).toBe("none");
  });
  it("prorates a monthly target by business days", () => {
    const cal = calendarFromRules(DEFAULT_BUSINESS_RULES);
    expect(monthlyTargetForRange(220000, "2026-12-01", "2026-12-31", cal)).toBeCloseTo(220000);
    expect(monthlyTargetForRange(220000, "2026-12-01", "2026-12-11", cal)).toBeCloseTo(90000); // 9 of 22 days
    expect(monthlyTargetForRange(100000, "2026-11-01", "2026-12-31", cal)).toBeCloseTo(200000);
  });
});

describe("team table and leaderboard", () => {
  const asOf = et("2026-12-11", "12:00");
  function quotes(owner: string, wonCount: number, total: number) {
    const opps = [];
    const qs = [];
    for (let i = 0; i < total; i++) {
      const base = opp({ ownerId: owner });
      opps.push(i < wonCount ? won(base, et("2026-07-01")) : lost(base, et("2026-07-01")));
      qs.push(quote(base.id, et("2026-06-02")));
    }
    return { opps, qs };
  }

  it("team percentages use combined numerators and denominators", () => {
    const a = quotes(REP_A, 1, 2); // 50%
    const b = quotes(REP_B, 1, 10); // 10%
    const c = ctx({ opportunities: [...a.opps, ...b.opps], quotes: [...a.qs, ...b.qs] }, asOf);
    const { rows, total } = computeTeamTable(c, [], ALL, range("2026-06-01", "2026-06-30"));
    expect(rows.map((r) => r.winRate)).toEqual([50, 10]);
    expect(total.winRate).toBeCloseTo((2 / 12) * 100); // 16.7%, not (50 + 10) / 2 = 30%
  });

  it("excluded people never appear as rows or in totals", () => {
    const a = quotes(REP_A, 1, 2);
    const m = quotes(MARK, 5, 5);
    const c = ctx({ opportunities: [...a.opps, ...m.opps], quotes: [...a.qs, ...m.qs] }, asOf);
    const { rows, total } = computeTeamTable(c, [], ALL, range("2026-06-01", "2026-06-30"));
    expect(rows.map((r) => r.name)).toEqual(["Rep A", "Rep B"]);
    expect(total.quotesCreated).toBe(2);
  });

  it("inactive reps are left out", () => {
    const a = quotes(REP_A, 1, 2);
    const c = ctx({ opportunities: a.opps, quotes: a.qs }, asOf, {}, [rep(REP_A, "Rep A", ["Barns"], { active: false }), rep(REP_B, "Rep B")]);
    expect(computeTeamTable(c, [], ALL, range("2026-06-01", "2026-06-30")).total.quotesCreated).toBe(0);
  });

  it("leaderboards require a minimum sample for percentage rankings", () => {
    const a = quotes(REP_A, 1, 1); // 100% from one quote
    const b = quotes(REP_B, 3, 12); // 25% from twelve
    const c = ctx({ opportunities: [...a.opps, ...b.opps], quotes: [...a.qs, ...b.qs] }, asOf);
    const lb = computeLeaderboard("win_rate", c, ALL, range("2026-06-01", "2026-06-30"));
    expect(lb.top?.repId).toBe(REP_B);
    expect(lb.ranked.map((e) => e.repId)).toEqual([REP_B]);
    expect(lb.unranked[0].repId).toBe(REP_A);
    expect(lb.unranked[0].reason).toMatch(/at least 10/);
    expect(lb.ranked.find((e) => e.repId === MARK)).toBeUndefined();
  });
});
