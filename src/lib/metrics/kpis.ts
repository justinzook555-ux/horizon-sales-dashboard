import { KPI_HEADLINE, KPI_LABELS, KPI_ORDER, MEASURES, type Direction, type KpiKey, type MeasureKey, type MeasureUnit } from "@/lib/config/metrics";
import { formatMeasure, hours, minutes, money, num, pct, seconds } from "@/lib/format";
import { trendBuckets, type DateRange } from "@/lib/time/ranges";
import { computeCalls, type CallsResult } from "./calls";
import type { Coverage, Scope } from "./common";
import type { MetricContext } from "./context";
import { computeEngagement, type EngagementResult } from "./engagement";
import { computeFollowUp, type FollowUpResult } from "./follow-up";
import { computeSales, type SalesResult } from "./sales";
import { computeSpeedToContact, type SpeedResult } from "./speed-to-contact";
import { computeTalkBeforeQuote, type TalkResult } from "./talk-before-quote";
import {
  benchmarksFor,
  evaluateStatus,
  monthlyTargetForRange,
  resolveTarget,
  teamMonthlySalesTarget,
  weakestStatus,
  type StatusLevel,
  type TargetRecord,
  type TargetScope,
  type TargetStatus,
} from "./targets";
import { computeWinRate, countQuotesSent, type WinRateResult } from "./win-rate";
import { judgedSpan, rangeForMetric } from "./cohort";

export interface KpiValue {
  value: number | null;
  /** Number of items the headline is based on (its denominator). */
  sample: number;
  /** Whether percentage measures meet the minimum sample size. */
  sufficient: boolean;
  coverage: Coverage;
}

export type KpiRaw =
  | { key: "win_rate"; result: WinRateResult }
  | { key: "speed_to_contact"; result: SpeedResult }
  | { key: "follow_up"; result: FollowUpResult }
  | { key: "engagement"; result: EngagementResult }
  | { key: "talk_before_quote"; result: TalkResult }
  | { key: "sales"; result: SalesResult }
  | { key: "calls"; result: CallsResult };

const NO_COVERAGE_ISSUE: Coverage = { unavailable: false, partial: false, note: null };

export function computeKpiRaw(key: KpiKey, ctx: MetricContext, scope: Scope, range: DateRange): KpiRaw {
  switch (key) {
    case "win_rate":
      return { key, result: computeWinRate(ctx, scope, range) };
    case "speed_to_contact":
      return { key, result: computeSpeedToContact(ctx, scope, range) };
    case "follow_up":
      return { key, result: computeFollowUp(ctx, scope, range) };
    case "engagement":
      return { key, result: computeEngagement(ctx, scope, range) };
    case "talk_before_quote":
      return { key, result: computeTalkBeforeQuote(ctx, scope, range) };
    case "sales":
      return { key, result: computeSales(ctx, scope, range) };
    case "calls":
      return { key, result: computeCalls(ctx, scope, range) };
  }
}

export function kpiValue(raw: KpiRaw, minSample: number): KpiValue {
  const pctVal = (v: number | null, den: number, coverage: Coverage): KpiValue => ({
    value: coverage.unavailable ? null : v,
    sample: den,
    sufficient: den >= minSample,
    coverage,
  });
  switch (raw.key) {
    case "win_rate":
      return pctVal(raw.result.countRate.value, raw.result.countRate.den, NO_COVERAGE_ISSUE);
    case "speed_to_contact":
      return pctVal(raw.result.sameDayRate.value, raw.result.sameDayRate.den, raw.result.coverage);
    case "follow_up":
      return pctVal(raw.result.passed.value, raw.result.passed.den, raw.result.coverage);
    case "engagement":
      return pctVal(raw.result.rate.value, raw.result.rate.den, raw.result.coverage);
    case "talk_before_quote":
      return pctVal(raw.result.rate.value, raw.result.rate.den, raw.result.coverage);
    case "sales":
      return { value: raw.result.dollars, sample: raw.result.deals, sufficient: true, coverage: NO_COVERAGE_ISSUE };
    case "calls":
      return {
        value: raw.result.coverage.unavailable ? null : raw.result.perWeek.outbound,
        sample: raw.result.outbound,
        sufficient: raw.result.businessDays > 0,
        coverage: raw.result.coverage,
      };
  }
}

