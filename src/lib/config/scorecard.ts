import type { KpiKey, MeasureKey } from "./metrics";

/**
 * The eight scorecard categories (management, December 2026; "Action items
 * done" replaced "Talk after quote" on 17 December 2026). Each is worth
 * one point per rep: meeting or beating the rep's target earns the point,
 * anything less earns nothing. Every one is "higher is better".
 *
 * Dollars sold and average deal size are deliberately not scored; they stay
 * in the sales and financial reports.
 */
export const SCORE_METRICS = [
  "quotes_created",
  "win_rate",
  "first_contact",
  "follow_up",
  "action_items",
  "talk_before_quote",
  "outbound_calls",
  "talk_time",
] as const;

export type ScoreMetricKey = (typeof SCORE_METRICS)[number];

export function isScoreMetricKey(v: unknown): v is ScoreMetricKey {
  return typeof v === "string" && (SCORE_METRICS as readonly string[]).includes(v);
}

/**
 * Whose data management marks verified (Settings → Scorecard). Every scored
 * category, plus "engagement" (talk after quote): no longer scored since
 * 17 December 2026, but its verified mark still decides whether the Action
 * Center trusts the data behind "Talk with this customer about the quote".
 */
export type DataCategory = ScoreMetricKey | "engagement";

/** How a target is compared with actual performance. */
export type TargetBasis =
  /** A percentage; compared as is. */
  | "rate"
  /** A monthly amount, prorated by working days elapsed in the selected period. */
  | "monthly_volume"
  /** A per-rep weekly rate, compared with the rep's average week in the period. */
  | "weekly_rate"
  /** An average (per deal), compared as is. */
  | "average";

/** How values are shown. */
export type ScoreUnit = "count" | "percent" | "per_week" | "hours_per_week";

export interface ScoreMetricDef {
  key: ScoreMetricKey;
  label: string;
  /** Column heading in the rep scorecard. */
  short: string;
  /** Target record measure. */
  measure: MeasureKey;
  unit: ScoreUnit;
  basis: TargetBasis;
  /** The detailed page this metric drills into (none: Action items done, whose items are in the Action Center). */
  detail: KpiKey | null;
  /** Minimum sample before the metric can be scored: the business rule it uses, or none. */
  sample: "min_sample" | null;
  /** What the sample counts, e.g. "quotes". */
  sampleNoun: string;
  /** Starting recommendation from management (December 2026). Never applied automatically. */
  recommendation: { text: string; scope: "company" | "product_line" | "rep"; value: number | null };
}

export const SCORE_METRIC_DEFS: Record<ScoreMetricKey, ScoreMetricDef> = {
  quotes_created: {
    key: "quotes_created",
    label: "Quotes created",
    short: "Quotes",
    measure: "monthly_quotes_created",
    unit: "count",
    basis: "monthly_volume",
    detail: "win_rate",
    sample: null,
    sampleNoun: "quotes",
    recommendation: { text: "Individual monthly goal", scope: "rep", value: null },
  },
  win_rate: {
    key: "win_rate",
    label: "Quote win rate",
    short: "Win rate",
    measure: "win_rate_count",
    unit: "percent",
    basis: "rate",
    detail: "win_rate",
    sample: "min_sample",
    sampleNoun: "mature quotes",
    recommendation: { text: "Product-line goal", scope: "product_line", value: null },
  },
  first_contact: {
    key: "first_contact",
    label: "Same-day contact",
    short: "Same-day",
    measure: "same_day_contact_pct",
    unit: "percent",
    basis: "rate",
    detail: "speed_to_contact",
    sample: "min_sample",
    sampleNoun: "leads",
    recommendation: { text: "95% same business day", scope: "company", value: 95 },
  },
  follow_up: {
    key: "follow_up",
    label: "Follow-up compliance",
    short: "Follow-up",
    measure: "follow_up_all_pct",
    unit: "percent",
    basis: "rate",
    detail: "follow_up",
    sample: "min_sample",
    sampleNoun: "quotes",
    recommendation: { text: "90%", scope: "company", value: 90 },
  },
  action_items: {
    key: "action_items",
    label: "Action items done",
    short: "Action items",
    measure: "action_items_done_pct",
    unit: "percent",
    basis: "rate",
    // No metric page of its own: the work is listed in the Action Center.
    detail: null,
    sample: "min_sample",
    sampleNoun: "action items",
    recommendation: { text: "85%", scope: "company", value: 85 },
  },
  talk_before_quote: {
    key: "talk_before_quote",
    label: "Conversation before quote",
    short: "Talk first",
    measure: "talk_before_quote_pct",
    unit: "percent",
    basis: "rate",
    detail: "talk_before_quote",
    sample: "min_sample",
    sampleNoun: "customers",
    recommendation: { text: "75%", scope: "company", value: 75 },
  },
  outbound_calls: {
    key: "outbound_calls",
    label: "Outbound calls",
    short: "Calls / wk",
    measure: "outbound_calls_per_week",
    unit: "per_week",
    basis: "weekly_rate",
    detail: "calls",
    sample: null,
    sampleNoun: "calls",
    recommendation: { text: "50 per week", scope: "company", value: 50 },
  },
  talk_time: {
    key: "talk_time",
    label: "Talk time",
    short: "Talk / wk",
    // Stored in minutes per week; shown in hours.
    measure: "talk_minutes_per_week",
    unit: "hours_per_week",
    basis: "weekly_rate",
    detail: "calls",
    sample: null,
    sampleNoun: "connected calls",
    recommendation: { text: "5 hours per week", scope: "company", value: 300 },
  },
};

/** Score bands (management, December 2026). Team % and individual points/possible use the same bands. */
export const SCORE_BANDS = [
  { min: 90, label: "Excellent" },
  { min: 80, label: "Good" },
  { min: 70, label: "Needs improvement" },
  { min: 50, label: "Underperforming" },
  { min: 0, label: "Critical" },
] as const;

export type ScoreBand = (typeof SCORE_BANDS)[number]["label"];

export function scoreBand(percent: number | null): ScoreBand | null {
  if (percent === null || !Number.isFinite(percent)) return null;
  // Judge the percentage as displayed (one decimal), so the band always matches the number shown.
  const p = Math.round(percent * 10) / 10;
  return (SCORE_BANDS.find((b) => p >= b.min) ?? SCORE_BANDS[SCORE_BANDS.length - 1]).label;
}
