import { SCORE_METRIC_DEFS, type ScoreMetricKey } from "@/lib/config/scorecard";
import {
  BOARD_LABEL,
  cellTargetText,
  circleNumber,
  displayNames,
  exclusionGroup,
  exclusionText,
  formulaText,
  inBoardOrder,
  actionItemShares,
  percentText,
  remainingText,
  tally,
  targetText,
  type ActionItemCounts,
  type ActionItemShares,
  type ExclusionGroup,
  type Tally,
} from "@/lib/scoreboard";
import { adviseCircle, type AdviceContext, type CircleAdvice } from "./score-advice";
import { scoreColor, type MetricScore, type RepScore, type ScoreColor, type Scorecard } from "./scorecard";

/**
 * The unified scoreboard as plain data: one row per salesperson, one column
 * per category counting toward the score, a circle in every cell with the
 * number it was judged on, and the team totals. Built from the scorecard
 * engine only, so every page (team, rep, TV, leaderboard) shows the same
 * points.
 */

export type CircleColor = "green" | "red" | "gray";

export interface BoardCell {
  key: ScoreMetricKey;
  color: CircleColor;
  /** The number under the circle. */
  number: string;
  /** Action items done only: the period's list split into % done, % left (still to do in the Action Center), % pending review and % taken off; null otherwise or with an empty list. */
  shares: ActionItemShares | null;
  /** This salesperson's target, when targets differ by rep or product line. */
  target: string | null;
  advice: CircleAdvice;
  /** The measured figure, for sorting a column. */
  value: number | null;
  /** Closeness to target (actual ÷ target), for ranking what to work on first. */
  attainment: number | null;
  /** "JONI — OUTBOUND CALLS". */
  title: string;
  /** For screen readers: "Joni, Outbound Calls: 19, target 20/week. Missed, 0 points." */
  label: string;
  href: string;
}

export interface BoardRow {
  repId: string;
  /** Short name for the board ("Ashley"). */
  name: string;
  fullName: string;
  points: number;
  eligible: number;
  percent: number | null;
  color: ScoreColor;
  perfect: boolean;
  /** Points still missing for a perfect score. */
  toPerfect: number;
  cells: Partial<Record<ScoreMetricKey, BoardCell>>;
  href: string;
}

export interface BoardColumn {
  key: ScoreMetricKey;
  label: string;
  /** Under the heading: "20/week", "By rep", "By product". */
  target: string;
  /** Targets differ by rep or product line: each cell shows its own. */
  varies: "rep" | "product" | null;
  /** Team row: points earned and possible in this category. */
  met: number;
  scored: number;
  color: ScoreColor;
  /** The category costing the most points (ties included). */
  mostLost: boolean;
  href: string;
}

export interface BoardTeam extends Tally {
  percentText: string;
  remainingText: string;
  formula: string;
  exclusion: string | null;
  color: ScoreColor;
  salespeople: number;
  targets: number;
}

export interface Board {
  columns: BoardColumn[];
  /** Highest score first (points, then name, break ties); unscored last. */
  rows: BoardRow[];
  team: BoardTeam;
}

export interface BoardLinks {
  rep: (repId: string) => string;
  category: (key: ScoreMetricKey) => string;
  cell: (key: ScoreMetricKey, repId: string, missed: boolean) => string;
}

const toCircle = (c: ScoreColor): CircleColor => (c === "green" ? "green" : c === "red" ? "red" : "gray");

/** "By rep" / "By product" when targets differ, else the shared target. */
function columnTarget(key: ScoreMetricKey, reps: RepScore[], average: boolean): { text: string; varies: BoardColumn["varies"] } {
  const withTarget = reps.map((r) => r.metrics[key]).filter((m) => m.target !== null);
  if (!withTarget.length) return { text: "No target", varies: null };
  const shown = new Set(withTarget.map((m) => targetText(key, m.target)));
  if (shown.size === 1) return { text: targetText(key, withTarget[0].target, { average }), varies: null };
  if (withTarget.some((m) => m.targetScope === "rep")) return { text: "By rep", varies: "rep" };
  return { text: "By product", varies: "product" };
}

/** Weekly figures over anything but exactly five working days are averages, and the heading says so. */
function isAverage(key: ScoreMetricKey, reps: RepScore[]): boolean {
  if (SCORE_METRIC_DEFS[key].basis !== "weekly_rate") return false;
  return reps.some((r) => {
    const d = r.metrics[key].detail;
    return d?.kind === "weekly" && d.workDays !== 5;
  });
}

function sortRows(rows: BoardRow[]): BoardRow[] {
  return [...rows].sort((a, b) => {
    if (a.percent === null && b.percent === null) return a.name.localeCompare(b.name);
    if (a.percent === null) return 1;
    if (b.percent === null) return -1;
    return b.percent - a.percent || b.points - a.points || a.name.localeCompare(b.name);
  });
}

