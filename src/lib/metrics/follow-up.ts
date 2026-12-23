import type { FollowUpMilestone } from "@/lib/config/business-rules";
import type { Activity } from "@/lib/domain/types";
import type { DateRange } from "@/lib/time/ranges";
import {
  addBusinessDaysToKey,
  addDaysToKey,
  businessDayDeadline,
  businessDayKeyFor,
  closeOfBusinessDay,
  dateKeyInTz,
  startOfDayInTz,
} from "@/lib/time/calendar";
import { DAY_MS, ratio, type Coverage, type Ratio, type Scope } from "./common";
import { byAllowedUser, isFollowUpActivity, isLegacyFollowUpCall, isPhoneFollowUp, isRealConversation } from "./classify";
import { oppTouchedByUncertainCalls, withCallLogsNote, type MetricContext, type QuotedOpportunity } from "./context";
import { clipToCallCoverage } from "./coverage";
import { quotedOppsInScope } from "./win-rate";

/**
 * Metric 3: Follow-up compliance.
 *
 * For each quoted opportunity (first quote sent in range), each milestone
 * has a window measured from the first quote. A quote passes when any one
 * applicable window has a follow-up (management decision, 16 Dec 2026), or,
 * with that rule switched off, only when every applicable window has one. It
 * is judged once all its windows have closed, so a recent quote that passed
 * early isn't counted while one that will fail isn't yet. A milestone is:
 * - completed: a qualifying activity happened inside its window
 * - missed: the window closed with no qualifying activity
 * - in_progress: the window has not closed yet and no follow-up has happened
 *
 * Rates only count milestones whose window has closed (or that no longer
 * apply). A follow-up done while its window is still open shows as completed
 * on the quote, but joins the rate only once the window closes; otherwise
 * early successes would be counted while early non-successes were not,
 * inflating recent figures.
 * - not_applicable: the opportunity was won or lost before the follow-up
 *   became due (closed before the window opened, or closed inside the window
 *   before any follow-up happened)
 *
 * One activity can satisfy at most one milestone: milestones are assigned in
 * order, each taking the earliest unused qualifying activity in its window.
 * When the rule allows it, sending a revised quote (a later quote version)
 * qualifies too; the windows still run from the first quote.
 *
 * Emails count (automated ones such as sequences too, when the rule says so),
 * except where a phone call is required: on a 3-D builder quote, and after
 * the customer has had a phone conversation. There only calls and logged
 * conversations count; emails and revised quotes don't.
 */

export type MilestoneStatus = "completed" | "missed" | "in_progress" | "not_applicable";

export interface MilestoneWindow {
  key: string;
  label: string;
  start: Date;
  end: Date;
}

export interface FollowUpRow {
  opportunityId: string;
  name: string;
  ownerId: string;
  productLine: string | null;
  firstQuoteAt: Date;
  amount: number | null;
  milestones: { key: string; label: string; status: MilestoneStatus; final: boolean; windowEnd: Date; activityAt: Date | null }[];
  /** Passed follow-up under the current rule; null until every window has closed (or none applied). */
  passed: boolean | null;
  /** Met every applicable window; null when not judged. */
  allComplete: boolean | null;
  /** Met at least one applicable window; null when not judged. */
  anyComplete: boolean | null;
  legacyCallWithin14: boolean | null;
  /** Why only a phone call counts on this quote (from when), or null when emails count too. */
  phoneOnly: PhoneOnly | null;
  /** A call log on this customer can be read more than one way (see MetricContext.uncertainCallIds): its result is provisional. */
  callLogsUnclear: boolean;
}

export interface PhoneOnly {
  reason: "3d" | "conversation";
  /** From when: the first quote for a 3-D quote, else the first phone conversation. */
  since: Date;
}

export interface MilestoneSummary {
  key: string;
  label: string;
  /** Completed, window closed. */
  completed: number;
  missed: number;
  /** Window still open (completed early or not yet done). Not in the rate yet. */
  inProgress: number;
  notApplicable: number;
  rate: Ratio;
}