export interface KpiTarget {
  value: number;
  status: TargetStatus;
  scope: TargetScope | "team_sum";
  note: string | null;
}

export interface KpiCardData {
  key: KpiKey;
  label: string;
  measure: MeasureKey;
  unit: MeasureUnit;
  direction: Direction;
  value: number | null;
  display: string;
  sample: number;
  sufficient: boolean;
  target: KpiTarget | null;
  targetNote: string | null;
  vsTarget: number | null;
  previous: number | null;
  change: number | null;
  previousLabel: string;
  /** Set when the headline describes a different period than the one selected (win-rate cohorts). */
  cohortLabel: string | null;
  /** Quote measures only: first-sent dates of the quotes actually judged. */
  judgedLabel: string | null;
  trend: { label: string; value: number | null }[];
  status: StatusLevel;
  statusLabel: string;
  secondary: { label: string; value: string }[];
  references: { label: string; value: string; status: string }[];
  notes: string[];
}

export interface KpiSubject {
  /** Set when the cards describe one representative. */
  repId: string | null;
}

/** Target for a KPI headline, already scaled to the range where needed. */
export function kpiTarget(
  key: KpiKey,
  ctx: MetricContext,
  targets: TargetRecord[],
  scope: Scope,
  subject: KpiSubject,
  range: DateRange,
): { target: KpiTarget | null; note: string | null } {
  const measure = KPI_HEADLINE[key];
  const onKey = range.endKey;
  const rep = subject.repId ? ctx.repById.get(subject.repId) : undefined;

  if (key === "sales") {
    let monthly: number | null = null;
    let status: TargetStatus | null = null;
    let scopeKind: KpiTarget["scope"] = "rep";
    let note: string | null = null;
    if (rep) {
      const t = resolveTarget(targets, measure, { repId: rep.id, productLine: scope.productLine, repProductLines: rep.productLines }, onKey);
      if (t) {
        monthly = t.value;
        status = t.status;
        scopeKind = t.scope;
      } else note = "No revenue target set for this representative.";
    } else {
      const reps = scope.repIds
        .map((id) => ctx.repById.get(id))
        .filter((r): r is NonNullable<typeof r> => Boolean(r))
        .filter((r) => !scope.productLine || r.productLines.includes(scope.productLine));
      const team = teamMonthlySalesTarget(targets, reps, scope.productLine, onKey);
      monthly = team.value;
      status = weakestStatus(team.statuses);
      scopeKind = "team_sum";
      if (team.missing.length) {
        note = `${team.missing.length} of ${reps.length} reps have no revenue target yet, so there is no team target.`;
      }
    }
    if (monthly === null || status === null) return { target: null, note };
    const scaled = monthlyTargetForRange(monthly, range.startKey, range.endKey, ctx.cal);
    return {
      target: { value: scaled, status, scope: scopeKind, note: `Monthly target ${money(monthly)}, prorated by business days for this range.` },
      note,
    };
  }

  const t = resolveTarget(
    targets,
    measure,
    rep
      ? { repId: rep.id, productLine: scope.productLine, repProductLines: rep.productLines }
      : { productLine: scope.productLine },
    onKey,
  );
  if (!t) return { target: null, note: null };
  return { target: { value: t.value, status: t.status, scope: t.scope, note: t.notes }, note: null };
}

function statusLabel(status: StatusLevel, reason: string): string {
  switch (status) {
    case "good":
      return "On target";
    case "warning":
      return "Near target";
    case "critical":
      return "Below target";
    default:
      return reason;
  }
}

