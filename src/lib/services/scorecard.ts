import "server-only";
import { notFound } from "next/navigation";
import { ForbiddenError, canCompareReps, canViewRep, isManager, visibleRepIds, type Viewer } from "@/lib/auth/permissions";
import { SCORE_METRICS, SCORE_METRIC_DEFS, isScoreMetricKey, scoreBand, type ScoreBand, type ScoreMetricKey } from "@/lib/config/scorecard";
import {
  UNSCORED_HELP,
  UNSCORED_LABEL,
  biggestGaps,
  computeScorecard,
  measureScope,
  type CategoryScore,
  type Fact,
  type MetricScore,
  type RepScore,
  type ScoreColor,
  type Scorecard,
  type UnscoredReason,
} from "@/lib/metrics/scorecard";
import { buildActionItems, type ActionReasonCode, type Timing } from "@/lib/metrics/action-center";
import { computeCalls } from "@/lib/metrics/calls";
import { buildNextActions, type WeeklyGoal } from "@/lib/metrics/next-actions";
import { buildBoard, type Board, type BoardLinks } from "@/lib/metrics/board";
import { summarizeScore, type ScoreSummary } from "@/lib/score-summary";
import { BOARD_LABEL, BOARD_ORDER, cellTargetText, circleNumber, targetText } from "@/lib/scoreboard";
import { percentWhole, scoreTarget, scoreValue } from "@/lib/scorecard-format";
import { addDaysToKey, closeOfBusinessDay, dateKeyInTz, isBusinessDay } from "@/lib/time/calendar";
import { formatKeySpan, resolveRange, startOfWeekKey, trendBuckets, type DateRange } from "@/lib/time/ranges";
import { decorateActions, recoverableCircles, type PageFrame } from "./dashboard";
import { filterQuery, parseFilterState, resolveFilters, type Filters, type SearchParams } from "./filters";
import { loadWorld, type World } from "./world";

/**
 * Everything the scorecard pages show, prepared from the one scoring
 * function in lib/metrics/scorecard.ts. Values the browser needs are plain
 * data (no Dates) so the rep table can sort without a round trip.
 */

export interface CellData {
  value: number | null;
  target: number | null;
  color: ScoreColor;
  point: 0 | 1 | null;
  attainment: number | null;
  sample: number;
  reason: UnscoredReason | null;
  /** Why the cell is gray, in a word or two ("Not verified"). */
  note: string | null;
  /** The same, as a sentence. */
  help: string | null;
}

/** One of a rep's biggest gaps: a missed category, with what is behind it. */
export interface Opportunity {
  key: ScoreMetricKey;
  label: string;
  actual: string;
  target: string;
  /** "36.4% vs 90% target". */
  text: string;
  /** What the records show, e.g. "12 quotes missed the day-7 follow-up". */
  facts: string;
}

export interface ScoreRow {
  repId: string;
  name: string;
  productLines: string[];
  points: number;
  eligible: number;
  percent: number | null;
  band: ScoreBand | null;
  color: ScoreColor;
  previous: { points: number; eligible: number; percent: number | null } | null;
  cells: Record<ScoreMetricKey, CellData>;
  /** The three missed categories furthest below target. */
  opportunities: Opportunity[];
}

export interface CategoryView {
  key: ScoreMetricKey;
  label: string;
  /** Team value (all records combined). */
  value: number | null;
  target: number | null;
  /** The target as shown in the list: "90%", "50/week", "By rep", "By product line". */
  targetText: string;
  attainment: number | null;
  color: ScoreColor;
  /** Reps meeting target = points earned. */
  repsMet: number;
  /** Reps scored = points possible. */
  repsScored: number;
  /** Reps in the scorecard. */
  repsTotal: number;
  /** One entry per rep, met first: drawn as a row of marks, like holes on a golf card. */
  results: ("met" | "missed" | "unscored")[];
  metPercent: number | null;
  previousMetPercent: number | null;
  enabled: boolean;
  reason: UnscoredReason | null;
  /** Short reason when nobody is scored ("Not verified"). */
  note: string | null;
  help: string | null;
}

