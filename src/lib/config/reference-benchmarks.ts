import type { MeasureKey } from "./metrics";

/**
 * Reference figures supplied by management in the project specification.
 *
 * None of these has been verified against Salesforce or QuickBooks yet, so
 * all start as `unverified` benchmarks or `provisional` / `proposed` targets.
 * Rep-level entries are matched to Salesforce User Ids by name when an
 * administrator maps the roster; after that, ids are the only link.
 */

export type BenchmarkStatus = "unverified" | "verified";
export type TargetStatus = "proposed" | "provisional" | "approved";

export interface ReferenceBenchmark {
  measure: MeasureKey;
  scope: "company" | "rep";
  repName?: string;
  value: number;
  source: string;
  notes: string;
}

export interface ReferenceTarget {
  measure: MeasureKey;
  scope: "company" | "product_line" | "rep";
  productLine?: string;
  repName?: string;
  value: number;
  status: TargetStatus;
  source: string;
  notes: string;
}

const SPEC = "Project specification, Dec 2026";

export const REFERENCE_BENCHMARKS: ReferenceBenchmark[] = [
  // Quote win rate
  { measure: "win_rate_count", scope: "rep", repName: "David Miller", value: 7.0, source: SPEC, notes: "Population and calculation method not yet verified." },
  { measure: "win_rate_count", scope: "rep", repName: "Denise Chesnet", value: 13.6, source: SPEC, notes: "Overall figure. A separate barn-only figure of 5.3% was also supplied; the two may cover different populations or methods. Validate both against Salesforce." },
  { measure: "win_rate_count", scope: "company", value: 10.3, source: SPEC, notes: "Average of David and Denise. Provisional reference, not a universal target for every product line." },
  // Follow-up (historical call-based, NOT milestone compliance)
  { measure: "follow_up_legacy_call14_pct", scope: "rep", repName: "David Miller", value: 12.8, source: SPEC, notes: "Outbound calls within 14 days. Different from full milestone compliance." },
  { measure: "follow_up_legacy_call14_pct", scope: "rep", repName: "Denise Chesnet", value: 19.8, source: SPEC, notes: "Outbound calls within 14 days. Different from full milestone compliance." },
  { measure: "follow_up_legacy_call14_pct", scope: "company", value: 16.3, source: SPEC, notes: "Average of David and Denise, call-based." },
  // Engagement (historical call-only)
  { measure: "engagement_legacy_call14_pct", scope: "rep", repName: "David Miller", value: 14.6, source: SPEC, notes: "Call-only historical reference." },
  { measure: "engagement_legacy_call14_pct", scope: "rep", repName: "Denise Chesnet", value: 22.6, source: SPEC, notes: "Call-only historical reference." },
  { measure: "engagement_legacy_call14_pct", scope: "company", value: 18.6, source: SPEC, notes: "Average of David and Denise, call-only." },
  // Revenue
  { measure: "monthly_sales_dollars", scope: "company", value: 415000, source: SPEC, notes: "Per-rep reference based on David and Denise (Barns, Sheds). Not applied automatically to other product lines." },
  { measure: "avg_deal_size", scope: "company", value: 51049, source: SPEC, notes: "Per-rep reference based on David and Denise (Barns, Sheds)." },
  // Calls (per rep, five-day week)
  { measure: "outbound_calls_per_week", scope: "company", value: 27, source: SPEC, notes: "5.4 per day. Based on David and Denise." },
  { measure: "connected_calls_per_week", scope: "company", value: 11.5, source: SPEC, notes: "Connected outbound calls over 60 seconds, 2.3 per day." },
  { measure: "inbound_calls_per_week", scope: "company", value: 14, source: SPEC, notes: "2.8 per day. Informational." },
  { measure: "talk_minutes_per_week", scope: "company", value: 105, source: SPEC, notes: "21 minutes per day." },
  { measure: "inbound_missed_pct", scope: "company", value: 40, source: SPEC, notes: "Missed or voicemail share of inbound calls." },
];

export const REFERENCE_TARGETS: ReferenceTarget[] = [
  { measure: "win_rate_count", scope: "company", value: 10.3, status: "provisional", source: SPEC, notes: "Provisional overall reference until product-line targets are set from verified history." },
  { measure: "same_day_contact_pct", scope: "company", value: 90, status: "proposed", source: SPEC, notes: "Suggested compliance goal, subject to management approval." },
  { measure: "engagement_pct", scope: "company", value: 25, status: "proposed", source: SPEC, notes: "Initial proposed management target." },
  { measure: "outbound_calls_per_week", scope: "company", value: 35, status: "proposed", source: SPEC, notes: "Proposed improvement target: 7 per working day." },
  { measure: "monthly_sales_dollars", scope: "rep", repName: "David Miller", value: 415000, status: "provisional", source: SPEC, notes: "From the David/Denise benchmark. Other reps need their own targets." },
  { measure: "monthly_sales_dollars", scope: "rep", repName: "Denise Chesnet", value: 415000, status: "provisional", source: SPEC, notes: "From the David/Denise benchmark. Other reps need their own targets." },
  { measure: "avg_deal_size", scope: "rep", repName: "David Miller", value: 51049, status: "provisional", source: SPEC, notes: "From the David/Denise benchmark." },
  { measure: "avg_deal_size", scope: "rep", repName: "Denise Chesnet", value: 51049, status: "provisional", source: SPEC, notes: "From the David/Denise benchmark." },
];
