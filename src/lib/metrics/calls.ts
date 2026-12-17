import type { DateRange } from "@/lib/time/ranges";
import { shortKey } from "@/lib/time/ranges";
import { addDaysToKey, businessDaysInKeys, dateKeyInTz, isBusinessDay, isWithinBusinessHours } from "@/lib/time/calendar";
import { inRange, ratio, type Coverage, type Ratio, type Scope } from "./common";
import { repsForVolume, type MetricContext } from "./context";
import { clipToCallCoverage } from "./coverage";

/**
 * Metric 7: Calls and talk time (RingCentral logs synced into Salesforce).
 *
 * Calls are de-duplicated when the context is built. Talk time is the sum
 * of durations of connected calls. Per-week figures are per representative
 * per five-day work week, using business days that have call data:
 *   per week = total ÷ (reps × business days ÷ 5)
 * Dates before call data exists are excluded, never counted as zero.
 *
 * When the "ignore after-hours missed calls" rule is on, inbound calls that
 * were missed or went to voicemail outside office hours are left out of
 * every figure here (they are counted separately and noted). The Action
 * Center still lists them until someone calls back.
 */

export interface DailyCalls {
  dateKey: string;
  label: string;
  outbound: number;
  inbound: number;
  connected: number;
  talkMinutes: number;
}

export interface CallsResult {
  total: number;
  outbound: number;
  inbound: number;
  connected: number;
  connectedOutbound: number;
  connectedInbound: number;
  /** Connected outbound calls longer than the meaningful-call threshold. */
  meaningfulOutbound: number;
  missed: number;
  voicemail: number;
  unknownResult: number;
  missedOrVoicemailInbound: number;
  talkSeconds: number;
  avgCallSeconds: number | null;
  outboundConnectionRate: Ratio;
  inboundAnswerRate: Ratio;
  inboundMissedRate: Ratio;
  repCount: number;
  businessDays: number;
  /** Per rep per five-day week; null when there are no business days with data. */
  perWeek: { outbound: number | null; meaningfulOutbound: number | null; inbound: number | null; talkMinutes: number | null };
  perDay: { outbound: number | null; meaningfulOutbound: number | null; inbound: number | null; talkMinutes: number | null };
  /** True when call outcomes are not mapped, so connected/missed counts are unknown. */
  resultMappingMissing: boolean;
  /** Inbound missed/voicemail calls outside office hours, left out of every figure above. */
  afterHoursMissedInbound: number;
  daily: DailyCalls[];
  coverage: Coverage;
}

/**
 * The calls the figures count for these reps and dates: within call
 * coverage, leaving out inbound calls missed outside office hours when the
 * rules say so.
 */
export function callsInScope(ctx: MetricContext, scope: Scope, range: DateRange) {
  const { effective, coverage } = clipToCallCoverage(ctx, range);
  const repIds = new Set(repsForVolume(ctx, scope));
  const inScope = effective ? ctx.calls.filter((c) => repIds.has(c.ownerId) && inRange(c.occurredAt, effective)) : [];
  const afterHoursMissed = (c: (typeof inScope)[number]) =>
    ctx.rules.ignoreAfterHoursMissedCalls &&
    c.direction === "inbound" &&
    (c.result === "missed" || c.result === "voicemail") &&
    !isWithinBusinessHours(c.occurredAt, ctx.cal);
  const calls = inScope.filter((c) => !afterHoursMissed(c));
  return { calls, effective, coverage, repIds, afterHoursMissedInbound: inScope.length - calls.length };
}