export interface FollowUpResult {
  quotes: number;
  milestones: MilestoneSummary[];
  /** Headline: quotes that passed under the current rule (any one window, or every window). */
  passed: Ratio;
  /** Quotes that completed every applicable milestone. */
  allMilestones: Ratio;
  /** Quotes that completed at least one applicable milestone. */
  anyMilestone: Ratio;
  /** Historical comparison: any outbound call within 14 days of the quote. */
  legacyCallWithin14: Ratio;
  excludedBeforeCoverage: number;
  coverage: Coverage;
  rows: FollowUpRow[];
  /** Some row is provisional (callLogsUnclear): figures here are provisional (the circle is still judged on them). */
  callLogsUnclear: boolean;
}

export function milestoneWindow(m: FollowUpMilestone, t0: Date, ctx: MetricContext): MilestoneWindow {
  const tz = ctx.cal.timezone;
  if (m.basis === "business_days") {
    const start =
      m.startOffset === 0
        ? t0
        : closeOfBusinessDay(addBusinessDaysToKey(businessDayKeyFor(t0, ctx.cal), m.startOffset - 1, ctx.cal), ctx.cal);
    return { key: m.key, label: m.label, start, end: businessDayDeadline(t0, m.endOffset, ctx.cal) };
  }
  const k0 = dateKeyInTz(t0, tz);
  const start = m.startOffset === 0 ? t0 : startOfDayInTz(addDaysToKey(k0, m.startOffset), tz);
  const end = startOfDayInTz(addDaysToKey(k0, m.endOffset + 1), tz);
  return { key: m.key, label: m.label, start, end };
}

/** Activities on this quote's records by users whose contact counts for its owner. */
function relatedActivities(ctx: MetricContext, q: QuotedOpportunity): Activity[] {
  return ctx.activitiesFor(q.relationKeys).filter((a) => byAllowedUser(a, q.ownerId, ctx.rules));
}

/**
 * Whether, and from when, only a phone call counts as follow-up on a quote:
 * a 3-D builder quote from the start; otherwise from the customer's first
 * phone conversation (any time, before or after the quote).
 */
export function phoneOnlyFor(ctx: MetricContext, q: QuotedOpportunity, related: Activity[] = relatedActivities(ctx, q)): PhoneOnly | null {
  if (ctx.rules.followUpPhoneOnlyFor3D && q.is3d) return { reason: "3d", since: q.firstQuoteAt };
  if (!ctx.rules.followUpPhoneOnlyAfterConversation) return null;
  const talk = related.find((a) => isRealConversation(a, ctx.rules));
  return talk ? { reason: "conversation", since: talk.occurredAt } : null;
}

/**
 * Everything that counts as follow-up on one quote, oldest first: qualifying
 * activities and, when allowed, revised quotes. Where a phone call is
 * required, only calls and logged conversations count. (The conversation
 * that starts the requirement counts itself when it was an outbound call.)
 */
export function followUpEvents(ctx: MetricContext, q: QuotedOpportunity, related: Activity[] = relatedActivities(ctx, q)): { id: string; occurredAt: Date }[] {
  const rules = ctx.rules;
  const phone = phoneOnlyFor(ctx, q, related);
  const needsCall = (t: Date) => phone !== null && (phone.reason === "3d" || phone.since.getTime() < t.getTime());
  const acts = related.filter((a) => isFollowUpActivity(a, rules) && (!needsCall(a.occurredAt) || isPhoneFollowUp(a, rules)));
  const revisions = rules.followUpCountsRevisedQuotes
    ? q.sentTimes
        .slice(1)
        .map((occurredAt, i) => ({ id: `revised-quote:${q.quotes[i + 1].id}`, occurredAt }))
        .filter((r) => !needsCall(r.occurredAt))
    : [];
  return [...acts.map((a) => ({ id: a.id, occurredAt: a.occurredAt })), ...revisions].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
}

