import type { ActionItem, ActionReasonCode, Timing } from "./action-center";
import { TIMING_RANK } from "./action-center";

/**
 * A rep's next actions: at most three specific things they can still do, each
 * with a quantity, a deadline and a link to exactly those records. Built only
 * from verified work (items resting on unverified data are for management to
 * check first). Misses whose window has already closed are listed apart: they
 * are on record and nothing done now changes them.
 */

export interface NextAction {
  key: string;
  text: string;
  /** "By 5:00 PM today", "Overdue", "By Fri, Dec 18". */
  dueText: string;
  timing: Exclude<Timing, "expired">;
  count: number;
  href: string | null;
}

export interface ExpiredMiss {
  code: ActionReasonCode;
  count: number;
  text: string;
  href: string | null;
}

/** A weekly volume target the rep can still reach this week (outbound calls, talk time). */
export interface WeeklyGoal {
  key: "outbound_calls" | "talk_time";
  /** Weekly target, in calls or minutes. */
  target: number;
  /** Done so far this week, same unit. */
  done: number;
  /** Close of business on the last working day of this week. */
  deadline: Date;
  /** Working days left this week, today included. */
  workDaysLeft: number;
  href: string | null;
}

export interface NextActionsInput {
  /** One rep's Action Center items, already marked verified or not. */
  items: ActionItem[];
  weekly: WeeklyGoal[];
  asOf: Date;
  timezone: string;
  staleDays: number;
  engagementDays: number;
  /** Link to the Action Center filtered to one reason and timing (null when not supported). */
  actionHref: (reason: ActionReasonCode, when: Timing) => string | null;
  limit?: number;
}

export interface NextActionsResult {
  actions: NextAction[];
  /** Further actions not shown (beyond the limit). */
  more: number;
  expired: ExpiredMiss[];
  /** Items resting on unverified data (management checks these first). */
  unverified: number;
}

const ORDER: ActionReasonCode[] = ["lead_overdue", "missed_inbound_call", "lead_not_contacted", "follow_up_due", "high_value_stale"];

const s = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

function timeText(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
}

function dayText(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(d);
}

function dueText(timing: NextAction["timing"], due: Date | null, tz: string): string {
  if (timing === "overdue") return "Overdue";
  if (!due) return "Today";
  return timing === "today" ? `By ${timeText(due, tz)} today` : `By ${dayText(due, tz)}`;
}

function actionText(code: ActionReasonCode, timing: NextAction["timing"], n: number, i: NextActionsInput): string {
  switch (code) {
    case "lead_overdue":
      return `Contact ${s(n, "lead")} still waiting for a first contact`;
    case "lead_not_contacted":
      return timing === "today" ? `Contact ${s(n, "new lead")} today` : `Contact ${s(n, "new lead")} before the same-day deadline`;
    case "missed_inbound_call":
      return timing === "today" ? `Return ${s(n, "missed call")} from today` : `Return ${s(n, "missed call")} not called back yet`;
    case "follow_up_due":
      return timing === "today" ? `Follow up on ${s(n, "quote")} whose window closes today` : `Follow up on ${s(n, "quote")} with an open follow-up window`;
    case "high_value_stale":
      return `Check in on ${s(n, "high-value quote")} with no activity for ${i.staleDays}+ days`;
    default:
      return `${s(n, "item")} to act on`;
  }
}

const EXPIRED_TEXT: Partial<Record<ActionReasonCode, (n: number, i: NextActionsInput) => string>> = {
  follow_up_missed: (n) => `${s(n, "open quote")} missed a follow-up window, with nothing logged since`,
  no_engagement: (n, i) => `${s(n, "open quote")} had no customer engagement within ${i.engagementDays} days`,
};

export function buildNextActions(i: NextActionsInput): NextActionsResult {
  const limit = i.limit ?? 3;
  const groups = new Map<string, { code: ActionReasonCode; timing: NextAction["timing"]; count: number; due: Date | null }>();
  const expired = new Map<ActionReasonCode, number>();
  let unverified = 0;

  for (const item of i.items) {
    if (!item.verified) {
      unverified++;
      continue;
    }
    for (const r of item.reasons) {
      if (!r.verified) continue;
      if (r.timing === "expired") {
        expired.set(r.code, (expired.get(r.code) ?? 0) + 1);
        continue;
      }
      const key = `${r.code}:${r.timing}`;
      const g = groups.get(key) ?? { code: r.code, timing: r.timing, count: 0, due: null };
      g.count++;
      if (r.due && (!g.due || r.due < g.due)) g.due = r.due;
      groups.set(key, g);
    }
  }

  const candidates: (NextAction & { rank: number })[] = [...groups.values()].map((g) => ({
    key: `${g.code}:${g.timing}`,
    text: actionText(g.code, g.timing, g.count, i),
    dueText: dueText(g.timing, g.due, i.timezone),
    timing: g.timing,
    count: g.count,
    href: i.actionHref(g.code, g.timing),
    rank: TIMING_RANK[g.timing] * 10 + Math.max(0, ORDER.indexOf(g.code)),
  }));

  for (const w of i.weekly) {
    const left = Math.ceil(w.target - w.done);
    if (left <= 0 || w.workDaysLeft <= 0) continue;
    const perDay = Math.ceil(left / w.workDaysLeft);
    const timing: NextAction["timing"] = w.workDaysLeft === 1 ? "today" : "upcoming";
    const text =
      w.key === "outbound_calls"
        ? `Make ${s(left, "more outbound call")} to reach ${Math.round(w.target)} this week${w.workDaysLeft > 1 ? ` (about ${perDay} a day)` : ""}`
        : `Spend ${s(left, "more minute")} on connected calls to reach ${Math.round(w.target / 6) / 10} hours this week${w.workDaysLeft > 1 ? ` (about ${perDay} a day)` : ""}`;
    candidates.push({
      key: `weekly:${w.key}`,
      text,
      dueText: timing === "today" ? `By ${timeText(w.deadline, i.timezone)} today` : `By ${dayText(w.deadline, i.timezone)}`,
      timing,
      count: left,
      href: w.href,
      // Weekly goals sit after today's record work but before work due later.
      rank: TIMING_RANK[timing] * 10 + 8,
    });
  }

  candidates.sort((a, b) => a.rank - b.rank || b.count - a.count);
  return {
    actions: candidates.slice(0, limit).map(({ rank: _rank, ...a }) => a),
    more: Math.max(0, candidates.length - limit),
    expired: [...expired.entries()]
      .filter(([code]) => EXPIRED_TEXT[code])
      .map(([code, count]) => ({ code, count, text: EXPIRED_TEXT[code]!(count, i), href: i.actionHref(code, "expired") })),
    unverified,
  };
}
