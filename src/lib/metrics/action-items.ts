import type { ChecklistOutcome } from "@/lib/data/checklist-types";
import type { DateRange } from "@/lib/time/ranges";
import { addDaysToKey, dateKeyInTz, startOfDayInTz } from "@/lib/time/calendar";
import { isProvisionalCallback, parseTaskKey, removedCallReason, TASK_DEPENDS_ON } from "./checklist";
import { returnProof } from "./return-proof";
import { activityKeys, leadProductLine, leadTouchedByUncertainCalls, matchesProductLine, oppTouchedByUncertainCalls, rawActivity, type MetricContext } from "./context";
import { DAY_MS, type Scope } from "./common";

/**
 * Scorecard category "Action items done": how much of each salesperson's
 * Action Center list for the selected period is done, as it stands now
 * (the maintainer's decisions, 17 and 18 December 2026).
 *
 * The period's list:
 * - every item due in the period (a postponed item: on the day it was
 *   postponed to), whether its deadline has passed yet or not; and
 * - overdue items carried in: due before the period and still on the list
 *   when it began (not yet done or taken off), or added to the list during
 *   it. These are the Action Center's "overdue" items, so an overdue item
 *   counts in every period it sat on the list, not only on its due day.
 *
 * Figure = items done ÷ items on the list, × 100.
 * - Done: proved by Salesforce or RingCentral (Verified Complete, also when
 *   the proof arrived after an explanation), or explained by the
 *   salesperson and approved by management. Late still counts.
 * - On the list but not done: still open (past its deadline, or with its
 *   deadline still ahead), waiting on the salesperson's answer to a
 *   question, explained but not approved yet, or taken off the list for
 *   being too old.
 * - Not on the list: items due after the period (or postponed past it);
 *   overdue items done or taken off before the period began; items no
 *   longer needed (Salesforce closed the record first, the next follow-up
 *   window replaced it, the record or salesperson left the data, or a
 *   "Return this missed call" item's call turned out to be answered on
 *   another phone or a second log of a call, 21 Dec 2026); items
 *   resting on data management hasn't verified (kept off salespeople's
 *   lists); other salespeople's items.
 * - Nothing on the list: no figure (not 0% and not 100%), so not scored.
 *
 * It reads the Action Center's own records (the checklist), which start on
 * the "Daily checklist starts from" date; earlier periods have no data.
 */

/** Where one item stands on a period's list, judged now. */
export type ItemOutcome = "done" | "awaiting_review" | "overdue" | "due_later" | "aged_out" | "excluded";

const AGED_OUT = /^More than \d+ days old/;

/**
 * The day an item is due: its deadline's day (a deadline at midnight belongs
 * to the day it ends, as the Action Center shows it: "By the end of today"),
 * or the day it first appeared when it has no deadline.
 */
export function dueDay(o: ChecklistOutcome, tz: string): string {
  return o.dueAt ? dateKeyInTz(new Date(Date.parse(o.dueAt) - 1), tz) : dateKeyInTz(new Date(o.firstSeenAt), tz);
}

/** The day an item counts on: the day it is due, or the day it was postponed to. */
export function countsOn(o: ChecklistOutcome, tz: string): string {
  const k = dueDay(o, tz);
  return o.snoozeUntil && o.snoozeUntil > k ? o.snoozeUntil : k;
}

/**
 * Past its deadline now, as the Action Center shows "overdue": the deadline
 * time has gone by; a postponed item once the day it was postponed to has
 * passed; an item with no deadline once the day it appeared has passed.
 */
export function isPastDue(o: ChecklistOutcome, now: Date, tz: string, todayKey = dateKeyInTz(now, tz)): boolean {
  const dueKey = dueDay(o, tz);
  if (o.snoozeUntil && o.snoozeUntil > dueKey) return o.snoozeUntil < todayKey;
  if (o.dueAt) return Date.parse(o.dueAt) < now.getTime();
  return dueKey < todayKey;
}

/** Where one item stands now: done, not done (and why), or not counted at all. */
export function outcomeOf(o: ChecklistOutcome, now: Date, tz: string, todayKey = dateKeyInTz(now, tz)): ItemOutcome {
  if (o.state === "closed") return o.closedReason && AGED_OUT.test(o.closedReason) ? "aged_out" : "excluded";
  if (o.state === "done") {
    // Salesforce closed the record (won, lost, converted) before anyone did it: not the salesperson's to do.
    if (o.evidenceKind === "status") return "excluded";
    if (o.verification === "verified" || o.review === "approved" || o.review === "verified_later") return "done";
    return "awaiting_review";
  }
  // Open, postponed, reopened or waiting on the salesperson's answer: still to do.
  return isPastDue(o, now, tz, todayKey) ? "overdue" : "due_later";
}

