import type { DataCategory, ScoreMetricKey } from "@/lib/config/scorecard";
import type { Activity, Lead } from "@/lib/domain/types";
import { formatInTz } from "@/lib/format";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { addDaysToKey, dateKeyInTz, sameDayContactDeadline, startOfDayInTz } from "@/lib/time/calendar";
import { DAY_MS, type Scope } from "./common";
import { timingFor, type Timing } from "./action-center";
import { byAllowedUser, contactTimeFor, engagementType, isFirstContactActivity, isFromSequence } from "./classify";
import { leadProductLine, matchesProductLine, scopeHasRep, type MetricContext, type QuotedOpportunity } from "./context";
import { evaluateMilestones, followUpEvents, phoneOnlyFor } from "./follow-up";
import { MAX_CUSTOMERS_PER_NUMBER } from "./phone-match";
import { returnProof } from "./return-proof";

/**
 * The daily checklist: one task per customer record, action and milestone
 * (for example "follow up on this quote, around day 7"), and whether the
 * synchronized Salesforce and RingCentral data shows it done.
 *
 * Read-only and pure: it never writes anywhere and never changes a score.
 * Whether a task counts as done uses exactly the rules the scoreboard uses
 * (what counts as first contact, as follow-up, the 3-D phone-only rule, who
 * may do the work), but only activity on that task's own customer records,
 * inside that task's own time window, can prove it.
 */

export type TaskAction = "first_contact" | "return_call" | "follow_up" | "conversation" | "check_in";

export const TASK_ACTIONS: TaskAction[] = ["first_contact", "return_call", "follow_up", "conversation", "check_in"];

export const TASK_ACTION_LABEL: Record<TaskAction, string> = {
  first_contact: "Contact a new lead",
  return_call: "Return a missed call",
  follow_up: "Follow up on a quote",
  conversation: "Talk with the customer about a quote",
  check_in: "Check in on a high-value quote",
};

/**
 * The scoreboard category each action's work counts toward. Every item also
 * counts toward "Action items done"; talking after the quote and checking in
 * on a high-value quote count only there.
 */
export const TASK_CATEGORY: Record<TaskAction, ScoreMetricKey | null> = {
  first_contact: "first_contact",
  return_call: "outbound_calls",
  follow_up: "follow_up",
  conversation: "action_items",
  check_in: "action_items",
};

/** The data each action relies on; the task is only trusted once management has verified that data. */
export const TASK_DEPENDS_ON: Record<TaskAction, DataCategory> = {
  first_contact: "first_contact",
  return_call: "outbound_calls",
  follow_up: "follow_up",
  conversation: "engagement",
  check_in: "follow_up",
};

export interface Evidence {
  kind: "call" | "email" | "sequence" | "conversation" | "revised_quote" | "activity" | "status";
  /** What it was, in a few words ("Outbound call · 4 min"). */
  label: string;
  at: Date | null;
  activityId: string | null;
  /** The Salesforce record the evidence can be opened at. */
  link: { object: string; id: string } | null;
}

/**
 * open: still to do. done: the data shows it done. closed: no longer needed
 * because of a Salesforce change (opportunity closed, lead disqualified).
 * superseded: a follow-up window that closed and was replaced by the next one.
 */
export type TaskStatus = "open" | "done" | "closed" | "superseded";

