import "server-only";
import { KPI_LABELS, KPI_ORDER, MEASURES, type KpiKey } from "@/lib/config/metrics";
import { PRODUCT_LINES } from "@/lib/config/roster";
import { ForbiddenError, canCompareReps, canExport, canViewRep, type Viewer } from "@/lib/auth/permissions";
import { dateTime, formatDelta, formatMeasure } from "@/lib/format";
import { TIMING_LABELS, buildActionItems } from "@/lib/metrics/action-center";
import { computeCalls } from "@/lib/metrics/calls";
import { cohortRange, rangeForMetric } from "@/lib/metrics/cohort";
import { CALL_LOG_READINGS, type Scope } from "@/lib/metrics/common";
import { computeFollowUp } from "@/lib/metrics/follow-up";
import { buildKpiCards, computeKpiRaw, kpiValue, type KpiCardData } from "@/lib/metrics/kpis";
import { LEADERBOARDS, computeLeaderboard, isLeaderboardKey } from "@/lib/metrics/leaderboard";
import { computeSales } from "@/lib/metrics/sales";
import { TEAM_COLUMNS, computeTeamTable, type TeamRow } from "@/lib/metrics/team-table";
import { UNSCORED_LABEL, categoriesWorstFirst, type MetricScore, type Scorecard } from "@/lib/metrics/scorecard";
import { SCORE_METRICS, SCORE_METRIC_DEFS, isScoreMetricKey, type ScoreMetricKey, type ScoreUnit } from "@/lib/config/scorecard";
import { percentWhole, scoreGap, scoreValue } from "@/lib/scorecard-format";
import { salesforceRecordUrl } from "@/lib/env";
import { formatKeySpan, type RangePreset } from "@/lib/time/ranges";
import { parseFilterState, resolveFilters, type Filters, type SearchParams } from "./filters";
import { decorateActions } from "./dashboard";
import { getMetricDetail, isKpiKey, phoneOnlyText } from "./metric-detail";
import { getScoreLeaderboard, factLine, factShown, isScoreBoardKey, scorecardsFor } from "./scorecard";
import { loadWorld, type World } from "./world";

/**
 * Every export (CSV and printable) is built from one Report definition so
 * both always match. Each report opens with its date range, filters, data
 * source and last sync, as required for anything shared outside the app.
 */

export type ColumnUnit = "text" | "percent" | "currency" | "count" | "decimal" | "hours" | "minutes" | "date" | "datetime";
export type Value = string | number | Date | null;

export interface ReportColumn {
  label: string;
  unit: ColumnUnit;
}

export interface ReportSection {
  title: string;
  note?: string | null;
  columns: ReportColumn[];
  rows: Value[][];
}

export interface Report {
  key: string;
  title: string;
  filename: string;
  meta: { label: string; value: string }[];
  sections: ReportSection[];
  isDemo: boolean;
  timezone: string;
}

export interface ReportCatalogEntry {
  key: string;
  title: string;
  description: string;
  defaultRange: RangePreset;
  needsRep?: boolean;
}

/** "the 6 scored categories" (however many management has verified in Settings → Scorecard & targets). */
function scoredText(n: number): string {
  return n === 1 ? "the 1 scored category" : `the ${n} scored categories`;
}

/** The reports offered, described with the number of categories being scored now. */
export function reportCatalog(scoredCategories: number): ReportCatalogEntry[] {
  return REPORT_CATALOG.map((r) => ({ ...r, description: r.description.replace("{scored}", scoredText(scoredCategories)) }));
}

export const REPORT_CATALOG: ReportCatalogEntry[] = [
  { key: "scorecard", title: "Scorecard", description: "Team score, {scored} (worst first) and every rep's scorecard, with the previous period.", defaultRange: "this_month" },
  { key: "weekly_team", title: "Weekly team report", description: "For a week: the team score, {scored} and every rep's score, then the supporting figures (not scored; dollars sold included) and every rep side by side.", defaultRange: "last_week" },
  { key: "monthly_team", title: "Monthly team report", description: "The same contents as the weekly report, for a month, with the previous month for comparison.", defaultRange: "last_month" },
  { key: "individual_rep", title: "Individual rep report", description: "One rep's scorecard, the supporting figures and deals sold.", defaultRange: "last_month", needsRep: true },
  { key: "product_line", title: "Product line report", description: "Each KPI by product line (Barns, Sheds, Kennels, Greenhouses, Coops).", defaultRange: "last_month" },
  { key: "sales_activity", title: "Sales activity report", description: "Dollars sold, deals, average deal size and call activity by rep, plus the list of deals. Not part of the scorecard.", defaultRange: "last_month" },
  { key: "follow_up_compliance", title: "Follow-up compliance report", description: "Milestone compliance by rep and the status of every quote's follow-up.", defaultRange: "last_month" },
];

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