/**
 * Whether every reading of uncertain call logs judges this quote (passed not
 * null), whatever calls it has, following evaluateMilestones window by
 * window: a window that starts after the quote closed is not applicable
 * under any reading; any other window must have ended (else a call in it
 * leaves the quote unjudged under some reading); and one ended window must
 * end before the quote closed (or the quote is open), so it is completed or
 * missed, never not applicable, under every reading. No milestones: never
 * judged. A sufficient condition: a quote a certain activity keeps judged,
 * or closed by now with a window open that no reading's call reaches, is
 * judged under every reading but not claimed here.
 */
export function quoteJudgedUnderEveryReading(ctx: MetricContext, row: Pick<FollowUpRow, "opportunityId" | "firstQuoteAt">): boolean {
  const now = ctx.asOf.getTime();
  const o = ctx.oppById.get(row.opportunityId);
  const closed = o?.isClosed && o.closedAt ? o.closedAt.getTime() : null;
  let applies = false;
  for (const m of ctx.rules.followUpMilestones) {
    const w = milestoneWindow(m, row.firstQuoteAt, ctx);
    if (closed !== null && closed < w.start.getTime()) continue;
    if (w.end.getTime() > now) return false;
    if (closed === null || closed > w.end.getTime()) applies = true;
  }
  return applies;
}

/**
 * Evaluate every milestone for one quoted opportunity. `related` is every
 * activity on its records by users whose contact counts for the owner (read
 * here when not given). Exported for reuse by the Action Center.
 */
export function evaluateMilestones(ctx: MetricContext, q: QuotedOpportunity, related?: Activity[]) {
  const events = followUpEvents(ctx, q, related ?? relatedActivities(ctx, q));
  const used = new Set<string>();
  const closedAt = q.opp.isClosed ? q.opp.closedAt : null;
  const now = ctx.asOf.getTime();
  const t0 = q.firstQuoteAt.getTime();

  return ctx.rules.followUpMilestones.map((m) => {
    const w = milestoneWindow(m, q.firstQuoteAt, ctx);
    const ws = w.start.getTime();
    const we = w.end.getTime();
    const windowClosed = we <= now;
    if (closedAt && closedAt.getTime() < ws) {
      return { window: w, status: "not_applicable" as MilestoneStatus, activityAt: null, final: true };
    }
    const latest = Math.min(we, closedAt ? closedAt.getTime() : Infinity, now);
    const hit = events.find((a) => {
      const t = a.occurredAt.getTime();
      return !used.has(a.id) && t > t0 && t >= ws && t <= latest;
    });
    if (hit) {
      used.add(hit.id);
      return { window: w, status: "completed" as MilestoneStatus, activityAt: hit.occurredAt, final: windowClosed };
    }
    if (closedAt && closedAt.getTime() <= Math.min(we, now)) {
      return { window: w, status: "not_applicable" as MilestoneStatus, activityAt: null, final: true };
    }
    if (!windowClosed) return { window: w, status: "in_progress" as MilestoneStatus, activityAt: null, final: false };
    return { window: w, status: "missed" as MilestoneStatus, activityAt: null, final: true };
  });
}

type Outcome = { results: ReturnType<typeof evaluateMilestones>; legacy: boolean | null; phoneOnly: PhoneOnly | null };

// A quote's follow-up outcome depends only on the quote and the moment the
// figures are as of, never on the filters, so work it out once per quote and
// reuse it for every card, trend point and rep row on the page.
const outcomes = new WeakMap<MetricContext, Map<string, Outcome>>();

