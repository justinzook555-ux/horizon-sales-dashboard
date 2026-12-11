import "server-only";
import { notFound } from "next/navigation";
import { KPI_ORDER, KPI_LABELS, KPI_HEADLINE, MEASURES, type KpiKey } from "@/lib/config/metrics";
import {
  ForbiddenError,
  canCompareReps,
  canViewLeaderboard,
  canViewRep,
  visibleRepIds,
  type Viewer,
} from "@/lib/auth/permissions";
import { salesforceRecordUrl } from "@/lib/env";
import { ACTION_REASON_LABELS, buildActionItems, type ActionItem, type ActionReasonCode, type Priority } from "@/lib/metrics/action-center";
import { computeBaseline, type Baseline } from "@/lib/metrics/baseline";
import { computeCalls } from "@/lib/metrics/calls";
import type { Scope } from "@/lib/metrics/common";
import { computeEngagement } from "@/lib/metrics/engagement";
import { computeFollowUp } from "@/lib/metrics/follow-up";
import { buildKpiCards, computeKpiRaw, kpiValue, type KpiCardData } from "@/lib/metrics/kpis";
import { LEADERBOARDS, computeLeaderboard, type LeaderboardKey } from "@/lib/metrics/leaderboard";
import { computeSales, salesSnapshot } from "@/lib/metrics/sales";
import { resolveTarget } from "@/lib/metrics/targets";
import { computeTeamTable } from "@/lib/metrics/team-table";
import { cohortRange, isCohortMetric, rangeForMetric, type CohortMetric } from "@/lib/metrics/cohort";
import { computeWinRate } from "@/lib/metrics/win-rate";
import { trendBuckets, type DateRange } from "@/lib/time/ranges";
import { dateKeyInTz } from "@/lib/time/calendar";
import { parseFilterState, resolveFilters, type Filters, type SearchParams } from "./filters";
import { loadWorld, type World } from "./world";

export interface PageFrame {
  viewer: Viewer;
  filters: Filters;
  isDemo: boolean;
  sync: World["sync"];
  reps: { id: string; name: string; productLines: string[] }[];
  salesSource: string;
  asOf: Date;
  timezone: string;
  /** First date with RingCentral call data (YYYY-MM-DD). */
  callDataFrom: string;
}

function frame(w: World, viewer: Viewer, filters: Filters): PageFrame {
  const reps = w.ctx.reps
    .filter((r) => canViewRep(viewer, r.id))
    .map((r) => ({ id: r.id, name: r.name, productLines: r.productLines }));
  return {
    viewer,
    filters,
    isDemo: w.isDemo,
    sync: w.sync,
    reps,
    salesSource: w.ctx.dataset.salesSource,
    asOf: w.asOf,
    timezone: w.rules.timezone,
    callDataFrom: w.rules.callDataAvailableFrom,
  };
}

function allRepIds(w: World) {
  return w.ctx.reps.map((r) => r.id);
}

// ---------------------------------------------------------------------------
// Team dashboard
// ---------------------------------------------------------------------------

export async function getTeamDashboard(viewer: Viewer, sp: SearchParams) {
  const w = await loadWorld();
  const filters = resolveFilters(parseFilterState(sp), w.rules, w.asOf);
  const repFilter = filters.repId && w.ctx.repById.has(filters.repId) && canViewRep(viewer, filters.repId) ? filters.repId : null;
  filters.repId = repFilter;
  const scope: Scope = { repIds: repFilter ? [repFilter] : allRepIds(w), productLine: filters.productLine };
  const cards = buildKpiCards(w.ctx, w.targets, scope, { repId: repFilter }, filters.range, filters.previous);

  const table = computeTeamTable(w.ctx, w.targets, { repIds: allRepIds(w), productLine: filters.productLine }, filters.range);
  const compare = canCompareReps(viewer);
  const rows = compare ? table.rows : table.rows.filter((r) => r.repId === viewer.repId);
  return {
    frame: frame(w, viewer, filters),
    cards,
    table: { rows, total: table.total, canCompare: compare, cohortNote: cohortNote(w, filters.range) },
    dataQuality: w.ctx.dataQuality,
  };
}

