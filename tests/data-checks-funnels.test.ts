import { describe, expect, it } from "vitest";
import type { Activity, Opportunity, Quote } from "@/lib/domain/types";
import { cohortRange } from "@/lib/metrics/cohort";
import { computeDataChecks, type FunnelStep } from "@/lib/metrics/data-checks";
import { computeFollowUp } from "@/lib/metrics/follow-up";
import { addDaysToKey } from "@/lib/time/calendar";
import { ALL, REP_A, REP_B, call, ctx, et, opp, quote, range } from "./helpers";

/**
 * Regression for the Dec 15 live review: on Data checks, "Last 30 days"
 * showed 470 quotes with outreach (203%) and 327 meeting the first window
 * (142%), because those lines counted every quote in the 30 days while the
 * first line ("Quotes judged") only counted quotes whose windows had closed.
 * Every line now counts the same judged quotes; nothing is clamped.
 */

const asOf = et("2026-12-15", "12:00");
const DAY = 86_400_000;

interface Built {
  opps: Opportunity[];
  quotes: Quote[];
  activities: Activity[];
}

/** One quoted opportunity, first quote sent at `sent`, with optional follow-up calls (days after the quote). */
function quoted(b: Built, sent: Date, followUpDays: number[], owner = REP_A) {
  const o = opp({ ownerId: owner, createdAt: new Date(sent.getTime() - DAY) });
  b.opps.push(o);
  b.quotes.push(quote(o.id, sent));
  for (const d of followUpDays) {
    b.activities.push(
      call({ ownerId: owner, occurredAt: new Date(sent.getTime() + d * DAY + 3_600_000), direction: "outbound", opportunityId: o.id, callKey: `ck-${o.id}-${d}` }),
    );
  }
  return o;
}

/**
 * November 14–28: 246 quotes, all windows closed by Dec 15.
 *  - 13 met every milestone (calls on day 0, 7 and 14),
 *  - 60 only met the first one (a call on day 0),
 *  - 173 have nothing logged.
 * December 1–14: 300 newer quotes, each called the next day (still open):
 * about as many as live had, which is what pushed the old lines past 100%.
 */
function liveLike(): Built {
  const b: Built = { opps: [], quotes: [], activities: [] };
  for (let i = 0; i < 246; i++) {
    const day = addDaysToKey("2026-11-14", i % 15);
    const sent = et(day, "10:00");
    quoted(b, sent, i < 13 ? [0, 7, 14] : i < 73 ? [0] : [], i % 2 ? REP_B : REP_A);
  }
  for (let i = 0; i < 300; i++) quoted(b, et(addDaysToKey("2026-12-01", i % 14), "10:00"), [1]);
  return b;
}

const shares = (steps: FunnelStep[]) => steps.map((s) => (s.count / steps[0].count) * 100);

describe("Data checks quote funnels", () => {
  it("Dec 1–15: judged on the Nov 14–28 quotes; 13 of 246 met every milestone (5.3%)", () => {
    const b = liveLike();
    const c = ctx({ opportunities: b.opps, quotes: b.quotes, activities: b.activities }, asOf);
    const month = range("2026-12-01", "2026-12-15");

    const cohort = cohortRange(c, month, "follow_up");
    expect(cohort.lagged).toBe(true);
    expect([cohort.range.startKey, cohort.range.endKey]).toEqual(["2026-11-14", "2026-11-28"]);
    const fu = computeFollowUp(c, ALL, cohort.range);
    expect(fu.allMilestones.num).toBe(13);
    expect(fu.allMilestones.den).toBe(246);
    expect(((fu.allMilestones.num / fu.allMilestones.den) * 100).toFixed(1)).toBe("5.3");

    const d = computeDataChecks(c, month);
    const steps = d.followUpFunnel;
    expect(steps[0]).toEqual({ label: "Quotes judged (every follow-up window closed)", count: 246 });
    expect(steps.find((s) => s.label === "Met every window")?.count).toBe(13);
    // Since 16 Dec 2026 one window is enough: the same quotes, judged the same way, pass far more often.
    expect(fu.passed).toEqual(fu.anyMilestone);
    expect(steps.find((s) => s.label === "Met at least one window (passes follow-up)")?.count).toBe(fu.anyMilestone.num);
    expect([fu.passed.num, fu.passed.den]).toEqual([73, 246]);
    expect(fu.passed.value?.toFixed(1)).toBe("29.7");
    expect(steps.find((s) => s.label === "Any follow-up that counts, after the quote")?.count).toBe(73);
    expect(steps.find((s) => s.label.startsWith('Met "within 2 business days'))?.count).toBe(73);
    expect(shares(steps).every((p) => p <= 100)).toBe(true);
    expect(shares(steps).at(-1)!.toFixed(1)).toBe("5.3");
    expect(d.followUpCohort).toMatch(/^Judged: 246 quotes first sent Nov 14 – Nov 28, 2026\. The selected period is too recent to judge, so earlier quotes are used\./);
  });

  it("Last 30 days: newer quotes still in progress no longer push a line over 100%", () => {
    const b = liveLike();
    const c = ctx({ opportunities: b.opps, quotes: b.quotes, activities: b.activities }, asOf);
    const last30 = range("2026-11-16", "2026-12-15");
    const d = computeDataChecks(c, last30);

    // Quotes sent Nov 16–28 are judged (their windows have closed); Dec ones are not.
    const judged = b.quotes.filter((q) => q.createdAt >= et("2026-11-16", "00:00") && q.createdAt < et("2026-11-29", "00:00")).length;
    expect(d.followUpFunnel[0].count).toBe(judged);
    for (const s of d.followUpFunnel) expect(s.count).toBeLessThanOrEqual(judged);
    for (const s of d.engagementFunnel) expect(s.count).toBeLessThanOrEqual(d.engagementFunnel[0].count);
    expect(Math.max(...shares(d.followUpFunnel))).toBeLessThanOrEqual(100);
    expect(d.followUpCohort).toMatch(/^Judged: 212 quotes first sent Nov 16 – Nov 28, 2026\./);
    expect(d.followUpCohort).toMatch(/300 newer quotes are still open and not counted/);
  });

  it("counts each opportunity once, however many quote versions it has", () => {
    const b: Built = { opps: [], quotes: [], activities: [] };
    const o = quoted(b, et("2026-11-16", "10:00"), [0, 7, 14]);
    b.quotes.push(quote(o.id, et("2026-11-17", "10:00")), quote(o.id, et("2026-11-18", "10:00")));
    const c = ctx({ opportunities: b.opps, quotes: b.quotes, activities: b.activities }, asOf);
    const d = computeDataChecks(c, range("2026-11-16", "2026-11-20"));
    expect(d.followUpFunnel[0].count).toBe(1);
    expect(d.followUpFunnel.at(-1)?.count).toBe(1);
  });

  it("flags judged quotes with nothing logged after them, for a Salesforce spot-check", () => {
    const b = liveLike();
    const c = ctx({ opportunities: b.opps, quotes: b.quotes, activities: b.activities }, asOf);
    const check = computeDataChecks(c, range("2026-12-01", "2026-12-15")).checks.find((x) => x.key === "quote_follow_up");
    expect(check?.finding).toMatch(/^173 of 246 judged quotes \(70.3%\) have no call, email or task logged after the quote/);
    expect(check?.level).toBe("problem");
  });

  it("says 'no recorded contact', not 'never contacted'", () => {
    const d = computeDataChecks(ctx({}, asOf), range("2026-12-01", "2026-12-15"));
    const text = JSON.stringify(d);
    expect(text).not.toMatch(/never contacted|not contacted/i);
  });
});
