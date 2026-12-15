import { SCORE_METRICS, SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import type { SalesRep } from "@/lib/domain/types";
import type { NewTargetInput } from "../repository";

/**
 * Sample-data mode only: approved targets for all eight scorecard categories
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

export function demoScorecardTargets(reps: SalesRep[], effectiveFrom: string): NewTargetInput[] {
  const base = { kind: "target" as const, status: "approved" as const, effectiveFrom, source: SOURCE, notes: null };
  const out: NewTargetInput[] = [];
  // Company-wide recommended starting targets, as offered in Settings.
  for (const k of SCORE_METRICS) {
    const rec = SCORE_METRIC_DEFS[k].recommendation;
    if (rec.scope === "company" && rec.value !== null) out.push({ ...base, measure: SCORE_METRIC_DEFS[k].measure, scope: "company", scopeId: null, value: rec.value });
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