export interface TeamScoreView {
  points: number;
  eligible: number;
  /** Reps × categories. */
  possible: number;
  percent: number | null;
  band: ScoreBand | null;
  target: number;
  color: ScoreColor;
  /** Points still needed to reach the goal. */
  needed: number;
  previousPercent: number | null;
  /** Categories whose data management has verified. */
  verifiedCount: number;
  /** Categories at least one rep was scored on. */
  scoredCategories: number;
  categoriesTotal: number;
  reps: number;
  /** Categories left out entirely, with the reason (e.g. not verified). */
  leftOut: { key: ScoreMetricKey; label: string; note: string }[];
  /** Points left out inside scored categories (a rep without a target or enough records). */
  partialPointsLeftOut: number;
  previousLabel: string;
}

function frameOf(w: World, viewer: Viewer, filters: Filters): PageFrame {
  return {
    viewer,
    filters,
    isDemo: w.isDemo,
    sync: w.sync,
    reps: w.ctx.reps.filter((r) => canViewRep(viewer, r.id)).map((r) => ({ id: r.id, name: r.name, productLines: r.productLines })),
    salesSource: w.ctx.dataset.salesSource,
    asOf: w.asOf,
    timezone: w.rules.timezone,
    callDataFrom: w.rules.callDataAvailableFrom,
    figuresAt: w.figuresAt?.toISOString() ?? null,
    figuresBehind: w.figuresBehind,
  };
}

function cellOf(m: MetricScore): CellData {
  return {
    value: m.value,
    target: m.target,
    color: m.color,
    point: m.point,
    attainment: m.attainment,
    sample: m.sample,
    reason: m.reason,
    note: m.reason ? UNSCORED_LABEL[m.reason] : null,
    help: m.reason ? UNSCORED_HELP[m.reason] : null,
  };
}

/** A rep's three biggest gaps: missed categories, furthest below target first. */
export function opportunitiesFor(r: RepScore, count = 3): Opportunity[] {
  return biggestGaps(r)
    .slice(0, count)
    .map((m) => {
      const actual = scoreValue(m.key, m.value);
      const target = scoreTarget(m.key, m.target);
      return { key: m.key, label: SCORE_METRIC_DEFS[m.key].label, actual, target, text: `${actual} vs ${target} target`, facts: factText(m.facts) };
    });
}

/**
 * A category's target in a word or two: the shared target when every rep has
 * the same one, otherwise where the targets come from ("By rep").
 */
function targetTextFor(card: Scorecard, k: ScoreMetricKey): string {
  const withTarget = card.reps.map((r) => r.metrics[k]).filter((m) => m.target !== null);
  if (!withTarget.length) return "No target";
  const shown = new Set(withTarget.map((m) => scoreTarget(k, m.target)));
  if (shown.size === 1 && withTarget.length === card.reps.length) return [...shown][0];
  if (withTarget.some((m) => m.targetScope === "rep")) return "By rep";
  if (withTarget.some((m) => m.targetScope === "product_line")) return "By product line";
  return [...shown].join(" / ");
}

const RESULT_ORDER = { met: 0, missed: 1, unscored: 2 } as const;

function categoryView(card: Scorecard, c: CategoryScore, prev: CategoryScore): CategoryView {
  return {
    key: c.key,
    label: SCORE_METRIC_DEFS[c.key].label,
    value: c.team.value,
    target: c.teamTarget,
    targetText: targetTextFor(card, c.key),
    attainment: c.teamAttainment,
    color: c.teamColor,
    repsMet: c.repsMet,
    repsScored: c.repsScored,
    repsTotal: card.reps.length,
    results: card.reps
      .map((r) => r.metrics[c.key].point)
      .map((p) => (p === 1 ? ("met" as const) : p === 0 ? ("missed" as const) : ("unscored" as const)))
      .sort((a, b) => RESULT_ORDER[a] - RESULT_ORDER[b]),
    metPercent: c.metPercent,
    previousMetPercent: prev.metPercent,
    enabled: c.enabled,
    reason: c.reason,
    note: c.reason ? UNSCORED_LABEL[c.reason] : null,
    help: c.reason ? UNSCORED_HELP[c.reason] : null,
  };
}

