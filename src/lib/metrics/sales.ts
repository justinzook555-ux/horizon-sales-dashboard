import type { DateRange } from "@/lib/time/ranges";
import { monthLabel, resolveRange, startOfWeekKey } from "@/lib/time/ranges";
import {
  addMonthsToKey,
  businessDaysInKeys,
  dateKeyInTz,
  firstOfMonthKey,
  lastOfMonthKey,
  parseKey,
  makeKey,
  startOfDayInTz,
  addDaysToKey,
} from "@/lib/time/calendar";
import { inRange, type Scope } from "./common";
import { scopeHasRep, type Deal, type MetricContext } from "./context";

/**
 * Metric 6: Dollars sold and average deal size.
 *
 * Source: QuickBooks when connected and verified, otherwise Salesforce
 * closed-won opportunities (labelled provisional). Multiple transactions
 * for the same order (deposit, installments, final invoice) are combined
 * into one deal; a deal is dated by its earliest transaction.
 *
 * Average deal size = total sold dollars ÷ number of unique deals.
 */

export interface SalesResult {
  dollars: number;
  deals: number;
  avgDealSize: number | null;
  rows: Deal[];
}

export function dealInScope(ctx: MetricContext, scope: Scope, d: Deal): boolean {
  if (!scopeHasRep(scope, d.repId)) return false;
  if (!scope.productLine) return true;
  if (d.productLine) return d.productLine === scope.productLine;
  // Source has no product line for this deal: fall back to the rep's assignment.
  return ctx.repById.get(d.repId)?.productLines.includes(scope.productLine) ?? false;
}

export function computeSales(ctx: MetricContext, scope: Scope, range: Pick<DateRange, "start" | "end">): SalesResult {
  const rows = ctx.deals.filter((d) => dealInScope(ctx, scope, d) && inRange(d.date, range));
  const dollars = rows.reduce((a, d) => a + d.amount, 0);
  return { dollars, deals: rows.length, avgDealSize: rows.length ? dollars / rows.length : null, rows: rows.sort((a, b) => b.date.getTime() - a.date.getTime()) };
}

export interface MonthPoint {
  monthKey: string;
  label: string;
  dollars: number;
  deals: number;
}

export interface SalesSnapshot {
  today: number;
  thisWeek: number;
  thisMonth: number;
  ytd: number;
  monthDeals: number;
  previousMonth: number;
  monthBusinessDaysElapsed: number;
  monthBusinessDays: number;
  /** Projected month-end total at the current daily pace (null before the first business day). */
  projectedMonth: number | null;
  history: MonthPoint[];
}

export function salesSnapshot(ctx: MetricContext, scope: Scope, months = 12): SalesSnapshot {
  const tz = ctx.cal.timezone;
  const opts = { now: ctx.asOf, timezone: tz, weekStartsOn: ctx.rules.weekStartsOn };
  const today = dateKeyInTz(ctx.asOf, tz);
  const dollars = (r: Pick<DateRange, "start" | "end">) => computeSales(ctx, scope, r).dollars;

  const month = resolveRange("this_month", opts);
  const monthSales = computeSales(ctx, scope, month);
  const prev = resolveRange("last_month", opts);
  const { y } = parseKey(today);
  const ytdStart = makeKey(y, 1, 1);

  const monthStart = firstOfMonthKey(today);
  const monthEnd = lastOfMonthKey(today);
  const elapsed = businessDaysInKeys(monthStart, today, ctx.cal);
  const total = businessDaysInKeys(monthStart, monthEnd, ctx.cal);

  const history: MonthPoint[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const s = addMonthsToKey(monthStart, -i);
    const r = { start: startOfDayInTz(s, tz), end: startOfDayInTz(addDaysToKey(lastOfMonthKey(s), 1), tz) };
    const res = computeSales(ctx, scope, r);
    history.push({ monthKey: s, label: monthLabel(s), dollars: res.dollars, deals: res.deals });
  }

  return {
    today: dollars(resolveRange("today", opts)),
    thisWeek: dollars({ start: startOfDayInTz(startOfWeekKey(today, ctx.rules.weekStartsOn), tz), end: startOfDayInTz(addDaysToKey(today, 1), tz) }),
    thisMonth: monthSales.dollars,
    ytd: dollars({ start: startOfDayInTz(ytdStart, tz), end: startOfDayInTz(addDaysToKey(today, 1), tz) }),
    monthDeals: monthSales.deals,
    previousMonth: dollars(prev),
    monthBusinessDaysElapsed: elapsed,
    monthBusinessDays: total,
    projectedMonth: elapsed > 0 ? (monthSales.dollars / elapsed) * total : null,
    history,
  };
}
