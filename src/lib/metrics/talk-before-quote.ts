import type { DateRange } from "@/lib/time/ranges";
import { ratio, type Coverage, type Ratio, type Scope } from "./common";
import type { BusinessRules } from "@/lib/config/business-rules";
import type { Activity } from "@/lib/domain/types";
import { byAllowedUser, isFromSequence, talkBeforeQuoteType, type TalkType } from "./classify";
import { oppTouchedByUncertainCalls, withCallLogsNote, type MetricContext, type QuotedOpportunity } from "./context";
import { clipToCallCoverage } from "./coverage";
import { quotedOppsInScope } from "./win-rate";

/**
 * Metric 5: Talk before quote.
 *
 * Share of customers quoted (first quote sent in range) whose rep talked to
 * them BEFORE the first quote. What counts is set under Settings → Rules →
 * Talk before quote (see talkBeforeQuoteType): by default any logged
 * outbound call (voicemail included), an answered inbound call, a logged
 * conversation, or a personal email from the rep (not on a 3-D builder
 * quote, which needs a call).
 *
 * Only the quote rep's own activity counts (management decision, 18 Dec
 * 2026; talkBeforeQuoteRepOnly), not a colleague's on the same customer or
 * account. With that setting off, "Contact by any user counts" decides.
 *
 * A customer with several quotes counts once (management decision, 16 Dec
 * 2026): quotes whose opportunities share a lead, contact or account are one
 * customer, judged by the first of them, with the activity of all of them.
 *
 * Only quotes whose whole pre-quote history falls inside the call data
 * coverage are counted. If the lead or opportunity was created before call
 * logs exist, we cannot know whether a call happened, so it is excluded
 * rather than counted as "no conversation".
 */

export interface TalkRow {
  /** The customer's first quoted opportunity in the range. */
  opportunityId: string;
  /** Every quoted opportunity of this customer in the range (one unless counted once per customer). */
  opportunityIds: string[];
  name: string;
  ownerId: string;
  productLine: string | null;
  firstQuoteAt: Date;
  amount: number | null;
  is3d: boolean;
  talked: boolean;
  conversationAt: Date | null;
  conversationType: TalkType | null;
  /** When nothing counted: what was found instead, so a "No" can be checked. */
  miss: TalkMiss | null;
  /** A call log on this customer can be read more than one way (see MetricContext.uncertainCallIds): its result is provisional. */
  callLogsUnclear: boolean;
}

/**
 * Why a customer has no talk before the quote: nothing linked to them at all,
 * the first call or email came after the quote, or the nearest one before it
 * didn't count (and why).
 */
export type TalkMiss = { kind: "nothing" } | { kind: "after"; at: Date; what: string } | { kind: "not_counted"; at: Date; what: string };

const TALK_KINDS = new Set<Activity["kind"]>(["call", "email_outbound", "email_inbound", "conversation"]);

/**
 * Whose activity counts for the quote's rep: only their own (and their
 * sequences, which run on their behalf) when talkBeforeQuoteRepOnly is on;
 * otherwise "Contact by any user counts" decides.
 */
export function byQuoteRep(a: Activity, ownerId: string, rules: BusinessRules): boolean {
  if (!rules.talkBeforeQuoteRepOnly) return byAllowedUser(a, ownerId, rules);
  return isFromSequence(a) || a.ownerId === ownerId;
}

function kindLabel(a: Activity): string {
  if (a.kind === "call") return a.direction === "inbound" ? "Inbound call" : "Outbound call";
  if (a.kind === "email_inbound") return "Customer email";
  if (a.kind === "email_outbound") return a.isAutomated ? "Automated email" : "Email";
  return "Logged conversation";
}

function activityLabel(a: Activity, ownerId: string): string {
  if (a.kind === "email_outbound" && !a.isAutomated) return a.ownerId === ownerId ? "Email from the rep" : "Email from someone other than the rep";
  return kindLabel(a);
}

function notCounted(a: Activity, rules: BusinessRules, is3d: boolean, ownerId: string): string {
  if (!byQuoteRep(a, ownerId, rules)) return `${kindLabel(a)} by someone other than the rep`;
  if (a.isAdministrative) return `${activityLabel(a, ownerId)}, marked administrative`;
  if (a.isAutomated) return isFromSequence(a) ? "Sequence email (automated emails don't count)" : `${activityLabel(a, ownerId)} (automated, doesn't count)`;
  if (a.kind === "call" && a.direction === "inbound") {
    if (a.result === "missed") return "Inbound call, missed";
    if (a.result === "voicemail") return "Inbound call, went to voicemail";
    if (a.result === "connected") return "Inbound call (answered calls don't count under the current rules)";
    return "Inbound call with no answered/missed result recorded";
  }
  if (a.kind === "call") return "Outbound call (outbound calls don't count under the current rules)";
  if (a.kind === "email_inbound") return "Customer email (only the rep's emails count)";
  if (a.kind === "email_outbound") return is3d ? "Email (a 3-D builder quote needs a call)" : "Email (rep emails don't count under the current rules)";
  return activityLabel(a, ownerId);
}

