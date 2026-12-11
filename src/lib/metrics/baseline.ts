import { KPI_HEADLINE, MEASURES, type KpiKey } from "@/lib/config/metrics";
import { addDaysToKey, dateKeyInTz } from "@/lib/time/calendar";
import { rangeFromKeys, type DateRange } from "@/lib/time/ranges";
import type { Scope } from "./common";
import type { MetricContext } from "./context";
import { computeKpiRaw, kpiValue } from "./kpis";

/**
 * Rolling baseline: a representative's own performance over the last N days
 * (default 90). For quote win rate the window is shifted back by the cohort
 * maturity period so only quotes that have had time to close are used.
 * Call-dependent metrics automatically exclude days before call data.
 */

export interface Baseline {
  key: KpiKey;
  range: DateRange;
  value: number | null;
  sample: number;
  sufficient: boolean;
  /** Suggestion only. Never applied automatically. */
  suggestedTarget: number | null;
  note: string | null;
}

export function baselineRange(key: KpiKey, ctx: MetricContext): DateRange {
  const today = dateKeyInTz(ctx.asOf, ctx.cal.timezone);
  const shift = key === "win_rate" ? ctx.rules.quoteCohortMaturityDays : 0;
  const end = addDaysToKey(today, -shift);
  const start = addDaysToKey(end, -(ctx.rules.baselineDays - 1));
  return rangeFromKeys(start, end, ctx.cal.timezone, "custom", `${ctx.rules.baselineDays}-day baseline`);
}

export function computeBaseline(key: KpiKey, ctx: MetricContext, scope: Scope): Baseline {
  const range = baselineRange(key, ctx);
  const raw = computeKpiRaw(key, ctx, scope, range);
  let v = kpiValue(raw, ctx.rules.minSampleSize);
  // Sales and calls are amounts/volumes: express sales as a monthly figure.
  if (key === "sales" && v.value !== null) {
    v = { ...v, value: (v.value / ctx.rules.baselineDays) * 30.4375 };
  }
  const dir = MEASURES[KPI_HEADLINE[key]].direction;
  const p = ctx.rules.suggestedImprovementPercent / 100;
  let suggested: number | null = null;
  if (v.value !== null && v.sufficient && dir !== "informational") {
    suggested = dir === "higher_is_better" ? v.value * (1 + p) : v.value * (1 - p);
    if (MEASURES[KPI_HEADLINE[key]].unit === "percent") suggested = Math.min(100, suggested);
  }
  const notes: string[] = [];
  if (v.coverage.partial || v.coverage.unavailable) notes.push(v.coverage.note ?? "Partial data.");
  if (!v.sufficient) notes.push(`Not enough data yet (n=${v.sample}).`);
  return {
    key,
    range,
    value: v.value,
    sample: v.sample,
    sufficient: v.sufficient,
    suggestedTarget: suggested,
    note: notes.length ? notes.join(" ") : null,
  };
}
