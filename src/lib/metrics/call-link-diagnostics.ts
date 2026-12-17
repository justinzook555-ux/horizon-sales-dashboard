import type { Activity, Lead, Opportunity } from "@/lib/domain/types";
import { normalizePhone } from "@/lib/phone";
import type { DateRange } from "@/lib/time/ranges";
import { inRange, type Scope } from "./common";
import { repsForVolume, type MetricContext } from "./context";
import { MAX_CUSTOMERS_PER_NUMBER, isAttached } from "./phone-match";

/**
 * Why outbound calls are "not linked" on Data checks.
 *
 * Data checks counts the outbound call logs in a period three ways: attached
 * in Salesforce, matched by phone number (lib/metrics/phone-match.ts), and
 * not linked. This sorts every "not linked" log into exactly one cause, in
 * the order below, using only the records the dashboard already has. It
 * changes no link and no figure: it only explains the third number.
 *
 * The totals are counted exactly as Data checks counts them (reps' own call
 * logs in the period, automated and administrative ones left out, before
 * duplicate logs are removed), so they agree with it.
 *
 * Two causes one might expect are not here because the data rules them out:
 * - A number on a converted lead is already followed to the account, contact
 *   and opportunity the lead became (phone-match.ts, leadOwner), so it is
 *   matched, never left unlinked.
 * - "Internal number" (a rep's or the office's own line): the dashboard has
 *   no phone numbers for reps, so such calls show as "not found".
 */

export type UnlinkedCallCause =
  | "duplicate_copy"
  | "hand_logged_no_number"
  | "no_number"
  | "unusable_number"
  | "shared_number"
  | "number_on_attached_call"
  | "number_on_attached_calls_several_customers"
  | "not_found"
  | "unexplained";

/**
 * What can be done about a cause.
 * - count_only: not a separate unlinked call; only the Data checks count is affected.
 * - fix_in_salesforce: has to be put right in Salesforce or RingCentral.
 * - needs_approval: could be linked from data the dashboard already has, but only under a new rule the owner approves.
 * - never_link: ambiguous; must never be linked automatically.
 * - none: nothing the dashboard can do.
 */
export type UnlinkedCallRemedy = "count_only" | "fix_in_salesforce" | "needs_approval" | "never_link" | "none";

export interface UnlinkedCauseInfo {
  label: string;
  explanation: string;
  remedy: UnlinkedCallRemedy;
}

/** Every cause, in the order a call is tested against them (the first that fits wins). */
export const UNLINKED_CALL_CAUSES: readonly UnlinkedCallCause[] = [
  "duplicate_copy",
  "hand_logged_no_number",
  "no_number",
  "unusable_number",
  "shared_number",
  "number_on_attached_call",
  "number_on_attached_calls_several_customers",
  "not_found",
  "unexplained",
];

