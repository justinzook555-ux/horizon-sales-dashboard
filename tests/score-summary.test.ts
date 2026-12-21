import { describe, expect, it } from "vitest";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import { SCORE_METRICS, SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import { computeScorecard } from "@/lib/metrics/scorecard";
import type { TargetRecord } from "@/lib/metrics/targets";
import { ONE_POINT_RULE, summarizeScore, type ScoreSummaryInput } from "@/lib/score-summary";
import { percentWhole } from "@/lib/scorecard-format";
import { REP_A, REP_B, ctx, et, opp, quote, range } from "./helpers";

const NOT_VERIFIED = SCORE_METRICS.map((k) => ({ label: SCORE_METRIC_DEFS[k].label, note: "Not verified" }));

function input(p: Partial<ScoreSummaryInput>): ScoreSummaryInput {
  return {
    subject: "team",
    points: 0,
    eligible: 0,
    possible: 48,
    goal: 90,
    verifiedCount: 0,
    categoriesTotal: 8,
    leftOut: NOT_VERIFIED,
    gaps: [],
    canSetUp: true,
    ...p,
  };
}

describe("score summary: zero coverage", () => {
  it("shows one setup message, the coverage and the next step when nothing is verified", () => {
    const s = summarizeScore(input({}));
    expect(s.state).toBe("setup");
    if (s.state !== "setup") return;
    expect(s.headline).toBe("Not scored yet");
    expect(s.reason).toMatch(/^No category has been verified yet/);
    expect(s.coverage).toBe("Coverage: 0 of 48 possible points counted · 0 of 8 categories verified.");
    expect(s.nextStep).toMatch(/Data checks/);
    // No percentage, goal or loss wording while nothing counts.
    expect(JSON.stringify(s)).not.toMatch(/%|missed|lost|0 points earned/);
  });

  it("points to targets when categories are verified but none can be counted yet", () => {
    const s = summarizeScore(input({ verifiedCount: 2, leftOut: NOT_VERIFIED.slice(2) }));
    expect(s.state).toBe("setup");
    if (s.state !== "setup") return;
    expect(s.reason).toMatch(/^2 categories are verified, but no rep has an approved target/);
    expect(s.coverage).toBe("Coverage: 0 of 48 possible points counted · 2 of 8 categories verified.");
    expect(s.nextStep).toMatch(/approve targets/);
  });

  it("tells a rep there is nothing for them to do yet", () => {
    const s = summarizeScore(input({ subject: "rep", possible: 8, canSetUp: false }));
    expect(s.state === "setup" && s.nextStep).toBe("Nothing to do here yet: scores appear once management has checked the data and approved targets.");
  });
});

describe("score summary: categories left out for different reasons", () => {
  it("puts each reason after the categories it applies to, not all reasons in one bracket", () => {
    const s = summarizeScore(
      input({
        points: 5,
        eligible: 5,
        possible: 8,
        verifiedCount: 6,
        leftOut: [
          { label: "Quotes created", note: "Not verified" },
          { label: "Same-day contact", note: "Call logs unclear" },
          { label: "Action items done", note: "Not verified" },
        ],
      }),
    );
    expect(s.coverage).toBe(
      "Coverage: 5 of 8 possible points counted · 6 of 8 categories verified. Not counted: Quotes created, Action items done (not verified); Same-day contact (call logs unclear).",
    );
    // One reason: worded as before.
    const one = summarizeScore(input({ points: 5, eligible: 6, possible: 8, verifiedCount: 6, leftOut: NOT_VERIFIED.slice(6) }));
    expect(one.coverage).toBe(`Coverage: 6 of 8 possible points counted · 6 of 8 categories verified. Not counted: ${NOT_VERIFIED.slice(6).map((c) => c.label).join(", ")} (not verified).`);
  });
});

describe("score summary: partial coverage", () => {
  const s = summarizeScore(
    input({
      points: 10,
      eligible: 16,
      verifiedCount: 3,
      leftOut: NOT_VERIFIED.slice(3),
      gaps: [
        { key: "follow_up", label: "Follow-up compliance", lost: 4, detail: "4 of 6 reps missed the 80% target (4 points lost)" },
        { key: "win_rate", label: "Quote win rate", lost: 2, detail: "2 of 6 reps missed the 25% target (2 points lost)" },
      ],
    }),
  );

  it("leads with the percentage and the points earned of points counted", () => {
    expect(s.state).toBe("scored");
    if (s.state !== "scored") return;
    expect(s.percentText).toBe("63%");
    expect(s.pointsText).toBe("10 points earned of 16 counted");
  });

  it("states the goal in whole points and how many more are needed", () => {
    if (s.state !== "scored") throw new Error("scored");
    // 90% of 16 = 14.4, so the goal is 15 whole points; 10 earned leaves 5.
    expect(s.goalText).toBe("Goal: 90% = 15 points of 16");
    expect(s.needed).toBe(5);
    expect(s.neededText).toBe("5 more whole points needed to reach the goal");
  });

  it("gives the one-point rule, the biggest gap and what is left out", () => {
    if (s.state !== "scored") throw new Error("scored");
    expect(s.rule).toBe(ONE_POINT_RULE);
    expect(s.biggestGap).toEqual({ key: "follow_up", label: "Follow-up compliance", text: "4 of 6 reps missed the 80% target (4 points lost)" });
    expect(s.coverage).toMatch(/^Coverage: 16 of 48 possible points counted · 3 of 8 categories verified\. Not counted: .+ \(not verified\)\.$/);
  });
});

describe("score summary: full coverage", () => {
  it("says the goal is reached and every point is counted", () => {
    const s = summarizeScore(input({ points: 44, eligible: 48, verifiedCount: 8, leftOut: [], gaps: [{ key: "talk_time", label: "Talk time", lost: 4, detail: "4 of 6 reps missed" }] }));
    expect(s.state).toBe("scored");
    if (s.state !== "scored") return;
    expect(s.percentText).toBe("92%");
    expect(s.goalText).toBe("Goal: 90% = 44 points of 48");
    expect(s.needed).toBe(0);
    expect(s.neededText).toBe("Goal reached");
    expect(s.coverage).toBe("Coverage: all 48 possible points counted.");
    expect(s.biggestGap?.key).toBe("talk_time");
  });

  it("has no biggest gap when every counted target is met, and uses 1 point in the singular", () => {
    const s = summarizeScore(input({ points: 8, eligible: 9, possible: 9, verifiedCount: 8, leftOut: [], gaps: [] }));
    if (s.state !== "scored") throw new Error("scored");
    expect(s.biggestGap).toBeNull();
    expect(s.needed).toBe(1);
    expect(s.neededText).toBe("1 more whole point needed to reach the goal");
  });
});

describe("score summary agrees with the scorecard engine", () => {
  const AS_OF = et("2026-12-15", "17:30");
  const DEC = range("2026-12-01", "2026-12-15");
  function world(scored: string[]) {
    const opportunities = [];
    const quotes = [];
    for (const [owner, count] of [
      [REP_A, 12],
      [REP_B, 4],
    ] as const) {
      for (let i = 0; i < count; i++) {
        const o = opp({ ownerId: owner, createdAt: et(`2026-12-0${1 + (i % 9)}`, "09:00") });
        opportunities.push(o);
        quotes.push(quote(o.id, et(`2026-12-0${1 + (i % 9)}`, "10:00")));
      }
    }
    return ctx({ opportunities, quotes }, AS_OF, { scorecard: { ...DEFAULT_BUSINESS_RULES.scorecard, scoredMetrics: scored } });
  }
  const target = (scopeId: string, value: number): TargetRecord => ({
    id: `t-${scopeId}`,
    measure: "monthly_quotes_created",
    scope: "rep",
    scopeId,
    kind: "target",
    status: "approved",
    value,
    effectiveFrom: "2026-01-01",
    effectiveTo: null,
    source: "test",
    notes: null,
    createdAt: "2026-01-01T00:00:00Z",
    createdBy: null,
  });
  const targets = [target(REP_A, 20), target(REP_B, 20)];
  const fromCard = (scored: string[]) => {
    const sc = computeScorecard(world(scored), targets, { repIds: [REP_A, REP_B], productLine: null, range: DEC });
    const verified = SCORE_METRICS.filter((k) => sc.categories[k].enabled);
    return {
      sc,
      s: summarizeScore({
        subject: "team",
        points: sc.team.points,
        eligible: sc.team.eligible,
        possible: sc.team.possible,
        goal: sc.team.target,
        verifiedCount: verified.length,
        categoriesTotal: 8,
        leftOut: [],
        gaps: [],
        canSetUp: true,
      }),
    };
  };

  it("zero coverage: nothing verified gives the setup state", () => {
    const { sc, s } = fromCard([]);
    expect(sc.team.eligible).toBe(0);
    expect(s.state).toBe("setup");
  });

  it("partial coverage: the same percentage, points and points needed as the engine and leaderboard", () => {
    const { sc, s } = fromCard(["quotes_created"]);
    // Dec 1–15 is 11 of 22 working days, so each rep's goal is 10 quotes: A (12) meets it, B (4) misses.
    // Possible points: 2 reps × 1 active category.
    expect([sc.team.points, sc.team.eligible, sc.team.possible]).toEqual([1, 2, 2]);
    expect(s.state).toBe("scored");
    if (s.state !== "scored") return;
    expect(s.percentText).toBe(percentWhole(sc.team.percent));
    expect(s.needed).toBe(sc.team.needed);
    expect(s.pointsText).toBe("1 point earned of 2 counted");
    expect(s.coverage).toBe("Coverage: all 2 possible points counted.");
  });
});