const SINGULAR: [RegExp, string][] = [
  [/^leads\b/, "lead"],
  [/^quotes\b/, "quote"],
  [/^mature quotes\b/, "mature quote"],
  [/^deals\b/, "deal"],
  [/^outbound calls\b/, "outbound call"],
  [/^hours\b/, "hour"],
  [/^talk minutes\b/, "talk minute"],
  [/^action items past their deadline\b/, "action item past its deadline"],
  [/^action items\b/, "action item"],
  [/^explained action items\b/, "explained action item"],
];

/** "3 leads with no recorded contact", "1 lead with no recorded contact". */
export function factLine(f: Fact): string {
  let text = f.text;
  if (f.count === 1) for (const [re, one] of SINGULAR) text = text.replace(re, one);
  return `${f.count.toLocaleString("en-US")} ${text}`;
}

/** Whether a fact is shown: one with a count, or a range by how call logs are read (even from 0). */
export function factShown(f: Fact): boolean {
  return f.count > 0 || f.range === true;
}

/** The facts line: up to 3 facts with a count, then any range by how call logs are read (never left out for space). */
export function factText(facts: Fact[]): string {
  return [...facts.filter((f) => !f.range && f.count > 0).slice(0, 3), ...facts.filter((f) => f.range)].map(factLine).join("; ");
}

/** The team score panel's wording (lib/score-summary.ts). */
export function teamSummary(team: TeamScoreView, categories: CategoryView[], canSetUp: boolean): ScoreSummary {
  // Same order as "Where we're losing points" (worst first), so the biggest gap is that list's top row.
  const gaps = categories
    .filter((c) => c.repsScored > 0 && c.repsMet < c.repsScored)
    .map((c) => ({ c, lost: c.repsScored - c.repsMet }))
    .map(({ c, lost }) => ({
      key: c.key,
      label: c.label,
      lost,
      detail: `${lost} of ${c.repsScored} ${c.repsScored === 1 ? "rep" : "reps"} missed the ${c.targetText} target (${lost} ${lost === 1 ? "point" : "points"} lost)`,
    }));
  return summarizeScore({
    subject: "team",
    points: team.points,
    eligible: team.eligible,
    possible: team.possible,
    goal: team.target,
    verifiedCount: team.verifiedCount,
    categoriesTotal: team.categoriesTotal,
    leftOut: team.leftOut,
    gaps,
    canSetUp,
  });
}

function scopeFor(w: World, viewer: Viewer, filters: Filters) {
  const all = w.ctx.reps.map((r) => r.id);
  return { all, visible: canCompareReps(viewer) ? all : visibleRepIds(viewer, all) };
}

// ---------------------------------------------------------------------------
// Team scorecard (the home page)
// ---------------------------------------------------------------------------

/** Categories whose records list has a "needs attention" filter, opened straight away from a red circle. */
const MISS_LIST = new Set<ScoreMetricKey>(["win_rate", "first_contact", "follow_up", "talk_before_quote", "outbound_calls", "talk_time"]);

/** Links from the scoreboard into the detail pages, keeping the selected filters. "Action items done" opens the Action Center. */
export function boardLinks(filters: Filters): BoardLinks {
  const q = (extra: Record<string, string | null> = {}) => filterQuery({ preset: filters.preset, from: filters.from, to: filters.to, productLine: filters.productLine }, extra);
  const actionCenter = (repId: string | null) => `/action-center${filterQuery({ productLine: filters.productLine, repId })}`;
  return {
    rep: (repId) => `/reps/${encodeURIComponent(repId)}${q()}`,
    category: (key) => (SCORE_METRIC_DEFS[key].detail ? `/metrics/${key}${q()}` : actionCenter(null)),
    cell: (key, repId, missed) => (SCORE_METRIC_DEFS[key].detail ? `/metrics/${key}${q({ rep: repId, missed: missed && MISS_LIST.has(key) ? "1" : null })}#records` : actionCenter(repId)),
  };
}

