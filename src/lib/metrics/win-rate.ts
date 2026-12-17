import type { DateRange } from "@/lib/time/ranges";
import { cohortRange, matureBefore, type CohortRange } from "./cohort";
import { inRange, ratio, type Ratio, type Scope } from "./common";
import { matchesProductLine, scopeHasRep, type MetricContext, type QuotedOpportunity } from "./context";

/**
 * Metric 1: Quote win rate, by quote cohort.
 *
 * The cohort is every opportunity whose FIRST quote was sent in the range.
 * Each is judged on its eventual outcome, whenever it closed. Revisions of a
 * quote for the same opportunity count once. Cohorts younger than the
 * maturity period are reported separately ("immature") so recent quotes that
 * simply haven't had time to close don't drag the rate down.
 */

export type QuoteOutcome = "won" | "lost" | "open";

export interface WinRateRow {
  opportunityId: string;
  name: string;
  ownerId: string;
  productLine: string | null;
  firstQuoteAt: Date;
  amount: number | null;
  revisions: number;
  outcome: QuoteOutcome;
  closedAt: Date | null;
  mature: boolean;
}

export interface CohortCounts {
  quoted: number;
  won: number;
  lost: number;
  open: number;
  quotedDollars: number;
  wonDollars: number;
  /** Quoted opportunities with no amount on any revision (left out of dollar rates). */
  missingAmounts: number;
}

export interface WinRateResult {
  /** Headline: mature cohorts only. */
  countRate: Ratio;
  dollarRate: Ratio;
  mature: CohortCounts;
  immature: CohortCounts;
  /** Totals across the whole cohort (mature + immature). */
  all: CohortCounts;
  quoteRevisions: number;
  maturityCutoff: Date;
  rows: WinRateRow[];
}

export function outcomeOf(q: QuotedOpportunity): QuoteOutcome {
  if (q.opp.isWon) return "won";
  if (q.opp.isClosed) return "lost";
  return "open";
}

function emptyCounts(): CohortCounts {
  return { quoted: 0, won: 0, lost: 0, open: 0, quotedDollars: 0, wonDollars: 0, missingAmounts: 0 };
}

function add(c: CohortCounts, q: QuotedOpportunity, outcome: QuoteOutcome) {
  c.quoted++;
  c[outcome]++;
  if (q.amount === null) {
    c.missingAmounts++;
  } else {
    c.quotedDollars += q.amount;
    if (outcome === "won") c.wonDollars += q.amount;
  }
}

export function quotedOppsInScope(ctx: MetricContext, scope: Scope, range: DateRange): QuotedOpportunity[] {
  return ctx.quotedOpps.filter(
    (q) => scopeHasRep(scope, q.ownerId) && matchesProductLine(scope, q.productLine) && inRange(q.firstQuoteAt, range),
  );
}

/**
 * Quotes sent in the range, revisions included: every quote version whose
 * send time falls in the range (first quotes and revised ones), for the
 * scope's reps and product line. Win rate still counts each opportunity once.
 */
export function countQuotesSent(ctx: MetricContext, scope: Scope, range: DateRange): { quotes: number; revisions: number } {
  let quotes = 0;
  let revisions = 0;
  for (const q of ctx.quotedOpps) {
    if (!scopeHasRep(scope, q.ownerId) || !matchesProductLine(scope, q.productLine)) continue;
    q.sentTimes.forEach((t, i) => {
      if (!inRange(t, range)) return;
      quotes++;
      if (i > 0) revisions++;
    });
  }
  return { quotes, revisions };
}

export function computeWinRate(ctx: MetricContext, scope: Scope, range: DateRange): WinRateResult {
  // Whole days (see lastMatureKey): the same quotes are judged all day long.
  const tooRecent = matureBefore(ctx, ctx.rules.quoteCohortMaturityDays);
  const mature = emptyCounts();
  const immature = emptyCounts();
  const all = emptyCounts();
  const rows: WinRateRow[] = [];
  let revisions = 0;

  for (const q of quotedOppsInScope(ctx, scope, range)) {
    const outcome = outcomeOf(q);
    const isMature = q.firstQuoteAt.getTime() < tooRecent;
    add(isMature ? mature : immature, q, outcome);
    add(all, q, outcome);
    revisions += q.quotes.length;
    rows.push({
      opportunityId: q.opp.id,
      name: q.displayName,
      ownerId: q.ownerId,
      productLine: q.productLine,
      firstQuoteAt: q.firstQuoteAt,
      amount: q.amount,
      revisions: q.quotes.length,
      outcome,
      closedAt: q.opp.closedAt,
      mature: isMature,
    });
  }

  return {
    countRate: ratio(mature.won, mature.quoted),
    dollarRate: ratio(mature.wonDollars, mature.quotedDollars),
    mature,
    immature,
    all,
    quoteRevisions: revisions,
    maturityCutoff: new Date(tooRecent),
    rows,
  };
}

/**
 * The quote cohort a win rate should be judged on (see cohort.ts): if every
 * quote in the selected range is still too recent to judge, the same-length
 * period one maturity window earlier, labelled as such.
 */
export function winRateCohortRange(ctx: MetricContext, range: DateRange): CohortRange {
  return cohortRange(ctx, range, "win_rate");
}
