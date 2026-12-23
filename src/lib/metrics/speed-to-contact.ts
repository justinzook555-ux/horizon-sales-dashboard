import type { Lead } from "@/lib/domain/types";
import type { DateRange } from "@/lib/time/ranges";
import { businessHoursBetween, closeOfBusinessDay, dateKeyInTz, nextBusinessDayKey, sameDayContactDeadline } from "@/lib/time/calendar";
import { inRange, mean, median, ratio, type Coverage, type Ratio, type Scope } from "./common";
import { byAllowedUser, contactTimeFor, isFirstContactActivity } from "./classify";
import { leadProductLine, leadTouchedByUncertainCalls, matchesProductLine, scopeHasRep, withCallLogsNote, type MetricContext } from "./context";
import { clipToCallCoverage } from "./coverage";

/**
 * Metric 2: Speed to first contact.
 *
 * Business hours from lead creation to the first logged outbound call (any
 * outcome), personal outbound email or the lead being put on a sequence
 * (Sequence History, messages sent or scheduled), related to the lead (or
 * the opportunity/contact/account it converted into).
 *
 * Each lead's deadline (sameDayContactDeadline): a lead arriving during
 * business hours before the lunchtime cutoff is due by close of that business
 * day; at or after it, by the same time the next business day. Leads arriving
 * after hours or on non-business days belong to the next business day. Leads
 * from before the cutoff's start date keep the end-of-day rule.
 *
 * Status of each lead:
 * - same_day: contacted by its deadline ("on time")
 * - next_day: contacted after it, by close of the business day after the deadline's
 * - late: contacted after that ("contacted after one business day")
 * - pending: not contacted yet, deadline not reached
 * - overdue: not contacted, deadline passed
 *
 * The same-day rate only counts leads whose outcome is known (contacted, or
 * deadline passed), so brand-new leads are not counted as failures.
 */

export type ContactStatus = "same_day" | "next_day" | "late" | "pending" | "overdue";

export interface SpeedRow {
  leadId: string;
  name: string;
  ownerId: string;
  productLine: string | null;
  createdAt: Date;
  firstContactAt: Date | null;
  businessHours: number | null;
  status: ContactStatus;
  sameDayDeadline: Date;
  /** A call log on this lead can be read more than one way (see MetricContext.uncertainCallIds): its result is provisional. */
  callLogsUnclear: boolean;
}

export interface SpeedResult {
  leads: number;
  contacted: number;
  sameDay: number;
  nextDay: number;
  late: number;
  pending: number;
  overdue: number;
  sameDayRate: Ratio;
  avgHours: number | null;
  medianHours: number | null;
  notContacted: number;
  contactedAfterOneBusinessDay: number;
  excludedBeforeCoverage: number;
  coverage: Coverage;
  rows: SpeedRow[];
  /** Some row is provisional (callLogsUnclear): figures here are provisional (the circle is still judged on them). */
  callLogsUnclear: boolean;
}

interface ContactOutcome {
  first: Date | null;
  hours: number | null;
  status: ContactStatus;
  sameDayDeadline: Date;
}

// A lead's outcome depends only on the lead and the moment the figures are
// as of, never on the filters, so work it out once per lead and reuse it for
// every card, trend point and rep row on the page.
const outcomes = new WeakMap<MetricContext, Map<string, ContactOutcome>>();

/**
 * Whether every reading of uncertain call logs judges this lead (status not
 * pending): a lead is pending only while not reached with its same-day
 * deadline still ahead (contactOutcome below), so once the deadline has passed
 * it is reached or overdue under any reading. At the deadline itself an
 * unreached lead is still pending.
 */
export function leadJudgedUnderEveryReading(ctx: MetricContext, row: { sameDayDeadline: Date }): boolean {
  return ctx.asOf.getTime() > row.sameDayDeadline.getTime();
}