/** Categories not counting toward the score (e.g. Quotes created): figures only, kept out of the way. */
export interface OtherMetric {
  key: ScoreMetricKey;
  label: string;
  target: string;
  team: string;
  values: { repId: string; value: string }[];
}

function otherMetrics(card: Scorecard): OtherMetric[] {
  const active = new Set(card.active);
  return BOARD_ORDER.filter((k) => !active.has(k)).map((k) => {
    const targets = new Set(card.reps.map((r) => r.metrics[k].target).filter((v): v is number => v !== null).map((v) => targetText(k, v)));
    return {
      key: k,
      label: BOARD_LABEL[k],
      target: targets.size === 1 ? [...targets][0] : targets.size ? "By rep" : "No target",
      team: SCORE_METRIC_DEFS[k].basis === "monthly_volume" ? circleNumber(k, card.categories[k].team.value, null) : circleNumber(k, card.categories[k].team.value, card.categories[k].teamTarget),
      values: card.reps.map((r) => ({ repId: r.repId, value: circleNumber(k, r.metrics[k].value, r.metrics[k].target) })),
    };
  });
}

function adviceContext(w: World) {
  return { todayKey: dateKeyInTz(w.asOf, w.rules.timezone), engagementWindowDays: w.rules.engagementWindowDays };
}

export async function getTeamScorecard(viewer: Viewer, sp: SearchParams) {
  const w = await loadWorld();
  const filters = resolveFilters(parseFilterState(sp), w.rules, w.asOf);
  filters.repId = null;
  const { all, visible } = scopeFor(w, viewer, filters);
  const card = computeScorecard(w.ctx, w.targets, { repIds: all, productLine: filters.productLine, range: filters.range });
  const board: Board = buildBoard(card, adviceContext(w), boardLinks(filters), new Set(visible));
  return {
    frame: frameOf(w, viewer, filters),
    board,
    other: otherMetrics(card),
    /** Delayed quote categories: the quotes actually judged ("Quotes sent Nov 14 – Nov 28, 2026"). */
    judged: card.active.filter((k) => card.categories[k].team.judgedLabel).map((k) => ({ key: k, label: card.categories[k].team.judgedLabel as string })),
    inactive: w.allReps.filter((r) => !r.active && !r.excluded).map((r) => r.name),
    canCompare: canCompareReps(viewer),
    canSetUp: isManager(viewer),
    subject: filters.productLine ? `${filters.productLine} salespeople` : "Whole sales team",
    period: formatKeySpan(filters.range.startKey, filters.range.endKey),
  };
}

/**
 * The whole team's scoreboard for the dashboard's default dates (this month),
 * with every salesperson: what each scheduled TV update shows.
 */
export function teamBoardForTv(w: World): { board: Board; period: string; range: DateRange } {
  const filters = resolveFilters(parseFilterState({}), w.rules, w.asOf);
  const all = w.ctx.reps.map((r) => r.id);
  const card = computeScorecard(w.ctx, w.targets, { repIds: all, productLine: null, range: filters.range });
  return {
    board: buildBoard(card, adviceContext(w), boardLinks(filters), new Set(all)),
    period: formatKeySpan(filters.range.startKey, filters.range.endKey),
    range: filters.range,
  };
}

// ---------------------------------------------------------------------------
// One rep's scorecard
// ---------------------------------------------------------------------------