/** Plain-language note when quote metrics are judged on an earlier cohort. */
function cohortNote(w: World, range: DateRange, only?: CohortMetric[]): string | null {
  const names: Record<CohortMetric, string> = { win_rate: "Win rate", follow_up: "follow-up", engagement: "engagement" };
  const groups = new Map<string, CohortMetric[]>();
  for (const m of only ?? (["win_rate", "follow_up", "engagement"] as CohortMetric[])) {
    const c = cohortRange(w.ctx, range, m);
    if (!c.lagged) continue;
    const label = c.range.label.replace("Quotes sent ", "quotes sent ");
    groups.set(label, [...(groups.get(label) ?? []), m]);
  }
  if (!groups.size) return null;
  const parts = [...groups.entries()].map(([label, ms]) => {
    const n = ms.map((m) => names[m]);
    const list = n.length === 1 ? n[0] : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
    return `${list[0].toUpperCase()}${list.slice(1)} ${ms.length === 1 ? "uses" : "use"} ${label}`;
  });
  return `${parts.join("; ")}. Quotes from the selected dates are too recent to judge yet.`;
}

// ---------------------------------------------------------------------------
// Individual representative dashboard
// ---------------------------------------------------------------------------

export interface Comparison {
  key: KpiKey;
  label: string;
  unit: KpiCardData["unit"];
  self: number | null;
  baseline: Baseline;
  previous: number | null;
  peers: number | null;
  peerCount: number;
  team: number | null;
  top: { name: string; value: number } | null;
  direction: KpiCardData["direction"];
}

function kpiFor(key: KpiKey, w: World, scope: Scope, range: DateRange, perRep = false): { value: number | null; sample: number; sufficient: boolean } {
  const r = rangeForMetric(w.ctx, range, key).range;
  const v = kpiValue(computeKpiRaw(key, w.ctx, scope, r), w.rules.minSampleSize);
  // Sales are totals: compare per rep.
  if (key === "sales" && perRep && v.value !== null && scope.repIds.length > 0) return { ...v, value: v.value / scope.repIds.length };
  return v;
}

