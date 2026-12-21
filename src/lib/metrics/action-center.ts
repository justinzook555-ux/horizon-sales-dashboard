import { formatPhone, normalizePhone } from "@/lib/phone";
import type { DataCategory, ScoreMetricKey } from "@/lib/config/scorecard";
import type { Activity } from "@/lib/domain/types";
import { dateKeyInTz, sameDayContactDeadline } from "@/lib/time/calendar";
import { DAY_MS, type Scope } from "./common";
import { byAllowedUser, contactTimeFor, engagementType, isFirstContactActivity } from "./classify";
import { leadProductLine, matchesProductLine, scopeHasRep, type MetricContext } from "./context";
import { evaluateMilestones, followUpEvents } from "./follow-up";
import { returnProof } from "./return-proof";

/**
 * Action Center: open leads and quotes that need attention now.
 * Read-only: nothing here writes to Salesforce or contacts customers.
 */

export type Priority = "high" | "medium" | "low";

/**
 * When the work is due. "expired" means the window that counts has closed:
 * the miss is on record and nothing done now changes it.
 */
export type Timing = "overdue" | "today" | "upcoming" | "expired";

export const TIMING_LABELS: Record<Timing, string> = {
  overdue: "Overdue",
  today: "Due today",
  upcoming: "Upcoming",
  expired: "Already missed",
};

export type ActionReasonCode =
  | "lead_not_contacted"
  | "lead_overdue"
  | "follow_up_due"
  | "follow_up_missed"
  | "no_engagement"
  | "missed_inbound_call"
  | "high_value_stale";

export const ACTION_REASON_LABELS: Record<ActionReasonCode, string> = {
  lead_not_contacted: "New lead, no recorded contact yet",
  lead_overdue: "Lead past response-time target",
  follow_up_due: "Follow-up window open",
  follow_up_missed: "Missed follow-up",
  no_engagement: "No conversation since quote",
  missed_inbound_call: "Missed inbound call not returned",
  high_value_stale: "High-value quote without recent activity",
};

/**
 * The scorecard category whose data each reason relies on. A reason is only
 * trusted once management has marked that category's data verified: until
 * then a rep may have done the work without it reaching Salesforce (for
 * example an email that wasn't imported, or a call not linked to the lead).
 */
export const REASON_DEPENDS_ON: Record<ActionReasonCode, DataCategory> = {
  lead_not_contacted: "first_contact",
  lead_overdue: "first_contact",
  follow_up_due: "follow_up",
  follow_up_missed: "follow_up",
  no_engagement: "engagement",
  missed_inbound_call: "outbound_calls",
  high_value_stale: "follow_up",
};

/** What to do about each reason, in a few words. */
export const ACTION_TEXT: Record<ActionReasonCode, string> = {
  lead_not_contacted: "Call or email this new lead",
  lead_overdue: "Contact this lead",
  follow_up_due: "Follow up on this quote",
  follow_up_missed: "Follow up on this quote",
  no_engagement: "Talk with this customer about the quote",
  missed_inbound_call: "Return this missed call",
  high_value_stale: "Check in on this high-value quote",
};

/**
 * The scoreboard category the work counts toward. Talking after the quote and
 * checking in on a high-value quote have no category of their own; as
 * Action Center items they count toward "Action items done".
 */
export const REASON_CATEGORY: Record<ActionReasonCode, ScoreMetricKey | null> = {
  lead_not_contacted: "first_contact",
  lead_overdue: "first_contact",
  follow_up_due: "follow_up",
  follow_up_missed: "follow_up",
  no_engagement: "action_items",
  missed_inbound_call: "outbound_calls",
  high_value_stale: "action_items",
};

export interface ActionReason {
  code: ActionReasonCode;
  label: string;
  priority: Priority;
  /** The data behind this reason has been verified. */
  verified: boolean;
  /** Deadline for the work that still counts (null when there is no scoring deadline). */
  due: Date | null;
  timing: Timing;
}

