/**
 * Catalog of every measure a target or benchmark can be attached to.
 * The unit and direction drive formatting and the green/amber/red status.
 */

export type MeasureUnit = "percent" | "currency" | "count" | "count_per_week" | "minutes_per_week" | "hours";
export type Direction = "higher_is_better" | "lower_is_better" | "informational";

export type MeasureKey =
  | "win_rate_count"
  | "win_rate_dollars"
  | "same_day_contact_pct"
  | "median_response_hours"
  | "follow_up_all_pct"
  | "follow_up_legacy_call14_pct"
  | "engagement_pct"
  | "engagement_legacy_call14_pct"
  | "talk_before_quote_pct"
  | "action_items_done_pct"
  | "monthly_quotes_created"
  | "monthly_sales_dollars"
  | "avg_deal_size"
  | "outbound_calls_per_week"
  | "connected_calls_per_week"
  | "inbound_calls_per_week"
  | "talk_minutes_per_week"
  | "inbound_missed_pct";

export interface MeasureDef {
  key: MeasureKey;
  label: string;
  unit: MeasureUnit;
  direction: Direction;
  /** Can management set a target for this measure? */
  targetable: boolean;
  description: string;
}

export const MEASURES: Record<MeasureKey, MeasureDef> = {
  win_rate_count: {
    key: "win_rate_count",
    label: "Quote win rate (count)",
    unit: "percent",
    direction: "higher_is_better",
    targetable: true,
    description: "Won quoted opportunities ÷ quoted opportunities, mature quote cohorts only.",
  },
  win_rate_dollars: {
    key: "win_rate_dollars",
    label: "Quote win rate (dollars)",
    unit: "percent",
    direction: "higher_is_better",
    targetable: true,
    description: "Won quoted dollars ÷ total quoted dollars, mature quote cohorts only.",
  },
  same_day_contact_pct: {
    key: "same_day_contact_pct",
    label: "Leads contacted on time",
    unit: "percent",
    direction: "higher_is_better",
    targetable: true,
    description: "Leads that got an outbound call or personal email, or were put on a sequence, by their deadline: close of the business day the lead arrived, or the same time the next business day if it arrived after lunchtime.",
  },
  median_response_hours: {
    key: "median_response_hours",
    label: "Median response time",
    unit: "hours",
    direction: "lower_is_better",
    targetable: true,
    description: "Median business hours from lead creation to first qualifying contact.",
  },
  follow_up_all_pct: {
    key: "follow_up_all_pct",
    label: "Follow-up compliance",
    unit: "percent",
    direction: "higher_is_better",
    targetable: true,
    description: "Quotes that received a qualifying follow-up in at least one window (or in every window, if the rule says so).",
  },
  follow_up_legacy_call14_pct: {
    key: "follow_up_legacy_call14_pct",
    label: "Historical measure: outbound call within 14 days",
    unit: "percent",
    direction: "higher_is_better",
    targetable: false,
    description: "The older call-only measure behind the supplied follow-up benchmarks. Not the same as milestone compliance.",
  },
  engagement_pct: {
    key: "engagement_pct",
    label: "Talk after quote",
    unit: "percent",
    direction: "higher_is_better",
    targetable: true,
    description: "Quoted opportunities where the customer had a real conversation with the rep within 14 days after the quote: a connected call longer than 60 seconds, a customer email reply, or a logged conversation.",
  },
  engagement_legacy_call14_pct: {
    key: "engagement_legacy_call14_pct",
    label: "Historical measure: any logged call within 14 days",
    unit: "percent",
    direction: "higher_is_better",
    targetable: false,
    description: "The older call-only measure behind the supplied engagement benchmarks. Not the same as talk after quote.",
  },
  action_items_done_pct: {
    key: "action_items_done_pct",
    label: "Action items done",
    unit: "percent",
    direction: "higher_is_better",
    targetable: true,
    description:
      "Of everything on the Action Center list for the period (items due in it, plus overdue items from before that were still open when it began), the share done: proved by Salesforce or RingCentral, or explained and approved by management. Open items count straight away as not done yet. Late still counts once done; a postponed item counts on its new date.",
  },
  talk_before_quote_pct: {
    key: "talk_before_quote_pct",
    label: "Talk before quote",
    unit: "percent",
    direction: "higher_is_better",
    targetable: true,
    description: "Customers quoted whose rep called, answered their call or emailed them (a call on 3-D builder quotes) before the first quote was sent; each customer counts once.",
  },
  monthly_quotes_created: {
    key: "monthly_quotes_created",
    label: "Quotes created per month",
    unit: "count",
    direction: "higher_is_better",
    targetable: true,
    description: "Opportunities whose first quote was sent in the month (revisions count once). Prorated by working days for shorter periods.",
  },
  monthly_sales_dollars: {
    key: "monthly_sales_dollars",
    label: "Monthly dollars sold",
    unit: "currency",
    direction: "higher_is_better",
    targetable: true,
    description: "Official sold dollars per calendar month.",
  },
  avg_deal_size: {
    key: "avg_deal_size",
    label: "Average deal size",
    unit: "currency",
    direction: "higher_is_better",
    targetable: true,
    description: "Sold dollars ÷ unique deals sold.",
  },
  outbound_calls_per_week: {
    key: "outbound_calls_per_week",
    label: "Outbound calls per week",
    unit: "count_per_week",
    direction: "higher_is_better",
    targetable: true,
    description: "Outbound calls per representative per five-day work week.",
  },
  connected_calls_per_week: {
    key: "connected_calls_per_week",
    label: "Connected outbound calls over 60s per week",
    unit: "count_per_week",
    direction: "higher_is_better",
    targetable: true,
    description: "Connected outbound calls longer than the meaningful-call threshold, per rep per week.",
  },
  inbound_calls_per_week: {
    key: "inbound_calls_per_week",
    label: "Inbound calls per week",
    unit: "count_per_week",
    direction: "informational",
    targetable: false,
    description: "Informational only: reps do not control inbound volume.",
  },
  talk_minutes_per_week: {
    key: "talk_minutes_per_week",
    label: "Talk time per week",
    unit: "minutes_per_week",
    direction: "higher_is_better",
    targetable: true,
    description: "Minutes on connected calls per rep per week.",
  },
  inbound_missed_pct: {
    key: "inbound_missed_pct",
    label: "Missed or voicemail inbound calls",
    unit: "percent",
    direction: "lower_is_better",
    targetable: true,
    description: "Inbound calls that were missed or went to voicemail.",
  },
};

