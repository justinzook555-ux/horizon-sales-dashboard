import { describe, expect, it } from "vitest";
import { computeWinRate } from "@/lib/metrics/win-rate";
import { ALL, MARK, ONLY_A, REP_A, REP_B, ctx, et, lost, opp, quote, range, won } from "./helpers";

const asOf = et("2026-12-11", "12:00");

describe("quote win rate (cohort based)", () => {
  it("counts each opportunity once no matter how many quote revisions it has", () => {
    const o = opp({ ownerId: REP_A });
    const c = ctx(
      {
        opportunities: [won(o, et("2026-08-01"))],
        quotes: [quote(o.id, et("2026-06-02"), 20000), quote(o.id, et("2026-06-05"), 22000), quote(o.id, et("2026-06-09"), 21000)],
      },
      asOf,
    );
    const r = computeWinRate(c, ONLY_A, range("2026-06-01", "2026-06-30"));
    expect(r.mature.quoted).toBe(1);
    expect(r.mature.won).toBe(1);
    expect(r.quoteRevisions).toBe(3);
    expect(r.countRate.value).toBe(100);
    // Default basis is the latest revision's amount.
    expect(r.mature.quotedDollars).toBe(21000);
  });

  it("places a quoted opportunity in the cohort of its FIRST quote, even if revised later", () => {
    const o = opp({ ownerId: REP_A });
    const c = ctx({ opportunities: [o], quotes: [quote(o.id, et("2026-05-28")), quote(o.id, et("2026-06-03"))] }, asOf);
    expect(computeWinRate(c, ONLY_A, range("2026-06-01", "2026-06-30")).all.quoted).toBe(0);
    expect(computeWinRate(c, ONLY_A, range("2026-05-01", "2026-05-31")).all.quoted).toBe(1);
  });

  it("credits a win to the quote cohort even when the deal closed in a later month", () => {
    const o = opp({ ownerId: REP_A });
    const c = ctx({ opportunities: [won(o, et("2026-09-15"))], quotes: [quote(o.id, et("2026-06-10"))] }, asOf);
    expect(computeWinRate(c, ONLY_A, range("2026-06-01", "2026-06-30")).mature.won).toBe(1);
    // ...and does not appear in September at all (no unrelated division).
    expect(computeWinRate(c, ONLY_A, range("2026-09-01", "2026-09-30")).all.quoted).toBe(0);
  });

  it("separates immature cohorts so recent quotes don't lower the rate", () => {
    const oldWon = opp({ ownerId: REP_A });
    const oldLost = opp({ ownerId: REP_A });
    const recentOpen = opp({ ownerId: REP_A });
    const c = ctx(
      {
        opportunities: [won(oldWon, et("2026-09-01")), lost(oldLost, et("2026-09-01")), recentOpen],
        quotes: [quote(oldWon.id, et("2026-08-03")), quote(oldLost.id, et("2026-08-04")), quote(recentOpen.id, et("2026-11-20"))],
      },
      asOf,
    );
    const r = computeWinRate(c, ONLY_A, range("2026-08-01", "2026-11-30"));
    expect(r.mature.quoted).toBe(2);
    expect(r.countRate.value).toBe(50);
    expect(r.immature.quoted).toBe(1);
    expect(r.immature.open).toBe(1);
    expect(r.all.quoted).toBe(3);
  });

  it("judges by whole days, so the same records give the same rate all day (17 December 2026)", () => {
    // Sent late on Sep 12 and early on Sep 13; 90 days later is Dec 11 and Dec 12.
    const late = opp({ ownerId: REP_A });
    const early = opp({ ownerId: REP_A });
    const data = { opportunities: [won(late, et("2026-10-01")), lost(early, et("2026-10-01"))], quotes: [quote(late.id, et("2026-09-12", "17:30")), quote(early.id, et("2026-09-13", "08:00"))] };
    const sep = range("2026-09-01", "2026-09-30");
    const morning = computeWinRate(ctx(data, et("2026-12-11", "08:00")), ONLY_A, sep);
    const evening = computeWinRate(ctx(data, et("2026-12-11", "18:00")), ONLY_A, sep);
    // Dec 11: the Sep 12 quote is judged from the start of the day, even though it was sent at 5:30 PM.
    expect(morning.mature.quoted).toBe(1);
    expect(morning.countRate.value).toBe(100);
    expect(evening.mature).toEqual(morning.mature);
    expect(evening.immature).toEqual(morning.immature);
    // Dec 12: the Sep 13 quote joins.
    expect(computeWinRate(ctx(data, et("2026-12-12", "07:00")), ONLY_A, sep).mature.quoted).toBe(2);
  });

  it("returns no rate (not 0%) when every quote is still immature", () => {
    const o = opp({ ownerId: REP_A });
    const c = ctx({ opportunities: [o], quotes: [quote(o.id, et("2026-12-01"))] }, asOf);
    const r = computeWinRate(c, ONLY_A, range("2026-12-01", "2026-12-11"));
    expect(r.countRate.value).toBeNull();
    expect(r.immature.quoted).toBe(1);
  });

  it("computes the dollar-based rate from won quoted dollars ÷ quoted dollars", () => {
    const big = opp({ ownerId: REP_A });
    const small = opp({ ownerId: REP_A });
    const noAmount = opp({ ownerId: REP_A });
    const c = ctx(
      {
        opportunities: [won(big, et("2026-07-01")), lost(small, et("2026-07-01")), lost(noAmount, et("2026-07-01"))],
        quotes: [quote(big.id, et("2026-06-01"), 30000), quote(small.id, et("2026-06-02"), 10000), quote(noAmount.id, et("2026-06-03"), null)],
      },
      asOf,
    );
    const r = computeWinRate(c, ONLY_A, range("2026-06-01", "2026-06-30"));
    expect(r.countRate.value).toBeCloseTo(33.33, 1);
    expect(r.dollarRate.value).toBe(75);
    expect(r.mature.missingAmounts).toBe(1);
  });

  it("excludes excluded people (e.g. Mark Zook) from everything", () => {
    const mine = opp({ ownerId: REP_A });
    const marks = opp({ ownerId: MARK });
    const c = ctx(
      { opportunities: [won(mine, et("2026-07-01")), won(marks, et("2026-07-01"))], quotes: [quote(mine.id, et("2026-06-01")), quote(marks.id, et("2026-06-01"))] },
      asOf,
    );
    const r = computeWinRate(c, ALL, range("2026-06-01", "2026-06-30"));
    expect(r.all.quoted).toBe(1);
    expect(r.rows.every((x) => x.ownerId !== MARK)).toBe(true);
  });

  it("filters by the opportunity's product line", () => {
    const barn = opp({ ownerId: REP_A, productLine: "Barns" });
    const kennel = opp({ ownerId: REP_B, productLine: "Kennels" });
    const c = ctx({ opportunities: [barn, kennel], quotes: [quote(barn.id, et("2026-06-01")), quote(kennel.id, et("2026-06-01"))] }, asOf);
    const r = computeWinRate(c, { repIds: [REP_A, REP_B], productLine: "Kennels" }, range("2026-06-01", "2026-06-30"));
    expect(r.all.quoted).toBe(1);
    expect(r.rows[0].productLine).toBe("Kennels");
  });

  it("supports other quote-amount bases", () => {
    const o = opp({ ownerId: REP_A });
    const ds = { opportunities: [o], quotes: [quote(o.id, et("2026-06-01"), 5000), quote(o.id, et("2026-06-02"), 9000), quote(o.id, et("2026-06-03"), 7000)] };
    expect(computeWinRate(ctx(ds, asOf, { quoteAmountBasis: "first_revision" }), ONLY_A, range("2026-06-01", "2026-06-30")).all.quotedDollars).toBe(5000);
    expect(computeWinRate(ctx(ds, asOf, { quoteAmountBasis: "largest_revision" }), ONLY_A, range("2026-06-01", "2026-06-30")).all.quotedDollars).toBe(9000);
  });
});
