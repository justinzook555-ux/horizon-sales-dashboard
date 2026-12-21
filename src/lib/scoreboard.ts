// The scoreboard's arithmetic and wording, shared by the team dashboard, rep
// pages, TV mode, the leaderboard and the tests. Plain data in, plain data
// out: safe in the browser (no database, no React).

import { SCORE_METRIC_DEFS, type ScoreMetricKey } from "@/lib/config/scorecard";

/** The one sentence that explains the whole scoreboard. */
export const GREEN_CIRCLE_RULE = "Every green circle earns one point.";

/**
 * Column order on the scoreboard, so salespeople learn where to look. Only
 * the categories counting toward the score are shown; one that starts
 * counting later takes its place in this order.
 */
export const BOARD_ORDER: ScoreMetricKey[] = [
  "outbound_calls",
  "first_contact",
  "talk_time",
  "follow_up",
  "talk_before_quote",
  "win_rate",
  "quotes_created",
  "action_items",
];

/** Column headings: plain words, no abbreviations. */
export const BOARD_LABEL: Record<ScoreMetricKey, string> = {
  outbound_calls: "Outbound Calls",
  first_contact: "Same-Day Contact",
  talk_time: "Talk Time",
  follow_up: "Follow-Up",
  talk_before_quote: "Talk Before Quote",
  win_rate: "Win Rate",
  quotes_created: "Quotes Created",
  action_items: "Action Items Done",
};

export function inBoardOrder(keys: Iterable<ScoreMetricKey>): ScoreMetricKey[] {
  const set = new Set(keys);
  return BOARD_ORDER.filter((k) => set.has(k));
}

// ---------------------------------------------------------------------------
// Team arithmetic
// ---------------------------------------------------------------------------

export interface Tally {
  /** Green circles. */
  earned: number;
  /** Green + red circles. */
  eligible: number;
  /** Salespeople × active targets. */
  possible: number;
  /** Gray circles among the possible ones. */
  excluded: number;
  /** earned ÷ eligible × 100, unrounded; null when nothing is eligible. */
  percent: number | null;
  goal: number;
  /** Points needed for the goal: ceiling(goal × eligible). */
  required: number;
  /** required − earned, never below zero. */
  remaining: number;
  /** Judged on whole points (never on a rounded percentage). */
  achieved: boolean;
}

export function tally(earned: number, eligible: number, possible: number, goalPercent: number): Tally {
  const percent = eligible > 0 ? (earned / eligible) * 100 : null;
  // Small tolerance so 90% of 10 is 9, not 9.000000001 → 10.
  const required = eligible > 0 ? Math.ceil((goalPercent / 100) * eligible - 1e-9) : 0;
  const remaining = Math.max(0, required - earned);
  return {
    earned,
    eligible,
    possible,
    excluded: Math.max(0, possible - eligible),
    percent,
    goal: goalPercent,
    required,
    remaining,
    achieved: eligible > 0 && earned >= required,
  };
}

/** The headline percentage: whole number (the goal is judged on points, not on this). */
export function percentText(p: number | null): string {
  return p === null ? "—" : `${Math.round(p)}%`;
}

const n = (v: number) => v.toLocaleString("en-US");
const plural = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;

/** "8 salespeople × 6 targets = 48 possible points". */
export function formulaText(salespeople: number, targets: number): string {
  return `${plural(salespeople, "salesperson", "salespeople")} × ${plural(targets, "target")} = ${plural(salespeople * targets, "possible point")}`;
}

/** Why gray circles are gray, in groups the header can say in one line. */
export type ExclusionGroup = "data" | "target" | "verification" | "calls";

export function exclusionGroup(reason: string): ExclusionGroup {
  if (reason === "no_target" || reason === "target_not_approved") return "target";
  if (reason === "not_verified") return "verification";
  if (reason === "call_logs_unclear") return "calls";
  return "data";
}

const GROUP_TEXT: Record<ExclusionGroup, string> = {
  data: "insufficient data",
  target: "no approved target",
  verification: "data not verified",
  calls: "unclear call logs",
};

/** "2 excluded due to insufficient data • 46 counted", or null when nothing is excluded. */
export function exclusionText(counts: Partial<Record<ExclusionGroup, number>>, counted: number): string | null {
  const groups = (Object.keys(GROUP_TEXT) as ExclusionGroup[]).filter((g) => (counts[g] ?? 0) > 0);
  const total = groups.reduce((a, g) => a + (counts[g] ?? 0), 0);
  if (!total) return null;
  const why =
    groups.length === 1 ? `due to ${GROUP_TEXT[groups[0]]}` : `(${groups.map((g) => `${n(counts[g] ?? 0)} ${GROUP_TEXT[g]}`).join(", ")})`;
  return `${n(total)} excluded ${why} • ${n(counted)} counted`;
}

