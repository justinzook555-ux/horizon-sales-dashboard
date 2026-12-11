import type { DateRange } from "@/lib/time/ranges";
import { ratio, type Coverage, type Ratio, type Scope } from "./common";
import { byAllowedUser, isRealConversation } from "./classify";
import type { MetricContext } from "./context";
import { clipToCallCoverage } from "./coverage";
import { quotedOppsInScope } from "./win-rate";

/**
 * Metric 5: Talk before quote.
 *
 * Share of quoted opportunities (first quote sent in range) where a real
 * conversation happened BEFORE the first quote: a connected call longer than
 * the configured threshold (default 60 seconds), or a verified, manually
 * logged conversation.
 *
 * Only opportunities whose whole pre-quote history falls inside the call
 * data coverage are counted. If the lead or opportunity was created before
 * call logs exist, we cannot know whether a call happened, so it is excluded
 * rather than counted as "no conversation".
 */

export interface TalkRow {
  opportunityId: string;
  name: string;
  ownerId: string;
  productLine: string | null;
  firstQuoteAt: Date;
  amount: number | null;
  talked: boolean;
  conversationAt: Date | null;
}

export interface TalkResult {
  quotes: number;
  withConversation: number;
  withoutConversation: number;
  rate: Ratio;
  excludedBeforeCoverage: number;
  coverage: Coverage;
  rows: TalkRow[];
}

export function computeTalkBeforeQuote(ctx: MetricContext, scope: Scope, range: DateRange): TalkResult {
  const { effective, coverage } = clipToCallCoverage(ctx, range);
  const rows: TalkRow[] = [];
  let excluded = 0;

  for (const q of quotedOppsInScope(ctx, scope, range)) {
    if (!effective || q.originAt.getTime() < ctx.callsFrom.getTime()) {
      excluded++;
      continue;
    }
    const t0 = q.firstQuoteAt.getTime();
    const convo = ctx
      .activitiesFor(q.relationKeys)
      .find((a) => a.occurredAt.getTime() < t0 && isRealConversation(a, ctx.rules) && byAllowedUser(a, q.ownerId, ctx.rules));
    rows.push({
      opportunityId: q.opp.id,
      name: q.displayName,
      ownerId: q.ownerId,
      productLine: q.productLine,
      firstQuoteAt: q.firstQuoteAt,
      amount: q.amount,
      talked: Boolean(convo),
      conversationAt: convo?.occurredAt ?? null,
    });
  }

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
