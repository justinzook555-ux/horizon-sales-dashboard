import "server-only";
import { notFound } from "next/navigation";
import { KPI_ORDER, KPI_LABELS, KPI_HEADLINE, MEASURES, type KpiKey } from "@/lib/config/metrics";
import {
  ForbiddenError,
  canCompareReps,
  canViewLeaderboard,
  canViewRep,
  isAdmin,
  isManager,
  visibleRepIds,
  type Viewer,
} from "@/lib/auth/permissions";
import { salesforceRecordUrl } from "@/lib/env";
import {
  ACTION_REASON_LABELS,
  ACTION_TEXT,
  REASON_CATEGORY,
  TIMING_LABELS,
  TIMING_RANK,
  applyVerification,
  buildActionItems,
  type ActionItem,
  type ActionReasonCode,
  type Priority,
  type Timing,
} from "@/lib/metrics/action-center";
import { isScoreMetricKey, type ScoreMetricKey } from "@/lib/config/scorecard";
import { adviseCircle } from "@/lib/metrics/score-advice";
import { computeScorecard, type Scorecard } from "@/lib/metrics/scorecard";
import { BOARD_LABEL } from "@/lib/scoreboard";
import { computeBaseline, type Baseline } from "@/lib/metrics/baseline";
import { computeCalls } from "@/lib/metrics/calls";
import type { Scope } from "@/lib/metrics/common";
import { computeEngagement } from "@/lib/metrics/engagement";
import { computeFollowUp } from "@/lib/metrics/follow-up";
import { buildKpiCards, computeKpiRaw, kpiValue, type KpiCardData } from "@/lib/metrics/kpis";
import { LEADERBOARDS, computeLeaderboard, type LeaderboardKey } from "@/lib/metrics/leaderboard";
import { cohortRange, isCohortMetric, lastMatureKey, rangeForMetric, type CohortMetric } from "@/lib/metrics/cohort";
import { computeWinRate } from "@/lib/metrics/win-rate";
import { trendBuckets, type DateRange } from "@/lib/time/ranges";
import { dateKeyInTz } from "@/lib/time/calendar";
import { parseFilterState, resolveFilters, type Filters, type SearchParams } from "./filters";
import { loadWorld, type LoadInfo, type World } from "./world";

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
  /** When the figures were read from the database (null for demo data). */
  figuresAt: string | null;
  /** Older figures are shown because a refresh was slow or failed. */
  figuresBehind: boolean;
  /** How this page got its records (administrators only, to see where time goes). */
  load: LoadInfo | null;
}

export function frame(w: World, viewer: Viewer, filters: Filters): PageFrame {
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
    figuresAt: w.figuresAt?.toISOString() ?? null,
    figuresBehind: w.figuresBehind,
    load: isAdmin(viewer) && !w.isDemo ? w.load : null,
  };
}

function allRepIds(w: World) {
  return w.ctx.reps.map((r) => r.id);
}

