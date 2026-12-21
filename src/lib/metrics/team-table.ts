import type { DateRange } from "@/lib/time/ranges";
import { callFigureDiffers, computeCalls } from "./calls";
import type { Scope } from "./common";
import type { MetricContext } from "./context";
import { computeEngagement } from "./engagement";
import { computeFollowUp } from "./follow-up";
import { computeSales } from "./sales";
import { computeSpeedToContact } from "./speed-to-contact";
import { computeTalkBeforeQuote } from "./talk-before-quote";
import { evaluateStatus, monthlyTargetForRange, resolveTarget, type StatusLevel, type TargetRecord } from "./targets";
import { cohortRange } from "./cohort";
import { computeWinRate, winRateCohortRange } from "./win-rate";

export const TEAM_COLUMNS = [
  { key: "productLines", label: "Product line", numeric: false },
  { key: "quotesCreated", label: "Quotes created", numeric: true },
  { key: "winRate", label: "Quote win rate", numeric: true },
  { key: "firstContactHours", label: "First-contact time", numeric: true },
  { key: "followUp", label: "Follow-up compliance", numeric: true },
  { key: "engagement", label: "Talk after quote", numeric: true },
  { key: "talkBeforeQuote", label: "Talk before quote", numeric: true },
  { key: "dollarsSold", label: "Dollars sold", numeric: true },
  { key: "avgDealSize", label: "Avg deal size", numeric: true },
  { key: "outboundCalls", label: "Outbound calls", numeric: true },
  { key: "inboundCalls", label: "Inbound calls", numeric: true },
  { key: "talkMinutes", label: "Talk time", numeric: true },
] as const;

export type TeamColumnKey = (typeof TEAM_COLUMNS)[number]["key"];

export interface TeamRow {
  repId: string | null;
  name: string;
  productLines: string[];
  quotesCreated: number;
  winRate: number | null;
  winRateSample: number;
  firstContactHours: number | null;
  sameDayPct: number | null;
  firstContactSample: number;
  followUp: number | null;
  followUpSample: number;
  engagement: number | null;
  engagementSample: number;
  talkBeforeQuote: number | null;
  talkSample: number;
  dollarsSold: number;
  deals: number;
  avgDealSize: number | null;
  /** Null when no call data exists for the range (never zero-filled). */
  outboundCalls: number | null;
  /** Outbound calls per rep per five-day week (the figure judged against target). */
  outboundPerWeek: number | null;
  inboundCalls: number | null;
  talkMinutes: number | null;
  status: Partial<Record<TeamColumnKey, StatusLevel>>;
  /**
   * Columns whose figure could differ by how uncertain call logs are read
   * (one call logged twice, or separate calls). Their status is "none"
   * unless every reading gives the same status.
   */
  provisional: Partial<Record<TeamColumnKey, true>>;
}

