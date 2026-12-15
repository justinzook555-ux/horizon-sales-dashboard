import "server-only";
import { notFound } from "next/navigation";
import { ForbiddenError, canCompareReps, canViewRep, visibleRepIds, type Viewer } from "@/lib/auth/permissions";
import { SCORE_METRICS, SCORE_METRIC_DEFS, isScoreMetricKey, scoreBand, type ScoreBand, type ScoreMetricKey } from "@/lib/config/scorecard";
import {
  UNSCORED_LABEL,
  biggestGaps,
  computeScorecard,
  measureScope,
  mostImproved,
  weakestCategories,
  type CategoryScore,
  type Fact,
  type MetricScore,
  type RepScore,
  type ScoreColor,
  type Scorecard,
} from "@/lib/metrics/scorecard";
import { percentWhole, scoreValue } from "@/lib/scorecard-format";
import { dateKeyInTz } from "@/lib/time/calendar";
import { formatKeySpan, trendBuckets, type DateRange } from "@/lib/time/ranges";
import type { PageFrame } from "./dashboard";
import { parseFilterState, resolveFilters, type Filters, type SearchParams } from "./filters";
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
  /** Why the cell is gray, in plain words. */
  note: string | null;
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
}

export interface CategoryView {
  key: ScoreMetricKey;
  label: string;
  value: number | null;
  target: number | null;
  attainment: number | null;
  color: ScoreColor;
  repsMet: number;
  repsScored: number;
  metPercent: number | null;
  previousMetPercent: number | null;
  enabled: boolean;
  weak: boolean;
  note: string | null;
}

export interface AttentionView {
  scored: boolean;
  weakest: { key: ScoreMetricKey; text: string } | null;
  repsBelow: string | null;
  gaps: { repId: string; key: ScoreMetricKey; text: string }[];
  improved: { key: ScoreMetricKey; text: string } | null;
  coaching: { repId: string; key: ScoreMetricKey; text: string }[];
}

export interface TeamScoreView {
  points: number;
  eligible: number;
  possible: number;
  percent: number | null;
  band: ScoreBand | null;
  target: number;
  color: ScoreColor;
  previousPercent: number | null;
  /** Metrics switched on for scoring. */
  enabledCount: number;
  /** Yellow starts at this % of target. */
  yellowFrom: number;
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
    note: m.reason ? UNSCORED_LABEL[m.reason] : null,
  };
}

function rowOf(r: RepScore, prev: RepScore | undefined): ScoreRow {
  return {
    repId: r.repId,
    name: r.name,
    productLines: r.productLines,
    points: r.points,
    eligible: r.eligible,
    percent: r.percent,
    band: r.band,
    color: r.color,
    previous: prev ? { points: prev.points, eligible: prev.eligible, percent: prev.percent } : null,
    cells: Object.fromEntries(SCORE_METRICS.map((k) => [k, cellOf(r.metrics[k])])) as Record<ScoreMetricKey, CellData>,
  };
}

function categoryNote(c: CategoryScore): string | null {
  if (!c.enabled) return "Not switched on for scoring yet";
  if (!c.team.available || c.team.value === null) return "No data for this period";
  if (c.repsScored === 0) return "No rep could be scored";
  return null;
}

function categoryView(c: CategoryScore, prev: CategoryScore, weak: boolean): CategoryView {
  return {
    key: c.key,
    label: SCORE_METRIC_DEFS[c.key].label,
    value: c.team.value,
    target: c.teamTarget,
    attainment: c.teamAttainment,
    color: c.teamColor,
    repsMet: c.repsMet,
    repsScored: c.repsScored,
    metPercent: c.metPercent,
    previousMetPercent: prev.metPercent,
    enabled: c.enabled,
    weak,
    note: categoryNote(c),
  };
}

/** "Target" row: the shared target, or the range when reps have different ones. */
function targetRow(card: Scorecard): Record<ScoreMetricKey, string> {
  return Object.fromEntries(
    SCORE_METRICS.map((k) => {
      const values = card.reps.map((r) => r.metrics[k].target).filter((v): v is number => v !== null);
      if (!values.length) return [k, "—"];
      const lo = Math.min(...values);
      const hi = Math.max(...values);
      const same = scoreValue(k, lo, true) === scoreValue(k, hi, true);
      return [k, same ? scoreValue(k, lo, true) : `${scoreValue(k, lo, true)}–${scoreValue(k, hi, true)}`];
    }),
  ) as Record<ScoreMetricKey, string>;
}