export const UNLINKED_CAUSE_INFO: Record<UnlinkedCallCause, UnlinkedCauseInfo> = {
  duplicate_copy: {
    label: "Second copy of a call",
    explanation:
      "The same call was logged more than once. Every figure uses one copy of each call (see \"Duplicate call logs removed\"), which is counted under its own heading here, so this log isn't a separate call. Data checks counts every log, so it shows up there as not linked.",
    remedy: "count_only",
  },
  hand_logged_no_number: {
    label: "Logged by hand, with no record or number",
    explanation:
      "Looks like a call logged with Salesforce's Log a Call (no call id, length or number) without choosing a lead, contact or opportunity. Only the rep knows who it was with.",
    remedy: "fix_in_salesforce",
  },
  no_number: {
    label: "No phone number on the call",
    explanation:
      "The call log has no usable number. The sync keeps only valid 10-digit numbers, so this also covers numbers that were mistyped, international or an extension only, and calls whose number field is empty in Salesforce.",
    remedy: "fix_in_salesforce",
  },
  unusable_number: {
    label: "Number isn't a usable 10-digit number",
    explanation:
      "The number is too short, international, or not a valid US or Canadian number, so it can't be compared. (Synced calls normally show these as \"No phone number\", because the sync drops such numbers.)",
    remedy: "none",
  },
  shared_number: {
    label: `Number on more than ${MAX_CUSTOMERS_PER_NUMBER} customers`,
    explanation:
      "An office switchboard, a builder's line or a number typed on many leads. Too uncertain to pick a customer, so it is deliberately not linked.",
    remedy: "never_link",
  },
  number_on_attached_call: {
    label: "Number seen on another call attached to one customer",
    explanation:
      "The number isn't in any lead or customer phone field the dashboard reads, but other calls with this number were attached in Salesforce to one customer. It could be linked under a new rule, if approved.",
    remedy: "needs_approval",
  },
  number_on_attached_calls_several_customers: {
    label: "Number seen on calls attached to several customers",
    explanation: "Other calls with this number were attached to different customers, so there is no way to tell which one this call was with.",
    remedy: "never_link",
  },
  not_found: {
    label: "Number not on any lead or customer",
    explanation:
      "Not on a lead's phone fields, an opportunity's account or contact phone fields, or any attached call. The customer's number may be missing or different in Salesforce, the lead may be older than the leads the dashboard reads, or the call wasn't to a customer (a supplier, a colleague, a personal call).",
    remedy: "fix_in_salesforce",
  },
  unexplained: {
    label: "Not explained",
    explanation: "Should always be 0. Anything here means phone matching and this check disagree; report it.",
    remedy: "none",
  },
};

export const EXAMPLES_PER_CAUSE = 5;

export interface UnlinkedCauseCount extends UnlinkedCauseInfo {
  cause: UnlinkedCallCause;
  /** Call logs with this cause. */
  count: number;
  /** Different phone numbers among them (0 when the calls have no usable number). */
  distinctNumbers: number;
  /** Up to EXAMPLES_PER_CAUSE call (Salesforce Task) ids, newest first. Ids only: no names or numbers. */
  exampleCallIds: string[];
}

export interface CallLinkDiagnostics {
  /** Counted exactly as Data checks counts outbound calls: direct + phoneMatched + unlinked = outbound. */
  totals: {
    outbound: number;
    /** Attached in Salesforce to a lead, contact, account or opportunity. */
    direct: number;
    /** Nothing attached; linked by the number dialed. */
    phoneMatched: number;
    /** Neither. */
    unlinked: number;
  };
  /** Every cause in test order (zeros included); the counts add up to totals.unlinked. */
  causes: UnlinkedCauseCount[];
  /** Phone-matched calls whose number is on 2 to MAX_CUSTOMERS_PER_NUMBER customers: linked to all of them. */
  phoneMatchedToSeveralCustomers: number;
  /**
   * Calls attached in Salesforce (counted in totals.direct) to only an
   * account or contact, with no lead or opportunity; and those whose account
   * and contact no lead or opportunity the dashboard has points to, so they
   * count toward no lead or quote.
   */
  attachedOnlyToAccountOrContact: { count: number; reachingNoLeadOrOpportunity: number; exampleCallIds: string[] };
  /** False until lead or customer phone numbers have been read: then every number shows as "not found". */
  customerPhonesLoaded: boolean;
}

// ---------------------------------------------------------------------------

/** The outbound call logs Data checks counts for these reps and dates (not de-duplicated). */
export function outboundCallLogs(ctx: MetricContext, scope: Scope, range: Pick<DateRange, "start" | "end">): Activity[] {
  const onRoster = new Set(ctx.reps.map((r) => r.id));
  const reps = new Set(repsForVolume(ctx, scope).filter((id) => onRoster.has(id)));
  return ctx.dataset.activities.filter(
    (a) => a.kind === "call" && a.direction !== "inbound" && reps.has(a.ownerId) && inRange(a.occurredAt, range) && !a.isAutomated && !a.isAdministrative,
  );
}

// The same notion of "one customer" as phone-match.ts: a lead and the account
// or contact it became are one customer, as are an account's opportunities.
const leadCustomer = (l: Lead) =>
  l.convertedAccountId ? `account:${l.convertedAccountId}` : l.convertedContactId ? `contact:${l.convertedContactId}` : `lead:${l.id}`;
