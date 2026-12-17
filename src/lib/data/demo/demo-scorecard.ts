import { SCORE_METRICS, SCORE_METRIC_DEFS, type ScoreMetricKey } from "@/lib/config/scorecard";
import type { SalesRep } from "@/lib/domain/types";
import type { NewTargetInput } from "../repository";

/**
 * Sample-data mode only: approved targets for the scorecard categories
 * (plus sales goals for the reports) so the demo shows real scores. These are
 * invented for the demo and never used with live data.
 */
const SOURCE = "Sample target (demo data only)";

const REP_GOALS: Record<string, { quotes: number; dollars: number }> = {
  "David Miller": { quotes: 30, dollars: 200000 },
  "Denise Chesnet": { quotes: 30, dollars: 200000 },
  "Nate Zook": { quotes: 25, dollars: 200000 },
  "Linford Hochstetler": { quotes: 30, dollars: 150000 },
  "Chris Quattrocchi": { quotes: 28, dollars: 130000 },
  "Daniela Sanchez": { quotes: 28, dollars: 40000 },
  "Joni Nolt": { quotes: 30, dollars: 40000 },
  "Ashley Zook": { quotes: 25, dollars: 90000 },
};

const LINE_TARGETS: Record<string, { winRate: number; avgDeal: number }> = {
  Barns: { winRate: 12, avgDeal: 40000 },
  Sheds: { winRate: 12, avgDeal: 15000 },
  Kennels: { winRate: 14, avgDeal: 8000 },
  Greenhouses: { winRate: 15, avgDeal: 12000 },
  Coops: { winRate: 15, avgDeal: 3000 },
};

/**
 * The categories the demo counts toward the score, and their company targets:
 * the same six as the live dashboard (December 2026) so the demo looks like
 * the real thing. Quotes created and talk after quote are shown but not scored.
 */
export const DEMO_SCORED: ScoreMetricKey[] = ["outbound_calls", "first_contact", "talk_time", "follow_up", "talk_before_quote", "win_rate"];

const COMPANY_TARGETS: Partial<Record<ScoreMetricKey, number>> = {
  outbound_calls: 20,
  first_contact: 60,
  talk_time: 120,
  follow_up: 90,
  talk_before_quote: 40,
  action_items: 85,
};

export function demoScorecardTargets(reps: SalesRep[], effectiveFrom: string): NewTargetInput[] {
  const base = { kind: "target" as const, status: "approved" as const, effectiveFrom, source: SOURCE, notes: null };
  const out: NewTargetInput[] = [];
  for (const k of SCORE_METRICS) {
    const value = COMPANY_TARGETS[k];
    if (value !== undefined) out.push({ ...base, measure: SCORE_METRIC_DEFS[k].measure, scope: "company", scopeId: null, value });
  }
  for (const [line, t] of Object.entries(LINE_TARGETS)) {
    out.push({ ...base, measure: SCORE_METRIC_DEFS.win_rate.measure, scope: "product_line", scopeId: line, value: t.winRate });
    out.push({ ...base, measure: "avg_deal_size", scope: "product_line", scopeId: line, value: t.avgDeal });
  }
  for (const r of reps.filter((x) => !x.excluded)) {
    const g = REP_GOALS[r.name];
    if (!g) continue;
    out.push({ ...base, measure: SCORE_METRIC_DEFS.quotes_created.measure, scope: "rep", scopeId: r.id, value: g.quotes });
    out.push({ ...base, measure: "monthly_sales_dollars", scope: "rep", scopeId: r.id, value: g.dollars });
  }
  return out;
}

/** Sample targets replace any reference target for the same measure and scope. */
export function withDemoScorecardTargets(reference: NewTargetInput[], reps: SalesRep[], effectiveFrom: string): NewTargetInput[] {
  const demo = demoScorecardTargets(reps, effectiveFrom);
  const key = (t: NewTargetInput) => `${t.measure}|${t.scope}|${t.scopeId ?? ""}|${t.kind}`;
  const replaced = new Set(demo.map(key));
  return [...reference.filter((t) => !replaced.has(key(t))), ...demo];
}
