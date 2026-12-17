import type { ChecklistOutcome } from "@/lib/data/checklist-types";
import type { DateRange } from "@/lib/time/ranges";
import { dateKeyInTz } from "@/lib/time/calendar";
import { TASK_DEPENDS_ON } from "./checklist";
import type { Scope } from "./common";
import { leadProductLine, matchesProductLine, type MetricContext } from "./context";

/**
 * Scorecard category "Action items done" (the maintainer's decisions,
 * 17 December 2026; it replaced "Talk after quote"):
 *
 * Of the Action Center items due in the period, the share that are done.
 * - Done: proved by Salesforce or RingCentral (Verified Complete, also when
 *   the proof arrived after an explanation), or explained by the
 *   salesperson and approved by management. An explanation waiting for
 *   review doesn't count until it is approved.
 * - Late still counts: an item done after its due date is done.
 * - Postponed (Follow Up Later): counts on its new date, not the original.
 * - Not counted at all: items not due yet (or due today and not done yet),
 *   items replaced by the next follow-up window, items whose record
 *   Salesforce closed (quote won or lost, lead closed) before they were done,
 *   and items whose record or salesperson left the data.
 * - An item that came off the list for being too old counts as not done.
 * - Items resting on data management hasn't verified (Settings → Scorecard)
 *   are kept off salespeople's lists, so they don't count either.
 *
 * It reads the Action Center's own records (the checklist), which start on
 * the "Daily checklist starts from" date; earlier periods have no data.
 */

export type ItemOutcome = "done" | "not_done" | "awaiting_review" | "pending" | "excluded";

const AGED_OUT = /^More than \d+ days old/;

/** The day an item counts on: its due date (or when it first appeared), or the day it was postponed to. */
export function countsOn(o: ChecklistOutcome, tz: string): string {
  let k = dateKeyInTz(new Date(o.dueAt ?? o.firstSeenAt), tz);
  if (o.snoozeUntil && o.snoozeUntil > k) k = o.snoozeUntil;
  return k;
}

/** Whether one item counts as done, not done, or not yet / not at all. */
export function outcomeOf(o: ChecklistOutcome, dueKey: string, todayKey: string): ItemOutcome {
  if (o.state === "closed") return o.closedReason && AGED_OUT.test(o.closedReason) ? "not_done" : "excluded";
  const due = dueKey < todayKey;
  if (o.state === "done") {
    // Salesforce closed the record (won, lost, converted) before anyone did it: not the salesperson's to do.
    if (o.evidenceKind === "status") return "excluded";
    if (o.verification === "verified" || o.review === "approved" || o.review === "verified_later") return "done";
    return due ? "awaiting_review" : "pending";
  }
  // Open, postponed, reopened or waiting on the salesperson's answer.
  return due ? "not_done" : "pending";
}

export interface ActionItemsResult {
  done: number;
  notDone: number;
  /** Explained but not approved yet (counted as not done). */
  awaitingReview: number;
  /** In the period but not due yet: not counted. */
  pending: number;
  /** done ÷ (done + not done + awaiting review) × 100. */
  rate: { num: number; den: number; value: number | null };
  /** False before the checklist began, or when its records couldn't be read. */
  available: boolean;
}

function productLineOf(ctx: MetricContext, o: ChecklistOutcome): string | null {
  if (o.recordType === "Lead") {
    const lead = ctx.leadById.get(o.recordId);
    return lead ? leadProductLine(ctx, lead) : null;
  }
  if (o.recordType === "Opportunity") return ctx.oppById.get(o.recordId)?.productLine ?? null;
  return null;
}

export function computeActionItems(ctx: MetricContext, scope: Scope, range: DateRange): ActionItemsResult {
  const items = ctx.checklist;
  const available = !!items && range.endKey >= ctx.rules.actionChecklistStart;
  const r: ActionItemsResult = { done: 0, notDone: 0, awaitingReview: 0, pending: 0, rate: { num: 0, den: 0, value: null }, available };
  if (!items || !available) return r;
  const tz = ctx.cal.timezone;
  const todayKey = dateKeyInTz(ctx.asOf, tz);
  const reps = new Set(scope.repIds);
  // Only what salespeople are shown (the Action Center hides items resting on unverified data).
  const verified = new Set<string>(ctx.rules.scorecard.scoredMetrics);
  for (const o of items) {
    if (!reps.has(o.repId)) continue;
    if (!verified.has(TASK_DEPENDS_ON[o.action])) continue;
    const dueKey = countsOn(o, tz);
    if (dueKey < range.startKey || dueKey > range.endKey) continue;
    if (scope.productLine !== null && !matchesProductLine(scope, productLineOf(ctx, o))) continue;
    const out = outcomeOf(o, dueKey, todayKey);
    if (out === "done") r.done++;
    else if (out === "not_done") r.notDone++;
    else if (out === "awaiting_review") r.awaitingReview++;
    else if (out === "pending") r.pending++;
  }
  const den = r.done + r.notDone + r.awaitingReview;
  r.rate = { num: r.done, den, value: den ? (r.done / den) * 100 : null };
  return r;
}