function sourceLabel(w: World): string {
  if (w.isDemo) return "Demonstration data (generated sample figures, not real results)";
  const sales = w.ctx.dataset.salesSource === "quickbooks" ? "QuickBooks" : "Salesforce closed-won opportunities (provisional until QuickBooks is connected)";
  return `Salesforce (leads, opportunities, quotes, activities); RingCentral calls via Salesforce; sales: ${sales}`;
}

function metaFor(w: World, viewer: Viewer, f: Filters, title: string): Report["meta"] {
  const tz = w.rules.timezone;
  const rep = f.repId ? w.ctx.repById.get(f.repId)?.name ?? f.repId : null;
  const sync = w.sync.sources.map((s) => `${s.label}: ${s.lastSuccessAt ? dateTime(s.lastSuccessAt, tz) : s.state === "demo" ? "demo" : "never"}`).join("; ");
  return [
    { label: "Report", value: title },
    { label: "Date range", value: `${f.range.label} (${formatKeySpan(f.range.startKey, f.range.endKey)})` },
    { label: "Filters", value: [`Product line: ${f.productLine ?? "All"}`, `Rep: ${rep ?? "All"}`].join("; ") },
    { label: "Data source", value: sourceLabel(w) },
    { label: "Last sync", value: sync || "n/a" },
    { label: "Call data available from", value: w.rules.callDataAvailableFrom },
    { label: "Generated", value: `${dateTime(w.asOf, tz)} by ${viewer.name}` },
  ];
}

/** "up 1.6 pts" / "12.1 pts below target": readable, and safe in spreadsheets (no leading + or -). */
function describeDelta(v: number, unit: KpiCardData["unit"], kind: "target" | "change"): string {
  const text = formatDelta(v, unit);
  const amount = text.replace(/^[+−±]/, "");
  if (text.startsWith("±")) return kind === "target" ? "at target" : "no change";
  const up = text.startsWith("+");
  return kind === "target" ? `${amount} ${up ? "above" : "below"} target` : `${up ? "up" : "down"} ${amount}`;
}

function kpiSection(cards: KpiCardData[], title = "KPI summary"): ReportSection {
  return {
    title,
    note: "Status compares the headline figure with its target. Win rate, follow-up and talk after quote use quotes old enough to judge (see Judged on).",
    columns: [
      { label: "KPI", unit: "text" },
      { label: "Headline measure", unit: "text" },
      { label: "Value", unit: "text" },
      { label: "Target", unit: "text" },
      { label: "Target status", unit: "text" },
      { label: "Difference from target", unit: "text" },
      { label: "Previous period", unit: "text" },
      { label: "Change from previous", unit: "text" },
      { label: "Status", unit: "text" },
      { label: "Records (n)", unit: "count" },
      { label: "Judged on", unit: "text" },
    ],
    rows: cards.map((c) => [
      c.label,
      MEASURES[c.measure].label,
      c.display,
      c.target ? formatMeasure(c.target.value, c.unit) : "Not set",
      c.target?.status ?? "",
      c.vsTarget === null ? "" : describeDelta(c.vsTarget, c.unit, "target"),
      formatMeasure(c.previous, c.unit),
      c.change === null ? "" : describeDelta(c.change, c.unit, "change"),
      c.statusLabel,
      c.sample,
      c.judgedLabel ?? c.cohortLabel ?? "Selected range",
    ]),
  };
}

function teamSection(rows: TeamRow[], total: TeamRow | null): ReportSection {
  const r = (x: TeamRow): Value[] => [
    x.name,
    x.productLines.join(", "),
    x.quotesCreated,
    x.winRate,
    x.winRateSample,
    x.firstContactHours,
    x.sameDayPct,
    x.followUp,
    x.engagement,
    x.talkBeforeQuote,
    x.dollarsSold,
    x.deals,
    x.avgDealSize,
    x.outboundCalls,
    x.outboundPerWeek,
    x.inboundCalls,
    x.talkMinutes,
    TEAM_COLUMNS.filter((c) => x.provisional[c.key]).map((c) => c.label).join(", "),
  ];
  return {
    title: "By representative",
    note:
      "Team row combines everyone's records (not an average of rep percentages). Blank call figures mean no call data for the range." +
      ([...rows, ...(total ? [total] : [])].some((x) => Object.keys(x.provisional).length)
        ? ` Figures named under "Provisional" could differ: some call logs can be read more than one way (${CALL_LOG_READINGS}).`
        : ""),
    columns: [
      { label: "Rep", unit: "text" },
      { label: "Product lines", unit: "text" },
      { label: "Quotes created", unit: "count" },
      { label: "Win rate (%)", unit: "percent" },
      { label: "Win-rate quotes (n)", unit: "count" },
      { label: "Median first contact (business hours)", unit: "hours" },
      { label: "Same-day contact (%)", unit: "percent" },
      { label: "Follow-up compliance (%)", unit: "percent" },
      { label: "Talk after quote (%)", unit: "percent" },
      { label: "Talk before quote (%)", unit: "percent" },
      { label: "Dollars sold", unit: "currency" },
      { label: "Deals", unit: "count" },
      { label: "Average deal", unit: "currency" },
      { label: "Outbound calls", unit: "count" },
      { label: "Outbound per rep per week", unit: "decimal" },
      { label: "Inbound calls", unit: "count" },
      { label: "Talk time (minutes)", unit: "minutes" },
      { label: "Provisional", unit: "text" },
    ],
    rows: [...rows.map(r), ...(total ? [r(total)] : [])],
  };
}