const oppCustomer = (o: Opportunity) => (o.accountId ? `account:${o.accountId}` : o.contactId ? `contact:${o.contactId}` : `opp:${o.id}`);

function addTo(index: Map<string, Set<string>>, phone: unknown, customer: string) {
  const p = normalizePhone(phone);
  if (!p) return;
  const set = index.get(p);
  if (set) set.add(customer);
  else index.set(p, new Set([customer]));
}

/** Customers per number, from the same phone fields and records phone matching uses. */
function customersByNumber(leads: Lead[], opportunities: Opportunity[]): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();
  for (const l of leads) for (const p of l.phones ?? []) addTo(index, p, leadCustomer(l));
  for (const o of opportunities) for (const p of o.phones ?? []) addTo(index, p, oppCustomer(o));
  return index;
}

/** The customer a call attached in Salesforce belongs to. */
function attachedCustomer(ctx: MetricContext, a: Activity): string {
  const opp = a.opportunityId ? ctx.oppById.get(a.opportunityId) : undefined;
  const lead = a.leadId ? ctx.leadById.get(a.leadId) : undefined;
  const account = a.accountId ?? opp?.accountId ?? lead?.convertedAccountId;
  if (account) return `account:${account}`;
  const contact = a.contactId ?? opp?.contactId ?? lead?.convertedContactId;
  if (contact) return `contact:${contact}`;
  return a.opportunityId ? `opp:${a.opportunityId}` : `lead:${a.leadId}`;
}

/** Customers per number, from calls attached in Salesforce (any rep, direction or date the dashboard has). */
function customersSeenOnAttachedCalls(ctx: MetricContext): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();
  for (const a of ctx.dataset.activities) {
    if (a.kind === "call" && isAttached(a)) addTo(index, a.phoneNumber, attachedCustomer(ctx, a));
  }
  return index;
}

/** A call logged by hand (Log a Call): no call id, length or number, and no result from the phone system. */
const looksHandLogged = (a: Activity) =>
  a.source === "salesforce_task" && !a.callKey && a.durationSeconds === null && (a.result === null || a.result === "unknown");

const hasText = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== "";

export interface UnlinkedCall {
  id: string;
  cause: UnlinkedCallCause;
  /** The call's number as 10 digits, when it has a usable one. */
  number: string | null;
  occurredAt: Date;
}

interface Indexes {
  keptById: Map<string, Activity>;
  byNumber: Map<string, Set<string>>;
  seenOnAttached: Map<string, Set<string>>;
}

function indexes(ctx: MetricContext): Indexes {
  return {
    // ctx.calls holds the de-duplicated calls of every rep on the roster.
    keptById: new Map(ctx.calls.map((c) => [c.id, c])),
    byNumber: customersByNumber(ctx.dataset.leads, ctx.dataset.opportunities),
    seenOnAttached: customersSeenOnAttachedCalls(ctx),
  };
}

function causeOf(a: Activity, ix: Indexes): { cause: UnlinkedCallCause; number: string | null } {
  const p = normalizePhone(a.phoneNumber);
  const kept = ix.keptById.get(a.id);
  // De-duplication drops this log for another copy of the same call. (A copy
  // with nothing attached never wins over one with a record attached, so a
  // kept copy is attached only if this log is: anything else is unexplained.)
  if (!kept) return { cause: "duplicate_copy", number: p };
  if (isAttached(kept)) return { cause: "unexplained", number: p };
  if (!p) {
    if (hasText(a.phoneNumber)) return { cause: "unusable_number", number: null };
    return { cause: looksHandLogged(a) ? "hand_logged_no_number" : "no_number", number: null };
  }
  const customers = ix.byNumber.get(p)?.size ?? 0;
  if (customers > MAX_CUSTOMERS_PER_NUMBER) return { cause: "shared_number", number: p };
  // On 1 to MAX customers, phone matching should have linked it.
  if (customers > 0) return { cause: "unexplained", number: p };
  const seen = ix.seenOnAttached.get(p)?.size ?? 0;
  if (seen === 1) return { cause: "number_on_attached_call", number: p };
  if (seen > 1) return { cause: "number_on_attached_calls_several_customers", number: p };
  return { cause: "not_found", number: p };
}