/**
 * The seven supporting KPIs (metric pages and reports). They are figures, not
 * the score: the scorecard has its own eight categories (config/scorecard.ts).
 */
export type KpiKey =
  | "win_rate"
  | "speed_to_contact"
  | "follow_up"
  | "engagement"
  | "talk_before_quote"
  | "sales"
  | "calls";

export const KPI_ORDER: KpiKey[] = [
  "win_rate",
  "speed_to_contact",
  "follow_up",
  "engagement",
  "talk_before_quote",
  "sales",
  "calls",
];

export const KPI_LABELS: Record<KpiKey, string> = {
  win_rate: "Quote Win Rate",
  speed_to_contact: "Speed to First Contact",
  follow_up: "Follow-Up Compliance",
  engagement: "Talk After Quote",
  talk_before_quote: "Talk Before Quote",
  sales: "Dollars Sold",
  calls: "Calls and Talk Time",
};

/** Headline measure each KPI card is judged on. */
export const KPI_HEADLINE: Record<KpiKey, MeasureKey> = {
  win_rate: "win_rate_count",
  speed_to_contact: "same_day_contact_pct",
  follow_up: "follow_up_all_pct",
  engagement: "engagement_pct",
  talk_before_quote: "talk_before_quote_pct",
  sales: "monthly_sales_dollars",
  calls: "outbound_calls_per_week",
};