export interface ActionItem {
  id: string;
  recordType: "Lead" | "Opportunity" | "Task";
  recordId: string;
  customerName: string;
  repId: string;
  productLine: string | null;
  quoteValue: number | null;
  daysSinceLastActivity: number | null;
  /** No contact with the customer is on record (a lead: days are counted from when it arrived). */
  noRecordedContact?: boolean;
  reasons: ActionReason[];
  /** The highest priority among verified reasons (or among all, when none is verified). */
  priority: Priority;
  /** At least one reason rests on verified data. */
  verified: boolean;
  /** The most urgent timing among the reasons that set the priority. */
  timing: Timing;
  /** Earliest deadline among those reasons' work still possible. */
  due: Date | null;
  flaggedAt: Date;
}

const PRIORITY_RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 };
export const TIMING_RANK: Record<Timing, number> = { overdue: 0, today: 1, upcoming: 2, expired: 3 };

/** Overdue / today / upcoming from a deadline (null deadline = needs doing now). */
export function timingFor(due: Date | null, flaggedAt: Date, ctx: MetricContext): Timing {
  const now = ctx.asOf.getTime();
  const today = dateKeyInTz(ctx.asOf, ctx.rules.timezone);
  if (due === null) return dateKeyInTz(flaggedAt, ctx.rules.timezone) === today ? "today" : "overdue";
  if (due.getTime() < now) return "overdue";
  // A deadline at midnight belongs to the day it ends.
  return dateKeyInTz(new Date(due.getTime() - 1), ctx.rules.timezone) === today ? "today" : "upcoming";
}

/**
 * An item's priority: from the work still possible when there is any, so a
 * miss that can no longer change doesn't make an open task look urgent.
 */
function priorityOf(reasons: Pick<ActionReason, "priority" | "timing">[]): Priority {
  const active = reasons.filter((r) => r.timing !== "expired");
  return (active.length ? active : reasons).reduce<Priority>((p, r) => maxPriority(p, r.priority), "low");
}

/** An item's timing and deadline from the reasons that matter (see applyVerification). */
function summarizeTiming(reasons: Pick<ActionReason, "timing" | "due">[]): { timing: Timing; due: Date | null } {
  let timing: Timing = "expired";
  let due: Date | null = null;
  for (const r of reasons) {
    if (TIMING_RANK[r.timing] < TIMING_RANK[timing]) timing = r.timing;
    if (r.timing !== "expired" && r.due && (!due || r.due < due)) due = r.due;
  }
  return { timing, due };
}

function genuine(a: Activity) {
  return !a.isAutomated && !a.isAdministrative;
}

function daysSince(d: Date | null, asOf: Date): number | null {
  if (!d) return null;
  return Math.max(0, Math.floor((asOf.getTime() - d.getTime()) / DAY_MS));
}

function maxPriority(a: Priority, b: Priority): Priority {
  return PRIORITY_RANK[a] <= PRIORITY_RANK[b] ? a : b;
}