/** What was found for a customer with no talk before the quote (see TalkMiss). `acts` oldest first. */
export function talkMiss(acts: Activity[], t0: number, rules: BusinessRules, is3d: boolean, ownerId: string): TalkMiss {
  const relevant = acts.filter((a) => TALK_KINDS.has(a.kind));
  const before = relevant.filter((a) => a.occurredAt.getTime() < t0);
  // The latest call before the quote, else the latest email.
  const pick = [...before].reverse().find((a) => a.kind === "call") ?? before[before.length - 1];
  if (pick) return { kind: "not_counted", at: pick.occurredAt, what: notCounted(pick, rules, is3d, ownerId) };
  const after = relevant.find((a) => a.occurredAt.getTime() >= t0);
  if (after) return { kind: "after", at: after.occurredAt, what: activityLabel(after, ownerId) };
  return { kind: "nothing" };
}

export interface TalkResult {
  /** Customers judged (quotes, when not counted once per customer). */
  quotes: number;
  withConversation: number;
  withoutConversation: number;
  rate: Ratio;
  excludedBeforeCoverage: number;
  coverage: Coverage;
  rows: TalkRow[];
  /** Some row is provisional (callLogsUnclear): figures here are provisional (the circle is still judged on them). */
  callLogsUnclear: boolean;
}

/**
 * Quoted opportunities grouped by customer: two share a customer when they
 * share a lead, contact or account (directly or through another quote).
 * Each group keeps the order of `quotes`.
 */
export function groupByCustomer(quotes: QuotedOpportunity[]): QuotedOpportunity[][] {
  const parent = quotes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const owner = new Map<string, number>();
  quotes.forEach((q, i) => {
    for (const k of q.relationKeys) {
      if (k.startsWith("opp:")) continue;
      const j = owner.get(k);
      if (j === undefined) owner.set(k, i);
      else parent[find(i)] = find(j);
    }
  });
  const groups = new Map<number, QuotedOpportunity[]>();
  quotes.forEach((q, i) => {
    const root = find(i);
    const g = groups.get(root);
    if (g) g.push(q);
    else groups.set(root, [q]);
  });
  return [...groups.values()];
}

export function computeTalkBeforeQuote(ctx: MetricContext, scope: Scope, range: DateRange): TalkResult {
  const { effective, coverage } = clipToCallCoverage(ctx, range);
  const rules = ctx.rules;
  const judged: QuotedOpportunity[] = [];
  let excluded = 0;

  for (const q of quotedOppsInScope(ctx, scope, range)) {
    if (!effective || q.originAt.getTime() < ctx.callsFrom.getTime()) excluded++;
    else judged.push(q);
  }
  const sorted = [...judged].sort((a, b) => a.firstQuoteAt.getTime() - b.firstQuoteAt.getTime());
  const groups = rules.talkBeforeQuoteOncePerCustomer ? groupByCustomer(sorted) : sorted.map((q) => [q]);

  const rows: TalkRow[] = groups.map((group) => {
    const first = group[0];
    const t0 = first.firstQuoteAt.getTime();
    // A 3-D builder quote among them needs a call.
    const is3d = group.some((q) => q.is3d);
    const keys = [...new Set(group.flatMap((q) => q.relationKeys))];
    let convo: { at: Date; type: TalkType } | null = null;
    const acts = ctx.activitiesFor(keys);
    for (const a of acts) {
      if (a.occurredAt.getTime() >= t0 || !byQuoteRep(a, first.ownerId, rules)) continue;
      const type = talkBeforeQuoteType(a, rules, is3d);
      if (type && (!convo || a.occurredAt.getTime() < convo.at.getTime())) convo = { at: a.occurredAt, type };
    }
    return {
      opportunityId: first.opp.id,
      opportunityIds: group.map((q) => q.opp.id),
      name: first.displayName,
      ownerId: first.ownerId,
      productLine: first.productLine,
      firstQuoteAt: first.firstQuoteAt,
      amount: first.amount,
      is3d,
      talked: convo !== null,
      conversationAt: convo?.at ?? null,
      conversationType: convo?.type ?? null,
      miss: convo ? null : talkMiss(acts, t0, rules, is3d, first.ownerId),
      callLogsUnclear: group.some((q) => oppTouchedByUncertainCalls(ctx, q.opp.id)),
    };
  });

  const withC = rows.filter((r) => r.talked).length;
  const partial = excluded > 0;
  const callLogsUnclear = rows.some((r) => r.callLogsUnclear);
  return {
    quotes: rows.length,
    withConversation: withC,
    withoutConversation: rows.length - withC,
    rate: ratio(withC, rows.length),
    excludedBeforeCoverage: excluded,
    coverage: withCallLogsNote(
      partial && !coverage.unavailable
        ? {
            unavailable: rows.length === 0,
            partial: true,
            note: `${excluded} quote${excluded === 1 ? "" : "s"} excluded: the customer relationship started before call data was available.`,
          }
        : coverage,
      callLogsUnclear,
    ),
    rows,
    callLogsUnclear,
  };
}