function contactOutcome(ctx: MetricContext, lead: Lead): ContactOutcome {
  let memo = outcomes.get(ctx);
  if (!memo) outcomes.set(ctx, (memo = new Map()));
  const hit = memo.get(lead.id);
  if (hit) return hit;

  // Activities come in time order, and a contact time never comes before its activity's.
  let firstAt: Date | null = null;
  for (const a of ctx.activitiesFor(ctx.leadRelationKeys(lead))) {
    if (a.occurredAt.getTime() > ctx.asOf.getTime()) break;
    if (!isFirstContactActivity(a, ctx.rules) || !byAllowedUser(a, lead.ownerId, ctx.rules)) continue;
    const at = contactTimeFor(a, lead.createdAt, ctx.cal.timezone);
    if (at && (!firstAt || at.getTime() < firstAt.getTime())) firstAt = at;
    if (firstAt && a.occurredAt.getTime() >= firstAt.getTime()) break;
  }

  const sameDayDeadline = sameDayContactDeadline(lead.createdAt, ctx.cal, ctx.rules);
  // Up to a business day late: by close of the business day after the deadline's.
  const nextDayDeadline = closeOfBusinessDay(nextBusinessDayKey(dateKeyInTz(sameDayDeadline, ctx.cal.timezone), ctx.cal), ctx.cal);
  let status: ContactStatus;
  let hours: number | null = null;
  if (firstAt) {
    hours = businessHoursBetween(lead.createdAt, firstAt, ctx.cal);
    const t = firstAt.getTime();
    status = t <= sameDayDeadline.getTime() ? "same_day" : t <= nextDayDeadline.getTime() ? "next_day" : "late";
  } else {
    status = ctx.asOf.getTime() > sameDayDeadline.getTime() ? "overdue" : "pending";
  }
  const out: ContactOutcome = { first: firstAt, hours, status, sameDayDeadline };
  memo.set(lead.id, out);
  return out;
}

export function computeSpeedToContact(ctx: MetricContext, scope: Scope, range: DateRange): SpeedResult {
  const { effective, coverage } = clipToCallCoverage(ctx, range);
  const rows: SpeedRow[] = [];
  let excludedBeforeCoverage = 0;

  for (const lead of ctx.leads) {
    if (!inRange(lead.createdAt, range)) continue;
    if (!scopeHasRep(scope, lead.ownerId)) continue;
    if (!matchesProductLine(scope, leadProductLine(ctx, lead))) continue;
    if (!effective || !inRange(lead.createdAt, effective)) {
      excludedBeforeCoverage++;
      continue;
    }

    const { first, hours, status, sameDayDeadline } = contactOutcome(ctx, lead);

    rows.push({
      leadId: lead.id,
      name: lead.name,
      ownerId: lead.ownerId,
      productLine: leadProductLine(ctx, lead),
      createdAt: lead.createdAt,
      firstContactAt: first,
      businessHours: hours,
      status,
      sameDayDeadline,
      callLogsUnclear: leadTouchedByUncertainCalls(ctx, lead.id),
    });
  }
  const callLogsUnclear = rows.some((r) => r.callLogsUnclear);

  const count = (s: ContactStatus) => rows.filter((r) => r.status === s).length;
  const sameDay = count("same_day");
  const nextDay = count("next_day");
  const late = count("late");
  const pending = count("pending");
  const overdue = count("overdue");
  const contacted = sameDay + nextDay + late;
  const hours = rows.filter((r) => r.businessHours !== null).map((r) => r.businessHours as number);

  return {
    leads: rows.length,
    contacted,
    sameDay,
    nextDay,
    late,
    pending,
    overdue,
    sameDayRate: ratio(sameDay, contacted + overdue),
    avgHours: mean(hours),
    medianHours: median(hours),
    notContacted: pending + overdue,
    contactedAfterOneBusinessDay: late,
    excludedBeforeCoverage,
    coverage: withCallLogsNote(excludedBeforeCoverage > 0 && rows.length === 0 ? { ...coverage, unavailable: true } : coverage, callLogsUnclear),
    rows,
    callLogsUnclear,
  };
}
