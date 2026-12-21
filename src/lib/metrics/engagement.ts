import type { DateRange } from "@/lib/time/ranges";
import { DAY_MS, ratio, type Coverage, type Ratio, type Scope } from "./common";
import { byAllowedUser, engagementType, isLegacyEngagementCall, type EngagementType } from "./classify";
import { oppTouchedByUncertainCalls, withCallLogsNote, type MetricContext } from "./context";
import { clipToCallCoverage } from "./coverage";
import { quotedOppsInScope } from "./win-rate";

/**
 * Metric 4: Talk after quote (key "engagement"; called customer engagement
 * until 16 December 2026).
 *
 * A quoted opportunity (first quote sent in range) passes if, within the
 * window after the quote, there is a connected call (either direction)
 * longer than the talk-after-quote length, a customer email reply, or a
 * logged conversation. Short calls, automated emails and unanswered
 * outbound calls/emails do not count.
 *
 * Only opportunities whose window has closed are included in the rate;
 * the rest are reported as "in progress".
 */

export interface EngagementRow {
  opportunityId: string;
  name: string;
  ownerId: string;
  productLine: string | null;
  firstQuoteAt: Date;
  amount: number | null;
  engaged: boolean;
  types: EngagementType[];
  windowClosed: boolean;
  legacyAnyCall: boolean | null;
  /** A call log on this customer can't be told apart from another (see MetricContext.uncertainCallIds): its result is provisional. */
  callLogsUnclear: boolean;
}

export interface EngagementResult {
  quotes: number;
  rate: Ratio;
  engaged: number;
  unengaged: number;
  withConnectedConversation: number;
  withEmailReply: number;
  inProgress: number;
  /** Historical comparison: any logged call (either direction) within 14 days. */
  legacyCallWithin14: Ratio;
  excludedBeforeCoverage: number;
  coverage: Coverage;
  rows: EngagementRow[];
  /** Some row is provisional (callLogsUnclear): figures here are provisional. */
  callLogsUnclear: boolean;
}

export function computeEngagement(ctx: MetricContext, scope: Scope, range: DateRange): EngagementResult {
  const { effective, coverage } = clipToCallCoverage(ctx, range);
  const windowMs = ctx.rules.engagementWindowDays * DAY_MS;
  const now = ctx.asOf.getTime();
  const rows: EngagementRow[] = [];
  let excluded = 0;
  let legacyNum = 0;
  let legacyDen = 0;

  for (const q of quotedOppsInScope(ctx, scope, range)) {
    if (!effective || q.firstQuoteAt.getTime() < effective.start.getTime()) {
      excluded++;
      continue;
    }
    const t0 = q.firstQuoteAt.getTime();
    const windowEnd = t0 + windowMs;
    const windowClosed = windowEnd <= now;
    const related = ctx.activitiesFor(q.relationKeys).filter((a) => byAllowedUser(a, q.ownerId, ctx.rules));
    const inWindow = related.filter((a) => a.occurredAt.getTime() > t0 && a.occurredAt.getTime() <= Math.min(windowEnd, now));

    const types = [...new Set(inWindow.map((a) => engagementType(a, ctx.rules)).filter((t): t is EngagementType => t !== null))];

    let legacy: boolean | null = null;
    const legacyEnd = t0 + 14 * DAY_MS;
    if (legacyEnd <= now) {
      legacy = related.some(
        (a) => isLegacyEngagementCall(a) && a.occurredAt.getTime() > t0 && a.occurredAt.getTime() <= legacyEnd,
      );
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
      engaged: types.length > 0,
      types,
      windowClosed,
      legacyAnyCall: legacy,
      // Its historical "any call" figure counts missed inbound legs too.
      callLogsUnclear: oppTouchedByUncertainCalls(ctx, q.opp.id, true),
    });
  }

  const final = rows.filter((r) => r.windowClosed);
  const engaged = final.filter((r) => r.engaged);
  return {
    quotes: rows.length,
    rate: ratio(engaged.length, final.length),
    engaged: engaged.length,
    unengaged: final.length - engaged.length,
    withConnectedConversation: final.filter((r) => r.types.includes("connected_call") || r.types.includes("conversation")).length,
    withEmailReply: final.filter((r) => r.types.includes("email_reply")).length,
    inProgress: rows.length - final.length,
    legacyCallWithin14: ratio(legacyNum, legacyDen),
    excludedBeforeCoverage: excluded,
    coverage: withCallLogsNote(coverage, rows.some((r) => r.callLogsUnclear)),
    rows,
    callLogsUnclear: rows.some((r) => r.callLogsUnclear),
  };
}