// ---------------------------------------------------------------------------
// Scorecard sections: the same central scores as every page
// ---------------------------------------------------------------------------

const SCORE_COLUMN_UNIT: Record<ScoreUnit, ColumnUnit> = { count: "count", percent: "percent", per_week: "decimal", hours_per_week: "decimal" };
const SCORE_UNIT_LABEL: Record<ScoreUnit, string> = { count: "", percent: " (%)", per_week: " (per week)", hours_per_week: " (hours per week)" };

/** Numbers as exported: talk time in hours, everything else as measured. */
function scoreNumber(key: ScoreMetricKey, v: number | null): number | null {
  if (v === null) return null;
  return SCORE_METRIC_DEFS[key].unit === "hours_per_week" ? v / 60 : v;
}

function resultText(m: MetricScore): string {
  if (m.reason) return `Not scored: ${UNSCORED_LABEL[m.reason].toLowerCase()}`;
  return m.point === 1 ? "Met" : "Missed";
}

const SCORING_NOTE =
  "Each sales rep earns 1 point for every category where they meet their target. Categories that are not verified, have no approved target, or have missing or too few records are left out of the possible points, never counted as misses.";

function teamScoreSection(cur: Scorecard, prev: Scorecard): ReportSection {
  const t = cur.team;
  return {
    title: "Team score",
    note: `${SCORING_NOTE} Team score = all points earned ÷ all points counted.`,
    columns: [
      { label: "Team score (%)", unit: "percent" },
      { label: "Points earned", unit: "count" },
      { label: "Points counted", unit: "count" },
      { label: "Points possible (reps × categories counting)", unit: "count" },
      { label: "Team score goal (%)", unit: "percent" },
      { label: "Points needed to reach goal", unit: "count" },
      { label: "Previous period (%)", unit: "percent" },
      { label: "Change (percentage points)", unit: "decimal" },
    ],
    rows: [[t.percent, t.points, t.eligible, t.possible, t.target, t.needed, prev.team.percent, t.percent !== null && prev.team.percent !== null ? t.percent - prev.team.percent : null]],
  };
}

function categoriesSection(cur: Scorecard): ReportSection {
  return {
    title: "Where we're losing points (worst first)",
    note: "Points earned = reps meeting target; points possible = reps counted. Team actuals combine everyone's records. Volume targets are the sum of the reps' prorated goals.",
    columns: [
      { label: "Category", unit: "text" },
      { label: "Team actual", unit: "text" },
      { label: "Team target", unit: "text" },
      { label: "Gap", unit: "text" },
      { label: "Reps meeting target", unit: "count" },
      { label: "Reps scored", unit: "count" },
      { label: "Reps meeting target (%)", unit: "percent" },
      { label: "Data verified", unit: "text" },
      { label: "Not counted because", unit: "text" },
      { label: "Judged on", unit: "text" },
    ],
    rows: categoriesWorstFirst(cur).map((k) => {
      const c = cur.categories[k];
      return [
        SCORE_METRIC_DEFS[k].label,
        scoreValue(k, c.team.value),
        scoreValue(k, c.teamTarget),
        c.teamTarget !== null ? scoreGap(k, c.team.value, c.teamTarget).replace(/^[+−±]/, (m) => (m === "+" ? "above by " : m === "−" ? "below by " : "")) : "",
        c.repsMet,
        c.repsScored,
        c.metPercent,
        c.enabled ? "Yes" : "No",
        c.reason ? UNSCORED_LABEL[c.reason] : "",
        c.team.judgedLabel ?? c.team.cohortLabel ?? "Selected range",
      ];
    }),
  };
}