const SINGULAR: [RegExp, string][] = [
  [/^leads\b/, "lead"],
  [/^quotes\b/, "quote"],
  [/^mature quotes\b/, "mature quote"],
  [/^deals\b/, "deal"],
  [/^outbound calls\b/, "outbound call"],
  [/^hours\b/, "hour"],
];

/** "3 leads never contacted", "1 lead never contacted". */
export function factLine(f: Fact): string {
  let text = f.text;
  if (f.count === 1) for (const [re, one] of SINGULAR) text = text.replace(re, one);
  return `${f.count.toLocaleString("en-US")} ${text}`;
}

function factText(facts: Fact[]): string {
  return facts
    .filter((f) => f.count > 0)
    .slice(0, 3)
    .map(factLine)
    .join("; ");
}

function gapText(r: RepScore, m: MetricScore): string {
  const label = SCORE_METRIC_DEFS[m.key].label;
  const of = m.attainment !== null ? ` (${Math.round(m.attainment * 100)}% of target)` : "";
  return `${r.name}: ${label} ${scoreValue(m.key, m.value)} vs ${scoreValue(m.key, m.target)}${of}`;
}

function attention(current: Scorecard, previous: Scorecard, weakest: ScoreMetricKey[]): AttentionView {
  const scored = current.team.eligible > 0;
  if (!scored) return { scored, weakest: null, repsBelow: null, gaps: [], improved: null, coaching: [] };
  const w = weakest[0] ? current.categories[weakest[0]] : null;
  const scoredReps = current.reps.filter((r) => r.eligible > 0);
  const below = scoredReps.filter((r) => (r.percent ?? 0) < current.team.target);
  const gaps = current.reps
    .flatMap((r) => biggestGaps(r).map((m) => ({ r, m })))
    .sort((a, b) => (a.m.attainment ?? 0) - (b.m.attainment ?? 0))
    .slice(0, 3)
    .map(({ r, m }) => ({ repId: r.repId, key: m.key, text: gapText(r, m) }));
  const imp = mostImproved(current, previous);
  const coaching = [...scoredReps]
    .sort((a, b) => (a.percent ?? 0) - (b.percent ?? 0))
    .map((r) => ({ r, m: biggestGaps(r)[0] }))
    .filter((x) => x.m)
    .slice(0, 3)
    .map(({ r, m }) => {
      const facts = factText(m.facts);
      return {
        repId: r.repId,
        key: m.key,
        text: `${r.name}: ${SCORE_METRIC_DEFS[m.key].label.toLowerCase()} (${scoreValue(m.key, m.value)} vs ${scoreValue(m.key, m.target)})${facts ? `. ${facts}.` : "."}`,
      };
    });
  return {
    scored,
    weakest: w
      ? {
          key: w.key,
          text: `${SCORE_METRIC_DEFS[w.key].label}: ${w.repsMet} of ${w.repsScored} reps met target; team ${scoreValue(w.key, w.team.value)} vs ${scoreValue(w.key, w.teamTarget)}.`,
        }
      : null,
    repsBelow: scoredReps.length ? `${below.length} of ${scoredReps.length} reps are below the ${current.team.target}% score goal.` : null,
    gaps,
    improved: imp
      ? {
          key: imp.key,
          text: `${SCORE_METRIC_DEFS[imp.key].label}: ${Math.round(imp.to)}% of reps met target, up from ${Math.round(imp.from)}%.`,
        }
      : null,
    coaching,
  };
}

function teamView(w: World, current: Scorecard, previous: Scorecard): TeamScoreView {
  return {
    ...current.team,
    previousPercent: previous.team.percent,
    enabledCount: w.rules.scorecard.scoredMetrics.length,
    yellowFrom: w.rules.scorecard.yellowFromPercent,
    previousLabel: formatKeySpan(previous.range.startKey, previous.range.endKey),
  };
}

function scopeFor(w: World, viewer: Viewer, filters: Filters) {
  const all = w.ctx.reps.map((r) => r.id);
  return { all, visible: canCompareReps(viewer) ? all : visibleRepIds(viewer, all) };
}

// ---------------------------------------------------------------------------
// Team scorecard (the home page)
// ---------------------------------------------------------------------------