function secondaryFor(raw: KpiRaw, ctx: MetricContext, scope: Scope, range: DateRange): { label: string; value: string }[] {
  switch (raw.key) {
    case "win_rate": {
      const r = raw.result;
      const sent = countQuotesSent(ctx, scope, range);
      return [
        { label: "Dollar win rate", value: pct(r.dollarRate.value) },
        { label: "Quotes sent, revisions included", value: `${num(sent.quotes)}${sent.revisions ? ` (${num(sent.revisions)} revised)` : ""}` },
        { label: "Mature quotes / won", value: `${num(r.mature.quoted)} / ${num(r.mature.won)}` },
        { label: "Too recent to judge", value: `${num(r.immature.quoted)} (${num(r.immature.won)} won so far)` },
      ];
    }
    case "speed_to_contact": {
      const r = raw.result;
      return [
        { label: "Median response", value: hours(r.medianHours) },
        { label: "Average response", value: hours(r.avgHours) },
        { label: "Not yet contacted", value: num(r.notContacted) },
        { label: "Contacted after 1 business day", value: num(r.contactedAfterOneBusinessDay) },
      ];
    }
    case "follow_up": {
      const r = raw.result;
      return [
        ...r.milestones.map((m) => ({ label: m.label, value: pct(m.rate.value, 0) })),
        { label: "Windows still open", value: num(r.milestones.reduce((a, m) => a + m.inProgress, 0)) },
      ];
    }
    case "engagement": {
      const r = raw.result;
      return [
        { label: "Talked / no conversation", value: `${num(r.engaged)} / ${num(r.unengaged)}` },
        { label: "Call or logged conversation", value: num(r.withConnectedConversation) },
        { label: "Customer email reply", value: num(r.withEmailReply) },
      ];
    }
    case "talk_before_quote": {
      const r = raw.result;
      return [
        { label: "With conversation", value: num(r.withConversation) },
        { label: "Without conversation", value: num(r.withoutConversation) },
      ];
    }
    case "sales": {
      const r = raw.result;
      return [
        { label: "Deals sold", value: num(r.deals) },
        { label: "Average deal size", value: money(r.avgDealSize) },
        {
          label: "Source",
          value: ctx.dataset.salesSource === "quickbooks" ? "QuickBooks" : ctx.dataset.salesSource === "demo" ? "Demo data" : "Salesforce (provisional)",
        },
      ];
    }
    case "calls": {
      const r = raw.result;
      return [
        { label: "Talk time / rep / wk", value: r.perWeek.talkMinutes === null ? "N/A" : minutes(r.perWeek.talkMinutes) },
        { label: `Connected >${ctx.rules.meaningfulCallSeconds}s / rep / wk`, value: r.perWeek.meaningfulOutbound === null ? "N/A" : r.perWeek.meaningfulOutbound.toFixed(1) },
        { label: "Inbound / rep / wk", value: r.perWeek.inbound === null ? "N/A" : r.perWeek.inbound.toFixed(1) },
        { label: "Avg call length", value: seconds(r.avgCallSeconds) },
      ];
    }
  }
}

function referencesFor(raw: KpiRaw, targets: TargetRecord[], subject: KpiSubject, onKey: string): { label: string; value: string; status: string }[] {
  const out: { label: string; value: string; status: string }[] = [];
  const pick = (measure: MeasureKey) => {
    const all = benchmarksFor(targets, measure, onKey);
    const own = subject.repId ? all.filter((b) => b.scope === "rep" && b.scopeId === subject.repId) : [];
    return own.length ? own : all.filter((b) => b.scope === "company");
  };
  const unit = (m: MeasureKey) => MEASURES[m].unit;

  for (const b of pick(KPI_HEADLINE[raw.key])) {
    out.push({ label: b.scope === "rep" ? "Historical reference (this rep)" : "Historical reference", value: formatMeasure(b.value, unit(b.measure)), status: b.status });
  }
  if (raw.key === "follow_up") {
    for (const b of pick("follow_up_legacy_call14_pct")) {
      out.push({ label: "Historical call-based benchmark", value: pct(b.value), status: b.status });
    }
    out.push({ label: "Same call-based measure, this period", value: pct(raw.result.legacyCallWithin14.value), status: "calculated" });
  }
  if (raw.key === "engagement") {
    for (const b of pick("engagement_legacy_call14_pct")) {
      out.push({ label: "Historical call-only benchmark", value: pct(b.value), status: b.status });
    }
    out.push({ label: "Same call-only measure, this period", value: pct(raw.result.legacyCallWithin14.value), status: "calculated" });
  }
  return out;
}