export async function getRepScorecard(viewer: Viewer, repId: string, sp: SearchParams) {
  const w = await loadWorld();
  if (!canViewRep(viewer, repId)) throw new ForbiddenError("You can only view your own scorecard.");
  const rep = w.ctx.repById.get(repId);
  if (!rep) notFound();
  const filters = resolveFilters(parseFilterState(sp), w.rules, w.asOf);
  filters.repId = repId;
  const all = w.ctx.reps.map((r) => r.id);
  // Score everyone so this rep's figures are judged exactly as on the team page.
  const current = computeScorecard(w.ctx, w.targets, { repIds: all, productLine: filters.productLine, range: filters.range });
  const previous = computeScorecard(w.ctx, w.targets, { repIds: [repId], productLine: filters.productLine, range: filters.previous });
  const me = current.reps.find((r) => r.repId === repId);
  const prev = previous.reps[0];

  // Score by month: the last five full months and this month so far.
  const todayKey = dateKeyInTz(w.asOf, w.rules.timezone);
  const months = trendBuckets({ ...filters.range, preset: "this_month", endKey: todayKey }, 6, w.rules.weekStartsOn);
  const trend = months.map((m: DateRange) => {
    const s = computeScorecard(w.ctx, w.targets, { repIds: [repId], productLine: filters.productLine, range: m }).reps[0];
    return { label: m.label, points: s?.points ?? 0, eligible: s?.eligible ?? 0, percent: s?.percent ?? null };
  });

  // Reps selling the same main product line.
  const primary = rep.productLines[0];
  const peers = current.reps.filter((r) => r.repId !== repId && r.productLines[0] === primary);
  const peerMeasured = peers.length ? measureScope(w.ctx, { repIds: peers.map((p) => p.repId), productLine: filters.productLine }, filters.range) : null;
  // Volumes are shown per rep so they compare with one rep's figure; rates and weekly figures already are.
  const perRep = (k: ScoreMetricKey, v: number | null, reps: number) =>
    v !== null && SCORE_METRIC_DEFS[k].basis === "monthly_volume" && reps > 0 ? v / reps : v;
  const metrics = SCORE_METRICS.map((k) => {
    const m = me?.metrics[k];
    const peerMet = peers.filter((p) => p.metrics[k].point === 1).length;
    const peerScored = peers.filter((p) => p.metrics[k].point !== null).length;
    return {
      key: k,
      label: SCORE_METRIC_DEFS[k].label,
      cell: m ? cellOf(m) : null,
      targetScope: m?.targetScope ?? null,
      previous: prev ? prev.metrics[k].value : null,
      cohortLabel: m?.cohortLabel ?? null,
      judgedLabel: m?.judgedLabel ?? null,
      facts: m ? factText(m.facts) : "",
      peers: peerMeasured ? perRep(k, peerMeasured[k].value, peers.length) : null,
      peersMet: peerScored ? `${peerMet} of ${peerScored}` : null,
      team: perRep(k, current.categories[k].team.value, current.reps.length),
    };
  });

  const opportunities = me ? opportunitiesFor(me) : [];

  // The scoreboard row for this salesperson: the same circles, numbers and advice as the team page.
  const board = buildBoard(current, adviceContext(w), boardLinks(filters), new Set([repId]));
  const row = board.rows[0] ?? null;
  const cells = row ? board.columns.map((c) => ({ column: c, cell: row.cells[c.key]! })).filter((x) => x.cell) : [];
  /** Red circles that can still turn green, closest to target first (at most three). */
  const nextPoints = cells
    .filter(({ cell }) => cell.color === "red" && cell.advice.action && !cell.advice.final)
    .sort((a, b) => (b.cell.attainment ?? 0) - (a.cell.attainment ?? 0))
    .slice(0, 3)
    .map(({ column, cell }) => ({ key: column.key, label: column.label, action: cell.advice.action as string, more: cell.advice.more, note: cell.advice.note, when: cell.advice.when, href: cell.href }));
  /** Red circles that can't change any more this period. */
  const settled = cells.filter(({ cell }) => cell.color === "red" && (cell.advice.final || !cell.advice.action)).map(({ column, cell }) => ({ key: column.key, label: column.label, number: cell.number, why: cell.advice.final ?? cell.advice.note, href: cell.href }));

  // What the rep can still do: their Action Center items plus this week's call goals.
  const actions = decorateActions(buildActionItems(w.ctx, { repIds: [repId], productLine: filters.productLine }), w, recoverableCircles(w, [repId], filters.productLine, filters.range, current));
  const actionHref = (reason: ActionReasonCode, when: Timing) => `/action-center?rep=${encodeURIComponent(repId)}&reason=${reason}&when=${when}`;
  const next = buildNextActions({
    items: actions,
    weekly: me ? weeklyGoals(w, repId, me, current, filters.productLine) : [],
    asOf: w.asOf,
    timezone: w.rules.timezone,
    staleDays: w.rules.staleActivityDays,
    engagementDays: w.rules.engagementWindowDays,
    actionHref,
  });

  const summary = summarizeScore({
    subject: "rep",
    points: me?.points ?? 0,
    eligible: me?.eligible ?? 0,
    possible: SCORE_METRICS.length,
    goal: current.team.target,
    verifiedCount: SCORE_METRICS.filter((k) => current.categories[k].enabled).length,
    categoriesTotal: SCORE_METRICS.length,
    leftOut: me
      ? SCORE_METRICS.filter((k) => me.metrics[k].point === null).map((k) => ({
          label: SCORE_METRIC_DEFS[k].label,
          note: me.metrics[k].reason ? UNSCORED_LABEL[me.metrics[k].reason!] : "Not scored",
        }))
      : [],
    gaps: opportunities.map((o) => ({ key: o.key, label: o.label, lost: 1, detail: o.text })),
    canSetUp: isManager(viewer),
  });

  return {
    frame: frameOf(w, viewer, filters),
    rep: { id: rep.id, name: rep.name, productLines: rep.productLines },
    board: { columns: board.columns, row },
    nextPoints,
    settled,
    score: me ? { points: me.points, eligible: me.eligible, percent: me.percent, band: me.band, color: me.color } : null,
    summary,
    teamTarget: current.team.target,
    previous: prev ? { points: prev.points, eligible: prev.eligible, percent: prev.percent, band: scoreBand(prev.percent) } : null,
    trend,
    metrics,
    peers: peers.map((p) => p.name),
    primary,
    opportunities,
    next,
    previousLabel: formatKeySpan(previous.range.startKey, previous.range.endKey),
    categoriesTotal: SCORE_METRICS.length,
    verifiedCount: SCORE_METRICS.filter((k) => current.categories[k].enabled).length,
    canCompare: canCompareReps(viewer),
  };
}