export async function getTeamScorecard(viewer: Viewer, sp: SearchParams) {
  const w = await loadWorld();
  const filters = resolveFilters(parseFilterState(sp), w.rules, w.asOf);
  filters.repId = null;
  const { all, visible } = scopeFor(w, viewer, filters);
  const opts = { repIds: all, productLine: filters.productLine };
  const current = computeScorecard(w.ctx, w.targets, { ...opts, range: filters.range });
  const previous = computeScorecard(w.ctx, w.targets, { ...opts, range: filters.previous });
  const weakest = weakestCategories(current);
  const prevById = new Map(previous.reps.map((r) => [r.repId, r]));
  const rows = current.reps.filter((r) => visible.includes(r.repId)).map((r) => rowOf(r, prevById.get(r.repId)));
  const totals = Object.fromEntries(
    SCORE_METRICS.map((k) => {
      const c = current.categories[k];
      return [k, { value: c.team.value, target: c.teamTarget, color: c.teamColor }];
    }),
  ) as Record<ScoreMetricKey, { value: number | null; target: number | null; color: ScoreColor }>;

  return {
    frame: frameOf(w, viewer, filters),
    team: teamView(w, current, previous),
    categories: SCORE_METRICS.map((k) => categoryView(current.categories[k], previous.categories[k], weakest.includes(k))),
    rows,
    targets: targetRow(current),
    totals,
    attention: attention(current, previous, weakest),
    canCompare: canCompareReps(viewer),
    lagged: SCORE_METRICS.filter((k) => current.categories[k].team.cohortLabel).map((k) => ({ key: k, label: current.categories[k].team.cohortLabel as string })),
    inactive: w.allReps.filter((r) => !r.active && !r.excluded).map((r) => r.name),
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
      facts: m ? factText(m.facts) : "",
      peers: peerMeasured ? perRep(k, peerMeasured[k].value, peers.length) : null,
      peersMet: peerScored ? `${peerMet} of ${peerScored}` : null,
      team: perRep(k, current.categories[k].team.value, current.reps.length),
    };
  });

  const opportunities = me
    ? biggestGaps(me)
        .slice(0, 3)
        .map((m) => ({ key: m.key, label: SCORE_METRIC_DEFS[m.key].label, text: gapText(me, m).replace(`${me.name}: `, ""), facts: factText(m.facts) }))
    : [];

  return {
    frame: frameOf(w, viewer, filters),
    rep: { id: rep.id, name: rep.name, productLines: rep.productLines },
    score: me ? { points: me.points, eligible: me.eligible, percent: me.percent, band: me.band, color: me.color } : null,
    teamTarget: current.team.target,
    previous: prev ? { points: prev.points, eligible: prev.eligible, percent: prev.percent, band: scoreBand(prev.percent) } : null,
    trend,
    metrics,
    peers: peers.map((p) => p.name),
    primary,
    opportunities,
    previousLabel: formatKeySpan(previous.range.startKey, previous.range.endKey),
    yellowFrom: w.rules.scorecard.yellowFromPercent,
    canCompare: canCompareReps(viewer),
  };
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
    category: categoryView(c, previous.categories[key], false),
    cohortLabel: c.team.cohortLabel,
    reps,
    yellowFrom: w.rules.scorecard.yellowFromPercent,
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
        detail: r.eligible ? `${percentWhole(r.percent)} · ${r.band}` : "Not scored",
        color: r.color,
        previous: p && p.eligible ? `${p.points}/${p.eligible}` : "—",
        change: r.percent !== null && p?.percent != null ? Math.round(r.percent) - Math.round(p.percent) : null,
        sample: r.eligible,
        reason: r.eligible ? null : "No metric could be scored",
      };
    }
    const m = r.metrics[board];
    return {
      rank: null,
      repId: r.repId,
      name: r.name,
      productLines: r.productLines,
      value: m.value,
      display: scoreValue(board, m.value),
      detail: m.target !== null ? `Target ${scoreValue(board, m.target)}` : "No target",
      color: m.color,
      previous: scoreValue(board, p?.metrics[board].value ?? null),
      change: null,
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
        : { text: scoreValue(board, c!.team.value), target: scoreValue(board, c!.teamTarget) },
    cohortLabel: c?.team.cohortLabel ?? null,
    yellowFrom: w.rules.scorecard.yellowFromPercent,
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
