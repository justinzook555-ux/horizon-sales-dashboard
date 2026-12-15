import { SCORE_METRIC_DEFS, type ScoreMetricKey } from "@/lib/config/scorecard";
import { NA, money, moneyCompact, num, num1 } from "@/lib/format";

/** Scorecard values as shown on screen. Safe to use in the browser. */
export function scoreValue(key: ScoreMetricKey, v: number | null | undefined, compact = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  switch (SCORE_METRIC_DEFS[key].unit) {
    case "count":
      return num(v);
    case "percent":
      return `${v.toFixed(1)}%`;
    case "currency":
      return compact ? moneyCompact(v) : money(v);
    case "per_week":
      return compact ? num1(v) : `${num1(v)}/wk`;
    case "hours_per_week":
      return compact ? `${(v / 60).toFixed(1)}h` : `${(v / 60).toFixed(1)} h/wk`;
  }
}

/** Signed gap to target in the metric's unit, e.g. "−12.4 pts", "+3", "−$4K". */
export function scoreGap(key: ScoreMetricKey, actual: number | null, target: number | null): string {
  if (actual === null || target === null) return NA;
  const d = actual - target;
  const unit = SCORE_METRIC_DEFS[key].unit;
  const rounded = unit === "currency" || unit === "count" ? Math.round(d) : Math.round((unit === "hours_per_week" ? d / 60 : d) * 10) / 10;
  const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "±";
  const a = Math.abs(rounded);
  switch (unit) {
    case "count":
      return `${sign}${num(a)}`;
    case "percent":
      return `${sign}${a.toFixed(1)} pts`;
    case "currency":
      return `${sign}${moneyCompact(a)}`;
    case "per_week":
      return `${sign}${num1(a)}/wk`;
    case "hours_per_week":
      return `${sign}${a.toFixed(1)} h/wk`;
  }
}

export function percentWhole(v: number | null | undefined): string {
  return v === null || v === undefined || !Number.isFinite(v) ? "—" : `${Math.round(v)}%`;
}