/**
 * This week's outbound-call and talk-time goals, for categories whose data is
 * verified and where the rep has an approved weekly target.
 */
function weeklyGoals(w: World, repId: string, me: RepScore, current: Scorecard, productLine: string | null): WeeklyGoal[] {
  const tz = w.rules.timezone;
  const cal = w.ctx.cal;
  const today = dateKeyInTz(w.asOf, tz);
  const weekStart = startOfWeekKey(today, w.rules.weekStartsOn);
  const daysLeft: string[] = [];
  for (let i = 0; i < 7; i++) {
    const k = addDaysToKey(weekStart, i);
    if (k < today || !isBusinessDay(k, cal)) continue;
    if (k === today && w.asOf.getTime() >= closeOfBusinessDay(k, cal).getTime()) continue;
    daysLeft.push(k);
  }
  if (!daysLeft.length) return [];
  const week = resolveRange("this_week", { now: w.asOf, timezone: tz, weekStartsOn: w.rules.weekStartsOn });
  const calls = computeCalls(w.ctx, { repIds: [repId], productLine }, week);
  if (calls.coverage.unavailable) return [];
  const goals: WeeklyGoal[] = [];
  const add = (key: WeeklyGoal["key"], done: number | null) => {
    const target = me.metrics[key].target;
    if (!current.categories[key].enabled || target === null || done === null) return;
    goals.push({
      key,
      target,
      done,
      deadline: closeOfBusinessDay(daysLeft[daysLeft.length - 1], cal),
      workDaysLeft: daysLeft.length,
      href: `/metrics/${key}?rep=${encodeURIComponent(repId)}&range=this_week`,
    });
  };
  add("outbound_calls", calls.outbound);
  add("talk_time", calls.resultMappingMissing ? null : Math.round(calls.talkSeconds / 60));
  return goals;
}

