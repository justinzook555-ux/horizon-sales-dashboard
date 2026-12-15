import { describe, expect, it } from "vitest";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import { SCORE_METRIC_DEFS, scoreBand } from "@/lib/config/scorecard";
import type { MeasureKey } from "@/lib/config/metrics";
import { attainmentOf, colorFor, computeScorecard, targetForPeriod, weakestCategories } from "@/lib/metrics/scorecard";
import type { TargetRecord } from "@/lib/metrics/targets";
import { REP_A, REP_B, MARK, ctx, et, opp, quote, range, sale } from "./helpers";

let n = 0;
function target(measure: MeasureKey, scope: TargetRecord["scope"], scopeId: string | null, value: number, effectiveFrom = "2026-01-01", effectiveTo: string | null = null): TargetRecord {
  return {
    id: `t${++n}`,
    measure,
    scope,
    scopeId,
    kind: "target",
    status: "approved",
    value,
    effectiveFrom,
    effectiveTo,
    source: "test",
    notes: null,
    createdAt: "2026-01-01T00:00:00Z",
    createdBy: null,
  };
}

const AS_OF = et("2026-12-15", "17:30");
const DEC = range("2026-12-01", "2026-12-15");

/** `count` quoted opportunities for a rep, first quoted early in December. */
function quoted(ownerId: string, count: number) {
  const opportunities = [];
  const quotes = [];
  for (let i = 0; i < count; i++) {
    const o = opp({ ownerId, createdAt: et(`2026-12-0${1 + (i % 9)}`, "09:00") });
    opportunities.push(o);
    quotes.push(quote(o.id, et(`2026-12-0${1 + (i % 9)}`, "10:00")));
  }
  return { opportunities, quotes };
}

function world(scored: string[]) {
  const a = quoted(REP_A, 12);
  const b = quoted(REP_B, 6);
  const sales = [
    sale({ repId: REP_A, dealKey: "A1", date: et("2026-12-03"), amount: 12000 }),
    sale({ repId: REP_B, dealKey: "B1", date: et("2026-12-04"), amount: 5000 }),
    sale({ repId: MARK, dealKey: "M1", date: et("2026-12-04"), amount: 99000 }),
  ];
  return ctx({ opportunities: [...a.opportunities, ...b.opportunities], quotes: [...a.quotes, ...b.quotes], sales }, AS_OF, {
    scorecard: { ...DEFAULT_BUSINESS_RULES.scorecard, scoredMetrics: scored },
  });
}

const TARGETS = [
  // Monthly goals: A 20 quotes, B 14 quotes; everyone $20,000.
  target("monthly_quotes_created", "rep", REP_A, 20),
  target("monthly_quotes_created", "rep", REP_B, 14),
  target("monthly_sales_dollars", "company", null, 20000),
  target("talk_before_quote_pct", "company", null, 75),
];

describe("colors and attainment", () => {
  it("is green at or above target, yellow from 80% of target, red below, gray when unknown", () => {
    expect(colorFor(1, 80)).toBe("green");
    expect(colorFor(1.4, 80)).toBe("green");
    expect(colorFor(0.8, 80)).toBe("yellow");
    expect(colorFor(0.99, 80)).toBe("yellow");
    expect(colorFor(0.79, 80)).toBe("red");
    expect(colorFor(null, 80)).toBe("gray");
  });

  it("judges the value as displayed, so 89.96% shown as 90.0% meets a 90% target", () => {
    expect(attainmentOf(SCORE_METRIC_DEFS.follow_up, 89.96, 90)).toBe(1);
    expect(attainmentOf(SCORE_METRIC_DEFS.follow_up, 89.94, 90)).toBeLessThan(1);
  });

  it("uses the management score bands", () => {
    expect(scoreBand(100)).toBe("Excellent");
    expect(scoreBand(90)).toBe("Excellent");
    expect(scoreBand(89.4)).toBe("Good");
    expect(scoreBand(80)).toBe("Good");
    expect(scoreBand(70)).toBe("Needs improvement");
    expect(scoreBand(60)).toBe("Underperforming");
    expect(scoreBand(50)).toBe("Underperforming");
    expect(scoreBand(40)).toBe("Critical");
    expect(scoreBand(null)).toBeNull();
  });
});

describe("prorating monthly goals", () => {
  it("scales a monthly goal by working days elapsed (Dec 1–15 is 11 of 22 working days)", () => {
    const c = world([]);
    const t = targetForPeriod(c, TARGETS, SCORE_METRIC_DEFS.quotes_created, { repId: REP_A, productLine: null, repProductLines: ["Barns"] }, DEC);
    expect(t.value).toBeCloseTo(10, 6);
    expect(t.scope).toBe("rep");
  });

  it("uses the goal in effect in each month", () => {
    const c = world([]);
    const ts = [target("monthly_quotes_created", "rep", REP_A, 20, "2026-01-01", "2026-11-30"), target("monthly_quotes_created", "rep", REP_A, 40, "2026-12-01")];
    const t = targetForPeriod(c, ts, SCORE_METRIC_DEFS.quotes_created, { repId: REP_A, productLine: null, repProductLines: [] }, range("2026-11-01", "2026-12-15"));
    expect(t.value).toBeCloseTo(20 + 40 * (11 / 22), 6);
  });

  it("has no target when part of the period has none", () => {
    const c = world([]);
    const ts = [target("monthly_quotes_created", "rep", REP_A, 40, "2026-12-01")];
    const t = targetForPeriod(c, ts, SCORE_METRIC_DEFS.quotes_created, { repId: REP_A, productLine: null, repProductLines: [] }, range("2026-11-01", "2026-12-15"));
    expect(t.value).toBeNull();
  });

  it("does not prorate rates", () => {
    const c = world([]);
    const t = targetForPeriod(c, TARGETS, SCORE_METRIC_DEFS.talk_before_quote, { repId: REP_A, productLine: null, repProductLines: [] }, DEC);
    expect(t.value).toBe(75);
  });
});