export interface ChecklistTask {
  key: string;
  action: TaskAction;
  /** Follow-up window key (day2, day7, day14) or the date a quiet spell began; null when the action happens once. */
  milestone: string | null;
  recordType: "Lead" | "Opportunity" | "Task";
  recordId: string;
  customerName: string;
  repId: string;
  productLine: string | null;
  quoteValue: number | null;
  /** What to do ("Follow up on this quote"). */
  title: string;
  /** Which instance ("Around day 7: Dec 14 – Dec 18"). */
  detail: string;
  /** What the system accepts as proof. */
  proof: string;
  /** When the work became due or needed. */
  openedAt: Date;
  /** The deadline that counts (null: as soon as possible). */
  due: Date | null;
  timing: Exclude<Timing, "expired">;
  /** The window that counts for the score has closed: doing it now won't change the score. */
  late: boolean;
  category: ScoreMetricKey | null;
  dependsOn: DataCategory;
  lastActivityAt: Date | null;
  /** The latest genuine contact on the customer's records, for the "Last touch" line. */
  lastTouch: Activity | null;
  /** For quotes: when the latest version was sent. */
  lastQuoteAt: Date | null;
  /** Where it stands in Salesforce: the opportunity's stage or the lead's status. */
  stage: string | null;
  status: TaskStatus;
  evidence: Evidence | null;
  /** When still open: why nothing found so far counts. */
  whyNot: string | null;
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

export interface TaskKeyParts {
  kind: "lead" | "call" | "opp";
  id: string;
  action: TaskAction;
  milestone: string | null;
}

export function taskKey(p: TaskKeyParts): string {
  return [p.kind, p.id, p.action, ...(p.milestone ? [p.milestone] : [])].join(":");
}

export function parseTaskKey(key: string): TaskKeyParts | null {
  const [kind, id, action, milestone, ...rest] = key.split(":");
  if (rest.length || !id || (kind !== "lead" && kind !== "call" && kind !== "opp")) return null;
  if (!TASK_ACTIONS.includes(action as TaskAction)) return null;
  return { kind, id, action: action as TaskAction, milestone: milestone ?? null };
}

// ---------------------------------------------------------------------------
// Describing activity
// ---------------------------------------------------------------------------

function genuine(a: Activity) {
  return !a.isAutomated && !a.isAdministrative;
}

/**
 * The latest genuine touch. Of several at the same latest moment, the one with the highest id, so the
 * line doesn't change with the order records were read in. That is a fixed pick, not a finding that it
 * came last: the data can't tell. Only what the line shows depends on it; its time is the same either way.
 */
export function latestTouch(acts: readonly Activity[]): Activity | undefined {
  let best: Activity | undefined;
  for (const a of acts) {
    if (!genuine(a)) continue;
    const d = best ? a.occurredAt.getTime() - best.occurredAt.getTime() : 1;
    if (d > 0 || (d === 0 && a.id > best!.id)) best = a;
  }
  return best;
}

const SF_ID = /^[a-zA-Z0-9]{15,18}$/;

function linkFor(a: Activity, fallback: { object: string; id: string } | null): Evidence["link"] {
  if (SF_ID.test(a.id)) {
    if (a.source === "salesforce_email") return { object: "EmailMessage", id: a.id };
    if (a.source === "salesforce_event") return { object: "Event", id: a.id };
    if (a.source === "salesforce_task") return { object: "Task", id: a.id };
  }
  return fallback;
}

function duration(s: number | null): string {
  if (s === null) return "";
  if (s < 60) return ` · ${s} sec`;
  return ` · ${Math.round(s / 60)} min`;
}

export function describeActivity(a: Activity, fallback: Evidence["link"] = null): Evidence {
  const subject = a.subject ? `: ${a.subject}` : "";
  const base = { at: a.occurredAt, activityId: a.id, link: linkFor(a, fallback) };
  switch (a.kind) {
    case "call": {
      const dir = a.direction === "inbound" ? "Inbound call" : "Outbound call";
      const outcome = a.result === "connected" ? duration(a.durationSeconds) : a.result === "voicemail" ? " · voicemail" : a.result === "missed" ? " · not answered" : "";
      return { ...base, kind: "call", label: `${dir}${outcome}` };
    }
    case "email_outbound":
      return isFromSequence(a)
        ? { ...base, kind: "sequence", label: `Sequence email${subject}` }
        : { ...base, kind: "email", label: `Email to the customer${subject}` };
    case "email_inbound":
      return { ...base, kind: "email", label: `Email from the customer${subject}` };
    case "conversation":
      return { ...base, kind: "conversation", label: `Logged conversation${subject}` };
    default:
      return { ...base, kind: "activity", label: a.subject ?? "Activity in Salesforce" };
  }
}

/** A subject worth showing: not empty, and not just "Call" or "Email". */
function quoted(subject: string | null): string {
  // Emails logged from Outlook start "Email: " in Salesforce; the label already says it's an email.
  const t = subject?.replace(/\s+/g, " ").trim().replace(/^Email:\s*/i, "") ?? "";
  if (!t || /^(call|logged call|log a call|outbound call|inbound call|email|phone call)$/i.test(t)) return "";
  return `: “${t.length > 120 ? `${t.slice(0, 117).trimEnd()}…` : t}”`;
}

function talked(s: number | null): string {
  if (s === null) return "answered";
  return s < 60 ? `talked ${s} sec` : `talked ${Math.round(s / 60)} min`;
}

/** A call logged by hand in Salesforce: its day is known, its time and result aren't. */
export function isLoggedCall(a: Activity): boolean {
  return a.kind === "call" && a.result === "unknown" && a.durationSeconds === null;
}

/**
 * The last touch point in plain words, for the checklist ("You called · no
 * answer", "Customer emailed: “Re: your quote”"). `who` names the person
 * behind an outgoing activity ("You" for the viewer's own).
 */
export function describeTouch(a: Activity, who: (ownerId: string) => string): string {
  const me = who(a.ownerId);
  switch (a.kind) {
    case "call": {
      if (a.direction === "inbound") {
        const how = a.result === "connected" ? ` · ${talked(a.durationSeconds)}` : a.result === "voicemail" ? " · left a voicemail" : a.result === "missed" ? " · missed" : "";
        return `Customer called${how}`;
      }
      if (isLoggedCall(a)) return `${me} logged a call${quoted(a.subject)}`;
      const how = a.result === "connected" ? ` · ${talked(a.durationSeconds)}` : a.result === "voicemail" ? " · left a voicemail" : a.result === "missed" ? " · no answer" : "";
      return `${me} called${how}`;
    }
    case "email_outbound":
      return isFromSequence(a) ? `Sequence email sent${quoted(a.subject)}` : `${me} emailed${quoted(a.subject)}`;
    case "email_inbound":
      return `Customer emailed${quoted(a.subject)}`;
    case "conversation":
      return `${me} logged a conversation${quoted(a.subject)}`;
    default:
      return a.subject?.trim() || "Activity in Salesforce";
  }
}

/** "2 emails and 1 inbound call" for the activities that didn't count. */
function tally(acts: Activity[]): string {
  const n = new Map<string, { one: string; many: string; count: number }>();
  const add = (one: string, many: string) => {
    const cur = n.get(one) ?? { one, many, count: 0 };
    cur.count++;
    n.set(one, cur);
  };
  for (const a of acts) {
    if (a.kind === "call") {
      if (a.direction === "inbound") add("inbound call", "inbound calls");
      else if (a.result === "connected") add("outbound call", "outbound calls");
      else add("unanswered call", "unanswered calls");
    } else if (a.kind === "email_outbound") {
      if (isFromSequence(a)) add("sequence email", "sequence emails");
      else add("email sent", "emails sent");
    } else if (a.kind === "email_inbound") add("email received", "emails received");
    else if (a.kind === "conversation") add("logged conversation", "logged conversations");
    else add("other activity", "other activities");
  }
  const parts = [...n.values()].map((x) => `${x.count} ${x.count === 1 ? x.one : x.many}`);
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function day(d: Date, tz: string): string {
  return formatInTz(d, tz, { month: "short", day: "numeric" });
}

function noProof(found: string, since: Date, tz: string, others: Activity[]): string {
  const seen = others.length ? ` Recorded since then, but not counting: ${tally(others)}.` : " Nothing has been recorded on this customer since then.";
  return `No ${found} on or after ${day(since, tz)} has reached the dashboard yet.${seen}`;
}

// ---------------------------------------------------------------------------
// One task per record, action and milestone
// ---------------------------------------------------------------------------

type Base = Pick<ChecklistTask, "recordType" | "recordId" | "customerName" | "repId" | "productLine" | "quoteValue" | "lastActivityAt" | "lastTouch" | "lastQuoteAt" | "stage">;

function make(
  ctx: MetricContext,
  base: Base,
  key: TaskKeyParts,
  rest: Pick<ChecklistTask, "title" | "detail" | "proof" | "openedAt" | "due" | "late" | "status" | "evidence" | "whyNot">,
): ChecklistTask {
  const t = timingFor(rest.due, rest.openedAt, ctx);
  return {
    key: taskKey(key),
    action: key.action,
    milestone: key.milestone,
    ...base,
    ...rest,
    timing: t === "expired" ? "overdue" : t,
    category: TASK_CATEGORY[key.action],
    dependsOn: TASK_DEPENDS_ON[key.action],
  };
}

function closedEvidence(q: QuotedOpportunity): Evidence {
  const o = q.opp;
  return {
    kind: "status",
    label: `Opportunity closed ${o.isWon ? "won" : "lost"} in Salesforce (${o.stage})`,
    at: o.closedAt,
    activityId: null,
    link: { object: "Opportunity", id: o.id },
  };
}

/** The new-lead task: contacted by its Same-Day Contact deadline (the end of the business day it arrived, or the same time the next business day if it arrived after lunchtime). */
export function leadTask(ctx: MetricContext, lead: Lead): ChecklistTask | null {
  const now = ctx.asOf.getTime();
  const rules = ctx.rules;
  if (lead.createdAt.getTime() > now) return null;
  const acts = ctx.activitiesFor(ctx.leadRelationKeys(lead)).filter((a) => a.occurredAt.getTime() <= now);
  const contact = acts
    .filter((a) => isFirstContactActivity(a, rules) && byAllowedUser(a, lead.ownerId, rules))
    .map((a) => ({ a, at: contactTimeFor(a, lead.createdAt, ctx.cal.timezone) }))
    .filter((x): x is { a: Activity; at: Date } => x.at !== null)
    .sort((x, y) => x.at.getTime() - y.at.getTime())[0];
  const deadline = sameDayContactDeadline(lead.createdAt, ctx.cal, rules);
  const last = latestTouch(acts);
  const link = { object: "Lead", id: lead.id };
  const ignored = lead.status && rules.actionIgnoreLeadStatuses.some((s) => s.toLowerCase() === lead.status!.toLowerCase());
  const status: TaskStatus = contact ? "done" : ignored ? "closed" : "open";
  const evidence: Evidence | null = contact
    ? { ...describeActivity(contact.a, link), at: contact.at }
    : ignored
      ? { kind: "status", label: `Lead status set to "${lead.status}" in Salesforce`, at: null, activityId: null, link }
      : null;
  const proof = `A logged outbound call or a personal email to the lead${rules.firstContactCountsSequences ? ", or putting the lead on a sequence" : ""}. Emails sent automatically don't count.`;
  return make(
    ctx,
    {
      recordType: "Lead",
      recordId: lead.id,
      customerName: lead.name,
      repId: lead.ownerId,
      productLine: leadProductLine(ctx, lead),
      quoteValue: null,
      lastActivityAt: last?.occurredAt ?? null,
      lastTouch: last ?? null,
      lastQuoteAt: null,
      stage: lead.status,
    },
    { kind: "lead", id: lead.id, action: "first_contact", milestone: null },
    {
      title: "Contact this new lead",
      detail: `New lead ${day(lead.createdAt, ctx.cal.timezone)}`,
      proof,
      openedAt: lead.createdAt,
      due: deadline,
      late: deadline.getTime() < now,
      status,
      evidence,
      whyNot: status === "open" ? noProof("call or email to the lead", lead.createdAt, ctx.cal.timezone, acts.filter(genuine)) : null,
    },
  );
}

/** Return a missed inbound call: see returnProof for what proves it. */
export function returnCallTask(ctx: MetricContext, c: Activity): ChecklistTask | null {
  if (c.kind !== "call" || c.direction !== "inbound" || (c.result !== "missed" && c.result !== "voicemail")) return null;
  const now = ctx.asOf.getTime();
  const t = c.occurredAt.getTime();
  if (t > now) return null;
  const keys = [
    ...[c.opportunityId && `opp:${c.opportunityId}`, c.leadId && `lead:${c.leadId}`, c.contactId && `contact:${c.contactId}`, c.accountId && `account:${c.accountId}`].filter(
      (k): k is string => Boolean(k),
    ),
    ...ctx.phoneLinks(c),
  ];
  // Nothing to call back: no record, and no usable number (the sync stores such a number empty).
  if (!keys.length && !normalizePhone(c.phoneNumber)) return null;
  const linkedId = (kind: string) => keys.find((k) => k.startsWith(`${kind}:`))?.slice(kind.length + 1);
  const oppId = c.opportunityId ?? linkedId("opp");
  const leadId = c.leadId ?? linkedId("lead");
  const opp = oppId ? ctx.oppById.get(oppId) : undefined;
  const lead = leadId ? ctx.leadById.get(leadId) : undefined;
  const { back, unclear, unclearWhy, later } = returnProof(ctx, c);
  // "Check first": needed only if this log is a separate call (not a second log of one already counted),
  // or one of several people's rings of an unanswered call, kept for one of them by rule (the data can't tell).
  const provisional = ctx.provisionalCallIds.has(c.id);
  const why = provisional ? ctx.removedCallLegs.get(c.id) : undefined;
  // Kept as a missed call, but another phone may have answered this same call (no session id to tell).
  const nearby = ctx.answeredNearbyWithoutSession.get(c.id);
  const sharedRing = provisional && !nearby && ctx.calls.some((x) => x.id === c.id);
  const at = (a: Activity) => formatInTz(a.occurredAt, ctx.cal.timezone, { hour: "numeric", minute: "2-digit", second: "2-digit" });
  const recordType = oppId ? "Opportunity" : leadId ? "Lead" : "Task";
  const recordId = oppId ?? leadId ?? c.id;
  const link = { object: recordType, id: recordId };
  return make(
    ctx,
    {
      recordType,
      recordId,
      customerName: opp?.accountName ?? opp?.name ?? lead?.name ?? formatPhone(c.phoneNumber) ?? "Unknown caller",
      repId: c.ownerId,
      productLine: opp?.productLine ?? (lead ? leadProductLine(ctx, lead) : null),
      quoteValue: null,
      lastActivityAt: (latestTouch(later) ?? c).occurredAt,
      lastTouch: latestTouch(later) ?? c,
      lastQuoteAt: null,
      stage: opp?.stage ?? lead?.status ?? null,
    },
    { kind: "call", id: c.id, action: "return_call", milestone: null },
    {
      title: provisional ? "Check this call, then return it if needed" : "Return this missed call",
      detail:
        `${c.result === "voicemail" ? "Voicemail" : "Missed call"} ${formatInTz(c.occurredAt, ctx.cal.timezone, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` +
        (nearby
          ? ` · ${nearby.result === "voicemail" ? "a voicemail was taken" : "a phone answered"} from this caller at ${at(nearby)}, which may be this same call (no call session id to tell), so it may not need a call back; if it was a separate call, return it (the data can't tell); not counted in Action items done`
          : sharedRing
          ? " · rang several people and nobody answered; listed for one of them by rule, but the data can't tell whose call to return; not counted in Action items done"
          : why === "answered_elsewhere"
            ? " · another phone on this call answered it or took a voicemail (same session id), so it may not need a call back; if it was a separate call, return it (the data can't tell); not counted in Action items done"
            : why === "unanswered_repeat"
              ? " · another missed leg of this call (same session id) is listed; if this was a separate call, it needs its own call back (the data can't tell); not counted in Action items done"
              : provisional
                ? " · may be a second log of a call already counted (the data can't tell); not counted in Action items done"
                : "") +
        (unclear && unclearWhy === "other_customer"
          ? ` · a call to this number at ${at(unclear)} was logged on another customer's record, so it doesn't prove this call back (the number alone can't tell who it reached); if it reached this caller, explain it`
          : unclear && unclearWhy === "common_number"
            ? ` · a call to this number at ${at(unclear)} doesn't prove this call back: the number is on more than ${MAX_CUSTOMERS_PER_NUMBER} customers' records (a switchboard or a placeholder), so it can't tell who was reached; if it reached this caller, explain it`
          : unclear && unclear.id !== nearby?.id
            ? ` · a call with this caller at ${at(unclear)} may be part of this same call (no call session id to tell), so it doesn't prove a call back; if it was a separate call back, explain it`
            : ""),
      proof: `A later, separate call back to this customer or number: an outbound call, or a call that connected. Another log of this same call doesn't count, nor does a call to the number logged on another customer's record, or to a number on more than ${MAX_CUSTOMERS_PER_NUMBER} customers' records. An email doesn't count.`,
      openedAt: c.occurredAt,
      due: null,
      late: false,
      status: back ? "done" : "open",
      evidence: back ? describeActivity(back, link) : null,
      whyNot: back ? null : noProof("call back", c.occurredAt, ctx.cal.timezone, later.filter(genuine)),
    },
  );
}

function quoteBase(q: QuotedOpportunity, related: Activity[]): Base {
  const last = latestTouch(related) ?? null;
  return {
    recordType: "Opportunity",
    recordId: q.opp.id,
    customerName: q.displayName,
    repId: q.ownerId,
    productLine: q.productLine,
    quoteValue: q.amount,
    lastActivityAt: last?.occurredAt ?? null,
    lastTouch: last,
    lastQuoteAt: q.sentTimes.at(-1) ?? q.firstQuoteAt,
    stage: q.opp.stage || null,
  };
}

/**
 * Every follow-up window that has opened on a quote is its own task (the
 * maintainer's decision, 16 December 2026), whatever the scoring rule says
 * about one window being enough. Each window accepts follow-up inside it;
 * a window that closed without one stays on the list, late, until it is
 * done or the next window opens. A follow-up only ever proves one window.
 */
export function followUpTasks(ctx: MetricContext, q: QuotedOpportunity): ChecklistTask[] {
  const now = ctx.asOf.getTime();
  const rules = ctx.rules;
  const tz = ctx.cal.timezone;
  const t0 = q.firstQuoteAt.getTime();
  if (t0 > now || t0 < ctx.callsFrom.getTime()) return [];
  const related = ctx.activitiesFor(q.relationKeys).filter((a) => a.occurredAt.getTime() <= now);
  const mine = related.filter((a) => byAllowedUser(a, q.ownerId, rules));
  const results = evaluateMilestones(ctx, q, mine);
  const events = followUpEvents(ctx, q, mine);
  const byId = new Map(mine.map((a) => [a.id, a]));
  const link = { object: "Opportunity", id: q.opp.id };
  const closedAt = q.opp.isClosed ? q.opp.closedAt?.getTime() ?? null : null;
  const phone = phoneOnlyFor(ctx, q, mine);
  const allowed = [
    rules.followUpCountsOutboundCalls && "an outbound call",
    rules.followUpCountsPersonalEmails && "a personal email",
    rules.followUpCountsAutomatedEmails && "a sequence email",
    rules.followUpCountsManualConversations && "a logged conversation",
    rules.followUpCountsRevisedQuotes && "a revised quote",
  ].filter((x): x is string => Boolean(x));
  const what = phone
    ? phone.reason === "3d"
      ? "A phone call or logged conversation (a 3-D builder quote needs a call; emails don't count)"
      : "A phone call or logged conversation (you've talked by phone, so emails no longer count)"
    : `${allowed.length > 1 ? `${allowed.slice(0, -1).join(", ")} or ${allowed.at(-1)}` : (allowed[0] ?? "Follow-up")}`.replace(/^./, (c) => c.toUpperCase());
  const used = new Set(results.filter((r) => r.status === "completed" && r.activityAt).map((r) => r.activityAt!.getTime()));
  const evidenceFor = (e: { id: string; occurredAt: Date }): Evidence => {
    const a = byId.get(e.id);
    if (a) return describeActivity(a, link);
    return { kind: "revised_quote", label: "Revised quote sent", at: e.occurredAt, activityId: e.id, link };
  };

  const out: ChecklistTask[] = [];
  results.forEach((r, i) => {
    const w = r.window;
    const ws = w.start.getTime();
    const we = w.end.getTime();
    if (ws > now) return; // not open yet
    if (closedAt !== null && closedAt < ws) return; // closed before this window opened
    const next = results[i + 1];
    const proof = `${what}, on or after ${day(w.start, tz)}.`;
    // A window that ends at midnight ends the day before.
    const detail = `${w.label}: ${day(w.start, tz)} – ${day(new Date(w.end.getTime() - 1), tz)}`;
    let status: TaskStatus = "open";
    let evidence: Evidence | null = null;
    if (r.status === "completed" && r.activityAt) {
      const hit = events.find((e) => e.occurredAt.getTime() === r.activityAt!.getTime());
      status = "done";
      evidence = hit ? evidenceFor(hit) : { kind: "activity", label: "Follow-up", at: r.activityAt, activityId: null, link };
    } else {
      // Late follow-up after the window closed, before the next window opened (and before the quote closed).
      const until = Math.min(next ? next.window.start.getTime() : Infinity, closedAt ?? Infinity, now);
      const late = we < now ? events.find((e) => e.occurredAt.getTime() > we && e.occurredAt.getTime() < until && !used.has(e.occurredAt.getTime())) : undefined;
      if (late) {
        status = "done";
        evidence = evidenceFor(late);
      } else if (closedAt !== null) {
        status = "closed";
        evidence = closedEvidence(q);
      } else if (we < now && next && next.window.start.getTime() <= now) {
        status = "superseded";
      }
    }
    const since = mine.filter((a) => a.occurredAt.getTime() >= ws && genuine(a));
    out.push(
      make(ctx, quoteBase(q, related), { kind: "opp", id: q.opp.id, action: "follow_up", milestone: w.key }, {
        title: "Follow up on this quote",
        detail,
        proof,
        openedAt: w.start,
        due: w.end,
        late: we < now,
        status,
        evidence,
        whyNot: status === "open" ? `${noProof("qualifying follow-up", w.start, tz, since)}${phone ? " This quote needs a phone call." : ""}` : null,
      }),
    );
  });
  return out;
}

/** A real conversation after the quote, once the talk-after-quote window has passed without one. */
export function conversationTask(ctx: MetricContext, q: QuotedOpportunity): ChecklistTask | null {
  const now = ctx.asOf.getTime();
  const rules = ctx.rules;
  const t0 = q.firstQuoteAt.getTime();
  if (t0 < ctx.callsFrom.getTime()) return null;
  const end = t0 + rules.engagementWindowDays * DAY_MS;
  if (end > now) return null;
  const closedAt = q.opp.isClosed ? q.opp.closedAt?.getTime() ?? null : null;
  if (closedAt !== null && closedAt <= end) return null;
  const related = ctx.activitiesFor(q.relationKeys).filter((a) => a.occurredAt.getTime() <= now);
  const talk = related.find((a) => a.occurredAt.getTime() > t0 && engagementType(a, rules) !== null && byAllowedUser(a, q.ownerId, rules));
  if (talk && talk.occurredAt.getTime() <= end) return null; // talked in time: no task ever
  const link = { object: "Opportunity", id: q.opp.id };
  const status: TaskStatus = talk ? "done" : closedAt !== null ? "closed" : "open";
  const since = related.filter((a) => a.occurredAt.getTime() > t0 && genuine(a));
  return make(ctx, quoteBase(q, related), { kind: "opp", id: q.opp.id, action: "conversation", milestone: null }, {
    title: "Talk with this customer about the quote",
    detail: `No conversation in the ${rules.engagementWindowDays} days after the quote`,
    proof: `A real conversation: a connected call over ${Math.round(rules.talkAfterQuoteMinSeconds / 60) || 1} min, a reply from the customer by email, or a logged conversation. An unanswered call doesn't count.`,
    openedAt: new Date(end),
    due: new Date(end),
    late: true,
    status,
    evidence: talk ? describeActivity(talk, link) : status === "closed" ? closedEvidence(q) : null,
    whyNot: status === "open" ? noProof("conversation", q.firstQuoteAt, ctx.cal.timezone, since) : null,
  });
}

/**
 * A high-value quote gone quiet. Each quiet spell is its own task, keyed by
 * the day of the last activity before it; any new activity on the quote
 * ends the spell (the existing rule for "high-value quote without recent
 * activity").
 */
export function checkInTask(ctx: MetricContext, q: QuotedOpportunity, quietSince?: string): ChecklistTask | null {
  const now = ctx.asOf.getTime();
  const rules = ctx.rules;
  const tz = ctx.cal.timezone;
  if (q.amount === null || q.amount < rules.highValueQuoteAmount) return null;
  const related = ctx.activitiesFor(q.relationKeys).filter((a) => a.occurredAt.getTime() <= now && genuine(a));
  let from: Date;
  let next: Activity | undefined;
  if (quietSince) {
    // A spell that may have ended: the last activity that day, then the first one after it.
    const sameDay = related.filter((a) => dateKeyInTz(a.occurredAt, tz) === quietSince);
    from = sameDay.at(-1)?.occurredAt ?? (dateKeyInTz(q.firstQuoteAt, tz) === quietSince ? q.firstQuoteAt : startOfDayInTz(quietSince, tz));
    next = related.find((a) => a.occurredAt.getTime() > from.getTime());
  } else {
    from = related.at(-1)?.occurredAt ?? q.firstQuoteAt;
    if (from.getTime() < q.firstQuoteAt.getTime()) from = q.firstQuoteAt;
  }
  const staleAt = from.getTime() + rules.staleActivityDays * DAY_MS;
  if (!quietSince && staleAt > now) return null;
  const closedAt = q.opp.isClosed ? q.opp.closedAt?.getTime() ?? null : null;
  const link = { object: "Opportunity", id: q.opp.id };
  const status: TaskStatus = next ? "done" : closedAt !== null ? "closed" : "open";
  return make(ctx, quoteBase(q, related), { kind: "opp", id: q.opp.id, action: "check_in", milestone: quietSince ?? dateKeyInTz(from, tz) }, {
    title: "Check in on this high-value quote",
    detail: `No activity since ${day(from, tz)}`,
    proof: "Any new contact with the customer recorded on this quote in Salesforce.",
    openedAt: new Date(staleAt),
    due: new Date(staleAt),
    late: false,
    status,
    evidence: next ? describeActivity(next, link) : status === "closed" ? closedEvidence(q) : null,
    whyNot: status === "open" ? `Nothing new has been recorded on this quote since ${day(from, tz)}.` : null,
  });
}

// ---------------------------------------------------------------------------
// The list and single lookups
// ---------------------------------------------------------------------------

/**
 * The first day of work the checklist lists: the later of the start date and
 * the rolling window ("open work from the last 30 days"), so nobody is
 * buried in old items.
 */
export function checklistWindowStart(rules: MetricContext["rules"], todayKey: string): string {
  const rolling = addDaysToKey(todayKey, -rules.actionChecklistDays);
  return rolling > rules.actionChecklistStart ? rolling : rules.actionChecklistStart;
}

/** Every task the checklist shows as still to do: due inside the checklist window, within the Action Center's look-back windows. */
export function buildChecklist(ctx: MetricContext, scope: Scope): ChecklistTask[] {
  const now = ctx.asOf.getTime();
  const rules = ctx.rules;
  const tz = ctx.cal.timezone;
  const start = checklistWindowStart(rules, dateKeyInTz(ctx.asOf, tz));
  const inPlay = (t: ChecklistTask | null): t is ChecklistTask =>
    t !== null && t.status === "open" && dateKeyInTz(t.due ?? t.openedAt, tz) >= start && scopeHasRep(scope, t.repId) && matchesProductLine(scope, t.productLine);
  const out: ChecklistTask[] = [];

  const leadCutoff = now - rules.actionLeadLookbackDays * DAY_MS;
  const ignore = new Set(rules.actionIgnoreLeadStatuses.map((s) => s.toLowerCase()));
  for (const lead of ctx.leads) {
    const t = lead.createdAt.getTime();
    if (t < leadCutoff || t < ctx.callsFrom.getTime() || t > now) continue;
    if (lead.status && ignore.has(lead.status.toLowerCase())) continue;
    const task = leadTask(ctx, lead);
    if (inPlay(task)) out.push(task);
  }

  const callCutoff = now - rules.missedCallLookbackDays * DAY_MS;
  // Plus calls that need a call back only under another reading: listed "check first", never scored.
  for (const c of [...ctx.calls, ...ctx.checkFirstCalls]) {
    const t = c.occurredAt.getTime();
    if (t < callCutoff || t > now) continue;
    const task = returnCallTask(ctx, c);
    if (inPlay(task)) out.push(task);
  }

  const quoteCutoff = now - rules.actionQuoteLookbackDays * DAY_MS;
  for (const q of ctx.quotedOpps) {
    if (q.opp.isClosed) continue;
    const t0 = q.firstQuoteAt.getTime();
    if (t0 > now || t0 < quoteCutoff) continue;
    for (const task of followUpTasks(ctx, q)) if (inPlay(task)) out.push(task);
    const talk = conversationTask(ctx, q);
    if (inPlay(talk)) out.push(talk);
    const quiet = checkInTask(ctx, q);
    if (inPlay(quiet)) out.push(quiet);
  }
  return out;
}

/**
 * Where any task stands now, found by its key, whatever its age or the
 * filters: used to recheck tasks already on someone's list or completed by
 * hand. Null when the record is no longer in the data.
 */
export function findTask(ctx: MetricContext, key: string): ChecklistTask | null {
  const p = parseTaskKey(key);
  if (!p) return null;
  if (p.kind === "lead") {
    const lead = ctx.leadById.get(p.id);
    return lead && p.action === "first_contact" ? leadTask(ctx, lead) : null;
  }
  if (p.kind === "call") {
    const call = ctx.calls.find((c) => c.id === p.id) ?? ctx.checkFirstCalls.find((c) => c.id === p.id);
    return call && p.action === "return_call" ? returnCallTask(ctx, call) : null;
  }
  const q = ctx.quotedOpps.find((x) => x.opp.id === p.id);
  if (!q) return null;
  if (p.action === "follow_up") return followUpTasks(ctx, q).find((t) => t.milestone === p.milestone) ?? null;
  if (p.action === "conversation") return conversationTask(ctx, q);
  if (p.action === "check_in" && p.milestone) return checkInTask(ctx, q, p.milestone);
  return null;
}

/**
 * Why a stored "Return this missed call" item's call log no longer counts
 * (see dedupeActivities), or null when that isn't why it's gone.
 */
export function removedCallReason(ctx: MetricContext, key: string): string | null {
  const p = parseTaskKey(key);
  if (!p || p.kind !== "call" || ctx.provisionalCallIds.has(p.id)) return null;
  switch (ctx.removedCallLegs.get(p.id)) {
    case "answered_elsewhere":
      return "Not counted as a missed call: another leg of the same call (same session id) was answered or went to voicemail.";
    case "unanswered_repeat":
      return "Nobody answered this call and it rang several people; it counts once, as another person's missed call.";
    case "copy":
      return "Another log of the same call for the same person counts instead.";
    default:
      return null;
  }
}

/** A "Return this call" item needed only if its log is a separate call (see MetricContext.provisionalCallIds): listed, never scored. */
export function isProvisionalCallback(ctx: MetricContext, key: string): boolean {
  const p = parseTaskKey(key);
  return !!p && p.kind === "call" && p.action === "return_call" && ctx.provisionalCallIds.has(p.id);
}

/**
 * Genuine activity on a task's customer records, oldest first: for showing
 * the latest contact and anything recorded after a hand-checked completion.
 */
export function taskActivity(ctx: MetricContext, key: string): Activity[] {
  const p = parseTaskKey(key);
  if (!p) return [];
  const now = ctx.asOf.getTime();
  let acts: Activity[] = [];
  if (p.kind === "lead") {
    const lead = ctx.leadById.get(p.id);
    if (lead) acts = ctx.activitiesFor(ctx.leadRelationKeys(lead));
  } else if (p.kind === "opp") {
    const q = ctx.quotedOpps.find((x) => x.opp.id === p.id);
    if (q) acts = ctx.activitiesFor(q.relationKeys);
  } else {
    const c = ctx.calls.find((x) => x.id === p.id);
    if (c) {
      const keys = [
        ...[c.opportunityId && `opp:${c.opportunityId}`, c.leadId && `lead:${c.leadId}`, c.contactId && `contact:${c.contactId}`, c.accountId && `account:${c.accountId}`].filter(
          (k): k is string => Boolean(k),
        ),
        ...ctx.phoneLinks(c),
      ];
      const sameNumber = c.phoneNumber ? ctx.calls.filter((x) => x.phoneNumber === c.phoneNumber) : [];
      acts = [...(keys.length ? ctx.activitiesFor(keys) : []), ...sameNumber];
    }
  }
  const seen = new Set<string>();
  return acts
    .filter((a) => a.occurredAt.getTime() <= now && genuine(a) && !seen.has(a.id) && (seen.add(a.id), true))
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
}