/** Plain-language note when quote metrics are judged on an earlier cohort. */
function cohortNote(w: World, range: DateRange, only?: CohortMetric[]): string | null {
  const names: Record<CohortMetric, string> = { win_rate: "Win rate", follow_up: "follow-up", engagement: "talk after quote" };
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

  const todayKey = dateKeyInTz(w.asOf, w.rules.timezone);

  // --- Comparisons ---
  const primary = rep.productLines[0];
  const peers = w.ctx.reps.filter((r) => r.id !== repId && r.productLines[0] === primary);
  // Dollars sold stay in Reports, not on a rep's scorecard page.
  const comparisons: Comparison[] = KPI_ORDER.filter((key) => key !== "sales").map((key) => {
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
  const lastMature = lastMatureKey(w.ctx, w.rules.quoteCohortMaturityDays);
  const conversionTrend = months.map((b) => {
    const r = computeWinRate(w.ctx, scope, b);
    // Only fully mature months are plotted: a partly mature month would understate.
    return { label: b.label, value: b.endKey <= lastMature ? r.countRate.value : null };
  });
  const followTrend = months.map((b) => ({ label: b.label, value: computeFollowUp(w.ctx, scope, b).passed.value }));
  const engageTrend = months.map((b) => ({ label: b.label, value: computeEngagement(w.ctx, scope, b).rate.value }));

  // --- 30-second summary ---
  const strengths = cards.filter((c) => c.status === "good").map((c) => c.label);
  const concerns = cards.filter((c) => c.status === "critical" || c.status === "warning").map((c) => ({ label: c.label, status: c.status }));

  return {
    frame: frame(w, viewer, filters),
    rep: { id: rep.id, name: rep.name, productLines: rep.productLines },
    cards,
    comparisons,
    peers: peers.map((p) => p.name),
    charts: {
      dailyCalls: calls.daily,
      callsCoverageNote: calls.coverage.note,
      weeklyTalk: weekly,
      conversionTrend,
      followTrend,
      engageTrend,
    },
    summary: { strengths, concerns },
  };
}

// ---------------------------------------------------------------------------
// Representatives overview (management)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Leaderboard
// ---------------------------------------------------------------------------

/** Which of the per-measure boards this viewer may open (no figures computed). */
export async function leaderboardChoices(viewer: Viewer) {
  const w = await loadWorld();
  return LEADERBOARDS.filter((l) => canViewLeaderboard(viewer, l.key, w.rules.repVisibleLeaderboards)).map((l) => ({ key: l.key, label: l.label }));
}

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

/**
 * An action item as the pages show it. `timing` and `due` here are those of
 * the main action (the one in `action`), not the most urgent of all reasons.
 */
export interface DecoratedAction extends ActionItem {
  repName: string;
  url: string | null;
  /** What to do, in a few words ("Follow up on this quote"). */
  action: string;
  /** The scoreboard category the work counts toward, when it is one that counts. */
  category: string | null;
  /** Whole days past the deadline (overdue items only). */
  daysOverdue: number | null;
  /** The salesperson's circle in that category is red and doing this on time counts toward turning it green. */
  couldEarn: boolean;
}

/**
 * Per salesperson, the categories whose circle is red but can still turn
 * green in the selected period (the same judgement as the scoreboard).
 */
export function recoverableCircles(w: World, repIds: string[], productLine: string | null, range: DateRange, scored?: Scorecard): Map<string, Set<ScoreMetricKey>> {
  const card = scored ?? computeScorecard(w.ctx, w.targets, { repIds: w.ctx.reps.map((r) => r.id), productLine, range });
  const ctx = { todayKey: dateKeyInTz(w.asOf, w.rules.timezone), engagementWindowDays: w.rules.engagementWindowDays };
  const out = new Map<string, Set<ScoreMetricKey>>();
  for (const r of card.reps) {
    if (!repIds.includes(r.repId)) continue;
    const keys = new Set<ScoreMetricKey>();
    for (const k of card.active) {
      const m = r.metrics[k];
      if (m.point !== 0) continue;
      const a = adviseCircle(m, ctx);
      if (a.action && !a.final) keys.add(k);
    }
    out.set(r.repId, keys);
  }
  return out;
}

const DAY_MS = 86_400_000;

export function decorateActions(items: ActionItem[], w: World, red?: Map<string, Set<ScoreMetricKey>>): DecoratedAction[] {
  const active = new Set(w.rules.scorecard.scoredMetrics);
  const now = w.asOf.getTime();
  // Same "data verified" switches as the scorecard.
  return applyVerification(items, w.rules.scorecard.scoredMetrics).map((i) => {
    // The main reason: verified first, then work that can still be done, then
    // one that counts toward the score, then the most urgent.
    const scores = (c: ActionReasonCode) => {
      const k = REASON_CATEGORY[c];
      return k !== null && active.has(k);
    };
    const lead = [...i.reasons].sort(
      (a, b) =>
        Number(b.verified) - Number(a.verified) ||
        Number(b.timing !== "expired") - Number(a.timing !== "expired") ||
        Number(scores(b.code)) - Number(scores(a.code)) ||
        TIMING_RANK[a.timing] - TIMING_RANK[b.timing],
    )[0];
    // The row is about its main action, so its group and deadline come from that
    // action. (A quiet high-value quote has no deadline but always reads
    // "overdue"; it must not pull a quote whose follow-up is still open into
    // the Overdue group.)
    const timing = lead?.timing ?? i.timing;
    const due = lead ? lead.due : i.due;
    const key = lead ? REASON_CATEGORY[lead.code] : null;
    const counted = key !== null && active.has(key);
    // Only work still inside its deadline can change a circle; any returned call adds to outbound calls.
    const inTime = timing === "today" || timing === "upcoming" || (key === "outbound_calls" && timing !== "expired");
    // Days past a real deadline (a quiet quote or a missed call has none).
    const late = timing === "overdue" && due && due.getTime() < now ? now - due.getTime() : null;
    return {
      ...i,
      timing,
      due,
      repName: w.ctx.repById.get(i.repId)?.name ?? i.repId,
      url: salesforceRecordUrl(i.recordType, i.recordId),
      action: lead ? ACTION_TEXT[lead.code] : "Review this record",
      category: counted ? BOARD_LABEL[key] : null,
      daysOverdue: late === null ? null : Math.max(0, Math.floor(late / DAY_MS)),
      couldEarn: Boolean(counted && inTime && i.verified && red?.get(i.repId)?.has(key)),
    };
  });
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

  const when = (one("when") && one("when")! in TIMING_LABELS ? one("when") : null) as Timing | null;
  // Items resting on unverified data are for management to check; reps never see them.
  const showUnverified = one("show") === "unverified" && isManager(viewer);
  const all = decorateActions(buildActionItems(w.ctx, { repIds, productLine: filters.productLine }), w, recoverableCircles(w, repIds, filters.productLine, filters.range));
  const verified = all.filter((i) => i.verified);
  const unverified = isManager(viewer) ? all.filter((i) => !i.verified) : [];
  let items = showUnverified ? unverified : verified;
  const counts = {
    total: verified.length,
    high: verified.filter((i) => i.priority === "high").length,
    medium: verified.filter((i) => i.priority === "medium").length,
    low: verified.filter((i) => i.priority === "low").length,
    byTiming: Object.fromEntries((Object.keys(TIMING_LABELS) as Timing[]).map((t) => [t, verified.filter((i) => i.timing === t).length])) as Record<Timing, number>,
    unverified: unverified.length,
    byReason: Object.fromEntries(
      (Object.keys(ACTION_REASON_LABELS) as ActionReasonCode[]).map((c) => [c, items.filter((i) => i.reasons.some((r) => r.code === c)).length]),
    ) as Record<ActionReasonCode, number>,
  };
  if (priority && !showUnverified) items = items.filter((i) => i.priority === priority);
  if (reason) items = items.filter((i) => i.reasons.some((r) => r.code === reason));
  if (when && !showUnverified) items = items.filter((i) => i.timing === when);

  return {
    frame: frame(w, viewer, filters),
    items: items.slice(0, 500),
    truncated: items.length > 500,
    counts,
    priority,
    reason,
    when,
    showUnverified,
    unverifiedItems: showUnverified ? [] : unverified.slice(0, 200),
    couldEarn: verified.filter((i) => i.couldEarn).length,
    /** Categories whose data is verified, for explaining what counts. */
    verifiedCategories: w.rules.scorecard.scoredMetrics.filter(isScoreMetricKey),
    salesforceLinked: items.some((i) => i.url !== null) || items.length === 0,
    rules: {
      leadDays: w.rules.actionLeadLookbackDays,
      quoteDays: w.rules.actionQuoteLookbackDays,
      highValue: w.rules.highValueQuoteAmount,
      staleDays: w.rules.staleActivityDays,
    },
  };
}
