import { SCORE_METRIC_DEFS, type ScoreMetricKey } from "@/lib/config/scorecard";
import { NA, num, num1 } from "@/lib/format";

/** Scorecard values as shown on screen. Safe to use in the browser. */
export function scoreValue(key: ScoreMetricKey, v: number | null | undefined, compact = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  switch (SCORE_METRIC_DEFS[key].unit) {
    case "count":
      return num(v);
    case "percent":
      return `${v.toFixed(1)}%`;
    case "per_week":
      return compact ? num1(v) : `${num1(v)}/wk`;
    case "hours_per_week":
      return compact ? `${(v / 60).toFixed(1)}h` : `${(v / 60).toFixed(1)} h/wk`;
  }
}

/**
 * A target as shown on screen: like scoreValue, but whole numbers lose their
 * ".0" ("90%", "50/wk", "5 h/wk"). Targets are set by hand, so the decimal
 * only adds noise.
 */
export function scoreTarget(key: ScoreMetricKey, v: number | null | undefined, compact = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const unit = SCORE_METRIC_DEFS[key].unit;
  const shown = unit === "hours_per_week" ? v / 60 : v;
  const r = Math.round(shown * 10) / 10;
  const n = Number.isInteger(r) ? String(r) : r.toFixed(1);
  switch (unit) {
    case "count":
      return num(v);
    case "percent":
      return `${n}%`;
    case "per_week":
      return compact ? n : `${n}/wk`;
    case "hours_per_week":
      return compact ? `${n}h` : `${n} h/wk`;
  }
}

/** Signed gap to target in the category's unit, e.g. "−12.4 pts", "+3", "−8.6/wk". */
export function scoreGap(key: ScoreMetricKey, actual: number | null, target: number | null): string {
  if (actual === null || target === null) return NA;
  const d = actual - target;
  const unit = SCORE_METRIC_DEFS[key].unit;
  const rounded = unit === "count" ? Math.round(d) : Math.round((unit === "hours_per_week" ? d / 60 : d) * 10) / 10;
  const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "±";
  const a = Math.abs(rounded);
  switch (unit) {
    case "count":
      return `${sign}${num(a)}`;
    case "percent":
      return `${sign}${a.toFixed(1)} pts`;
    case "per_week":
      return `${sign}${num1(a)}/wk`;
    case "hours_per_week":
      return `${sign}${a.toFixed(1)} h/wk`;
  }
}

/** A score percentage to one decimal, without a trailing ".0": "62.5%", "75%". */
export function scorePercent(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const r = Math.round(v * 10) / 10;
  return `${Number.isInteger(r) ? r : r.toFixed(1)}%`;
}

export function percentWhole(v: number | null | undefined): string {
  return v === null || v === undefined || !Number.isFinite(v) ? "—" : `${Math.round(v)}%`;
}