function followUpOutcome(ctx: MetricContext, q: QuotedOpportunity): Outcome {
  let memo = outcomes.get(ctx);
  if (!memo) outcomes.set(ctx, (memo = new Map()));
  const hit = memo.get(q.opp.id);
  if (hit) return hit;

  const related = relatedActivities(ctx, q);
  const results = evaluateMilestones(ctx, q, related);
  // Historical call-based measure: any outbound call within 14 days.
  const legacyEnd = q.firstQuoteAt.getTime() + 14 * DAY_MS;
  let legacy: boolean | null = null;
  if (legacyEnd <= ctx.asOf.getTime()) {
    legacy = related.some(
      (a) => isLegacyFollowUpCall(a) && a.occurredAt.getTime() > q.firstQuoteAt.getTime() && a.occurredAt.getTime() <= legacyEnd,
    );
  }
  const out = { results, legacy, phoneOnly: phoneOnlyFor(ctx, q, related) };
  memo.set(q.opp.id, out);
  return out;
}

export function computeFollowUp(ctx: MetricContext, scope: Scope, range: DateRange): FollowUpResult {
  const { effective, coverage } = clipToCallCoverage(ctx, range);
  const summaries: MilestoneSummary[] = ctx.rules.followUpMilestones.map((m) => ({
    key: m.key,
    label: m.label,
    completed: 0,
    missed: 0,
    inProgress: 0,
    notApplicable: 0,
    rate: ratio(0, 0),
  }));
  const rows: FollowUpRow[] = [];
  let allNum = 0;
  let anyNum = 0;
  let allDen = 0;
  let legacyNum = 0;
  let legacyDen = 0;
  let excluded = 0;

  for (const q of quotedOppsInScope(ctx, scope, range)) {
    if (!effective || q.firstQuoteAt.getTime() < effective.start.getTime()) {
      excluded++;
      continue;
    }
    const { results, legacy, phoneOnly } = followUpOutcome(ctx, q);

    results.forEach((r, i) => {
      const s = summaries[i];
      if (!r.final) s.inProgress++;
      else if (r.status === "completed") s.completed++;
      else if (r.status === "missed") s.missed++;
      else s.notApplicable++;
    });

    const final = results.every((r) => r.final);
    const applicable = results.filter((r) => r.status === "completed" || r.status === "missed");
    let allComplete: boolean | null = null;
    let anyComplete: boolean | null = null;
    if (final && applicable.length > 0) {
      allComplete = applicable.every((r) => r.status === "completed");
      anyComplete = applicable.some((r) => r.status === "completed");
      allDen++;
      if (allComplete) allNum++;
      if (anyComplete) anyNum++;
    }
    const passed = ctx.rules.followUpAnyWindowPasses ? anyComplete : allComplete;

    if (legacy !== null) {
      legacyDen++;
      if (legacy) legacyNum++;
    }

    rows.push({
      opportunityId: q.opp.id,
      name: q.displayName,
      ownerId: q.ownerId,
      productLine: q.productLine,
      firstQuoteAt: q.firstQuoteAt,
      amount: q.amount,
      milestones: results.map((r) => ({
        key: r.window.key,
        label: r.window.label,
        status: r.status,
        final: r.final,
        windowEnd: r.window.end,
        activityAt: r.activityAt,
      })),
      passed,
      allComplete,
      anyComplete,
      legacyCallWithin14: legacy,
      phoneOnly,
      callLogsUnclear: oppTouchedByUncertainCalls(ctx, q.opp.id),
    });
  }

  for (const s of summaries) s.rate = ratio(s.completed, s.completed + s.missed);

  return {
    quotes: rows.length,
    milestones: summaries,
    passed: ratio(ctx.rules.followUpAnyWindowPasses ? anyNum : allNum, allDen),
    allMilestones: ratio(allNum, allDen),
    anyMilestone: ratio(anyNum, allDen),
    legacyCallWithin14: ratio(legacyNum, legacyDen),
    excludedBeforeCoverage: excluded,
    coverage: withCallLogsNote(coverage, rows.some((r) => r.callLogsUnclear)),
    rows,
    callLogsUnclear: rows.some((r) => r.callLogsUnclear),
  };
}
