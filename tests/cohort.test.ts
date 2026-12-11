import { describe, expect, it } from "vitest";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import { cohortMaturityDays, cohortRange, rangeForMetric } from "@/lib/metrics/cohort";
import { computeFollowUp } from "@/lib/metrics/follow-up";
import { ONLY_A, REP_A, call, ctx, et, opp, quote, range } from "./helpers";

const asOf = et("2026-12-11", "12:00");

describe("quote cohorts (judging quotes only once their windows have closed)", () => {
  it("maturity follows the business rules", () => {
    expect(cohortMaturityDays("win_rate", DEFAULT_BUSINESS_RULES)).toBe(90);
    expect(cohortMaturityDays("engagement", DEFAULT_BUSINESS_RULES)).toBe(15);
    // Last follow-up window (around day 14) closes at the end of day 16.
    expect(cohortMaturityDays("follow_up", DEFAULT_BUSINESS_RULES)).toBe(17);
    expect(cohortMaturityDays("engagement", { ...DEFAULT_BUSINESS_RULES, engagementWindowDays: 21 })).toBe(22);
  });

  it("uses the selected range when at least part of it can be judged", () => {
    const c = ctx({}, asOf);
    const r = range("2026-11-01", "2026-12-11");
    const out = cohortRange(c, r, "follow_up");
    expect(out.lagged).toBe(false);
    expect(out.range.startKey).toBe("2026-11-01");
  });

  it("shifts a too-recent range back by the maturity period, and labels it", () => {
    const c = ctx({}, asOf);
    const r = range("2026-12-01", "2026-12-11");
    const fu = cohortRange(c, r, "follow_up");
    expect(fu.lagged).toBe(true);
    expect([fu.range.startKey, fu.range.endKey]).toEqual(["2026-11-14", "2026-11-24"]);
    expect(fu.range.label).toBe("Quotes sent Nov 14 – Nov 24, 2026");
    const eng = cohortRange(c, r, "engagement");
    expect([eng.range.startKey, eng.range.endKey]).toEqual(["2026-11-16", "2026-11-26"]);
  });

  it("never lags measures that aren't quote cohorts", () => {
    const c = ctx({}, asOf);
    const r = range("2026-12-01", "2026-12-11");
    expect(rangeForMetric(c, r, "sales").lagged).toBe(false);
    expect(rangeForMetric(c, r, "talk_before_quote").lagged).toBe(false);
  });

  it("every follow-up window in a lagged cohort has closed, so the rate is complete", () => {
    const o = opp({ ownerId: REP_A });
    // Sent on the last day of the lagged cohort (Nov 24): its day-14 window ends Dec 10.
    const c = ctx(
      {
        opportunities: [o],
        quotes: [quote(o.id, et("2026-11-24", "16:00"))],
        activities: [call({ ownerId: REP_A, occurredAt: et("2026-11-25", "10:00"), direction: "outbound", opportunityId: o.id })],
      },
      asOf,
    );
    const lagged = cohortRange(c, range("2026-12-01", "2026-12-11"), "follow_up").range;
    const r = computeFollowUp(c, ONLY_A, lagged);
    expect(r.milestones.every((m) => m.inProgress === 0)).toBe(true);
    expect(r.allMilestones.den).toBe(1);
  });
});