export function buildActionItems(ctx: MetricContext, scope: Scope): ActionItem[] {
  const now = ctx.asOf.getTime();
  const rules = ctx.rules;
  const items: ActionItem[] = [];
  const ignoreStatuses = new Set(rules.actionIgnoreLeadStatuses.map((s) => s.toLowerCase()));

  // --- Leads awaiting first contact ---
  const leadCutoff = now - rules.actionLeadLookbackDays * DAY_MS;
  for (const lead of ctx.leads) {
    if (!scopeHasRep(scope, lead.ownerId)) continue;
    if (!matchesProductLine(scope, leadProductLine(ctx, lead))) continue;
    const t = lead.createdAt.getTime();
    if (t < leadCutoff || t < ctx.callsFrom.getTime() || t > now) continue;
    if (lead.status && ignoreStatuses.has(lead.status.toLowerCase())) continue;
    const acts = ctx.activitiesFor(ctx.leadRelationKeys(lead));
    const contacted = acts.some(
      (a) =>
        a.occurredAt.getTime() <= now &&
        isFirstContactActivity(a, rules) &&
        byAllowedUser(a, lead.ownerId, rules) &&
        contactTimeFor(a, lead.createdAt, ctx.cal.timezone) !== null,
    );
    if (contacted) continue;
    const deadline = sameDayContactDeadline(lead.createdAt, ctx.cal, rules);
    const overdue = now > deadline.getTime();
    const code: ActionReasonCode = overdue ? "lead_overdue" : "lead_not_contacted";
    const timing = timingFor(deadline, lead.createdAt, ctx);
    const last = acts.filter((a) => genuine(a) && a.occurredAt.getTime() <= now).at(-1);
    items.push({
      id: `lead:${lead.id}`,
      recordType: "Lead",
      recordId: lead.id,
      customerName: lead.name,
      repId: lead.ownerId,
      productLine: leadProductLine(ctx, lead),
      quoteValue: null,
      daysSinceLastActivity: daysSince(last?.occurredAt ?? lead.createdAt, ctx.asOf),
      noRecordedContact: !last,
      reasons: [{ code, label: ACTION_REASON_LABELS[code], priority: overdue ? "high" : "medium", verified: true, due: deadline, timing }],
      priority: overdue ? "high" : "medium",
      verified: true,
      timing,
      due: deadline,
      flaggedAt: lead.createdAt,
    });
  }

  // --- Open quotes ---
  const quoteCutoff = now - rules.actionQuoteLookbackDays * DAY_MS;
  for (const q of ctx.quotedOpps) {
    if (q.opp.isClosed) continue;
    if (!scopeHasRep(scope, q.ownerId) || !matchesProductLine(scope, q.productLine)) continue;
    const t0 = q.firstQuoteAt.getTime();
    // Quotes older than the lookback are left out entirely: an opportunity
    // left open in Salesforce for months is a clean-up task, not a follow-up.
    if (t0 > now || t0 < quoteCutoff) continue;
    const related = ctx.activitiesFor(q.relationKeys).filter((a) => a.occurredAt.getTime() <= now);
    const last = related.filter(genuine).at(-1);
    const daysIdle = daysSince(last?.occurredAt ?? q.firstQuoteAt, ctx.asOf);
    const highValue = q.amount !== null && q.amount >= rules.highValueQuoteAmount;
    const reasons: ActionItem["reasons"] = [];
    let priority: Priority = "low";

    // Follow-up and engagement can only be judged where call data exists.
    if (t0 >= ctx.callsFrom.getTime()) {
      const mine = related.filter((a) => byAllowedUser(a, q.ownerId, rules));
      const results = evaluateMilestones(ctx, q, mine);
      const followUps = followUpEvents(ctx, q, mine);
      // With "one window is enough", a quote with a follow-up in any window has passed: nothing more is due.
      const anyWindow = rules.followUpAnyWindowPasses;
      const passed = anyWindow && results.some((r) => r.status === "completed");
      // Work still possible: the milestone whose window is open now and has no follow-up yet.
      const open = passed ? undefined : results.find((r) => r.status === "in_progress" && r.window.start.getTime() <= now);
      if (open) {
        const timing = timingFor(open.window.end, q.firstQuoteAt, ctx);
        const p: Priority = timing === "today" ? (highValue ? "high" : "medium") : "low";
        reasons.push({ code: "follow_up_due", label: `Follow-up due: ${open.window.label.toLowerCase()}`, priority: p, verified: true, due: open.window.end, timing });
        priority = maxPriority(priority, p);
      }
      // On record: the most recent missed milestone, unless follow-up has happened since.
      // Its window has closed, so nothing done now changes that miss. With
      // "one window is enough", a quote has only failed once every window
      // has closed without one; until then a later window can still pass it.
      const failed = !anyWindow || (results.every((r) => r.final) && !results.some((r) => r.status === "completed"));
      const missed = failed ? [...results].reverse().find((r) => r.status === "missed") : undefined;
      if (missed) {
        const since = followUps.some((a) => a.occurredAt.getTime() > missed.window.end.getTime());
        if (!since) {
          const p: Priority = highValue ? "high" : "medium";
          const label = anyWindow ? "Missed follow-up: no follow-up in any window" : `Missed follow-up: ${missed.window.label.toLowerCase()}`;
          reasons.push({ code: "follow_up_missed", label, priority: p, verified: true, due: missed.window.end, timing: "expired" });
          priority = maxPriority(priority, p);
        }
      }
      const engEnd = t0 + rules.engagementWindowDays * DAY_MS;
      if (engEnd <= now) {
        const engaged = related.some(
          (a) => a.occurredAt.getTime() > t0 && engagementType(a, rules) !== null && byAllowedUser(a, q.ownerId, rules),
        );
        if (!engaged) {
          const p: Priority = highValue ? "high" : "medium";
          reasons.push({
            code: "no_engagement",
            label: `No conversation since quote (${rules.engagementWindowDays}+ days)`,
            priority: p,
            verified: true,
            due: new Date(engEnd),
            timing: "expired",
          });
          priority = maxPriority(priority, p);
        }
      }
    }
    if (highValue && daysIdle !== null && daysIdle >= rules.staleActivityDays) {
      reasons.push({ code: "high_value_stale", label: `${ACTION_REASON_LABELS.high_value_stale} (${daysIdle} days)`, priority: "high", verified: true, due: null, timing: "overdue" });
      priority = maxPriority(priority, "high");
    }
    if (reasons.length) {
      priority = priorityOf(reasons);
      items.push({
        id: `opp:${q.opp.id}`,
        recordType: "Opportunity",
        recordId: q.opp.id,
        customerName: q.displayName,
        repId: q.ownerId,
        productLine: q.productLine,
        quoteValue: q.amount,
        daysSinceLastActivity: daysIdle,
        reasons,
        priority,
        verified: true,
        ...summarizeTiming(reasons),
        flaggedAt: q.firstQuoteAt,
      });
    }
  }

  // --- Missed inbound calls not returned (only where the caller is identifiable) ---
  const callCutoff = now - rules.missedCallLookbackDays * DAY_MS;
  // Plus calls needing a call back only under another reading (MetricContext.checkFirstCalls): listed unverified.
  const counted = new Set(ctx.calls.map((c) => c.id));
  for (const c of [...ctx.calls, ...ctx.checkFirstCalls]) {
    const unsure = ctx.provisionalCallIds.has(c.id);
    const why = ctx.removedCallLegs.get(c.id);
    if (c.direction !== "inbound" || (c.result !== "missed" && c.result !== "voicemail")) continue;
    if (!scopeHasRep(scope, c.ownerId)) continue;
    const t = c.occurredAt.getTime();
    if (t < callCutoff || t > now) continue;
    // The caller: the records attached in Salesforce, else those their number matched.
    const keys = [
      ...[
        c.opportunityId && `opp:${c.opportunityId}`,
        c.leadId && `lead:${c.leadId}`,
        c.contactId && `contact:${c.contactId}`,
        c.accountId && `account:${c.accountId}`,
      ].filter((k): k is string => Boolean(k)),
      ...ctx.phoneLinks(c),
    ];
    if (!keys.length && !normalizePhone(c.phoneNumber)) continue;
    const linkedId = (kind: string) => keys.find((k) => k.startsWith(`${kind}:`))?.slice(kind.length + 1);
    const oppId = c.opportunityId ?? linkedId("opp");
    const leadId = c.leadId ?? linkedId("lead");
    const opp = oppId ? ctx.oppById.get(oppId) : undefined;
    const lead = leadId ? ctx.leadById.get(leadId) : undefined;
    const pl = opp?.productLine ?? (lead ? leadProductLine(ctx, lead) : null);
    if (scope.productLine && pl !== scope.productLine) continue;
    // The same proof as the Action Center's (a separate later call), so the two lists agree.
    const proof = returnProof(ctx, c);
    if (proof.back) continue;
    items.push({
      id: `call:${c.id}`,
      recordType: oppId ? "Opportunity" : leadId ? "Lead" : "Task",
      recordId: oppId ?? leadId ?? c.id,
      customerName: opp?.accountName ?? opp?.name ?? lead?.name ?? formatPhone(c.phoneNumber) ?? "Unknown caller",
      repId: c.ownerId,
      productLine: pl,
      quoteValue: null,
      daysSinceLastActivity: daysSince(c.occurredAt, ctx.asOf),
      reasons: [
        {
          code: "missed_inbound_call",
          label:
            (c.result === "voicemail" ? "Inbound voicemail not returned" : ACTION_REASON_LABELS.missed_inbound_call) +
            (unsure
              ? ctx.answeredNearbyWithoutSession.has(c.id)
                ? " (check first: another phone may have answered this same call or taken a voicemail; no session id to tell)"
                : counted.has(c.id)
                ? " (check first: rang several people; whose call to return is unclear)"
                : why === "answered_elsewhere"
                  ? " (check first: another phone on this call answered or took a voicemail; may be a separate call)"
                  : why === "unanswered_repeat"
                    ? " (check first: another missed leg of this call is listed; may be a separate call)"
                    : " (check first: may be a second log of a call already counted)"
              : "") +
            (proof.unclearWhy === "other_customer"
              ? " (check: a later call to this number was logged on another customer's record)"
              : proof.unclearWhy === "common_number"
              ? " (check: a later call to this number, which is on too many customers' records to tell who)"
              : proof.unclear && proof.unclear.id !== ctx.answeredNearbyWithoutSession.get(c.id)?.id
                ? " (check: a call with this caller right after may be this same call, not a call back)"
                : ""),
          priority: "high",
          verified: !unsure,
          due: null,
          timing: timingFor(null, c.occurredAt, ctx),
        },
      ],
      priority: "high",
      verified: !unsure,
      timing: timingFor(null, c.occurredAt, ctx),
      due: null,
      flaggedAt: c.occurredAt,
    });
  }

  return items.sort(
    (a, b) =>
      Number(a.timing === "expired") - Number(b.timing === "expired") ||
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      (b.quoteValue ?? 0) - (a.quoteValue ?? 0) ||
      (b.daysSinceLastActivity ?? 0) - (a.daysSinceLastActivity ?? 0),
  );
}

/**
 * Marks each reason verified or not, from the categories management has
 * verified, and re-ranks: items resting on verified data come first, by the
 * priority of their verified reasons; the rest follow, marked unverified.
 */
export function applyVerification<T extends ActionItem>(items: T[], verifiedCategories: Iterable<string>): T[] {
  const ok = new Set(verifiedCategories);
  return items
    .map((i) => {
      const reasons = i.reasons.map((r) => ({ ...r, verified: ok.has(REASON_DEPENDS_ON[r.code]) }));
      const trusted = reasons.filter((r) => r.verified);
      const pool = trusted.length ? trusted : reasons;
      return { ...i, reasons, priority: priorityOf(pool), verified: trusted.length > 0, ...summarizeTiming(pool) };
    })
    .sort(
      (a, b) =>
        Number(b.verified) - Number(a.verified) ||
        Number(a.timing === "expired") - Number(b.timing === "expired") ||
        PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
        (b.quoteValue ?? 0) - (a.quoteValue ?? 0) ||
        (b.daysSinceLastActivity ?? 0) - (a.daysSinceLastActivity ?? 0),
    );
}