function repScoresSection(cur: Scorecard, prev: Scorecard, repIds?: string[]): ReportSection {
  const prevById = new Map(prev.reps.map((r) => [r.repId, r]));
  const reps = repIds ? cur.reps.filter((r) => repIds.includes(r.repId)) : cur.reps;
  return {
    title: "Rep scorecard",
    note: SCORING_NOTE,
    columns: [
      { label: "Rep", unit: "text" },
      { label: "Product lines", unit: "text" },
      { label: "Points", unit: "count" },
      { label: "Categories counted", unit: "count" },
      { label: "Score (%)", unit: "percent" },
      { label: "Previous score (%)", unit: "percent" },
      ...SCORE_METRICS.flatMap((k) => {
        const d = SCORE_METRIC_DEFS[k];
        const u = SCORE_UNIT_LABEL[d.unit];
        return [
          { label: `${d.label}${u}`, unit: SCORE_COLUMN_UNIT[d.unit] },
          { label: `${d.label} target${u}`, unit: SCORE_COLUMN_UNIT[d.unit] },
          { label: `${d.label} result`, unit: "text" as const },
        ];
      }),
    ],
    rows: [...reps]
      .sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1))
      .map((r) => [
        r.name,
        r.productLines.join(", "),
        r.points,
        r.eligible,
        r.percent,
        prevById.get(r.repId)?.percent ?? null,
        ...SCORE_METRICS.flatMap((k) => [scoreNumber(k, r.metrics[k].value), scoreNumber(k, r.metrics[k].target), resultText(r.metrics[k])]),
      ]),
  };
}

function oneRepSection(cur: Scorecard, prev: Scorecard, repId: string): ReportSection | null {
  const r = cur.reps.find((x) => x.repId === repId);
  if (!r) return null;
  const p = prev.reps.find((x) => x.repId === repId);
  return {
    title: `Scorecard: ${r.eligible ? `${r.points} of ${r.eligible} (${percentWhole(r.percent)})` : "not scored"}${p && p.eligible ? `; previous period ${p.points} of ${p.eligible}` : ""}`,
    note: SCORING_NOTE,
    columns: [
      { label: "Category", unit: "text" },
      { label: "Actual", unit: "text" },
      { label: "Target", unit: "text" },
      { label: "Result", unit: "text" },
      { label: "Previous period", unit: "text" },
      { label: "Records (n)", unit: "count" },
      { label: "Behind the number", unit: "text" },
      { label: "Judged on", unit: "text" },
    ],
    rows: SCORE_METRICS.map((k) => {
      const m = r.metrics[k];
      return [
        SCORE_METRIC_DEFS[k].label,
        scoreValue(k, m.value),
        scoreValue(k, m.target),
        resultText(m),
        scoreValue(k, p?.metrics[k].value ?? null),
        m.sample,
        m.facts.filter(factShown).map(factLine).join("; "),
        m.judgedLabel ?? m.cohortLabel ?? "Selected range",
      ];
    }),
  };
}

function metricRepsSection(cur: Scorecard, key: ScoreMetricKey, repIds: string[]): ReportSection {
  const d = SCORE_METRIC_DEFS[key];
  return {
    title: `${d.label}: every rep against target`,
    note: SCORING_NOTE,
    columns: [
      { label: "Rep", unit: "text" },
      { label: `Actual${SCORE_UNIT_LABEL[d.unit]}`, unit: SCORE_COLUMN_UNIT[d.unit] },
      { label: `Target${SCORE_UNIT_LABEL[d.unit]}`, unit: SCORE_COLUMN_UNIT[d.unit] },
      { label: "Result", unit: "text" },
      { label: `Records (${d.sampleNoun})`, unit: "count" },
      { label: "Behind the number", unit: "text" },
    ],
    rows: cur.reps
      .filter((r) => repIds.includes(r.repId))
      .map((r) => {
        const m = r.metrics[key];
        return [r.name, scoreNumber(key, m.value), scoreNumber(key, m.target), resultText(m), m.sample, m.facts.filter(factShown).map(factLine).join("; ")];
      }),
  };
}

function withDefaultRange(sp: SearchParams, preset: RangePreset): SearchParams {
  return sp.range ? sp : { ...sp, range: preset };
}

