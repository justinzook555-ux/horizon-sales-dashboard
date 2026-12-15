import type { KpiKey, MeasureKey } from "./metrics";

/**
 * The ten scorecard metrics. Each is worth one point per rep: meeting or
 * beating the rep's target earns the point, anything less earns nothing.
 * Every one is "higher is better".
 */
export const SCORE_METRICS = [
  "quotes_created",
  "win_rate",
  "first_contact",
  "follow_up",
  "engagement",
  "talk_before_quote",
  "dollars_sold",
  "avg_deal_size",
  "outbound_calls",
  "talk_time",
] as const;

export type ScoreMetricKey = (typeof SCORE_METRICS)[number];

export function isScoreMetricKey(v: unknown): v is ScoreMetricKey {
  return typeof v === "string" && (SCORE_METRICS as readonly string[]).includes(v);
}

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
export type ScoreUnit = "count" | "percent" | "currency" | "per_week" | "hours_per_week";

export interface ScoreMetricDef {
  key: ScoreMetricKey;
  label: string;
  /** Column heading in the rep scorecard. */
  short: string;
  /** Target record measure. */
  measure: MeasureKey;
  unit: ScoreUnit;
  basis: TargetBasis;
  /** The detailed page this metric drills into. */
  detail: KpiKey;
  /** Minimum sample before the metric can be scored: the business rule it uses, or none. */
  sample: "min_sample" | "min_deals" | null;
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
    recommendation: { text: "Individual rep goal (per month)", scope: "rep", value: null },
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
    recommendation: { text: "Benchmark by product line", scope: "product_line", value: null },
  },
  first_contact: {
    key: "first_contact",
    label: "First contact",
    short: "First contact",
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
  engagement: {
    key: "engagement",
    label: "Opportunity engagement",
    short: "Engagement",
    measure: "engagement_pct",
    unit: "percent",
    basis: "rate",
    detail: "engagement",
    sample: "min_sample",
    sampleNoun: "quotes",
    recommendation: { text: "75%", scope: "company", value: 75 },
  },
  talk_before_quote: {
    key: "talk_before_quote",
    label: "Talk before quote",
    short: "Talk first",
    measure: "talk_before_quote_pct",
    unit: "percent",
    basis: "rate",
    detail: "talk_before_quote",
    sample: "min_sample",
    sampleNoun: "quotes",
    recommendation: { text: "75%", scope: "company", value: 75 },
  },
  dollars_sold: {
    key: "dollars_sold",
    label: "Dollars sold",
    short: "Sold",
    measure: "monthly_sales_dollars",
    unit: "currency",
    basis: "monthly_volume",
    detail: "sales",
    sample: null,
    sampleNoun: "deals",
    recommendation: { text: "Individual sales goal (per month)", scope: "rep", value: null },
  },
  avg_deal_size: {
    key: "avg_deal_size",
    label: "Average deal size",
    short: "Avg deal",
    measure: "avg_deal_size",
    unit: "currency",
    basis: "average",
    detail: "sales",
    sample: "min_deals",
    sampleNoun: "deals",
    recommendation: { text: "Target by product line", scope: "product_line", value: null },
  },
  outbound_calls: {
    key: "outbound_calls",
    label: "Outbound calls",
    short: "Calls/wk",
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
    short: "Talk/wk",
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
  // Judge the whole-number percentage that is displayed, so the band always matches the number shown.
  const p = Math.round(percent);
  return (SCORE_BANDS.find((b) => p >= b.min) ?? SCORE_BANDS[SCORE_BANDS.length - 1]).label;
}