describe("computeScorecard", () => {
  const card = computeScorecard(world(["quotes_created", "dollars_sold", "win_rate"]), TARGETS, { repIds: [REP_A, REP_B, MARK], productLine: null, range: DEC });
  const a = card.reps.find((r) => r.repId === REP_A)!;
  const b = card.reps.find((r) => r.repId === REP_B)!;

  it("never includes excluded people", () => {
    expect(card.reps.map((r) => r.repId).sort()).toEqual([REP_A, REP_B].sort());
    expect(card.team.possible).toBe(20);
  });

  it("gives a point only for meeting or beating target", () => {
    expect(a.metrics.quotes_created).toMatchObject({ value: 12, target: 10, color: "green", point: 1 });
    // 6 of a prorated 7: yellow, and yellow earns nothing.
    expect(b.metrics.quotes_created.target).toBeCloseTo(7, 6);
    expect(b.metrics.quotes_created).toMatchObject({ value: 6, color: "yellow", point: 0 });
    expect(a.metrics.dollars_sold).toMatchObject({ value: 12000, color: "green", point: 1 });
    expect(b.metrics.dollars_sold).toMatchObject({ value: 5000, color: "red", point: 0 });
  });

  it("leaves unscored metrics out instead of counting them as failures", () => {
    // Win rate is judged on quotes 90+ days old, and there are none.
    expect(a.metrics.win_rate).toMatchObject({ point: null, color: "gray", reason: "no_data", cohortLabel: "Quotes sent Sep 2 – Sep 16, 2026" });
    const noTalkTarget = computeScorecard(world(["talk_before_quote"]), TARGETS.slice(0, 3), { repIds: [REP_A], productLine: null, range: DEC });
    expect(noTalkTarget.reps[0].metrics.talk_before_quote).toMatchObject({ value: 0, sample: 12, point: null, color: "gray", reason: "no_target" });
    // Target exists but management hasn't switched the metric on.
    expect(a.metrics.talk_before_quote).toMatchObject({ point: null, color: "gray", reason: "not_enabled" });
    // Rep B has only 6 quotes, below the minimum of 10.
    expect(b.metrics.talk_before_quote).toMatchObject({ point: null, color: "gray", reason: "too_few" });
    // Call logs exist for December, so no calls is a real zero (here with no target).
    expect(a.metrics.outbound_calls).toMatchObject({ value: 0, reason: "no_target" });
    // Before call logs began there is no data at all: never scored as zero.
    const august = computeScorecard(world(["outbound_calls"]), [target("outbound_calls_per_week", "company", null, 50)], { repIds: [REP_A], productLine: null, range: range("2026-08-01", "2026-08-31") });
    expect(august.reps[0].metrics.outbound_calls).toMatchObject({ value: null, point: null, color: "gray", reason: "no_data" });
  });

  it("scores reps on points earned of metrics scored, and the team on all points", () => {
    expect(a).toMatchObject({ points: 2, eligible: 2, percent: 100, band: "Excellent" });
    expect(b).toMatchObject({ points: 0, eligible: 2, percent: 0, band: "Critical" });
    expect(card.team).toMatchObject({ points: 2, eligible: 4, percent: 50, band: "Underperforming", target: 90, color: "red" });
  });

  it("summarises each category from all records combined, against the team's combined goal", () => {
    const q = card.categories.quotes_created;
    expect(q.team.value).toBe(18);
    expect(q.teamTarget).toBeCloseTo(17, 6);
    expect(q).toMatchObject({ repsMet: 1, repsScored: 2, metPercent: 50, teamColor: "green" });
    const d = card.categories.dollars_sold;
    expect(d.team.value).toBe(17000);
    expect(d.teamTarget).toBeCloseTo(20000, 6);
    expect(d.teamColor).toBe("yellow");
  });

  it("picks the weakest categories by reps meeting goal, then distance from target", () => {
    expect(weakestCategories(card)).toEqual(["dollars_sold", "quotes_created"]);
  });

  it("limits to reps selling a product line when one is chosen", () => {
    const kennels = computeScorecard(world(["quotes_created"]), TARGETS, { repIds: [REP_A, REP_B], productLine: "Kennels", range: DEC });
    expect(kennels.reps.map((r) => r.repId)).toEqual([REP_B]);
  });
});