// ---------------------------------------------------------------------------
// One metric across reps (top of the drill-down page)
// ---------------------------------------------------------------------------

export async function getMetricScores(viewer: Viewer, key: ScoreMetricKey, sp: SearchParams) {
  const w = await loadWorld();
  const filters = resolveFilters(parseFilterState(sp), w.rules, w.asOf);
  const { all, visible } = scopeFor(w, viewer, filters);
  const current = computeScorecard(w.ctx, w.targets, { repIds: all, productLine: filters.productLine, range: filters.range });
  const previous = computeScorecard(w.ctx, w.targets, { repIds: all, productLine: filters.productLine, range: filters.previous });
  const c = current.categories[key];
  const reps = current.reps
    .filter((r) => visible.includes(r.repId))
    .map((r) => ({ repId: r.repId, name: r.name, cell: cellOf(r.metrics[key]), facts: factText(r.metrics[key].facts) }))
    // Misses first (furthest from target), then met, then unscored.
    .sort((a, b) => order(a.cell) - order(b.cell) || (a.cell.attainment ?? 9) - (b.cell.attainment ?? 9));
  return {
    category: categoryView(current, c, previous.categories[key]),
    cohortLabel: c.team.cohortLabel,
    judgedLabel: c.team.judgedLabel,
    reps,
    canCompare: canCompareReps(viewer),
  };
}

function order(c: CellData): number {
  return c.point === 0 ? 0 : c.point === 1 ? 1 : 2;
}

// ---------------------------------------------------------------------------
// Leaderboard: the same scores, ranked
// ---------------------------------------------------------------------------

export type ScoreBoardKey = "overall" | ScoreMetricKey;

export function isScoreBoardKey(v: unknown): v is ScoreBoardKey {
  return v === "overall" || isScoreMetricKey(v);
}

export interface ScoreBoardEntry {
  rank: number | null;
  repId: string;
  name: string;
  productLines: string[];
  /** Ranking value: score % for the overall board, the metric value otherwise. */
  value: number | null;
  display: string;
  detail: string;
  color: ScoreColor;
  previous: string;
  /** Overall board: change in score points (percentage points). */
  change: number | null;
  /** Overall board: points earned and points counted. */
  points: number | null;
  eligible: number | null;
  sample: number;
  reason: string | null;
}

