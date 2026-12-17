import { describe, expect, it } from "vitest";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import { SCORE_METRIC_DEFS, scoreBand } from "@/lib/config/scorecard";
import type { MeasureKey } from "@/lib/config/metrics";
import { applyVerification, buildActionItems } from "@/lib/metrics/action-center";
import {
  attainmentOf,
  categoriesWorstFirst,
  colorFor,
  computeScorecard,
  pointsToGoal,
  scoreColor,
  targetForPeriod,
  weakestCategories,
} from "@/lib/metrics/scorecard";
import type { TargetRecord } from "@/lib/metrics/targets";
import { REP_A, REP_B, MARK, ctx, et, opp, quote, range, sale } from "./helpers";

let n = 0;
function target(
  measure: MeasureKey,
  scope: TargetRecord["scope"],
  scopeId: string | null,
  value: number,
  effectiveFrom = "2026-01-01",
  effectiveTo: string | null = null,
  status: TargetRecord["status"] = "approved",
): TargetRecord {
  return {
    id: `t${++n}`,
    measure,
    scope,
    scopeId,
    kind: "target",
    status,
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
  // Monthly goals: A 20 quotes, B 14 quotes.
  target("monthly_quotes_created", "rep", REP_A, 20),
  target("monthly_quotes_created", "rep", REP_B, 14),
  target("win_rate_count", "company", null, 10),
  target("talk_before_quote_pct", "company", null, 75),
];

describe("the eight categories", () => {
  it("scores exactly the eight management categories; dollars and deal size are not scored", () => {
    expect(Object.keys(SCORE_METRIC_DEFS)).toEqual([
      "quotes_created",
      "win_rate",
      "first_contact",
      "follow_up",
      "action_items",
      "talk_before_quote",
      "outbound_calls",
      "talk_time",
    ]);
  });
});

describe("colors and attainment", () => {
  it("is pass or fail: green at or above target, red below (however close), gray when unknown", () => {
    expect(colorFor(1)).toBe("green");
    expect(colorFor(1.4)).toBe("green");
    expect(colorFor(0.99)).toBe("red");
    expect(colorFor(0.5)).toBe("red");
    expect(colorFor(null)).toBe("gray");
  });

  it("colors an overall score by its band", () => {
    expect(scoreColor(95)).toBe("green");
    expect(scoreColor(80)).toBe("green");
    expect(scoreColor(75)).toBe("yellow");
    expect(scoreColor(62.5)).toBe("red");
    expect(scoreColor(null)).toBe("gray");
  });

  it("counts the points still needed to reach the goal", () => {
    // The mock-up: 40 of 64 against 90% needs 18 more (58 of 64).
    expect(pointsToGoal(40, 64, 90)).toBe(18);
    expect(pointsToGoal(43, 48, 90)).toBe(1);
    expect(pointsToGoal(9, 10, 90)).toBe(0);
    expect(pointsToGoal(64, 64, 90)).toBe(0);
    expect(pointsToGoal(0, 0, 90)).toBe(0);
  });

  it("judges the value as displayed, so 89.96% shown as 90.0% meets a 90% target", () => {
    expect(attainmentOf(SCORE_METRIC_DEFS.follow_up, 89.96, 90)).toBe(1);
    expect(attainmentOf(SCORE_METRIC_DEFS.follow_up, 89.94, 90)).toBeLessThan(1);
  });

  it("uses the management score bands", () => {
    expect(scoreBand(100)).toBe("Excellent");
    expect(scoreBand(90)).toBe("Excellent");
    expect(scoreBand(89.4)).toBe("Good");
    // Judged at one decimal, as shown: 89.94% shows as 89.9%.
    expect(scoreBand(89.94)).toBe("Good");
    expect(scoreBand(62.5)).toBe("Underperforming");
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
  const card = computeScorecard(world(["quotes_created", "talk_before_quote", "win_rate"]), TARGETS, { repIds: [REP_A, REP_B, MARK], productLine: null, range: DEC });
  const a = card.reps.find((r) => r.repId === REP_A)!;
  const b = card.reps.find((r) => r.repId === REP_B)!;

  it("never includes excluded people", () => {
    expect(card.reps.map((r) => r.repId).sort()).toEqual([REP_A, REP_B].sort());
    // Possible points are salespeople × the categories counting toward the score. Win rate is
    // verified here but nobody has enough judged quotes yet, so (17 December 2026) it waits in
    // "Other metrics" instead: 2 salespeople × 2 categories = 4 possible points.
    expect(card.active).toEqual(["quotes_created", "talk_before_quote"]);
    expect(card.team.possible).toBe(4);
  });

  it("keeps a verified category nobody can be scored in off the board without changing the score", () => {
    expect(card.categories.win_rate.enabled).toBe(true);
    expect(card.categories.win_rate.repsScored).toBe(0);
    const points = card.reps.reduce((n, r) => n + r.points, 0);
    const eligible = card.reps.reduce((n, r) => n + r.eligible, 0);
    expect(card.team.points).toBe(points);
    expect(card.team.eligible).toBe(eligible);
    // It comes back by itself once someone can be scored in it.
    const scoredIn = card.active.every((k) => card.categories[k].repsScored > 0);
    expect(scoredIn).toBe(true);
  });

  it("gives a point only for meeting or beating target", () => {
    expect(a.metrics.quotes_created).toMatchObject({ value: 12, target: 10, color: "green", point: 1 });
    // 6 of a prorated 7 is close, but close earns nothing and is a plain miss.
    expect(b.metrics.quotes_created.target).toBeCloseTo(7, 6);
    expect(b.metrics.quotes_created).toMatchObject({ value: 6, color: "red", point: 0 });
    expect(a.metrics.talk_before_quote).toMatchObject({ value: 0, sample: 12, color: "red", point: 0 });
  });

  it("leaves unscored categories out, with the reason, instead of counting them as failures", () => {
    // Not verified comes first, whatever else is true.
    expect(a.metrics.first_contact).toMatchObject({ point: null, color: "gray", reason: "not_verified" });
    // Win rate is judged on quotes 90+ days old, and there are none.
    expect(a.metrics.win_rate).toMatchObject({ point: null, color: "gray", reason: "no_data", cohortLabel: "Quotes sent Sep 2 – Sep 16, 2026" });
    // Rep B has only 6 quotes, below the minimum of 10.
    expect(b.metrics.talk_before_quote).toMatchObject({ point: null, color: "gray", reason: "too_few" });
    const noTalkTarget = computeScorecard(world(["talk_before_quote"]), TARGETS.slice(0, 3), { repIds: [REP_A], productLine: null, range: DEC });
    expect(noTalkTarget.reps[0].metrics.talk_before_quote).toMatchObject({ value: 0, sample: 12, point: null, color: "gray", reason: "no_target" });
    // Before call logs began there is no data at all: never scored as zero.
    const august = computeScorecard(world(["outbound_calls"]), [target("outbound_calls_per_week", "company", null, 50)], { repIds: [REP_A], productLine: null, range: range("2026-08-01", "2026-08-31") });
    expect(august.reps[0].metrics.outbound_calls).toMatchObject({ value: null, point: null, color: "gray", reason: "no_data" });
  });

  it("only counts approved targets", () => {
    const proposed = [target("talk_before_quote_pct", "company", null, 75, "2026-01-01", null, "proposed")];
    const c = computeScorecard(world(["talk_before_quote"]), proposed, { repIds: [REP_A], productLine: null, range: DEC });
    expect(c.reps[0].metrics.talk_before_quote).toMatchObject({ target: 75, point: null, color: "gray", reason: "target_not_approved" });
    // A monthly goal is only approved when every month's goal used is.
    const mixed = [target("monthly_quotes_created", "rep", REP_A, 20, "2026-01-01", "2026-11-30"), target("monthly_quotes_created", "rep", REP_A, 20, "2026-12-01", null, "provisional")];
    const t = targetForPeriod(world([]), mixed, SCORE_METRIC_DEFS.quotes_created, { repId: REP_A, productLine: null, repProductLines: [] }, range("2026-11-01", "2026-12-15"));
    expect(t.approved).toBe(false);
  });

  it("scores reps on points earned of categories counted, and the team on all points", () => {
    expect(a).toMatchObject({ points: 1, eligible: 2, percent: 50, band: "Underperforming", color: "red" });
    expect(b).toMatchObject({ points: 0, eligible: 1, percent: 0, band: "Critical" });
    expect(card.team).toMatchObject({ points: 1, eligible: 3, target: 90, color: "red", needed: 2 });
    expect(card.team.percent).toBeCloseTo(100 / 3, 6);
  });

  it("summarises each category from all records combined, with the reason when nobody is scored", () => {
    const q = card.categories.quotes_created;
    expect(q.team.value).toBe(18);
    expect(q.teamTarget).toBeCloseTo(17, 6);
    expect(q).toMatchObject({ repsMet: 1, repsScored: 2, metPercent: 50, teamColor: "green", reason: null });
    expect(card.categories.talk_before_quote).toMatchObject({ repsMet: 0, repsScored: 1, teamColor: "red", reason: null });
    expect(card.categories.win_rate).toMatchObject({ repsScored: 0, reason: "no_data", teamColor: "gray" });
    expect(card.categories.first_contact).toMatchObject({ repsScored: 0, reason: "not_verified", enabled: false });
  });

  it("lists categories worst first, unscored ones last", () => {
    expect(categoriesWorstFirst(card)).toEqual(["talk_before_quote", "quotes_created", "win_rate", "first_contact", "follow_up", "action_items", "outbound_calls", "talk_time"]);
    expect(weakestCategories(card)).toEqual(["talk_before_quote", "quotes_created"]);
  });

  it("limits to reps selling a product line when one is chosen", () => {
    const kennels = computeScorecard(world(["quotes_created"]), TARGETS, { repIds: [REP_A, REP_B], productLine: "Kennels", range: DEC });
    expect(kennels.reps.map((r) => r.repId)).toEqual([REP_B]);
  });
});

describe("Action Center verification", () => {
  it("keeps items that rest on unverified data apart and never high priority", () => {
    const c = world([]);
    const items = buildActionItems(c, { repIds: [REP_A, REP_B], productLine: null });
    expect(items.length).toBeGreaterThan(0);
    const none = applyVerification(items, []);
    expect(none.every((i) => !i.verified && i.reasons.every((r) => !r.verified))).toBe(true);
    const codes = new Set(items.flatMap((i) => i.reasons.map((r) => r.code)));
    // Verifying the categories behind every reason makes them all actionable again, with their own priority.
    const all = applyVerification(items, ["first_contact", "follow_up", "engagement", "outbound_calls"]);
    expect(all.every((i) => i.verified)).toBe(true);
    expect(all.map((i) => i.priority).sort()).toEqual(items.map((i) => i.priority).sort());
    expect(codes.size).toBeGreaterThan(0);
  });

  it("ranks verified items first, by the priority of their verified reasons only", () => {
    const base = { recordType: "Opportunity" as const, customerName: "X", repId: REP_A, productLine: null, quoteValue: null, daysSinceLastActivity: 3, flaggedAt: new Date(), verified: true, timing: "overdue" as const, due: null };
    const items = [
      { ...base, id: "1", recordId: "1", priority: "high" as const, reasons: [{ code: "high_value_stale" as const, label: "stale", priority: "high" as const, verified: true, due: null, timing: "overdue" as const }] },
      {
        ...base,
        id: "2",
        recordId: "2",
        priority: "high" as const,
        reasons: [
          { code: "no_engagement" as const, label: "no engagement", priority: "medium" as const, verified: true, due: null, timing: "expired" as const },
          { code: "follow_up_missed" as const, label: "missed", priority: "high" as const, verified: true, due: null, timing: "expired" as const },
        ],
      },
    ];
    const out = applyVerification(items, ["engagement"]);
    expect(out.map((i) => [i.id, i.verified, i.priority, i.timing])).toEqual([
      ["2", true, "medium", "expired"],
      ["1", false, "high", "overdue"],
    ]);
  });
});