export async function buildReport(viewer: Viewer, key: string, spIn: SearchParams): Promise<Report> {
  if (!canExport(viewer)) throw new ForbiddenError("Exports are available to management and administrators.");
  const w = await loadWorld();
  const catalog = REPORT_CATALOG.find((r) => r.key === key);
  const sp = catalog ? withDefaultRange(spIn, catalog.defaultRange) : spIn;
  const f = resolveFilters(parseFilterState(sp), w.rules, w.asOf);
  if (f.repId && (!w.ctx.repById.has(f.repId) || !canViewRep(viewer, f.repId))) f.repId = null;
  const allIds = w.ctx.reps.map((r) => r.id);
  const scope: Scope = { repIds: f.repId ? [f.repId] : allIds, productLine: f.productLine };
  const tz = w.rules.timezone;
  const stamp = f.range.startKey === f.range.endKey ? f.range.startKey : `${f.range.startKey}_to_${f.range.endKey}`;
  const base = (title: string, slug: string, sections: ReportSection[]): Report => ({
    key,
    title,
    filename: `horizon-${slug}-${stamp}${w.isDemo ? "-DEMO" : ""}.csv`,
    meta: metaFor(w, viewer, f, title),
    sections,
    isDemo: w.isDemo,
    timezone: tz,
  });

  const team = () => computeTeamTable(w.ctx, w.targets, { repIds: allIds, productLine: f.productLine }, f.range);

  switch (true) {
    case key === "scorecard": {
      const { current, previous } = scorecardsFor(w, f);
      return base("Team scorecard", "scorecard", [teamScoreSection(current, previous), categoriesSection(current), repScoresSection(current, previous)]);
    }

    case key === "team_summary" || key === "weekly_team" || key === "monthly_team": {
      const title = key === "weekly_team" ? "Weekly team report" : key === "monthly_team" ? "Monthly team report" : "Team summary";
      const cards = buildKpiCards(w.ctx, w.targets, scope, { repId: f.repId }, f.range, f.previous);
      const t = team();
      const { current, previous } = scorecardsFor(w, { ...f, repId: null });
      return base(title, key.replace("_", "-"), [
        teamScoreSection(current, previous),
        categoriesSection(current),
        repScoresSection(current, previous),
        kpiSection(cards, "Supporting figures"),
        teamSection(t.rows, t.total),
      ]);
    }

    case key === "individual_rep" || key === "rep_summary": {
      if (!f.repId) throw new ReportInputError("Choose a sales rep for this report.");
      const rep = w.ctx.repById.get(f.repId)!;
      const s: Scope = { repIds: [rep.id], productLine: f.productLine };
      const cards = buildKpiCards(w.ctx, w.targets, s, { repId: rep.id }, f.range, f.previous);
      const deals = computeSales(w.ctx, s, f.range).rows;
      const { current, previous } = scorecardsFor(w, f);
      const repScore = oneRepSection(current, previous, rep.id);
      return base(`Individual rep report: ${rep.name}`, `rep-${rep.name.toLowerCase().replace(/\s+/g, "-")}`, [
        ...(repScore ? [repScore] : []),
        kpiSection(cards, "Supporting figures"),
        {
          title: "Deals sold",
          note: "Payments for the same order are combined into one deal.",
          columns: [
            { label: "Date", unit: "date" },
            { label: "Customer", unit: "text" },
            { label: "Product line", unit: "text" },
            { label: "Amount", unit: "currency" },
            { label: "Payments", unit: "count" },
            { label: "Salesforce link", unit: "text" },
          ],
          rows: deals.map((d) => [d.date, d.customerName, d.productLine, d.amount, d.transactionCount, d.opportunityId ? salesforceRecordUrl("Opportunity", d.opportunityId) : null]),
        },
      ]);
    }

    case key === "product_line": {
      const lines = f.productLine ? [f.productLine] : [...PRODUCT_LINES];
      const rows: Value[][] = lines.map((pl) => {
        const s: Scope = { repIds: scope.repIds, productLine: pl };
        const vals = KPI_ORDER.flatMap((k) => {
          const v = kpiValue(computeKpiRaw(k, w.ctx, s, rangeForMetric(w.ctx, f.range, k).range), w.rules.minSampleSize);
          return [v.value, v.sample];
        });
        return [pl, ...vals];
      });
      return base("Product line report", "product-line", [
        {
          title: "KPIs by product line",
          note: "Quote measures use each quote's product line. Call and volume measures use the reps assigned to that product line.",
          columns: [
            { label: "Product line", unit: "text" },
            ...KPI_ORDER.flatMap((k) => [
              { label: `${KPI_LABELS[k]} (${unitLabel(k)})`, unit: kpiUnit(k) },
              { label: `${KPI_LABELS[k]} records (n)`, unit: "count" as const },
            ]),
          ],
          rows,
        },
      ]);
    }

    case key === "sales_activity": {
      const reps = w.ctx.reps.filter((r) => scope.repIds.includes(r.id) && (!f.productLine || r.productLines.includes(f.productLine)));
      const row = (name: string, s: Scope): Value[] => {
        const sales = computeSales(w.ctx, s, f.range);
        const calls = computeCalls(w.ctx, s, f.range);
        const na = calls.coverage.unavailable;
        const unmapped = calls.resultMappingMissing;
        return [
          name,
          sales.dollars,
          sales.deals,
          sales.avgDealSize,
          na ? null : calls.outbound,
          na ? null : calls.perWeek.outbound,
          na || unmapped ? null : calls.meaningfulOutbound,
          na ? null : calls.inbound,
          na || unmapped ? null : calls.inboundMissedRate.value,
          na || unmapped ? null : calls.talkSeconds / 60,
          na || unmapped ? null : calls.perWeek.talkMinutes,
          !na && calls.provisional ? "Provisional" : "",
        ];
      };
      const deals = computeSales(w.ctx, { repIds: reps.map((r) => r.id), productLine: f.productLine }, f.range).rows;
      return base("Sales activity report", "sales-activity", [
        {
          title: "By representative",
          note: w.ctx.dataset.salesSource === "salesforce_provisional" ? "Dollars are provisional (Salesforce closed-won) until QuickBooks is connected." : null,
          columns: [
            { label: "Rep", unit: "text" },
            { label: "Dollars sold", unit: "currency" },
            { label: "Deals", unit: "count" },
            { label: "Average deal", unit: "currency" },
            { label: "Outbound calls", unit: "count" },
            { label: "Outbound per week", unit: "decimal" },
            { label: `Connected outbound over ${w.rules.meaningfulCallSeconds}s`, unit: "count" },
            { label: "Inbound calls", unit: "count" },
            { label: "Inbound missed or voicemail (%)", unit: "percent" },
            { label: "Talk time (minutes)", unit: "minutes" },
            { label: "Talk time per week (minutes)", unit: "minutes" },
            { label: "Call figures provisional (call logs unclear)", unit: "text" },
          ],
          rows: [...reps.map((r) => row(r.name, { repIds: [r.id], productLine: f.productLine })), row("Team total", { repIds: reps.map((r) => r.id), productLine: f.productLine })],
        },
        {
          title: "Deals",
          columns: [
            { label: "Date", unit: "date" },
            { label: "Rep", unit: "text" },
            { label: "Customer", unit: "text" },
            { label: "Product line", unit: "text" },
            { label: "Amount", unit: "currency" },
            { label: "Payments", unit: "count" },
          ],
          rows: deals.map((d) => [d.date, w.ctx.repById.get(d.repId)?.name ?? d.repId, d.customerName, d.productLine, d.amount, d.transactionCount]),
        },
      ]);
    }

    case key === "follow_up_compliance": {
      const range = cohortRange(w.ctx, f.range, "follow_up");
      const ms = w.rules.followUpMilestones;
      const reps = w.ctx.reps.filter((r) => scope.repIds.includes(r.id) && (!f.productLine || r.productLines.includes(f.productLine)));
      const row = (name: string, s: Scope): Value[] => {
        const r = computeFollowUp(w.ctx, s, range.range);
        return [name, r.quotes, r.passed.value, ...r.milestones.map((m) => m.rate.value), r.milestones.reduce((a, m) => a + m.inProgress, 0), r.legacyCallWithin14.value];
      };
      const quotes = computeFollowUp(w.ctx, { repIds: reps.map((r) => r.id), productLine: f.productLine }, range.range).rows;
      const label = (s: string) => (s === "completed" ? "Done" : s === "missed" ? "Missed" : s === "in_progress" ? "Window open" : "Not applicable");
      return base("Follow-up compliance report", "follow-up", [
        {
          title: "By representative",
          note: range.lagged
            ? `Judged on ${range.range.label.replace(/^Quotes/, "quotes")}: quotes from the selected dates still have windows open.`
            : "Windows still open are left out of the rates until they close.",
          columns: [
            { label: "Rep", unit: "text" },
            { label: "Quotes", unit: "count" },
            { label: w.rules.followUpAnyWindowPasses ? "Passed: any window (%)" : "Passed: every window (%)", unit: "percent" },
            ...ms.map((m) => ({ label: `${m.label} (%)`, unit: "percent" as const })),
            { label: "Windows still open", unit: "count" },
            { label: "Outbound call within 14 days (historical measure, %)", unit: "percent" },
          ],
          rows: [...reps.map((r) => row(r.name, { repIds: [r.id], productLine: f.productLine })), row("Team total", { repIds: reps.map((r) => r.id), productLine: f.productLine })],
        },
        {
          title: "Quotes",
          columns: [
            { label: "Opportunity", unit: "text" },
            { label: "Rep", unit: "text" },
            { label: "Quote sent", unit: "date" },
            { label: "Amount", unit: "currency" },
            ...ms.map((m) => ({ label: m.label, unit: "text" as const })),
            { label: "Phone call needed", unit: "text" },
            { label: "Salesforce link", unit: "text" },
          ],
          rows: quotes.map((q) => [
            q.name,
            w.ctx.repById.get(q.ownerId)?.name ?? q.ownerId,
            q.firstQuoteAt,
            q.amount,
            ...q.milestones.map((m) => label(m.status)),
            q.phoneOnly ? phoneOnlyText(q.phoneOnly, w.rules.timezone) : "No",
            salesforceRecordUrl("Opportunity", q.opportunityId),
          ]),
        },
      ]);
    }

    case key.startsWith("metric_"): {
      const requested = key.slice("metric_".length);
      const scoreKey = isScoreMetricKey(requested) ? requested : null;
      const metric = scoreKey ? SCORE_METRIC_DEFS[scoreKey].detail : requested;
      if (scoreKey && metric === null) {
        // Action items done: who met the target (the items themselves are in the Action Center).
        const { current } = scorecardsFor(w, f);
        const visible = canCompareReps(viewer) ? allIds : allIds.filter((id) => id === viewer.repId);
        return base(`${SCORE_METRIC_DEFS[scoreKey].label} detail`, `metric-${scoreKey.replace(/_/g, "-")}`, [metricRepsSection(current, scoreKey, visible)]);
      }
      if (metric === null || !isKpiKey(metric)) throw new ReportInputError("Unknown metric.");
      const d = await getMetricDetail(viewer, metric, sp, { uncohorted: scoreKey === "quotes_created", onlyMissed: sp.missed === "1", judged: sp.judged === "1" });
      const toSection = (title: string, t: NonNullable<typeof d.records>, nameCol?: string, note: string | null = null): ReportSection => {
        const cols = nameCol ? [{ key: "name", label: nameCol }, ...t.columns] : t.columns;
        const rows = [...t.rows.map((r) => r.cells), ...(t.total ? [t.total.cells] : [])];
        return {
          title,
          ...(note ? { note } : {}),
          columns: cols.map((c) => ({ label: c.label, unit: "text" as const })),
          rows: rows.map((cells) => cols.map((c) => cells[c.key]?.text ?? "")),
        };
      };
      // A rep or customer marked "*" is explained in its own section, in words that stand alone (the page's rep note points "above").
      const sections = [toSection("By representative", d.breakdown, "Rep", d.breakdownStarNote)];
      if (d.records) sections.push(toSection(`${d.recordsTitle}${d.missFilter.on ? ` (${d.missFilter.label.toLowerCase()})` : ""}`, d.records, undefined, d.recordsStarNote));
      if (d.secondary) sections.push(toSection(d.secondary.title, d.secondary.table));
      if (scoreKey) {
        const { current } = scorecardsFor(w, f);
        const visible = d.canCompare ? allIds : allIds.filter((id) => id === viewer.repId);
        return base(`${SCORE_METRIC_DEFS[scoreKey].label} detail`, `metric-${scoreKey.replace(/_/g, "-")}`, [metricRepsSection(current, scoreKey, visible), ...sections]);
      }
      return base(`${KPI_LABELS[metric]} detail`, `metric-${metric.replace(/_/g, "-")}`, [kpiSection([d.card], "Headline"), ...sections]);
    }

    case key.startsWith("leaderboard_") && isScoreBoardKey(key.slice("leaderboard_".length)): {
      const d = await getScoreLeaderboard(viewer, { ...sp, board: key.slice("leaderboard_".length) });
      return base(`Leaderboard: ${d.label}`, `leaderboard-${d.board.replace(/_/g, "-")}`, [
        {
          title: d.label,
          note: `Team: ${d.team.text}; target ${d.team.target}.${(d.judgedLabel ?? d.cohortLabel) ? ` Judged on ${(d.judgedLabel ?? d.cohortLabel)!.toLowerCase()}.` : ""}`,
          columns: [
            { label: "Rank", unit: "count" },
            { label: "Rep", unit: "text" },
            { label: d.board === "overall" ? "Score (points)" : "Actual", unit: "text" },
            { label: d.board === "overall" ? "Score (%)" : "Target", unit: "text" },
            { label: "Previous period", unit: "text" },
            { label: "Records (n)", unit: "count" },
            { label: "Not ranked because", unit: "text" },
          ],
          rows: [...d.ranked, ...d.unranked].map((e) => [e.rank, e.name, e.display, e.detail, e.previous, e.sample, e.reason]),
        },
      ]);
    }

    case key.startsWith("leaderboard_"): {
      const board = key.slice("leaderboard_".length);
      if (!isLeaderboardKey(board)) throw new ReportInputError("Unknown leaderboard.");
      const def = LEADERBOARDS.find((l) => l.key === board)!;
      const r = computeLeaderboard(board, w.ctx, { repIds: allIds, productLine: f.productLine }, f.range);
      const unit: ColumnUnit = def.unit === "currency" ? "currency" : def.unit === "percent" ? "percent" : def.unit === "hours" ? "hours" : def.unit === "minutes" ? "minutes" : "count";
      return base(`Leaderboard: ${def.label}`, `leaderboard-${board.replace(/_/g, "-")}`, [
        {
          title: def.label,
          note:
            (r.minimumSample !== null ? `Ranked only with at least ${r.minimumSample} ${def.sampleLabel}. ${r.teamValueLabel}: ${r.teamValue ?? "n/a"}.` : `${r.teamValueLabel}: ${r.teamValue ?? "n/a"}.`) +
            (r.provisionalNote ? ` ${r.provisionalNote.replace(/^\* /, "")} Rows marked "Provisional" are affected.` : ""),
          columns: [
            { label: "Rank", unit: "count" },
            { label: "Rep", unit: "text" },
            { label: def.label, unit },
            { label: `Records (${def.sampleLabel})`, unit: "count" },
            { label: "Not ranked because", unit: "text" },
            { label: "Provisional", unit: "text" },
          ],
          rows: [...r.ranked, ...r.unranked].map((e) => [e.rank, e.name, e.value, e.sample, e.reason, e.provisional ? "Provisional" : ""]),
        },
      ]);
    }

    case key === "action_center": {
      // Same main action, group and deadline per row as the Action Center page.
      const items = decorateActions(buildActionItems(w.ctx, scope), w);
      return base("Action Center", "action-center", [
        {
          title: "Items needing attention",
          note: "Read-only list. Links open the record in Salesforce. \"Unverified\" items rest on data management hasn't verified yet (for example emails not imported or calls not linked), so the work may already have been done.",
          columns: [
            { label: "Data verified", unit: "text" },
            { label: "Priority", unit: "text" },
            { label: "When", unit: "text" },
            { label: "Deadline", unit: "text" },
            { label: "Customer", unit: "text" },
            { label: "Record type", unit: "text" },
            { label: "Rep", unit: "text" },
            { label: "Product line", unit: "text" },
            { label: "Reasons", unit: "text" },
            { label: "Quote value", unit: "currency" },
            { label: "Days since activity", unit: "count" },
            { label: "Salesforce link", unit: "text" },
          ],
          rows: items.map((i) => [
            i.verified ? "Yes" : "Unverified",
            i.priority,
            TIMING_LABELS[i.timing],
            i.due ? dateTime(i.due, w.rules.timezone) : "",
            i.customerName,
            i.recordType === "Opportunity" ? "Quote" : i.recordType,
            w.ctx.repById.get(i.repId)?.name ?? i.repId,
            i.productLine,
            i.reasons.map((r) => (r.verified ? r.label : `${r.label} (unverified)`)).join("; "),
            i.quoteValue,
            i.daysSinceLastActivity,
            salesforceRecordUrl(i.recordType, i.recordId),
          ]),
        },
      ]);
    }
  }
  throw new ReportInputError("Unknown report.");
}