/** Action items done: where each item on the period's list is now (done, still to do, pending review, taken off as too old). */
function listCounts(m: MetricScore): ActionItemCounts | null {
  const d = m.detail;
  if (m.key !== "action_items" || d?.kind !== "rate" || !d.list) return null;
  return { done: d.num, left: d.list.overdue + d.list.dueLater, pending: d.list.awaitingReview, takenOff: d.list.agedOut };
}

/** "45% done, 36% left, 9% pending review, 9% taken off". */
export function sharesText(s: ActionItemShares): string {
  return [`${s.done} done`, `${s.left} left`, s.pending && `${s.pending} pending review`, s.takenOff && `${s.takenOff} taken off`].filter(Boolean).join(", ");
}

function cellLabel(name: string, col: string, m: MetricScore, number: string, target: string, shares: ActionItemShares | null): string {
  const result = m.point === 1 ? "Met, 1 point" : m.point === 0 ? "Missed, 0 points" : "Not counted";
  const figure = shares === null ? number : sharesText(shares);
  return `${name}, ${col}: ${figure}, target ${target}. ${result}.`;
}

export function buildBoard(card: Scorecard, ctx: AdviceContext, links: BoardLinks, visibleRepIds?: Set<string>): Board {
  const keys = inBoardOrder(card.active);
  const names = displayNames(card.reps.map((r) => ({ id: r.repId, name: r.name })));
  const reps = visibleRepIds ? card.reps.filter((r) => visibleRepIds.has(r.repId)) : card.reps;

  const columns: BoardColumn[] = keys.map((k) => {
    const c = card.categories[k];
    const { text, varies } = columnTarget(k, card.reps, isAverage(k, card.reps));
    return {
      key: k,
      label: BOARD_LABEL[k],
      target: text,
      varies,
      met: c.repsMet,
      scored: c.repsScored,
      color: c.repsScored ? scoreColor((c.repsMet / c.repsScored) * 100) : "gray",
      mostLost: false,
      href: links.category(k),
    };
  });
  const lost = columns.map((c) => c.scored - c.met);
  const worst = Math.max(0, ...lost);
  if (worst > 0) columns.forEach((c, i) => (c.mostLost = lost[i] === worst));

  const rows: BoardRow[] = reps.map((r) => {
    const name = names.get(r.repId) ?? r.name;
    const cells: Partial<Record<ScoreMetricKey, BoardCell>> = {};
    for (const col of columns) {
      const m = r.metrics[col.key];
      const number = circleNumber(col.key, m.value, m.target);
      const counts = listCounts(m);
      const shares = counts ? actionItemShares(counts, m.target) : null;
      const own = col.varies && m.target !== null ? cellTargetText(col.key, m.target) : null;
      cells[col.key] = {
        key: col.key,
        color: toCircle(m.color),
        number,
        shares,
        value: m.value,
        attainment: m.attainment,
        target: own,
        advice: adviseCircle(m, ctx),
        title: `${name} — ${col.label}`.toUpperCase(),
        label: cellLabel(name, col.label, m, number, own ?? col.target, shares),
        href: links.cell(col.key, r.repId, m.point === 0),
      };
    }
    // Points and possible points over the columns shown (the active categories).
    const counted = keys.map((k) => r.metrics[k]).filter((m) => m.point !== null);
    const points = counted.filter((m) => m.point === 1).length;
    const eligible = counted.length;
    const percent = eligible ? (points / eligible) * 100 : null;
    return {
      repId: r.repId,
      name,
      fullName: r.name,
      points,
      eligible,
      percent,
      color: scoreColor(percent),
      perfect: eligible > 0 && points === eligible,
      toPerfect: eligible - points,
      cells,
      href: links.rep(r.repId),
    };
  });

  // The team: every salesperson in the scorecard, whoever can see the rows.
  const all = card.reps.map((r) => keys.map((k) => r.metrics[k]));
  const earned = all.flat().filter((m) => m.point === 1).length;
  const eligible = all.flat().filter((m) => m.point !== null).length;
  const t = tally(earned, eligible, card.reps.length * keys.length, card.team.target);
  const groups: Partial<Record<ExclusionGroup, number>> = {};
  for (const m of all.flat()) if (m.point === null && m.reason) groups[exclusionGroup(m.reason)] = (groups[exclusionGroup(m.reason)] ?? 0) + 1;

  return {
    columns,
    rows: sortRows(rows),
    team: {
      ...t,
      percentText: percentText(t.percent),
      remainingText: remainingText(t),
      formula: formulaText(card.reps.length, keys.length),
      exclusion: exclusionText(groups, t.eligible),
      color: scoreColor(t.percent),
      salespeople: card.reps.length,
      targets: keys.length,
    },
  };
}

/** One salesperson's own header: "3/6 points", "50%", "3 more points needed for a perfect score". */
export function perfectText(row: Pick<BoardRow, "eligible" | "toPerfect">): string {
  if (!row.eligible) return "Not scored yet";
  if (!row.toPerfect) return "Perfect score";
  return `${row.toPerfect} more ${row.toPerfect === 1 ? "point" : "points"} needed for a perfect score`;
}