export async function getRepDashboard(viewer: Viewer, repId: string, sp: SearchParams) {
  const w = await loadWorld();
  if (!canViewRep(viewer, repId)) throw new ForbiddenError("You can only view your own dashboard.");
  const rep = w.ctx.repById.get(repId);
  if (!rep) notFound();

  const filters = resolveFilters(parseFilterState(sp), w.rules, w.asOf);
  filters.repId = repId;
  const scope: Scope = { repIds: [repId], productLine: filters.productLine };
  const cards = buildKpiCards(w.ctx, w.targets, scope, { repId }, filters.range, filters.previous);

  // --- Header figures ---
  const snap = salesSnapshot(w.ctx, scope, 12);
  const todayKey = dateKeyInTz(w.asOf, w.rules.timezone);
  const monthTarget = resolveTarget(w.targets, "monthly_sales_dollars", { repId, productLine: filters.productLine, repProductLines: rep.productLines }, todayKey);

  // --- Comparisons ---
  const primary = rep.productLines[0];
  const peers = w.ctx.reps.filter((r) => r.id !== repId && r.productLines[0] === primary);
  const comparisons: Comparison[] = KPI_ORDER.map((key) => {
    const card = cards.find((c) => c.key === key) as KpiCardData;
    const peerScope: Scope = { repIds: peers.map((p) => p.id), productLine: filters.productLine };
    const teamScope: Scope = { repIds: allRepIds(w), productLine: filters.productLine };
    let top: Comparison["top"] = null;
    const lower = MEASURES[KPI_HEADLINE[key]].direction === "lower_is_better";
    for (const p of peers) {
      const v = kpiFor(key, w, { repIds: [p.id], productLine: filters.productLine }, filters.range);
      if (v.value === null || !v.sufficient) continue;
      if (!top || (lower ? v.value < top.value : v.value > top.value)) top = { name: p.name, value: v.value };
    }
    return {
      key,
      label: KPI_LABELS[key],
      unit: card.unit,
      self: card.value,
      baseline: computeBaseline(key, w.ctx, scope),
      previous: card.previous,
      peers: peers.length ? kpiFor(key, w, peerScope, filters.range, true).value : null,
      peerCount: peers.length,
      team: kpiFor(key, w, teamScope, filters.range, true).value,
      top,
      direction: card.direction,
    };
  });

  // --- Charts ---
  const calls = computeCalls(w.ctx, scope, filters.range);
  const weekly = trendBuckets({ ...filters.range, preset: "this_week" }, 8, w.rules.weekStartsOn).map((b) => {
    const c = computeCalls(w.ctx, scope, b);
    return { label: b.label, value: c.coverage.unavailable || c.resultMappingMissing ? null : Math.round(c.talkSeconds / 60) };
  });
  const months = trendBuckets({ ...filters.range, preset: "this_month", endKey: todayKey }, 12, w.rules.weekStartsOn);
  const maturity = w.asOf.getTime() - w.rules.quoteCohortMaturityDays * 86_400_000;
  const conversionTrend = months.map((b) => {
    const r = computeWinRate(w.ctx, scope, b);
    // Only fully mature months are plotted: a partly mature month would understate.
    return { label: b.label, value: b.end.getTime() <= maturity ? r.countRate.value : null };
  });
  const followTrend = months.map((b) => ({ label: b.label, value: computeFollowUp(w.ctx, scope, b).allMilestones.value }));
  const engageTrend = months.map((b) => ({ label: b.label, value: computeEngagement(w.ctx, scope, b).rate.value }));

  // --- Lists ---
  const sold = computeSales(w.ctx, scope, filters.range).rows.slice(0, 12);
  const actions = decorateActions(buildActionItems(w.ctx, scope), w);

  // --- 30-second summary ---
  const strengths = cards.filter((c) => c.status === "good").map((c) => c.label);
  const concerns = cards.filter((c) => c.status === "critical" || c.status === "warning").map((c) => ({ label: c.label, status: c.status }));

  return {
    frame: frame(w, viewer, filters),
    rep: { id: rep.id, name: rep.name, productLines: rep.productLines },
    header: {
      monthSales: snap.thisMonth,
      monthTarget: monthTarget?.value ?? null,
      monthTargetStatus: monthTarget?.status ?? null,
      pctOfGoal: monthTarget ? (snap.thisMonth / monthTarget.value) * 100 : null,
      projectedMonth: snap.projectedMonth,
      previousMonth: snap.previousMonth,
      ytd: snap.ytd,
    },
    cards,
    comparisons,
    peers: peers.map((p) => p.name),
    charts: {
      dailyCalls: calls.daily,
      callsCoverageNote: calls.coverage.note,
      weeklyTalk: weekly,
      monthlySales: snap.history.map((h) => ({ label: h.label, value: h.dollars, deals: h.deals })),
      monthlyTarget: monthTarget?.value ?? null,
      conversionTrend,
      followTrend,
      engageTrend,
    },
    sold: sold.map((d) => ({ ...d, url: d.opportunityId ? salesforceRecordUrl("Opportunity", d.opportunityId) : null })),
    quotesNeedingAttention: actions.filter((a) => a.recordType === "Opportunity").slice(0, 15),
    leadsAwaiting: actions.filter((a) => a.reasons.some((r) => r.code === "lead_not_contacted" || r.code === "lead_overdue")).slice(0, 15),
    summary: { strengths, concerns },
  };
}

// ---------------------------------------------------------------------------
// Representatives overview (management)
// ---------------------------------------------------------------------------