export function computeCalls(ctx: MetricContext, scope: Scope, range: DateRange): CallsResult {
  const { calls, effective, coverage, repIds, afterHoursMissedInbound } = callsInScope(ctx, scope, range);
  const tz = ctx.cal.timezone;
  const todayKey = dateKeyInTz(ctx.asOf, tz);

  const startKey = effective ? dateKeyInTz(effective.start, tz) : range.startKey;
  const endKey = range.endKey < todayKey ? range.endKey : todayKey;
  const businessDays = effective && startKey <= endKey ? businessDaysInKeys(startKey, endKey, ctx.cal) : 0;
  const repCount = repIds.size;
  const repWeeks = (repCount * businessDays) / 5;
  const repDays = repCount * businessDays;

  let outbound = 0, inbound = 0, connectedOut = 0, connectedIn = 0, meaningful = 0;
  let missed = 0, voicemail = 0, unknown = 0, missedIn = 0, talk = 0;
  const daily = new Map<string, DailyCalls>();

  for (const c of calls) {
    const out = c.direction === "outbound";
    if (out) outbound++;
    else inbound++;
    const key = dateKeyInTz(c.occurredAt, tz);
    let d = daily.get(key);
    if (!d) {
      d = { dateKey: key, label: shortKey(key), outbound: 0, inbound: 0, connected: 0, talkMinutes: 0 };
      daily.set(key, d);
    }
    if (out) d.outbound++;
    else d.inbound++;

    switch (c.result) {
      case "connected": {
        if (out) connectedOut++;
        else connectedIn++;
        const secs = c.durationSeconds ?? 0;
        talk += secs;
        d.connected++;
        d.talkMinutes += secs / 60;
        if (out && secs > ctx.rules.meaningfulCallSeconds) meaningful++;
        break;
      }
      case "missed":
        missed++;
        if (!out) missedIn++;
        break;
      case "voicemail":
        voicemail++;
        if (!out) missedIn++;
        break;
      default:
        unknown++;
    }
  }

  // Fill every business day in the covered range so gaps show as real zeros
  // (a day with data but no calls), distinct from days before coverage.
  const days: DailyCalls[] = [];
  if (effective && startKey <= endKey) {
    for (let k = startKey, i = 0; k <= endKey && i < 2000; k = addDaysToKey(k, 1), i++) {
      const d = daily.get(k);
      if (d) days.push({ ...d, talkMinutes: Math.round(d.talkMinutes * 10) / 10 });
      else if (isBusinessDay(k, ctx.cal)) days.push({ dateKey: k, label: shortKey(k), outbound: 0, inbound: 0, connected: 0, talkMinutes: 0 });
    }
  }

  const total = outbound + inbound;
  const resultMappingMissing = total > 0 && unknown === total;
  const connected = connectedOut + connectedIn;
  const perWeek = (n: number) => (repWeeks > 0 ? n / repWeeks : null);
  const perDay = (n: number) => (repDays > 0 ? n / repDays : null);
  const known = (r: Ratio): Ratio => (resultMappingMissing ? { ...r, value: null } : r);
  const notes = [
    coverage.note,
    resultMappingMissing ? "Call outcomes (connected / missed / voicemail) are not mapped yet." : null,
    afterHoursMissedInbound > 0
      ? `${afterHoursMissedInbound} inbound ${afterHoursMissedInbound === 1 ? "call" : "calls"} missed outside office hours ${afterHoursMissedInbound === 1 ? "is" : "are"} not counted.`
      : null,
  ].filter(Boolean);

  return {
    total,
    outbound,
    inbound,
    connected,
    connectedOutbound: connectedOut,
    connectedInbound: connectedIn,
    meaningfulOutbound: meaningful,
    missed,
    voicemail,
    unknownResult: unknown,
    missedOrVoicemailInbound: missedIn,
    talkSeconds: talk,
    avgCallSeconds: connected > 0 ? talk / connected : null,
    outboundConnectionRate: known(ratio(connectedOut, outbound)),
    inboundAnswerRate: known(ratio(connectedIn, inbound)),
    inboundMissedRate: known(ratio(missedIn, inbound)),
    repCount,
    businessDays,
    perWeek: {
      outbound: perWeek(outbound),
      meaningfulOutbound: resultMappingMissing ? null : perWeek(meaningful),
      inbound: perWeek(inbound),
      talkMinutes: resultMappingMissing ? null : perWeek(talk / 60),
    },
    perDay: {
      outbound: perDay(outbound),
      meaningfulOutbound: resultMappingMissing ? null : perDay(meaningful),
      inbound: perDay(inbound),
      talkMinutes: resultMappingMissing ? null : perDay(talk / 60),
    },
    resultMappingMissing,
    afterHoursMissedInbound,
    daily: days,
    coverage: notes.length ? { ...coverage, note: notes.join(" ") } : coverage,
  };
}