/** The same scores as the scorecard, ranked. Reps without comparison rights see only their own line. */
export async function getScoreLeaderboard(viewer: Viewer, sp: SearchParams) {
  const w = await loadWorld();
  const filters = resolveFilters(parseFilterState(sp, "last_90_days"), w.rules, w.asOf);
  filters.repId = null;
  const all = w.ctx.reps.map((r) => r.id);
  const current = computeScorecard(w.ctx, w.targets, { repIds: all, productLine: filters.productLine, range: filters.range });
  const previous = computeScorecard(w.ctx, w.targets, { repIds: all, productLine: filters.productLine, range: filters.previous });
  const prevById = new Map(previous.reps.map((r) => [r.repId, r]));
  const requested = (Array.isArray(sp.board) ? sp.board[0] : sp.board) ?? "overall";
  const board: ScoreBoardKey = isScoreBoardKey(requested) ? requested : "overall";
  const compare = canCompareReps(viewer);

  const entries: ScoreBoardEntry[] = current.reps.map((r) => {
    const p = prevById.get(r.repId);
    if (board === "overall") {
      return {
        rank: null,
        repId: r.repId,
        name: r.name,
        productLines: r.productLines,
        value: r.percent,
        display: r.eligible ? `${r.points}/${r.eligible}` : "—",
        detail: r.eligible ? percentWhole(r.percent) : "Not scored",
        points: r.eligible ? r.points : null,
        eligible: r.eligible || null,
        color: r.color,
        previous: p && p.eligible ? `${p.points}/${p.eligible}` : "—",
        change: r.percent !== null && p?.percent != null ? Math.round(r.percent) - Math.round(p.percent) : null,
        sample: r.eligible,
        reason: r.eligible ? null : "No category counted yet",
      };
    }
    const m = r.metrics[board];
    return {
      rank: null,
      repId: r.repId,
      name: r.name,
      productLines: r.productLines,
      value: m.value,
      display: circleNumber(board, m.value, m.target),
      detail: m.target !== null ? `Target ${cellTargetText(board, m.target)}` : "No target",
      color: m.color,
      previous: circleNumber(board, p?.metrics[board].value ?? null, p?.metrics[board].target ?? null),
      change: null,
      points: m.point,
      eligible: m.point === null ? null : 1,
      sample: m.sample,
      reason: !m.available || m.value === null ? UNSCORED_LABEL.no_data : m.sample < m.minimum ? UNSCORED_LABEL.too_few : null,
    };
  });
  const ranked = entries.filter((e) => e.reason === null && e.value !== null).sort((a, b) => (b.value as number) - (a.value as number));
  // Standard competition ranking: ties share a rank.
  ranked.forEach((e, i) => {
    e.rank = i > 0 && ranked[i - 1].value === e.value ? ranked[i - 1].rank : i + 1;
  });
  const unranked = entries.filter((e) => !ranked.includes(e));
  const mine = (e: ScoreBoardEntry) => compare || e.repId === viewer.repId;
  const c = board === "overall" ? null : current.categories[board];
  return {
    frame: frameOf(w, viewer, filters),
    board,
    label: board === "overall" ? "Overall score" : SCORE_METRIC_DEFS[board].label,
    boards: [{ key: "overall" as ScoreBoardKey, label: "Overall score" }, ...SCORE_METRICS.map((k) => ({ key: k as ScoreBoardKey, label: SCORE_METRIC_DEFS[k].label }))],
    ranked: ranked.filter(mine),
    unranked: unranked.filter(mine),
    team:
      board === "overall"
        ? { text: current.team.eligible ? `${percentWhole(current.team.percent)} (${current.team.points} of ${current.team.eligible} points)` : "Not scored", target: `${current.team.target}%` }
        : { text: scoreValue(board, c!.team.value), target: scoreTarget(board, c!.teamTarget) },
    cohortLabel: c?.team.cohortLabel ?? null,
    judgedLabel: c?.team.judgedLabel ?? null,
    /** Why this board's category (or, overall, every category) isn't counted toward scores; null when it is. */
    notCounted:
      board === "overall"
        ? current.team.eligible
          ? null
          : "No category is being counted yet, so no one has a score. Categories start counting once their data is verified and their targets approved."
        : c!.reason
          ? `This category isn't counted toward scores yet (${UNSCORED_LABEL[c!.reason].toLowerCase()}). The ranking is for reference only.`
          : null,
    canCompare: compare,
  };
}

/** Current and previous-period scorecards for every rep, for reports and exports. */
export function scorecardsFor(w: World, filters: Filters): { current: Scorecard; previous: Scorecard } {
  const all = w.ctx.reps.map((r) => r.id);
  const opts = { repIds: all, productLine: filters.productLine };
  return {
    current: computeScorecard(w.ctx, w.targets, { ...opts, range: filters.range }),
    previous: computeScorecard(w.ctx, w.targets, { ...opts, range: filters.previous }),
  };
}

export type TeamScorecardData = Awaited<ReturnType<typeof getTeamScorecard>>;
export type RepScorecardData = Awaited<ReturnType<typeof getRepScorecard>>;