export function buildKpiCard(
  key: KpiKey,
  ctx: MetricContext,
  targets: TargetRecord[],
  scope: Scope,
  subject: KpiSubject,
  range: DateRange,
  previousRange: DateRange,
  trendCount = 8,
): KpiCardData {
  const measure = KPI_HEADLINE[key];
  const def = MEASURES[measure];
  const unit: MeasureUnit = key === "sales" ? "currency" : def.unit;
  const minSample = ctx.rules.minSampleSize;

  // Win rate, follow-up and engagement are judged on quotes old enough for
  // their windows to have closed (see cohort.ts).
  const cohort = rangeForMetric(ctx, range, key);
  const prevCohort = rangeForMetric(ctx, previousRange, key);
  const raw = computeKpiRaw(key, ctx, scope, cohort.range);
  const cur = kpiValue(raw, minSample);
  const prev = kpiValue(computeKpiRaw(key, ctx, scope, prevCohort.range), minSample);
  const trend = trendBuckets(range, trendCount, ctx.rules.weekStartsOn).map((b) => {
    const v = kpiValue(computeKpiRaw(key, ctx, scope, b), minSample);
    return { label: b.label, value: v.value };
  });

  const { target, note: targetNote } = kpiTarget(key, ctx, targets, scope, subject, range);
  const notes: string[] = [];
  if (cur.coverage.note) notes.push(cur.coverage.note);
  if (targetNote) notes.push(targetNote);
  if (key === "win_rate" && raw.key === "win_rate") {
    if (cohort.lagged) {
      const recent = computeWinRate(ctx, scope, range);
      notes.push(
        `Quotes from the selected dates are too recent to judge (${recent.all.quoted} quoted, ${recent.all.won} won so far). Showing the cohort of ${cohort.range.label.replace("Quotes sent ", "quotes sent ")}.`,
      );
    } else if (raw.result.immature.quoted > 0) {
      notes.push(`Quotes sent in the last ${ctx.rules.quoteCohortMaturityDays} days are shown separately until they have had time to close.`);
    }
  }
  if ((key === "follow_up" || key === "engagement") && cohort.lagged) {
    const what = key === "follow_up" ? "follow-up windows" : `${ctx.rules.engagementWindowDays}-day talk-after-quote windows`;
    notes.push(
      `Quotes from the selected dates still have their ${what} open, so they can't be judged yet. Showing ${cohort.range.label.replace("Quotes sent ", "quotes sent ")}.`,
    );
  }
  if (key === "sales" && ctx.dataset.salesSource === "salesforce_provisional") {
    notes.push("Provisional: Salesforce closed-won opportunities until QuickBooks is connected.");
  }

  let status: StatusLevel;
  let reason: string;
  if (cur.value === null) {
    status = "none";
    reason = cur.coverage.unavailable ? "No data for this range" : "No data";
  } else if (!cur.sufficient) {
    status = "none";
    reason = `Too few to judge (n=${cur.sample})`;
  } else if (!target) {
    status = "none";
    reason = "No target set";
  } else {
    status = evaluateStatus(cur.value, target.value, def.direction, ctx.rules.amberBandPercent);
    reason = "";
  }

  return {
    key,
    label: KPI_LABELS[key],
    measure,
    unit,
    direction: def.direction,
    value: cur.value,
    display: formatMeasure(cur.value, unit),
    sample: cur.sample,
    sufficient: cur.sufficient,
    target,
    targetNote,
    vsTarget: cur.value !== null && target ? cur.value - target.value : null,
    previous: prev.value,
    change: cur.value !== null && prev.value !== null ? cur.value - prev.value : null,
    previousLabel: prevCohort.range.label,
    cohortLabel: cohort.lagged ? cohort.range.label : null,
    judgedLabel: judgedLabelOf(raw, ctx.rules.timezone),
    trend,
    status,
    statusLabel: statusLabel(status, reason),
    secondary: secondaryFor(raw, ctx, scope, range),
    references: referencesFor(raw, targets, subject, range.endKey),
    notes,
  };
}

/** The quotes a delayed measure actually judged (see judgedSpan). */
function judgedLabelOf(raw: KpiRaw, timezone: string): string | null {
  if (raw.key === "win_rate") return judgedSpan(raw.result.rows.filter((r) => r.mature), timezone);
  if (raw.key === "follow_up") return judgedSpan(raw.result.rows.filter((r) => r.passed !== null), timezone);
  if (raw.key === "engagement") return judgedSpan(raw.result.rows.filter((r) => r.windowClosed), timezone);
  return null;
}

export function buildKpiCards(
  ctx: MetricContext,
  targets: TargetRecord[],
  scope: Scope,
  subject: KpiSubject,
  range: DateRange,
  previousRange: DateRange,
): KpiCardData[] {
  return KPI_ORDER.map((k) => buildKpiCard(k, ctx, targets, scope, subject, range, previousRange));
}
