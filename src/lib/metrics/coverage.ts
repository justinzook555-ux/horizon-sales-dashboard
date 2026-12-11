import type { DateRange } from "@/lib/time/ranges";
import { formatKeySpan } from "@/lib/time/ranges";
import type { Coverage } from "./common";
import type { MetricContext } from "./context";

/**
 * Call logs only exist from the configured coverage date. Any part of a
 * range before that is excluded (never treated as zero activity).
 */
export function clipToCallCoverage(
  ctx: MetricContext,
  range: Pick<DateRange, "start" | "end">,
): { effective: Pick<DateRange, "start" | "end"> | null; coverage: Coverage } {
  const from = ctx.callsFrom.getTime();
  const label = formatKeySpan(ctx.rules.callDataAvailableFrom, ctx.rules.callDataAvailableFrom);
  if (range.end.getTime() <= from) {
    return {
      effective: null,
      coverage: { unavailable: true, partial: false, note: `Call data is only available from ${label}.` },
    };
  }
  if (range.start.getTime() < from) {
    return {
      effective: { start: ctx.callsFrom, end: range.end },
      coverage: { unavailable: false, partial: true, note: `Call data starts ${label}; earlier dates are excluded, not counted as zero.` },
    };
  }
  return { effective: range, coverage: { unavailable: false, partial: false, note: null } };
}