export class ReportInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportInputError";
  }
}

function kpiUnit(k: KpiKey): ColumnUnit {
  const u = MEASURES[KPI_HEADLINE_FOR[k]].unit;
  return k === "sales" ? "currency" : u === "percent" ? "percent" : u === "hours" ? "hours" : "decimal";
}

function unitLabel(k: KpiKey): string {
  if (k === "sales") return "$";
  if (k === "calls") return "outbound per rep per week";
  return "%";
}

// Local copy avoids a circular import with the KPI module's headline map.
const KPI_HEADLINE_FOR: Record<KpiKey, keyof typeof MEASURES> = {
  win_rate: "win_rate_count",
  speed_to_contact: "same_day_contact_pct",
  follow_up: "follow_up_all_pct",
  engagement: "engagement_pct",
  talk_before_quote: "talk_before_quote_pct",
  sales: "monthly_sales_dollars",
  calls: "outbound_calls_per_week",
};

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

function csvCell(v: Value, unit: ColumnUnit, tz: string): string {
  if (v === null || v === undefined) return "";
  let s: string;
  if (v instanceof Date) {
    s = unit === "datetime" ? dateTime(v, tz) : new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(v);
  } else if (typeof v === "number") {
    if (!Number.isFinite(v)) return "";
    s = unit === "percent" || unit === "decimal" || unit === "hours" ? v.toFixed(1) : unit === "currency" ? v.toFixed(2) : unit === "minutes" ? Math.round(v).toString() : String(v);
  } else {
    s = v;
    // Spreadsheet formula injection guard for text from Salesforce.
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  }
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function reportToCsv(r: Report): string {
  const lines: string[] = [];
  const row = (cells: string[]) => lines.push(cells.join(","));
  if (r.isDemo) row([csvCell("DEMONSTRATION DATA: generated sample figures, not real Horizon Structures results", "text", r.timezone)]);
  for (const m of r.meta) row([csvCell(m.label, "text", r.timezone), csvCell(m.value, "text", r.timezone)]);
  for (const s of r.sections) {
    lines.push("");
    row([csvCell(s.title, "text", r.timezone)]);
    if (s.note) row([csvCell(s.note, "text", r.timezone)]);
    row(s.columns.map((c) => csvCell(c.label, "text", r.timezone)));
    for (const values of s.rows) row(values.map((v, i) => csvCell(v, s.columns[i]?.unit ?? "text", r.timezone)));
  }
  // BOM so Excel opens UTF-8 (en dashes, accents) correctly.
  return `﻿${lines.join("\r\n")}\r\n`;
}

export { one as firstParam };