export function computeTeamRow(
  ctx: MetricContext,
  targets: TargetRecord[],
  scope: Scope,
  range: DateRange,
  identity: { repId: string | null; name: string; productLines: string[] },
): TeamRow {
  const win = computeWinRate(ctx, scope, range);
  const winCohort = computeWinRate(ctx, scope, winRateCohortRange(ctx, range).range);
  const speed = computeSpeedToContact(ctx, scope, range);
  const fu = computeFollowUp(ctx, scope, cohortRange(ctx, range, "follow_up").range);
  const eng = computeEngagement(ctx, scope, cohortRange(ctx, range, "engagement").range);
  const talk = computeTalkBeforeQuote(ctx, scope, range);
  const sales = computeSales(ctx, scope, range);
  const calls = computeCalls(ctx, scope, range);
  const min = ctx.rules.minSampleSize;
  const rep = identity.repId ? ctx.repById.get(identity.repId) : undefined;
  const subject = rep
    ? { repId: rep.id, productLine: scope.productLine, repProductLines: rep.productLines }
    : { productLine: scope.productLine };
  const onKey = range.endKey;
  const amber = ctx.rules.amberBandPercent;

  const judge = (measure: Parameters<typeof resolveTarget>[1], value: number | null, sample: number, minimum = min): StatusLevel => {
    if (value === null || sample < minimum) return "none";
    const t = resolveTarget(targets, measure, subject, onKey);
    if (!t) return "none";
    const dir = measure === "median_response_hours" ? "lower_is_better" : "higher_is_better";
    return evaluateStatus(value, t.value, dir, amber);
  };

  const callsUnavailable = calls.coverage.unavailable;
  const provisional: TeamRow["provisional"] = {};
  if (speed.callLogsUnclear) provisional.firstContactHours = true;
  if (fu.callLogsUnclear) provisional.followUp = true;
  if (eng.callLogsUnclear) provisional.engagement = true;
  if (talk.callLogsUnclear) provisional.talkBeforeQuote = true;
  if (!callsUnavailable) {
    if (callFigureDiffers(calls, (x) => x.outbound)) provisional.outboundCalls = true;
    if (callFigureDiffers(calls, (x) => x.inbound)) provisional.inboundCalls = true;
    if (!calls.resultMappingMissing && callFigureDiffers(calls, (x) => x.talkSeconds)) provisional.talkMinutes = true;
  }
  // A rate is judged only when no record in it is touched by uncertain call logs (see lib/metrics/scorecard.ts).
  const unlessUnclear = (unclear: boolean, s: StatusLevel): StatusLevel => (unclear ? "none" : s);
  const outboundStatus = (perWeek: number | null) => judge("outbound_calls_per_week", perWeek, calls.businessDays, 1);
  const status: TeamRow["status"] = {
    winRate: judge("win_rate_count", winCohort.countRate.value, winCohort.countRate.den),
    firstContactHours: unlessUnclear(speed.callLogsUnclear, judge("median_response_hours", speed.medianHours, speed.contacted)),
    followUp: unlessUnclear(fu.callLogsUnclear, judge("follow_up_all_pct", fu.passed.value, fu.passed.den)),
    engagement: unlessUnclear(eng.callLogsUnclear, judge("engagement_pct", eng.rate.value, eng.rate.den)),
    talkBeforeQuote: unlessUnclear(talk.callLogsUnclear, judge("talk_before_quote_pct", talk.rate.value, talk.rate.den)),
    avgDealSize: judge("avg_deal_size", sales.avgDealSize, sales.deals, ctx.rules.minDealsForAverage),
    // Per-week calls only rise from the lowest reading to the highest, and the
    // status only rises with them, so the two ends agreeing means every reading agrees.
    outboundCalls: callsUnavailable
      ? "none"
      : calls.bounds && outboundStatus(calls.bounds.low.perWeek.outbound) !== outboundStatus(calls.bounds.high.perWeek.outbound)
        ? "none"
        : outboundStatus(calls.perWeek.outbound),
  };
  if (rep) {
    const t = resolveTarget(targets, "monthly_sales_dollars", subject, onKey);
    status.dollarsSold = t
      ? evaluateStatus(sales.dollars, monthlyTargetForRange(t.value, range.startKey, range.endKey, ctx.cal), "higher_is_better", amber)
      : "none";
  }

  return {
    repId: identity.repId,
    name: identity.name,
    productLines: identity.productLines,
    quotesCreated: win.all.quoted,
    winRate: winCohort.countRate.value,
    winRateSample: winCohort.countRate.den,
    firstContactHours: speed.medianHours,
    sameDayPct: speed.sameDayRate.value,
    firstContactSample: speed.contacted,
    followUp: fu.passed.value,
    followUpSample: fu.passed.den,
    engagement: eng.rate.value,
    engagementSample: eng.rate.den,
    talkBeforeQuote: talk.rate.value,
    talkSample: talk.rate.den,
    dollarsSold: sales.dollars,
    deals: sales.deals,
    avgDealSize: sales.avgDealSize,
    outboundCalls: callsUnavailable ? null : calls.outbound,
    outboundPerWeek: callsUnavailable ? null : calls.perWeek.outbound,
    inboundCalls: callsUnavailable ? null : calls.inbound,
    talkMinutes: callsUnavailable || calls.resultMappingMissing ? null : calls.talkSeconds / 60,
    status,
    provisional,
  };
}

/** One row per included rep plus a team total computed from combined records. */
export function computeTeamTable(
  ctx: MetricContext,
  targets: TargetRecord[],
  scope: Scope,
  range: DateRange,
): { rows: TeamRow[]; total: TeamRow } {
  const reps = ctx.reps.filter((r) => scope.repIds.includes(r.id));
  const rows = reps.map((r) =>
    computeTeamRow(ctx, targets, { repIds: [r.id], productLine: scope.productLine }, range, {
      repId: r.id,
      name: r.name,
      productLines: r.productLines,
    }),
  );
  const total = computeTeamRow(ctx, targets, scope, range, {
    repId: null,
    name: scope.productLine ? `${scope.productLine} total` : "Team total",
    productLines: scope.productLine ? [scope.productLine] : [],
  });
  return { rows, total };
}