/** The goal line: "13 more points needed", or achieved. */
export function remainingText(t: Tally): string {
  if (t.eligible === 0) return "Not scored yet";
  return t.achieved ? "Team goal achieved" : `${plural(t.remaining, "more point")} needed`;
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/**
 * Short names for the board: first names where they're unique, then a last
 * initial, then the full name, so every salesperson is told apart.
 */
export function displayNames(people: { id: string; name: string }[]): Map<string, string> {
  const parts = people.map((p) => ({ id: p.id, full: p.name.trim(), words: p.name.trim().split(/\s+/) }));
  const first = (p: (typeof parts)[number]) => p.words[0];
  const initial = (p: (typeof parts)[number]) => (p.words.length > 1 ? `${p.words[0]} ${p.words[p.words.length - 1][0]}.` : p.full);
  const count = (f: (p: (typeof parts)[number]) => string) => {
    const m = new Map<string, number>();
    for (const p of parts) m.set(f(p).toLowerCase(), (m.get(f(p).toLowerCase()) ?? 0) + 1);
    return m;
  };
  const firsts = count(first);
  const initials = count(initial);
  const out = new Map<string, string>();
  for (const p of parts) {
    if (firsts.get(first(p).toLowerCase()) === 1) out.set(p.id, first(p));
    else if (initials.get(initial(p).toLowerCase()) === 1) out.set(p.id, initial(p));
    else out.set(p.id, p.full);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Numbers under circles and targets under headings
// ---------------------------------------------------------------------------

const trim1 = (v: number) => {
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};

/**
 * The number under a circle. It is the value the circle was judged on (one
 * decimal for rates and weekly figures, so the number always agrees with the
 * color): a rate shows whole percent unless it is within two points of its
 * target, where the decimal matters ("58.2%" against 60% is red, and "60%" is
 * never shown for 59.94%, which is judged as 59.9%).
 */
export function circleNumber(key: ScoreMetricKey, value: number | null | undefined, target: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  switch (SCORE_METRIC_DEFS[key].unit) {
    case "count":
      return n(Math.round(value));
    case "per_week":
      return trim1(value);
    case "hours_per_week":
      return `${trim1(value / 60)}h`;
    case "percent": {
      if (key === "action_items") return doneText(value, target);
      const s = shownPercent(value, target);
      return `${s.decimal ? trim1(s.value) : s.value}%`;
    }
  }
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** A percentage as shown under its circle: whole, or one decimal within two points of its target. */
function shownPercent(value: number, target: number | null | undefined): { value: number; decimal: boolean } {
  const shown = round1(value);
  const t = target === null || target === undefined ? null : round1(target);
  if (t !== null && Math.abs(shown - t) < 2) return { value: shown, decimal: true };
  return { value: Math.round(shown), decimal: false };
}

/** % done as shown: the number, its unit (whole or tenths), and a bound when even a tenth would read 100% or 0%. */
interface DoneShare {
  shown: number;
  unit: 1 | 0.1;
  bound: ">" | "<" | null;
}

function doneShare(value: number, target: number | null | undefined, precision: "circle" | "detail"): DoneShare {
  const unit = precision === "detail" ? 0.1 : 1;
  if (value >= 100) return { shown: 100, unit, bound: null };
  if (value <= 0) return { shown: 0, unit, bound: null };
  // Partly done: the usual rounding first, then one decimal, then a bound, so it never reads 100% or 0%.
  let s = precision === "detail" ? { value: round1(value), decimal: true } : shownPercent(value, target);
  if (s.value <= 0 || s.value >= 100) s = { value: round1(value), decimal: true };
  if (s.value >= 100) return { shown: 100, unit: 0.1, bound: ">" };
  if (s.value <= 0) return { shown: 0, unit: 0.1, bound: "<" };
  return { shown: s.value, unit: s.decimal ? 0.1 : 1, bound: null };
}

const shareText = (v: number, unit: 1 | 0.1) => `${unit === 1 ? v : trim1(v)}%`;

/**
 * Action items done, as shown under the circle: only a list that is all done
 * shows 100%, and only one with nothing done shows 0%. Where the usual
 * rounding would reach either, it gets one decimal ("99.5%"), and past that a
 * bound (">99.9%" for 9,999 of 10,000; "<0.1%" for 1 of 10,000).
 */
export function doneText(value: number, target: number | null | undefined, precision: "circle" | "detail" = "circle"): string {
  const d = doneShare(value, target, precision);
  return d.bound === ">" ? ">99.9%" : d.bound === "<" ? "<0.1%" : shareText(d.shown, d.unit);
}

/** What a salesperson's period list is made of, by where each item is now. */
export interface ActionItemCounts {
  /** Done: proved by the data, or explained and approved. */
  done: number;
  /** Still to do in the Action Center (My Actions, questions from management, Scheduled). */
  left: number;
  /** Completed by the salesperson, waiting for a manager's review or for the data to confirm it: not to do, not done yet. */
  pending: number;
  /** Taken off the Action Center as too old: no longer there, counted as not done. */
  takenOff: number;
}

export interface ActionItemShares {
  done: string;
  left: string;
  /** Null when there are none. */
  pending: string | null;
  takenOff: string | null;
}

/** Whole units shared out in proportion to the weights, the leftovers to the largest remainders (so they add up exactly). */
function shareOut(weights: number[], units: number): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  const quota = weights.map((w) => (w * units) / sum);
  const parts = quota.map((q) => Math.floor(q));
  let spare = units - parts.reduce((a, b) => a + b, 0);
  const order = quota
    .map((q, i) => ({ i, f: q - Math.floor(q) }))
    .filter((o) => weights[o.i] > 0)
    .sort((a, b) => b.f - a.f || weights[b.i] - weights[a.i] || a.i - b.i);
  for (let k = 0; spare > 0; k = (k + 1) % order.length, spare--) parts[order[k].i]++;
  return parts;
}

/**
 * Action items: the period's list split by where each item is now, as
 * shown: % done, % left (still to do in the Action Center), and, when there
 * are any, % pending review and % taken off as too old, which are neither
 * done nor in the Action Center to do. % done is the number under the circle
 * (doneText); the rest of the list is shared out between the others so the
 * figures add up to 100%. A share with any items never shows 0%, and one
 * short of the whole list never shows 100%: it gets a decimal, and past that
 * a bound ("<0.1%", ">99.9%"). `detail` always uses one decimal (the circle's
 * details box). An empty list gives null. Display only: the score still
 * judges % done.
 */
export function actionItemShares(c: ActionItemCounts, target: number | null | undefined, precision: "circle" | "detail" = "circle"): ActionItemShares | null {
  const total = c.done + c.left + c.pending + c.takenOff;
  if (!(total > 0)) return null;
  const d = doneShare((c.done / total) * 100, target, precision);
  const rest = [c.left, c.pending, c.takenOff];
  let texts: string[];
  if (rest.every((x) => x === 0)) texts = ["0%", "0%", "0%"];
  else if (d.bound === ">") texts = rest.map((x) => (x > 0 ? "<0.1%" : "0%"));
  else {
    const remaining = d.bound === "<" ? 100 : 100 - d.shown;
    // The done figure's unit first; tenths if a share would otherwise read 0%.
    const units: (1 | 0.1)[] = d.unit === 1 ? [1, 0.1] : [0.1];
    let unit = units[0];
    let parts = shareOut(rest, Math.round(remaining / unit));
    for (const u of units.slice(1)) {
      if (rest.every((x, i) => x === 0 || parts[i] > 0)) break;
      unit = u;
      parts = shareOut(rest, Math.round(remaining / u));
    }
    texts = rest.map((x, i) => {
      if (x === 0) return "0%";
      if (parts[i] === 0) return "<0.1%";
      const v = unit === 1 ? parts[i] : round1(parts[i] * 0.1);
      if (v >= 100 && x < total) return ">99.9%";
      return shareText(v, unit);
    });
  }
  return { done: doneText((c.done / total) * 100, target, precision), left: texts[0], pending: c.pending ? texts[1] : null, takenOff: c.takenOff ? texts[2] : null };
}

/** A target under a heading or beside a number: "20/week", "60%", "2 hrs/week". */
export function targetText(key: ScoreMetricKey, target: number | null | undefined, opts: { average?: boolean } = {}): string {
  if (target === null || target === undefined || !Number.isFinite(target)) return "—";
  const avg = opts.average ? " avg." : "";
  switch (SCORE_METRIC_DEFS[key].unit) {
    case "count":
      return n(Math.round(target));
    case "per_week":
      return `${trim1(target)}/week${avg}`;
    case "hours_per_week": {
      const h = trim1(target / 60);
      return `${h} ${h === "1" ? "hr" : "hrs"}/week${avg}`;
    }
    case "percent":
      return `${trim1(target)}%`;
  }
}

/** A target in a cell, short: "15%", "20", "2h". */
export function cellTargetText(key: ScoreMetricKey, target: number | null | undefined): string {
  if (target === null || target === undefined || !Number.isFinite(target)) return "—";
  switch (SCORE_METRIC_DEFS[key].unit) {
    case "count":
      return n(Math.round(target));
    case "per_week":
      return trim1(target);
    case "hours_per_week":
      return `${trim1(target / 60)}h`;
    case "percent":
      return `${trim1(target)}%`;
  }
}

/** "1 h 5 min", "18 min", "2 h". */
export function durationText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h} h ${r} min` : `${h} h`;
}

/** Plain words for a calendar day key: "Thu, Dec 31". */
export function dayText(key: string): string {
  const [y, mo, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(Date.UTC(y, mo - 1, d)));
}
