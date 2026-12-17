import type { BusinessRules } from "@/lib/config/business-rules";
import { addDaysToKey, dateKeyInTz, startOfDayInTz } from "@/lib/time/calendar";
import { formatKeySpan, rangeFromKeys, type DateRange } from "@/lib/time/ranges";
import type { MetricContext } from "./context";

/**
 * Quote-cohort metrics (win rate, follow-up compliance, engagement) can only
 * be judged once each quote's window has closed. A quote sent yesterday has
 * not "missed" its day-14 follow-up yet, and has not had time to be won.
 *
 * If EVERY quote in the selected range is still too recent, the metric is
 * judged on the same-length period one maturity window earlier, and the
 * card says so ("Quotes sent Nov 14 – Nov 24"). If only some are too recent,
 * the selected range is used and the too-recent quotes are left out of the
 * rate (shown separately as "still open").
 */
export type CohortMetric = "win_rate" | "follow_up" | "engagement";

export function isCohortMetric(key: string): key is CohortMetric {
  return key === "win_rate" || key === "follow_up" || key === "engagement";
}

/** Days after a quote is sent before its outcome for this metric is final. */
export function cohortMaturityDays(metric: CohortMetric, rules: BusinessRules): number {
  switch (metric) {
    case "win_rate":
      return rules.quoteCohortMaturityDays;
    case "engagement":
      return rules.engagementWindowDays + 1;
    case "follow_up": {
      let max = 1;
      for (const m of rules.followUpMilestones) {
        // Business-day windows: allow for weekends and a few holidays.
        const days = m.basis === "calendar_days" ? m.endOffset + 1 : Math.ceil(((m.endOffset + 1) * 7) / 5) + 4;
        max = Math.max(max, days);
      }
      return max;
    }
  }
}

export interface CohortRange {
  range: DateRange;
  lagged: boolean;
}

/**
 * Quotes count as old enough to judge by whole days in the business time
 * zone: a quote sent on Sep 18 is judged from Dec 17 (90 days) all day,
 * however late in the day it was sent. So every page, and the same page
 * an hour later, judges the same quotes on the same records.
 */
export function lastMatureKey(ctx: MetricContext, days: number): string {
  return addDaysToKey(dateKeyInTz(ctx.asOf, ctx.cal.timezone), -days);
}

/** The first instant that is too recent to judge: the start of the day after lastMatureKey. */
export function matureBefore(ctx: MetricContext, days: number): number {
  return startOfDayInTz(addDaysToKey(lastMatureKey(ctx, days), 1), ctx.cal.timezone).getTime();
}

export function cohortRange(ctx: MetricContext, range: DateRange, metric: CohortMetric): CohortRange {
  const days = cohortMaturityDays(metric, ctx.rules);
  if (range.startKey <= lastMatureKey(ctx, days)) return { range, lagged: false };
  const s = addDaysToKey(range.startKey, -days);
  const e = addDaysToKey(range.endKey, -days);
  return { range: rangeFromKeys(s, e, range.timezone, range.preset, `Quotes sent ${formatKeySpan(s, e)}`), lagged: true };
}

/** The range a KPI is computed on: lagged for cohort metrics, as selected otherwise. */
export function rangeForMetric(ctx: MetricContext, range: DateRange, key: string): CohortRange {
  return isCohortMetric(key) ? cohortRange(ctx, range, key) : { range, lagged: false };
}

/** "Quotes sent Nov 14 – Nov 28, 2026" for the quotes a delayed category judged, or null when none were. */
export function judgedSpan(rows: { firstQuoteAt: Date }[], timezone: string): string | null {
  if (!rows.length) return null;
  let lo = rows[0].firstQuoteAt;
  let hi = lo;
  for (const r of rows) {
    if (r.firstQuoteAt < lo) lo = r.firstQuoteAt;
    if (r.firstQuoteAt > hi) hi = r.firstQuoteAt;
  }
  return `Quotes sent ${formatKeySpan(dateKeyInTz(lo, timezone), dateKeyInTz(hi, timezone))}`;
}
