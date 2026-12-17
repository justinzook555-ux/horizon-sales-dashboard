// One TV update: the team score and each salesperson's points, exactly as
// the scoreboard computed them at that moment. Saved after every scheduled
// update so every TV (and a TV switched on later) shows the same results
// until the next update. Plain data: safe in the browser.

import type { Board } from "@/lib/metrics/board";
import type { ScoreColor } from "@/lib/metrics/scorecard";

export interface TvRep {
  id: string;
  /** First name, or first name and last initial where two share a first name. */
  name: string;
  points: number;
  eligible: number;
  /** Unrounded points ÷ eligible × 100 (for the order only; never shown). */
  percent: number | null;
  color: ScoreColor;
}

export interface TvSnapshot {
  v: 1;
  /** The scheduled update time this covers (ISO). */
  slotAt: string;
  /** When the update actually finished (ISO): the time the TV shows. */
  builtAt: string;
  /** "Dec 1 – Dec 17, 2026": the dates the scores cover. */
  period: string;
  isDemo: boolean;
  team: {
    percent: number | null;
    earned: number;
    eligible: number;
    /** The approved team goal (%). */
    goal: number;
    /** Points still needed for the goal (0 once reached). */
    remaining: number;
    achieved: boolean;
    color: ScoreColor;
  };
  /** Highest score first: unrounded percentage, then points, then name; unscored last. */
  reps: TvRep[];
}

/** What a TV shows: the saved update plus the words around it. */
export interface TvView {
  snapshot: TvSnapshot | null;
  /** "10:00 AM". */
  updated: string | null;
  /** "12:00 PM", "8:00 AM", "MON 8:00 AM". */
  next: string | null;
  /** When the next update is due (ISO), so the TV can tell if it is late. */
  nextAt: string | null;
  /** The next update is overdue: say so quietly. */
  late: boolean;
  /** A newer update is due and should be built now. */
  due: boolean;
}

/** What is kept between updates. */
export interface TvState {
  latest: TvSnapshot | null;
  /** The last try, successful or not (for the "delayed" note and Settings). */
  attempt: { at: string; slotAt: string; ok: boolean } | null;
}

export function snapshotFromBoard(board: Board, o: { slotAt: Date; builtAt: Date; period: string; isDemo: boolean }): TvSnapshot {
  const t = board.team;
  return {
    v: 1,
    slotAt: o.slotAt.toISOString(),
    builtAt: o.builtAt.toISOString(),
    period: o.period,
    isDemo: o.isDemo,
    team: { percent: t.percent, earned: t.earned, eligible: t.eligible, goal: t.goal, remaining: t.remaining, achieved: t.achieved, color: t.color },
    // The board is already in score order (unrounded %, then points, then name).
    reps: board.rows.map((r) => ({ id: r.repId, name: r.name, points: r.points, eligible: r.eligible, percent: r.percent, color: r.color })),
  };
}

/** A stored value read back: the state if it has the expected shape, else an empty state. */
export function readTvState(value: unknown): TvState {
  const v = value as Partial<TvState> | null;
  const latest = v?.latest && v.latest.v === 1 && typeof v.latest.slotAt === "string" && Array.isArray(v.latest.reps) ? v.latest : null;
  const attempt = v?.attempt && typeof v.attempt.at === "string" ? v.attempt : null;
  return { latest, attempt };
}