export async function getRepsOverview(viewer: Viewer, sp: SearchParams) {
  const w = await loadWorld();
  if (!canCompareReps(viewer)) throw new ForbiddenError("Only management can compare representatives.");
  const filters = resolveFilters(parseFilterState(sp), w.rules, w.asOf);
  filters.repId = null;
  const table = computeTeamTable(w.ctx, w.targets, { repIds: allRepIds(w), productLine: filters.productLine }, filters.range);
  const rows = table.rows.filter((r) => !filters.productLine || r.productLines.includes(filters.productLine));
  const inactive = w.allReps.filter((r) => !r.active && !r.excluded).map((r) => r.name);
  return { frame: frame(w, viewer, filters), rows, total: table.total, inactive, cohortNote: cohortNote(w, filters.range) };
}

// ---------------------------------------------------------------------------
// Leaderboard
// ---------------------------------------------------------------------------

export async function getLeaderboard(viewer: Viewer, sp: SearchParams) {
  const w = await loadWorld();
  const filters = resolveFilters(parseFilterState(sp, "last_90_days"), w.rules, w.asOf);
  const allowed = LEADERBOARDS.filter((l) => canViewLeaderboard(viewer, l.key, w.rules.repVisibleLeaderboards));
  const requested = (Array.isArray(sp.board) ? sp.board[0] : sp.board) as LeaderboardKey | undefined;
  const board = allowed.find((l) => l.key === requested) ?? allowed[0] ?? null;
  const result = board ? computeLeaderboard(board.key, w.ctx, { repIds: allRepIds(w), productLine: filters.productLine }, filters.range) : null;
  return {
    frame: frame(w, viewer, filters),
    boards: allowed.map((l) => ({ key: l.key, label: l.label })),
    board,
    result,
    cohortNote: board && isCohortMetric(board.key) ? cohortNote(w, filters.range, [board.key]) : null,
  };
}

// ---------------------------------------------------------------------------
// Action Center
// ---------------------------------------------------------------------------

export interface DecoratedAction extends ActionItem {
  repName: string;
  url: string | null;
}

function decorateActions(items: ActionItem[], w: World): DecoratedAction[] {
  return items.map((i) => ({
    ...i,
    repName: w.ctx.repById.get(i.repId)?.name ?? i.repId,
    url: salesforceRecordUrl(i.recordType, i.recordId),
  }));
}

export async function getActionCenter(viewer: Viewer, sp: SearchParams) {
  const w = await loadWorld();
  const filters = resolveFilters(parseFilterState(sp), w.rules, w.asOf);
  const requestedRep = filters.repId && w.ctx.repById.has(filters.repId) ? [filters.repId] : allRepIds(w);
  const repIds = visibleRepIds(viewer, requestedRep);
  const one = (k: string) => {
    const v = sp[k];
    return (Array.isArray(v) ? v[0] : v) ?? null;
  };
  const priority = one("priority") as Priority | null;
  const reason = one("reason") as ActionReasonCode | null;

  let items = decorateActions(buildActionItems(w.ctx, { repIds, productLine: filters.productLine }), w);
  const counts = {
    total: items.length,
    high: items.filter((i) => i.priority === "high").length,
    medium: items.filter((i) => i.priority === "medium").length,
    low: items.filter((i) => i.priority === "low").length,
    byReason: Object.fromEntries(
      (Object.keys(ACTION_REASON_LABELS) as ActionReasonCode[]).map((c) => [c, items.filter((i) => i.reasons.some((r) => r.code === c)).length]),
    ) as Record<ActionReasonCode, number>,
  };
  if (priority) items = items.filter((i) => i.priority === priority);
  if (reason) items = items.filter((i) => i.reasons.some((r) => r.code === reason));

  return {
    frame: frame(w, viewer, filters),
    items: items.slice(0, 500),
    truncated: items.length > 500,
    counts,
    priority,
    reason,
    salesforceLinked: items.some((i) => i.url !== null) || items.length === 0,
    rules: {
      leadDays: w.rules.actionLeadLookbackDays,
      quoteDays: w.rules.actionQuoteLookbackDays,
      highValue: w.rules.highValueQuoteAmount,
      staleDays: w.rules.staleActivityDays,
    },
  };
}