/** When the item came off the list (done, explained or taken off); null while it is still on it, or when unknown. */
function leftListAt(o: ChecklistOutcome): number | null {
  const at = o.state === "done" ? o.completedAt : o.state === "closed" ? o.closedAt : null;
  if (!at) return null;
  const t = Date.parse(at);
  return Number.isNaN(t) ? null : t;
}

/** A period's first and last day, and the instants it starts and ends (the start of the day after). */
export interface PeriodBounds {
  startKey: string;
  endKey: string;
  startMs: number;
  endMs: number;
}

export function periodBounds(range: Pick<DateRange, "startKey" | "endKey">, tz: string): PeriodBounds {
  return {
    startKey: range.startKey,
    endKey: range.endKey,
    startMs: startOfDayInTz(range.startKey, tz).getTime(),
    endMs: startOfDayInTz(addDaysToKey(range.endKey, 1), tz).getTime(),
  };
}

/** Whether the item was on the salesperson's list for this period (see the file comment). */
export function onPeriodList(o: ChecklistOutcome, dayKey: string, p: PeriodBounds): "due" | "carried_in" | null {
  if (dayKey > p.endKey) return null;
  if (dayKey >= p.startKey) return "due";
  // Due before the period: carried in if it was on the list at some point during the period, that
  // is, it appeared before the period ended and hadn't come off the list before the period began.
  const seen = Date.parse(o.firstSeenAt);
  if (seen >= p.endMs) return null;
  if (o.state === "done" || o.state === "closed") {
    const left = leftListAt(o);
    // When it came off the list is unknown: it counts on its own day only. Done (by the proof's
    // time) before it ever appeared: it was never on a list, so it isn't carried either.
    return left !== null && left >= p.startMs && left >= seen ? "carried_in" : null;
  }
  return "carried_in";
}

export interface ActionItemsResult {
  /** On the list and done. */
  done: number;
  /** On the list, still open, past its deadline (the Action Center's "overdue"). */
  overdue: number;
  /** On the list, still open, deadline still ahead. */
  dueLater: number;
  /** On the list, explained but not approved yet. */
  awaitingReview: number;
  /** On the list, then taken off for being too old: not done. */
  agedOut: number;
  /** Not done: overdue + due later + taken off (waiting for approval is separate). */
  notDone: number;
  /** Of everything on the list, the items due before the period and carried in. */
  carriedIn: number;
  /** done ÷ (done + not done + waiting for approval) × 100; null when the list is empty. */
  rate: { num: number; den: number; value: number | null };
  /**
   * An item in the period could be needed, or done, or not, depending on how
   * uncertain call logs are read (a call back for such a log, or a record
   * one touches): the rate isn't scored. See lib/metrics/scorecard.ts.
   */
  callLogsUnclear: boolean;
  /**
   * When callLogsUnclear: the lowest and highest rate any reading could give,
   * and the fewest items it could count. Each uncertain item (one counted or
   * not by how call logs are read, or a call back needed only under some
   * reading) could be on the list done, on it not done, or off it; every
   * other item counts the same under every reading. Adding an item not done
   * never raises the rate and adding one done never lowers it, so the lowest
   * counts every uncertain item as not done, the highest as done.
   */
  bounds: { low: number | null; high: number | null; fewestItems: number; uncertainItems: number } | null;
  /** False before the checklist began, or when its records couldn't be read. */
  available: boolean;
}

/** "today", "this week", "Dec 1 – Dec 31, 2026": the period in words, after "due". */
export function periodWords(range: Pick<DateRange, "preset" | "label">): string {
  switch (range.preset) {
    case "today":
    case "yesterday":
    case "this_week":
    case "last_week":
    case "this_month":
    case "last_month":
    case "this_quarter":
      return range.label.toLowerCase();
    case "last_30_days":
    case "last_90_days":
      return `in the ${range.label.toLowerCase()}`;
    case "ytd":
      return "this year to date";
    default:
      return `from ${range.label}`;
  }
}

function productLineOf(ctx: MetricContext, o: ChecklistOutcome): string | null {
  if (o.recordType === "Lead") {
    const lead = ctx.leadById.get(o.recordId);
    return lead ? leadProductLine(ctx, lead) : null;
  }
  if (o.recordType === "Opportunity") return ctx.oppById.get(o.recordId)?.productLine ?? null;
  return null;
}