/** Each outbound call log Data checks counts as "not linked", with its one cause. */
export function unlinkedCallCauses(ctx: MetricContext, scope: Scope, range: Pick<DateRange, "start" | "end">): UnlinkedCall[] {
  const ix = indexes(ctx);
  return outboundCallLogs(ctx, scope, range)
    .filter((a) => !isAttached(a) && ctx.phoneLinks(a).length === 0)
    .map((a) => ({ id: a.id, occurredAt: a.occurredAt, ...causeOf(a, ix) }));
}

const newestFirst = (a: { id: string; occurredAt: Date }, b: { id: string; occurredAt: Date }) =>
  b.occurredAt.getTime() - a.occurredAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Why the period's outbound calls that Data checks shows as "not linked"
 * weren't linked, with totals that reconcile with Data checks. Reads only;
 * nothing is linked or changed.
 */
export function diagnoseUnlinkedCalls(ctx: MetricContext, scope: Scope, range: Pick<DateRange, "start" | "end">): CallLinkDiagnostics {
  const logs = outboundCallLogs(ctx, scope, range);
  const ix = indexes(ctx);

  let direct = 0;
  let phoneMatched = 0;
  let phoneMatchedToSeveralCustomers = 0;
  const unlinked: UnlinkedCall[] = [];
  const onlyAccountOrContact: Activity[] = [];
  const reachingNothing: Activity[] = [];

  // Records a lead or opportunity points to: a call attached to one of them reaches that lead or quote.
  const reachable = new Set<string>();
  for (const l of ctx.dataset.leads) {
    if (l.convertedAccountId) reachable.add(`account:${l.convertedAccountId}`);
    if (l.convertedContactId) reachable.add(`contact:${l.convertedContactId}`);
  }
  for (const o of ctx.dataset.opportunities) {
    if (o.accountId) reachable.add(`account:${o.accountId}`);
    if (o.contactId) reachable.add(`contact:${o.contactId}`);
  }

  for (const a of logs) {
    if (isAttached(a)) {
      direct++;
      if (!a.leadId && !a.opportunityId) {
        onlyAccountOrContact.push(a);
        const keys = [a.accountId ? `account:${a.accountId}` : null, a.contactId ? `contact:${a.contactId}` : null];
        if (!keys.some((k) => k !== null && reachable.has(k))) reachingNothing.push(a);
      }
    } else if (ctx.phoneLinks(a).length > 0) {
      phoneMatched++;
      const p = normalizePhone(a.phoneNumber);
      if (p && (ix.byNumber.get(p)?.size ?? 0) > 1) phoneMatchedToSeveralCustomers++;
    } else {
      unlinked.push({ id: a.id, occurredAt: a.occurredAt, ...causeOf(a, ix) });
    }
  }

  const causes = UNLINKED_CALL_CAUSES.map((cause): UnlinkedCauseCount => {
    const these = unlinked.filter((u) => u.cause === cause).sort(newestFirst);
    return {
      cause,
      ...UNLINKED_CAUSE_INFO[cause],
      count: these.length,
      distinctNumbers: new Set(these.map((u) => u.number).filter((n) => n !== null)).size,
      exampleCallIds: these.slice(0, EXAMPLES_PER_CAUSE).map((u) => u.id),
    };
  });

  return {
    totals: { outbound: logs.length, direct, phoneMatched, unlinked: unlinked.length },
    causes,
    phoneMatchedToSeveralCustomers,
    attachedOnlyToAccountOrContact: {
      count: onlyAccountOrContact.length,
      reachingNoLeadOrOpportunity: reachingNothing.length,
      exampleCallIds: [...reachingNothing].sort(newestFirst).slice(0, EXAMPLES_PER_CAUSE).map((a) => a.id),
    },
    customerPhonesLoaded:
      ctx.dataset.leads.some((l) => (l.phones?.length ?? 0) > 0) || ctx.dataset.opportunities.some((o) => (o.phones?.length ?? 0) > 0),
  };
}
