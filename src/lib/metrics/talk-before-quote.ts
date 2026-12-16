import type { DateRange } from "@/lib/time/ranges";
import { ratio, type Coverage, type Ratio, type Scope } from "./common";
import { byAllowedUser, talkBeforeQuoteType, type TalkType } from "./classify";
import type { MetricContext, QuotedOpportunity } from "./context";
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
    for (const a of ctx.activitiesFor(keys)) {
      if (a.occurredAt.getTime() >= t0 || !byAllowedUser(a, first.ownerId, rules)) continue;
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
    };
  });

  const withC = rows.filter((r) => r.talked).length;
  const partial = excluded > 0;
  return {
    quotes: rows.length,
    withConversation: withC,
    withoutConversation: rows.length - withC,
    rate: ratio(withC, rows.length),
    excludedBeforeCoverage: excluded,
    coverage:
      partial && !coverage.unavailable
        ? {
            unavailable: rows.length === 0,
            partial: true,
            note: `${excluded} quote${excluded === 1 ? "" : "s"} excluded: the customer relationship started before call data was available.`,
          }
        : coverage,
    rows,
  };
}