function touchesUncertainCalls(ctx: MetricContext, o: { key: string; recordType: string; recordId: string }): boolean {
  const p = parseTaskKey(o.key);
  if (p?.kind === "call") {
    if (ctx.uncertainCallIds.has(p.id) || ctx.provisionalCallIds.has(p.id)) return true;
    // Whether it was called back: a later call to the same records or number, which an uncertain log could be.
    const c = rawActivity(ctx, p.id);
    // Whether a call back was made rests on whether a later log was part of the same call (no session id to tell).
    if (c && returnProof(ctx, c).unclear) return true;
    if (c && ctx.touchedByUncertainCalls([...activityKeys(c), ...ctx.phoneLinks(c)], [c.phoneNumber ? [c.phoneNumber] : []])) return true;
  }
  if (o.recordType === "Lead") return leadTouchedByUncertainCalls(ctx, o.recordId);
  if (o.recordType === "Opportunity") return oppTouchedByUncertainCalls(ctx, o.recordId);
  return false;
}

export function computeActionItems(ctx: MetricContext, scope: Scope, range: Pick<DateRange, "startKey" | "endKey">): ActionItemsResult {
  const items = ctx.checklist;
  const available = !!items && range.endKey >= ctx.rules.actionChecklistStart;
  const r: ActionItemsResult = { done: 0, overdue: 0, dueLater: 0, awaitingReview: 0, agedOut: 0, notDone: 0, carriedIn: 0, rate: { num: 0, den: 0, value: null }, available, callLogsUnclear: false, bounds: null };
  if (!items || !available) return r;
  const tz = ctx.cal.timezone;
  const period = periodBounds(range, tz);
  const todayKey = dateKeyInTz(ctx.asOf, tz);
  const reps = new Set(scope.repIds);
  // Only what salespeople are shown (the Action Center hides items resting on unverified data).
  const verified = new Set<string>(ctx.rules.scorecard.scoredMetrics);
  let uncertain = 0;
  let certainDone = 0;
  let certainDen = 0;
  for (const o of items) {
    if (!reps.has(o.repId)) continue;
    if (!verified.has(TASK_DEPENDS_ON[o.action])) continue;
    const on = onPeriodList(o, countsOn(o, tz), period);
    if (!on) continue;
    if (scope.productLine !== null && !matchesProductLine(scope, productLineOf(ctx, o))) continue;
    // Could count differently by how uncertain call logs are read (including a call back left out below): provisional, though the circle is judged on the figure shown.
    // (A call back that may be part of the same call counts here even when no other log is uncertain.)
    const unsure = touchesUncertainCalls(ctx, o);
    if (unsure) {
      r.callLogsUnclear = true;
      uncertain++;
    }
    // A call back for a call log that isn't counted (answered on another phone, or a second log of a call) was never needed.
    if (o.action === "return_call" && removedCallReason(ctx, o.key) !== null) continue;
    // Needed only if its log is a separate call: listed in the Action Center, counted neither way.
    if (isProvisionalCallback(ctx, o.key)) continue;
    const out = outcomeOf(o, ctx.asOf, tz, todayKey);
    if (out === "excluded") continue;
    if (!unsure) {
      certainDen++;
      if (out === "done") certainDone++;
    }
    if (out === "done") r.done++;
    else if (out === "awaiting_review") r.awaitingReview++;
    else if (out === "overdue") r.overdue++;
    else if (out === "due_later") r.dueLater++;
    else r.agedOut++;
    if (on === "carried_in") r.carriedIn++;
  }
  // A call that needs a call back only under some reading (no item counted for it) could add one to a rep's
  // list on its day, or carried into a later period while open: not scored over that span. A conservative
  // span: from the period's start less the missed-call lookback, to its end.
  // A call with a saved item is judged by that item above (its key is the same under every reading).
  if (verified.has(TASK_DEPENDS_ON.return_call) && ctx.callbackReadingDiffs.size) {
    const from = period.startMs - ctx.rules.missedCallLookbackDays * DAY_MS;
    const saved = new Set(items.map((o) => parseTaskKey(o.key)).filter((p) => p?.kind === "call").map((p) => p!.id));
    for (const id of reps) {
      for (const c of ctx.callbackReadingDiffs.get(id) ?? []) {
        if (c.at < from || c.at >= period.endMs || saved.has(c.id)) continue;
        r.callLogsUnclear = true;
        uncertain++;
      }
    }
  }
  if (r.callLogsUnclear) {
    const most = certainDen + uncertain;
    r.bounds = {
      low: most ? (certainDone / most) * 100 : null,
      high: most ? ((certainDone + uncertain) / most) * 100 : null,
      fewestItems: certainDen,
      uncertainItems: uncertain,
    };
  }
  r.notDone = r.overdue + r.dueLater + r.agedOut;
  const den = r.done + r.notDone + r.awaitingReview;
  r.rate = { num: r.done, den, value: den ? (r.done / den) * 100 : null };
  return r;
}
