import type { ChecklistOutcome } from "@/lib/data/checklist-types";
import type { BusinessRules } from "@/lib/config/business-rules";
import type { Activity, Dataset, Lead, Opportunity, Quote, SaleTransaction, SalesRep } from "@/lib/domain/types";
import { calendarFromRules, dateKeyInTz, startOfDayInTz, type BusinessCalendar } from "@/lib/time/calendar";
import { CALL_LOG_READINGS, type Scope } from "./common";
import { normalizePhone } from "@/lib/phone";
import { matchCallsByPhone, type PhoneMatchStats } from "./phone-match";

/**
 * Everything the metric functions need, pre-processed once per request:
 * excluded reps removed, quote revisions grouped per opportunity, call logs
 * de-duplicated, invoices grouped into deals, and an index for finding the
 * activities related to a lead or opportunity.
 */

export interface QuotedOpportunity {
  opp: Opportunity;
  /**
   * Every quote version sent for the opportunity, oldest first. When quote
   * PDFs are read, these are the PDFs saved up to the day of the sale (the
   * quote record still supplies the amount); otherwise the quote records.
   */
  quotes: Quote[];
  /** When the first quote was sent (or created, if send time is not recorded). */
  firstQuoteAt: Date;
  /** When each version was sent: firstQuoteAt, then each revision. Same length as quotes. */
  sentTimes: Date[];
  /** Quoted value per the configured revision basis; null if no revision has an amount. */
  amount: number | null;
  ownerId: string;
  productLine: string | null;
  /** Earliest known start of the customer relationship (lead or opportunity creation). */
  originAt: Date;
  relationKeys: string[];
  /** Name shown in tables: account name, else opportunity name. */
  displayName: string;
  /** From the 3-D builder: the opportunity or the lead it came from is marked. */
  is3d: boolean;
}

export interface Deal {
  key: string;
  repId: string;
  /** Date of the earliest transaction in the deal. */
  date: Date;
  amount: number;
  customerName: string | null;
  productLine: string | null;
  opportunityId: string | null;
  transactionCount: number;
}

export interface DataQuality {
  leadsWithoutProductLine: number;
  quotedOppsWithoutProductLine: number;
  quotedOppsWithoutAmount: number;
  callsWithUnknownResult: number;
  callsWithoutDuration: number;
  /** Copies of the same call leg left out (counted once). */
  duplicateCallsRemoved: number;
  /** Legs of a call answered on another phone, and repeat rings of a call nobody answered, left out. */
  routedCallLegsRemoved: number;
  /** Calls with more than one log for the same person and direction: one leg logged twice, or separate legs (the data can't tell). Counted once; see callsAsSeparateLegs. */
  ambiguousCallCopies: number;
  /** Calls whose logs name different records: no links were combined (see dedupeActivities). */
  callsWithConflictingLinks: number;
  /** Missed legs (by included reps) of calls that reached several logs: counted or left out only by the unproven session rule (see routedMissedLegs). */
  missedLegsByAssumption: number;
  /** Unanswered calls that rang two or more people: one missed call kept, whose is uncertain. */
  unansweredCallsRingingSeveral: number;
  /** Missed logs with no call session id beside an answered or voicemail log from the same caller that may be the same call (see mayBeSameCall): answered elsewhere, or a separate missed call. Also in missedLegsByAssumption. */
  missedWithoutSessionBesideAnswered: number;
  quoteRevisionsGrouped: number;
  transactionsGroupedIntoDeals: number;
  recordsOwnedByNonRoster: number;
}

export interface MetricContext {
  rules: BusinessRules;
  cal: BusinessCalendar;
  asOf: Date;
  /** Reps included in reporting: active and not excluded. */
  reps: SalesRep[];
  repById: Map<string, SalesRep>;
  /** Start of RingCentral call coverage. Earlier periods have no call data. */
  callsFrom: Date;
  dataset: Dataset;
  leads: Lead[];
  leadById: Map<string, Lead>;
  oppById: Map<string, Opportunity>;
  quotedOpps: QuotedOpportunity[];
  /** De-duplicated calls made/received by included reps. */
  calls: Activity[];
  /**
   * The same calls read the other way: every log its own leg (no copies).
   * The stored data can't tell one leg logged twice from two legs on the
   * same person's phone, so figures that differ between the two readings
   * aren't scored (see lib/metrics/scorecard.ts). Same array as calls when
   * no call has more than one log for one person.
   */
  callsAsSeparateLegs: Activity[];
  /**
   * The fewest calls any plausible reading counts: calls (one log per leg)
   * without any missed leg of a call that reached several logs, since a
   * shared session id and an answered or voicemail leg don't prove a missed
   * leg was answered elsewhere, nor which rep an unanswered call's one
   * missed call belongs to. Same array as calls when no such leg exists.
   */
  callsLow: Activity[];
  /** The most: every log by an included rep counted (separate legs, nothing left out). Same array as calls when nothing is uncertain. */
  callsHigh: Activity[];
  /** Per rep: when calls counted in callsHigh but not callsLow happened (ms), to tell which periods the uncertainty touches. */
  callReadingDiffs: Map<string, number[]>;
  /**
   * Inbound missed/voicemail logs whose call back is listed as "check first"
   * and not scored: needed only if one person's logs are separate legs, or
   * the one missed leg kept for an unanswered call that rang several people
   * (the data can't tell whose call to return).
   */
  provisionalCallIds: Set<string>;
  /**
   * Call logs no figure counts whose call back is listed "check first" (and
   * in provisionalCallIds): a log counted only if one person's logs are
   * separate legs; and, for a call whose session also had a leg answered or
   * sent to voicemail with no call-back item listed for it, the missed leg
   * the session rule would pick (most links, then id), since a shared
   * session id doesn't prove that missed leg wasn't a separate call.
   */
  checkFirstCalls: Activity[];
  /**
   * Per rep, when (ms) an incoming call happened that needs a call back
   * under some reading but isn't a definite item as shown: the check-first
   * calls, the shared unanswered calls' kept legs, and the other missed legs
   * the session rule left out (whose own item, if they were separate calls,
   * isn't listed because another item covers the call). Their rep's
   * Action items rate could differ by reading (see lib/metrics/action-items.ts).
   */
  callbackReadingDiffs: Map<string, { id: string; at: number }[]>;
  /**
   * Inbound missed logs counted as missed calls that another phone may have
   * answered (or sent to voicemail): an answered or voicemail log from the
   * same caller that may be the same call, where session ids can't tell (one
   * or both logs have none). Each with the nearest such log. Listed "check
   * first" (in provisionalCallIds): answered elsewhere if one call, owed a
   * call back if separate.
   */
  answeredNearbyWithoutSession: Map<string, Activity>;
  /**
   * True when a record (its relation keys, and the phone numbers of it and
   * its linked lead/opportunity) could gain or lose call evidence depending
   * on how uncertain call logs are read: one of those logs names it or calls
   * one of its numbers. A record no such log touches has the same calls
   * under every reading. See lib/metrics/scorecard.ts.
   */
  touchedByUncertainCalls(keys: string[], phones: (string[] | undefined)[], anyCall?: boolean): boolean;
  /** The ids of uncertain call logs (DedupedActivities.uncertainLogs and routedMissedLegs, and the shared unanswered calls' kept legs). */
  uncertainCallIds: Set<string>;
  /** Call logs left out of every figure, by id, with why (see dedupeActivities). */
  removedCallLegs: Map<string, RemovedCallLeg>;
  deals: Deal[];
  dataQuality: DataQuality;
  activitiesFor(keys: string[]): Activity[];
  leadRelationKeys(lead: Lead): string[];
  /** Records a call with nothing attached in Salesforce was linked to by its phone number (empty if none). */
  phoneLinks(a: Activity): string[];
  /**
   * The records a call back logged on proves this call was returned: those
   * attached to it in Salesforce, and those its number matched when it
   * matched one customer only. A number several customers share says who
   * may have called, not who did, so a call back logged on one of them
   * doesn't prove it (a call back to the number itself does, unless it is
   * logged on another customer's records: see returnProof).
   */
  returnKeys(a: Activity): string[];
  /**
   * Whether two sets of record keys name the same customer: they share a
   * record, or Salesforce links them (a lead and what it converted into; an
   * opportunity and its lead, contact or account). See customerOfKeys.
   */
  sameCustomer(a: readonly string[], b: readonly string[]): boolean;
  /**
   * A number on more than MAX_CUSTOMERS_PER_NUMBER customers' records (a switchboard, a builder's line, a
   * number typed on many test leads): too common to tell a customer by, so phone matching skips it and a
   * call to it alone proves no call back. False for a number that isn't a usable 10-digit number.
   */
  numberTooCommon(phone: string | null | undefined): boolean;
  /** How calls with nothing attached fared when matched by phone number. */
  phoneMatch: PhoneMatchStats;
  /**
   * The Action Center's stored items, for "Action items done" (lib/metrics/action-items.ts).
   * Absent or null when they couldn't be read: that category then shows "Missing data".
   */
  checklist?: ChecklistOutcome[] | null;
}

export function includedReps(reps: SalesRep[]): SalesRep[] {
  return reps.filter((r) => r.active && !r.excluded);
}

function relKey(kind: "opp" | "lead" | "contact" | "account", id: string | null | undefined): string | null {
  return id ? `${kind}:${id}` : null;
}

export function activityKeys(a: Activity): string[] {
  return [
    relKey("opp", a.opportunityId),
    relKey("lead", a.leadId),
    relKey("contact", a.contactId),
    relKey("account", a.accountId),
  ].filter((k): k is string => k !== null);
}

/** Why a call log is left out of every figure (see dedupeActivities). */
export type RemovedCallLeg =
  /** A second log of the same leg: same session, person and direction (or, without a session id, same person, minute, length and number). */
  | "copy"
  /** Not answered on this phone while another phone in the same call session answered or took a voicemail (RingCentral's "Stopped"). */
  | "answered_elsewhere"
  /** Another person's unanswered ring of a call nobody answered: the call counts once, as one missed call. */
  | "unanswered_repeat";

export interface DedupedActivities {
  kept: Activity[];
  /** Every call log left out (copies + legs of a call handled by another phone). */
  removed: number;
  /** Copies of the same call leg. */
  copiesRemoved: number;
  /** Legs of a call session that were not this person's call to count (see RemovedCallLeg). */
  routedLegsRemoved: number;
  /** Each left-out call log by id, with why. */
  removedLegs: Map<string, RemovedCallLeg>;
  /**
   * Calls with more than one log for the same person and direction (same
   * session id, or without one the same minute, length and number) where it
   * matters: counted once here, but they may be separate legs (e.g.
   * transferred back), and reading them so would change what is counted or
   * linked. Neither the same outcome and length nor different ones prove
   * which. Groups that come out the same either way (e.g. one phone Stopped,
   * another answered) aren't counted.
   */
  ambiguousCopies: number;
  /** Calls whose logs are linked to different records (another lead/contact, opportunity or account): no links were combined. */
  conflictingLinks: number;
  /**
   * Logs whose reading can change what counts as evidence: every log of a
   * call counted in ambiguousCopies (all legs of its session), and each
   * outbound leg in routedMissedLegs with its session's legs from the same
   * number (whose links it may take).
   */
  uncertainLogs: Activity[];
  /**
   * Missed legs (with an owner) of a call that reached several logs: left
   * out or counted by the session rule, which rests on unproven meanings (a
   * shared session id is one call; a missed leg beside an answered or
   * voicemail leg was answered elsewhere; an unanswered call's missed call is
   * the best-linked leg's). Each could count or not.
   */
  routedMissedLegs: Activity[];
  /** Ids of the missed leg kept for an unanswered call that rang two or more people: whose call to return is uncertain. */
  sharedUnansweredKept: string[];
}

const RESULT_RANK: Record<string, number> = { connected: 0, voicemail: 1, missed: 2, unknown: 3 };
const resultRank = (a: Activity) => RESULT_RANK[a.result ?? "unknown"] ?? 3;

/** Which of two logs of the same leg to keep: a known outcome first (answered best), then the better-linked one, then the lower id. */
function betterLog(a: Activity, b: Activity): number {
  return resultRank(a) - resultRank(b) || activityKeys(b).length - activityKeys(a).length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Which customer a record belongs to, from the links Salesforce stores between records: a lead and the
 * opportunity, contact and account it was converted into (Lead.ConvertedOpportunityId, ConvertedContactId,
 * ConvertedAccountId), and an opportunity's lead, contact and account. Records joined by such a link, directly
 * or through others, are one customer. A record with no such link, or not in the data, has no customer
 * (undefined): nothing shows it is the same customer as another record.
 */
export function customerOfKeys(leads: readonly Lead[], opportunities: readonly Opportunity[]): (key: string) => string | undefined {
  // Built on first use: most data never needs it (only logs of one call naming different records do).
  let parent: Map<string, string> | null = null;
  const build = (): Map<string, string> => {
    parent = new Map<string, string>();
    for (const l of leads) join([relKey("lead", l.id), relKey("opp", l.convertedOpportunityId), relKey("contact", l.convertedContactId), relKey("account", l.convertedAccountId)]);
    for (const o of opportunities) join([relKey("opp", o.id), relKey("lead", o.leadId), relKey("contact", o.contactId), relKey("account", o.accountId)]);
    return parent;
  };
  const find = (p: Map<string, string>, k: string): string => {
    let r = k;
    while (p.get(r) !== r) r = p.get(r)!;
    let x = k;
    while (x !== r) {
      const next = p.get(x)!;
      p.set(x, r);
      x = next;
    }
    return r;
  };
  const join = (keys: (string | null)[]) => {
    const p = parent!;
    const ks = keys.filter((k): k is string => k !== null);
    if (ks.length < 2) return;
    for (const k of ks) if (!p.has(k)) p.set(k, k);
    const root = find(p, ks[0]);
    for (const k of ks.slice(1)) {
      const r = find(p, k);
      if (r !== root) p.set(r, root);
    }
  };
  return (key) => {
    const p = parent ?? build();
    return p.has(key) ? find(p, key) : undefined;
  };
}

/**
 * Two logs that both name records, where neither's records include all of the other's (e.g. two leads, or a
 * lead and an opportunity), unless every record either names is known to be the same customer (customerOf).
 */
function linksConflict(a: Activity, b: Activity, customerOf?: (key: string) => string | undefined): boolean {
  const x = activityKeys(a);
  const y = activityKeys(b);
  if (!x.length || !y.length) return false;
  if (!x.every((k) => y.includes(k)) && !y.every((k) => x.includes(k))) {
    if (!customerOf) return true;
    const roots = new Set([...x, ...y].map(customerOf));
    return roots.size !== 1 || roots.has(undefined);
  }
  return false;
}

/**
 * The links a kept call log counts with. When the logs of the call agree (each one's records include, or are
 * included in, every other's, or every record they name is known to be one customer: see customerOfKeys), the
 * kept log keeps its own links and takes each missing one (lead, opportunity, contact, account) from the
 * others, in order: e.g. one call logged on a lead and again on the opportunity that lead became counts for
 * both. When they name records not known to be one customer, each keeps its own and nothing is combined, so
 * one call is never joined to two customers' records.
 */
function linksFrom(a: Activity, donors: Activity[], customerOf?: (key: string) => string | undefined): { log: Activity; conflict: boolean } {
  const all = [a, ...donors.filter((d) => activityKeys(d).length > 0)];
  const conflict = all.some((x, i) => all.slice(i + 1).some((y) => linksConflict(x, y, customerOf)));
  if (conflict || all.length === 1) return { log: a, conflict };
  const pick = <K extends "leadId" | "opportunityId" | "contactId" | "accountId">(k: K) => all.find((x) => x[k])?.[k] ?? null;
  const log = { ...a, leadId: pick("leadId"), opportunityId: pick("opportunityId"), contactId: pick("contactId"), accountId: pick("accountId") };
  const same = log.leadId === a.leadId && log.opportunityId === a.opportunityId && log.contactId === a.contactId && log.accountId === a.accountId;
  return { log: same ? a : log, conflict };
}

/**
 * How to read logs that may be copies of one leg. Default: every group of
 * logs one person has in one call is one leg logged several times.
 * separateLegs: every log is its own leg. separate: per group (by its copy
 * key), for checking each mix of readings.
 */
export interface DedupeReading {
  separateLegs?: boolean;
  separate?: (groupKey: string) => boolean;
  /** No leg of a session is left out (the session rule not applied). */
  keepAllLegs?: boolean;
  /** Which customer a record belongs to (see customerOfKeys), so logs naming one customer's records combine their links. */
  customerOf?: (key: string) => string | undefined;
}

/** Logs with the same key may be one leg logged several times: same session id, person and direction, or without a session id the same minute, length and number. */
export function copyGroupKey(a: Activity): string {
  return a.callKey
    ? `ck:${a.callKey}|${a.ownerId}|${a.direction}`
    : `cmp:${a.ownerId}|${a.direction}|${Math.floor(a.occurredAt.getTime() / 60000)}|${a.durationSeconds ?? ""}|${a.phoneNumber ?? ""}`;
}

/** What a call's kept logs say, for telling whether two readings differ. */
function keptSignature(kept: Activity[]): string {
  return kept
    .filter((a) => a.kind === "call")
    .map((a) => `${a.id}:${a.result ?? ""}:${[...activityKeys(a)].sort().join(",")}`)
    .sort()
    .join("|");
}

/** Mixes of readings checked per call session; more groups than this in one call are treated as unsettled. */
const MAX_GROUPS_TO_SETTLE = 4;

/**
 * Removes call logs that would count one piece of work twice, or count work
 * that was not the person's. Which logs are kept doesn't depend on the order
 * the logs are read in; the result lists them in that order (see below).
 *
 * Assumption (not proven by the data): RingCentral logs a call once per
 * phone it reached, each leg its own Salesforce task, and the field mapped as
 * the session id (Call Object Identifier at Horizon) is shared by the legs of
 * one call and only by them. One example checked in Salesforce (18 Dec) fits:
 * two people's legs with the same Call Object Identifier and different
 * CALL_UNIQUE_ID values. RingCentral's admin guide calls CALL_UNIQUE_ID the
 * app's id for the call log ticket; it doesn't define legs or sessions, and
 * the dashboard doesn't store it. On that assumption:
 *
 * 1. Copies: logs with the same session id, person and direction are one
 *    leg logged twice (e.g. a re-sync, or once per related record). Without
 *    a session id, logs by the same person in the same direction, starting
 *    in the same minute, with the same length and number, are copies. One
 *    is kept: a known outcome first, then the better-linked, then the lower id.
 *    Separate legs on the same person's phone in one call (e.g. a call
 *    transferred back) look the same as copies: neither matching nor
 *    different outcomes and lengths prove which. They are counted once here,
 *    and counted in ambiguousCopies; with separateLegs every log is its own
 *    leg (the other reading), which buildContext keeps alongside.
 * 2. Different people's legs of one session are different legs, kept apart,
 *    except legs that were not answered (outcome "missed", which includes
 *    RingCentral's "Stopped", defined by RingCentral as "the attempt stopped
 *    because the call was answered by another phone"):
 *    - when another leg of the session was answered or took a voicemail,
 *      they are left out: the call was handled on another phone, so they
 *      are not missed calls, calls back, or calls by that person;
 *    - when nothing in the session was answered and nobody took a
 *      voicemail, the call counts once: one missed leg is kept (the log
 *      with the most links of its own, then the lower id, so both readings
 *      keep the same one).
 *    Answered legs, voicemails and legs with an outcome the mapping doesn't
 *    recognise are always kept, so an answered transfer or a voicemail left
 *    for a second person is never lost. A log with no owner never removes
 *    another leg (nothing shows who, if anyone, answered) and counts for
 *    nobody.
 *
 * Links (see linksFrom) come from one log only: the kept log's own, or the
 * fuller set of a copy or of a leg of the same session with the same
 * customer number when that set includes everything the others name (an
 * internal leg, e.g. a call to the office line, never lends a customer's leg
 * its links). When the logs name different records, each keeps its own and
 * the call is counted in conflictingLinks.
 */
export function dedupeActivities(activities: Activity[], opts: DedupeReading = {}): DedupedActivities {
  const removedLegs = new Map<string, RemovedCallLeg>();
  const isCall = (a: Activity) => a.kind === "call";
  // The tie-break for an unanswered call uses each log's own links, so both readings keep the same log
  // (worked out on first use: only calls with several missed legs need it).
  let ownLinks: Map<string, number> | null = null;
  const own = (id: string) => (ownLinks ??= new Map(activities.filter(isCall).map((a) => [a.id, activityKeys(a).length]))).get(id) ?? 0;
  const byOwnLinks = (a: Activity, b: Activity) => own(b.id) - own(a.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  // 1. Copies of the same leg.
  const copyGroups = new Map<string, Activity[]>();
  for (const a of activities) {
    if (!isCall(a)) continue;
    const base = copyGroupKey(a);
    const key = opts.separateLegs || opts.separate?.(base) ? `id:${a.id}` : base;
    const list = copyGroups.get(key);
    if (list) list.push(a);
    else copyGroups.set(key, [a]);
  }
  const legs: Activity[] = [];
  const conflicted = new Set<string>();
  for (const group of copyGroups.values()) {
    // One log: nothing to choose between or combine (as linksFrom with no others).
    if (group.length === 1) {
      legs.push(group[0]);
      continue;
    }
    const sorted = [...group].sort(betterLog);
    for (const x of sorted.slice(1)) removedLegs.set(x.id, "copy");
    const { log, conflict } = linksFrom(sorted[0], sorted.slice(1), opts.customerOf);
    if (conflict) conflicted.add(log.id);
    legs.push(log);
  }

  // Which groups matter: reading them as separate legs changes what is kept or linked.
  let ambiguousCopies = 0;
  const uncertainLogs: Activity[] = [];
  const routedMissedLegs: Activity[] = [];
  const sharedSessions = new Set<string>();
  const defaultReading = !opts.separateLegs && !opts.separate && !opts.keepAllLegs;
  if (defaultReading) {
    const byKey = new Map<string, Activity[]>();
    for (const a of activities) {
      if (!isCall(a) || !a.callKey) continue;
      const list = byKey.get(a.callKey);
      if (list) list.push(a);
      else byKey.set(a.callKey, [a]);
    }
    for (const [ck, logs] of byKey) {
      if (logs.length < 2) continue;
      const missed = logs.filter((l) => l.ownerId && l.result === "missed");
      if (!missed.length) continue;
      routedMissedLegs.push(...missed);
      for (const m of missed) {
        if (m.direction !== "outbound") continue;
        const number = normalizePhone(m.phoneNumber);
        uncertainLogs.push(m, ...logs.filter((l) => l.id !== m.id && number !== null && normalizePhone(l.phoneNumber) === number));
      }
      const landed = logs.some((l) => l.ownerId && (l.result === "connected" || l.result === "voicemail"));
      if (!landed && new Set(missed.map((m) => m.ownerId)).size > 1) sharedSessions.add(ck);
    }
  }
  if (defaultReading) {
    const bySession = new Map<string, string[]>();
    for (const [key, group] of copyGroups) {
      if (group.length < 2) continue;
      const ck = group[0].callKey;
      if (!ck) {
        // Without a session id: kept once, or every log kept. Always differs.
        ambiguousCopies++;
        uncertainLogs.push(...group);
        continue;
      }
      const list = bySession.get(ck);
      if (list) list.push(key);
      else bySession.set(ck, [key]);
    }
    if (bySession.size) {
      const sessionLogs = new Map<string, Activity[]>();
      for (const a of activities) {
        if (!isCall(a) || !a.callKey || !bySession.has(a.callKey)) continue;
        const list = sessionLogs.get(a.callKey);
        if (list) list.push(a);
        else sessionLogs.set(a.callKey, [a]);
      }
      for (const [ck, keys] of bySession) {
        const logs = sessionLogs.get(ck)!;
        // Every mix of readings of this call's groups (a call's logs don't affect any other call's).
        let unsettled = keys.length > MAX_GROUPS_TO_SETTLE;
        if (!unsettled) {
          const asCopies = keptSignature(dedupeActivities(logs, { separate: () => false, customerOf: opts.customerOf }).kept);
          for (let mask = 1; mask < 1 << keys.length && !unsettled; mask++) {
            const sep = new Set(keys.filter((_, i) => mask & (1 << i)));
            unsettled = keptSignature(dedupeActivities(logs, { separate: (k) => sep.has(k), customerOf: opts.customerOf }).kept) !== asCopies;
          }
        }
        if (unsettled) {
          ambiguousCopies += keys.length;
          uncertainLogs.push(...logs);
        }
      }
    }
  }

  // 2. Legs of one call session.
  const sessions = new Map<string, Activity[]>();
  const kept = new Map<string, Activity>();
  for (const leg of legs) {
    if (!leg.callKey) {
      kept.set(leg.id, leg);
      continue;
    }
    const list = sessions.get(leg.callKey);
    if (list) list.push(leg);
    else sessions.set(leg.callKey, [leg]);
  }
  for (const session of sessions.values()) {
    if (session.length === 1) {
      kept.set(session[0].id, session[0]);
      continue;
    }
    const owned = (l: Activity) => Boolean(l.ownerId);
    const landed = session.some((l) => owned(l) && (l.result === "connected" || l.result === "voicemail"));
    const missed = session.filter((l) => owned(l) && l.result === "missed").sort(byOwnLinks);
    const stays = session.filter((l) => !owned(l) || l.result !== "missed");
    if (opts.keepAllLegs) stays.push(...missed);
    else if (landed) for (const l of missed) removedLegs.set(l.id, "answered_elsewhere");
    else if (missed.length) {
      stays.push(missed[0]);
      for (const l of missed.slice(1)) removedLegs.set(l.id, "unanswered_repeat");
    }
    // Same caller, same call: a leg with no links may take another leg's, from the same customer number.
    const all = [...session].sort(betterLog);
    for (const l of stays) {
      const number = normalizePhone(l.phoneNumber);
      const donors = number ? all.filter((d) => d.id !== l.id && normalizePhone(d.phoneNumber) === number) : [];
      const { log, conflict } = linksFrom(l, donors, opts.customerOf);
      if (conflict) conflicted.add(log.id);
      kept.set(l.id, log);
    }
  }

  // Every activity keeps its place in the input, a kept log its own place. (Before 21 Dec 2026, calls came
  // after all other activities, each where its first log was.) Uses that need an order sort by time; at the
  // same moment this order stays unless the use breaks the tie (call-back proof takes the lower id first; the last
  // touch shown, the higher: see latestTouch).
  const out: Activity[] = [];
  let copiesRemoved = 0;
  let routedLegsRemoved = 0;
  for (const a of activities) {
    if (!isCall(a)) out.push(a);
    else if (kept.has(a.id)) out.push(kept.get(a.id)!);
  }
  for (const why of removedLegs.values()) {
    if (why === "copy") copiesRemoved++;
    else routedLegsRemoved++;
  }
  const conflictingLinks = [...conflicted].filter((id) => kept.has(id)).length;
  const sharedUnansweredKept = [...kept.values()].filter((l) => l.callKey && sharedSessions.has(l.callKey) && l.result === "missed").map((l) => l.id);
  return {
    kept: out,
    removed: removedLegs.size,
    copiesRemoved,
    routedLegsRemoved,
    removedLegs,
    ambiguousCopies,
    conflictingLinks,
    uncertainLogs: [...new Map(uncertainLogs.map((a) => [a.id, a])).values()],
    routedMissedLegs,
    sharedUnansweredKept,
  };
}

const quotedById = new WeakMap<MetricContext, Map<string, QuotedOpportunity>>();
const rawById = new WeakMap<object, Map<string, Activity>>();

/** A stored activity by id, as synced (before de-duplication). */
export function rawActivity(ctx: MetricContext, id: string): Activity | undefined {
  let byId = rawById.get(ctx.dataset);
  if (!byId) rawById.set(ctx.dataset, (byId = new Map(ctx.dataset.activities.map((a) => [a.id, a]))));
  return byId.get(id);
}

/** Whether a lead (with its converted records and numbers) could gain or lose call evidence by how uncertain call logs are read. */
export function leadTouchedByUncertainCalls(ctx: MetricContext, leadId: string, anyCall = false): boolean {
  if (!ctx.uncertainCallIds.size) return false;
  const lead = ctx.leadById.get(leadId);
  if (!lead) return false;
  const opp = lead.convertedOpportunityId ? ctx.oppById.get(lead.convertedOpportunityId) : undefined;
  return ctx.touchedByUncertainCalls(ctx.leadRelationKeys(lead), [lead.phones, opp?.phones], anyCall);
}

/** Shown with any figure a record of which is touched by uncertain call logs (see leadTouchedByUncertainCalls). */
export const CALL_LOGS_UNCLEAR_NOTE =
  `Provisional: some call logs here can be read more than one way (${CALL_LOG_READINGS}), and a record could count differently depending on which.`;

/** Adds CALL_LOGS_UNCLEAR_NOTE to a figure's coverage note when unclear. */
export function withCallLogsNote<C extends { note: string | null }>(coverage: C, unclear: boolean): C {
  if (!unclear) return coverage;
  return { ...coverage, note: coverage.note ? `${coverage.note} ${CALL_LOGS_UNCLEAR_NOTE}` : CALL_LOGS_UNCLEAR_NOTE };
}

/** The same for an opportunity (with its lead, contact, account and numbers). */
export function oppTouchedByUncertainCalls(ctx: MetricContext, oppId: string, anyCall = false): boolean {
  if (!ctx.uncertainCallIds.size) return false;
  let byId = quotedById.get(ctx);
  if (!byId) quotedById.set(ctx, (byId = new Map(ctx.quotedOpps.map((q) => [q.opp.id, q]))));
  const opp = ctx.oppById.get(oppId);
  const lead = opp?.leadId ? ctx.leadById.get(opp.leadId) : undefined;
  const keys = byId.get(oppId)?.relationKeys ?? [
    `opp:${oppId}`,
    ...[relKey("lead", opp?.leadId), relKey("contact", opp?.contactId), relKey("account", opp?.accountId)].filter((k): k is string => k !== null),
  ];
  return ctx.touchedByUncertainCalls(keys, [opp?.phones, lead?.phones], anyCall);
}

function quoteTime(q: Quote): Date {
  return q.sentAt ?? q.createdAt;
}

/**
 * Which quote versions were sent for one opportunity, and when.
 *
 * Without quote PDFs, every quote record is a version. With PDFs, each PDF
 * saved up to the end of the day the opportunity was won or lost is one
 * version (later PDFs are paperwork, not quotes); the first is dated no
 * later than the quote record, since the quote went out when the record was
 * created. An opportunity whose only PDFs came after the sale falls back to
 * its quote records. Null when nothing counts as a quote.
 */
export function quoteSends(all: Quote[], opp: Pick<Opportunity, "isClosed" | "closedAt">, tz: string): { qs: Quote[]; sentTimes: Date[] } | null {
  const byTime = (a: Quote, b: Quote) => quoteTime(a).getTime() - quoteTime(b).getTime();
  const records = all.filter((q) => !q.isFile).sort(byTime);
  const closeKey = opp.isClosed && opp.closedAt ? dateKeyInTz(opp.closedAt, tz) : null;
  const files = all.filter((q) => q.isFile && (closeKey === null || dateKeyInTz(quoteTime(q), tz) <= closeKey)).sort(byTime);
  const qs = files.length ? files : records;
  if (!qs.length) return null;
  const sentTimes = qs.map(quoteTime);
  if (files.length && records.length && quoteTime(records[0]) < sentTimes[0]) sentTimes[0] = quoteTime(records[0]);
  return { qs, sentTimes };
}

export function groupDeals(sales: SaleTransaction[]): Deal[] {
  const byKey = new Map<string, SaleTransaction[]>();
  for (const s of sales) {
    // Deal keys are scoped by rep so two reps can never collide on a key.
    const k = `${s.repId}::${s.dealKey}`;
    const list = byKey.get(k);
    if (list) list.push(s);
    else byKey.set(k, [s]);
  }
  const deals: Deal[] = [];
  for (const [key, txns] of byKey) {
    txns.sort((a, b) => a.date.getTime() - b.date.getTime());
    const amount = txns.reduce((a, t) => a + t.amount, 0);
    deals.push({
      key,
      repId: txns[0].repId,
      date: txns[0].date,
      amount,
      customerName: txns.find((t) => t.customerName)?.customerName ?? null,
      productLine: txns.find((t) => t.productLine)?.productLine ?? null,
      opportunityId: txns.find((t) => t.opportunityId)?.opportunityId ?? null,
      transactionCount: txns.length,
    });
  }
  // A deal whose transactions net to zero or less (fully credited/voided) is not a sale.
  return deals.filter((d) => d.amount > 0);
}

/**
 * Whether two call logs may be legs of one call. Their call session ids decide when both have one. When one
 * or both have none, logs of one call overlap in time: ones that start in the same minute, or one that
 * starts while the other was still going (its start time plus duration), may be one call. A duration is
 * taken as stored (rcsfl call start time and CallDurationInSeconds); what it measures for a leg that
 * wasn't answered (ringing time, or nothing) isn't confirmed.
 */
export function mayBeSameCall(a: Activity, b: Activity): boolean {
  if (a.callKey && b.callKey) return a.callKey === b.callKey;
  const ta = a.occurredAt.getTime();
  const tb = b.occurredAt.getTime();
  if (Math.floor(ta / 60_000) === Math.floor(tb / 60_000)) return true;
  const [first, second] = ta <= tb ? [a, b] : [b, a];
  return second.occurredAt.getTime() <= first.occurredAt.getTime() + (first.durationSeconds ?? 0) * 1000;
}

/** The caller a call log names: its number, and the records attached to it. */
function callerKeys(a: Activity): string[] {
  const p = normalizePhone(a.phoneNumber);
  return p ? [`tel:${p}`, ...activityKeys(a)] : activityKeys(a);
}

/**
 * Inbound missed logs (with an owner) beside an inbound answered or voicemail log from the same caller that
 * may be the same call, where session ids can't tell (one or both logs have none): answered elsewhere if
 * one call, a missed call if separate.
 */
function missedBesideAnsweredWithoutSession(acts: Activity[]): Map<string, { log: Activity; landed: Activity }> {
  const landed = new Map<string, Activity[]>();
  for (const a of acts) {
    if (a.kind !== "call" || a.direction !== "inbound" || !a.ownerId || (a.result !== "connected" && a.result !== "voicemail")) continue;
    for (const k of callerKeys(a)) {
      const list = landed.get(k);
      if (list) list.push(a);
      else landed.set(k, [a]);
    }
  }
  const out = new Map<string, { log: Activity; landed: Activity }>();
  if (!landed.size) return out;
  for (const a of acts) {
    if (a.kind !== "call" || a.direction !== "inbound" || !a.ownerId || a.result !== "missed") continue;
    const t = a.occurredAt.getTime();
    let best: Activity | null = null;
    for (const k of callerKeys(a)) {
      for (const l of landed.get(k) ?? []) {
        if ((a.callKey && l.callKey) || !mayBeSameCall(a, l)) continue;
        const d = Math.abs(l.occurredAt.getTime() - t);
        const bd = best ? Math.abs(best.occurredAt.getTime() - t) : Infinity;
        if (d < bd || (d === bd && best && l.id < best.id)) best = l;
      }
    }
    if (best) out.set(a.id, { log: a, landed: best });
  }
  return out;
}

export function buildContext(dataset: Dataset, allReps: SalesRep[], rules: BusinessRules, asOf: Date): MetricContext {
  const cal = calendarFromRules(rules);
  const reps = includedReps(allReps);
  const repById = new Map(reps.map((r) => [r.id, r]));
  const callsFrom = startOfDayInTz(rules.callDataAvailableFrom, rules.timezone);

  let nonRoster = 0;

  const leadById = new Map(dataset.leads.map((l) => [l.id, l]));
  const oppById = new Map(dataset.opportunities.map((o) => [o.id, o]));
  const leads = dataset.leads.filter((l) => {
    const ok = repById.has(l.ownerId);
    if (!ok) nonRoster++;
    return ok;
  });

  // --- Activities: de-duplicate and index by related record ---
  // Records Salesforce links into one customer (a converted lead and its opportunity, say): their calls' logs may combine links.
  const customerOf = customerOfKeys(dataset.leads, dataset.opportunities);
  const {
    kept: activities,
    copiesRemoved: duplicateCallsRemoved,
    routedLegsRemoved: routedCallLegsRemoved,
    removedLegs: removedCallLegs,
    ambiguousCopies: ambiguousCallCopies,
    conflictingLinks: callsWithConflictingLinks,
    uncertainLogs,
    routedMissedLegs: routedByRule,
    sharedUnansweredKept,
  } = dedupeActivities(dataset.activities, { customerOf });
  // Missed logs the session rule can't judge (no session id) that may be legs of an answered call all the same.
  const besideNoSession = missedBesideAnsweredWithoutSession(activities);
  const missedWithoutSession = [...besideNoSession.values()].map((x) => x.log);
  const routedMissedLegs = missedWithoutSession.length ? [...routedByRule, ...missedWithoutSession] : routedByRule;
  const uncertainCallIds = new Set([...uncertainLogs, ...routedMissedLegs].map((a) => a.id));
  for (const id of sharedUnansweredKept) uncertainCallIds.add(id);
  // Evidence (outbound calls, answered calls) that a reading could add or take away; "anyCall" adds the missed inbound legs too.
  const keysOf = (logs: Activity[]) => new Set(logs.flatMap(activityKeys));
  const phonesOf = (logs: Activity[]) => new Set(logs.map((a) => normalizePhone(a.phoneNumber)).filter((p): p is string => p !== null));
  const evidence = { keys: keysOf(uncertainLogs), phones: phonesOf(uncertainLogs) };
  const anyLog = { keys: keysOf([...uncertainLogs, ...routedMissedLegs]), phones: phonesOf([...uncertainLogs, ...routedMissedLegs]) };
  const touchedByUncertainCalls = (keys: string[], phones: (string[] | undefined)[], anyCall = false): boolean => {
    const set = anyCall ? anyLog : evidence;
    return (set.keys.size > 0 || set.phones.size > 0) && (keys.some((k) => set.keys.has(k)) || phones.some((list) => (list ?? []).some((p) => set.phones.has(normalizePhone(p) ?? ""))));
  };
  // Calls logged with nothing attached are linked by their phone number where it identifies the customer.
  const phone = matchCallsByPhone(activities, dataset.leads, dataset.opportunities);
  // Logs left out of the figures get the links their number would give them if counted (for their call backs only;
  // the match counts above are the counted calls').
  const leftOutLogs = removedCallLegs.size ? dataset.activities.filter((a) => a.kind === "call" && removedCallLegs.has(a.id)) : [];
  const leftOut = removedCallLegs.size ? matchCallsByPhone(leftOutLogs, dataset.leads, dataset.opportunities) : null;
  const phoneLinks = (a: Activity): string[] => phone.keysByActivity.get(a.id) ?? leftOut?.keysByActivity.get(a.id) ?? [];
  const returnKeys = (a: Activity): string[] =>
    phone.sharedByActivity.has(a.id) || leftOut?.sharedByActivity.has(a.id) ? activityKeys(a) : [...activityKeys(a), ...phoneLinks(a)];
  const sameCustomer = (x: readonly string[], y: readonly string[]): boolean => {
    if (x.some((k) => y.includes(k))) return true;
    const roots = new Set(x.map(customerOf).filter((r): r is string => r !== undefined));
    return roots.size > 0 && y.some((k) => {
      const r = customerOf(k);
      return r !== undefined && roots.has(r);
    });
  };
  const index = new Map<string, Activity[]>();
  for (const a of activities) {
    for (const k of [...activityKeys(a), ...phoneLinks(a)]) {
      const list = index.get(k);
      if (list) list.push(a);
      else index.set(k, [a]);
    }
  }
  for (const list of index.values()) list.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());

  const activitiesFor = (keys: string[]): Activity[] => {
    const seen = new Set<string>();
    const out: Activity[] = [];
    for (const k of keys) {
      for (const a of index.get(k) ?? []) {
        if (!seen.has(a.id)) {
          seen.add(a.id);
          out.push(a);
        }
      }
    }
    return out.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  };

  const leadRelationKeys = (lead: Lead): string[] =>
    [
      relKey("lead", lead.id),
      relKey("opp", lead.convertedOpportunityId),
      relKey("contact", lead.convertedContactId),
      relKey("account", lead.convertedAccountId),
    ].filter((k): k is string => k !== null);

  // --- Quotes: one entry per quoted opportunity ---
  const quotesByOpp = new Map<string, Quote[]>();
  for (const q of dataset.quotes) {
    const list = quotesByOpp.get(q.opportunityId);
    if (list) list.push(q);
    else quotesByOpp.set(q.opportunityId, [q]);
  }
  let revisionsGrouped = 0;
  const quotedOpps: QuotedOpportunity[] = [];
  for (const [oppId, all] of quotesByOpp) {
    const opp = oppById.get(oppId);
    if (!opp) continue;
    if (!repById.has(opp.ownerId)) {
      nonRoster++;
      continue;
    }
    const sends = quoteSends(all, opp, cal.timezone);
    if (!sends) continue;
    const { qs, sentTimes } = sends;
    revisionsGrouped += qs.length - 1;
    const withAmount = all.filter((q) => q.amount !== null).sort((a, b) => quoteTime(a).getTime() - quoteTime(b).getTime());
    let amount: number | null = null;
    if (withAmount.length) {
      if (rules.quoteAmountBasis === "first_revision") amount = withAmount[0].amount;
      else if (rules.quoteAmountBasis === "largest_revision") amount = Math.max(...withAmount.map((q) => q.amount as number));
      else amount = withAmount[withAmount.length - 1].amount;
    }
    const lead = opp.leadId ? leadById.get(opp.leadId) : undefined;
    const originAt = lead && lead.createdAt < opp.createdAt ? lead.createdAt : opp.createdAt;
    const relationKeys = [
      relKey("opp", opp.id),
      relKey("lead", opp.leadId),
      relKey("contact", opp.contactId),
      relKey("account", opp.accountId),
      relKey("contact", lead?.convertedContactId),
      relKey("account", lead?.convertedAccountId),
    ].filter((k): k is string => k !== null);
    quotedOpps.push({
      opp,
      quotes: qs,
      firstQuoteAt: sentTimes[0],
      sentTimes,
      amount,
      ownerId: opp.ownerId,
      productLine: opp.productLine,
      originAt,
      relationKeys: [...new Set(relationKeys)],
      displayName: opp.accountName || opp.name,
      is3d: Boolean(opp.is3d || lead?.is3d),
    });
  }
  quotedOpps.sort((a, b) => a.firstQuoteAt.getTime() - b.firstQuoteAt.getTime());

  // --- Calls by included reps ---
  const calls = activities.filter((a) => a.kind === "call" && repById.has(a.ownerId));
  // The other readings, by included reps. A call's logs don't affect any other call's (see dedupeActivities), and a
  // call none of whose logs the counted reading left out reads the same either way, so only the calls with a log left
  // out (for the reason the reading changes) are read again; every other call keeps the counted reading's logs.
  // Matching logs across readings by id needs each stored call log to have its own id (the database's key ensures it).
  let callIdsUnique: boolean | undefined;
  const wholeReading = (reading: DedupeReading) =>
    dedupeActivities(dataset.activities, { ...reading, customerOf }).kept.filter((a) => a.kind === "call" && repById.has(a.ownerId));
  const otherReading = (reading: DedupeReading, changes: (why: RemovedCallLeg) => boolean): Activity[] => {
    if (callIdsUnique === undefined) {
      const ids = new Set<string>();
      let n = 0;
      for (const a of dataset.activities) {
        if (a.kind !== "call") continue;
        ids.add(a.id);
        n++;
      }
      callIdsUnique = ids.size === n;
    }
    if (!callIdsUnique) return wholeReading(reading);
    const sessions = new Set<string>();
    const groups = new Set<string>();
    for (const a of leftOutLogs) {
      if (!changes(removedCallLegs.get(a.id)!)) continue;
      if (a.callKey) sessions.add(a.callKey);
      else groups.add(copyGroupKey(a));
    }
    // Every log of those calls, in input order, read again.
    const changed = dataset.activities.filter((a) => a.kind === "call" && (a.callKey ? sessions.has(a.callKey) : groups.size > 0 && groups.has(copyGroupKey(a))));
    const reread = dedupeActivities(changed, { ...reading, customerOf }).kept;
    // All three lists keep input order, so they are merged in one pass.
    const out: Activity[] = [];
    let c = 0;
    let k = 0;
    let r = 0;
    for (const a of dataset.activities) {
      if (a.kind !== "call") continue;
      const counted = c < calls.length && calls[c].id === a.id;
      if (k < changed.length && changed[k] === a) {
        k++;
        if (counted) c++;
        if (r < reread.length && reread[r].id === a.id) {
          if (repById.has(a.ownerId)) out.push(reread[r]);
          r++;
        }
      } else if (counted) out.push(calls[c++]);
    }
    // Never expected with unique ids; if the lists ever fall out of step, the whole reading instead.
    if (c !== calls.length || k !== changed.length || r !== reread.length) return wholeReading(reading);
    return out;
  };
  // Every log its own leg (the other reading of calls with several logs for one person).
  const callsAsSeparateLegs = ambiguousCallCopies > 0 ? otherReading({ separateLegs: true }, (why) => why === "copy") : calls;
  // Calls needing a call back only under another reading: listed "check first" and never scored.
  //  - a log counted only if one person's logs are separate legs (in the separate-legs reading only);
  //  - a missed leg the session rule left out (a shared session id with an answered, voicemail or
  //    other missed leg doesn't prove it wasn't a separate call).
  // Such a log needs no item of its own when an item listed for the same call already covers it: any
  // call back that proves that item proves this log too (the listed log is no earlier, its records are
  // among this log's, and it has the same number; and if this log names a customer, so does the listed
  // one, so a call to the number logged on another customer proves neither). Otherwise, a call back
  // between them would leave this one owed.
  const provisionalCallIds = new Set<string>(sharedUnansweredKept);
  const keptIds = new Set(calls.map((c) => c.id));
  //  - a missed log kept as a missed call beside an answered or voicemail log from the same caller that may be
  //    the same call, with no session id to tell (answered elsewhere if one call; owed a call back if separate).
  const answeredNearbyWithoutSession = new Map<string, Activity>();
  for (const { log, landed } of besideNoSession.values()) {
    if (!keptIds.has(log.id)) continue;
    answeredNearbyWithoutSession.set(log.id, landed);
    provisionalCallIds.add(log.id);
  }
  const returnable = (a: Activity) =>
    a.kind === "call" && a.direction === "inbound" && (a.result === "missed" || a.result === "voicemail") && (activityKeys(a).length > 0 || phoneLinks(a).length > 0 || normalizePhone(a.phoneNumber) !== null);
  const callOf = (a: Activity) => a.callKey ?? copyGroupKey(a);
  const proofKeys = returnKeys;
  const covers = (listed: Activity, log: Activity) => {
    if (listed.occurredAt.getTime() < log.occurredAt.getTime()) return false;
    const number = normalizePhone(listed.phoneNumber);
    if (number && number !== normalizePhone(log.phoneNumber)) return false;
    const mine = proofKeys(listed);
    const own = proofKeys(log);
    if (number && !mine.length && own.length) return false;
    return mine.every((k) => own.includes(k));
  };
  const candidates = new Map<string, Activity>();
  if (callsAsSeparateLegs !== calls) for (const c of callsAsSeparateLegs) if (!keptIds.has(c.id) && returnable(c)) candidates.set(c.id, c);
  for (const l of routedMissedLegs) if (!keptIds.has(l.id) && repById.has(l.ownerId) && returnable(l)) candidates.set(l.id, l);
  const listedByCall = new Map<string, Activity[]>();
  for (const c of calls) {
    if (!returnable(c)) continue;
    const list = listedByCall.get(callOf(c));
    if (list) list.push(c);
    else listedByCall.set(callOf(c), [c]);
  }
  const checkFirstCalls: Activity[] = [];
  // Latest first, so one item covers the earlier logs it can; then the session rule's tie-break (most links, then id).
  const order = [...candidates.values()].sort(
    (a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || activityKeys(b).length - activityKeys(a).length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  for (const c of order) {
    const listed = listedByCall.get(callOf(c)) ?? [];
    if (listed.some((l) => covers(l, c))) continue;
    checkFirstCalls.push(c);
    provisionalCallIds.add(c.id);
    listed.push(c);
    listedByCall.set(callOf(c), listed);
  }
  const callbackReadingDiffs = new Map<string, { id: string; at: number }[]>();
  {
    const shared = new Set([...sharedUnansweredKept, ...answeredNearbyWithoutSession.keys()]);
    for (const a of [...candidates.values(), ...calls.filter((c) => shared.has(c.id) && returnable(c))]) {
      if (!repById.has(a.ownerId)) continue;
      const entry = { id: a.id, at: a.occurredAt.getTime() };
      const list = callbackReadingDiffs.get(a.ownerId);
      if (list) list.push(entry);
      else callbackReadingDiffs.set(a.ownerId, [entry]);
    }
  }
  // The range every plausible reading lies in (see MetricContext.callsLow / callsHigh).
  const uncertain = ambiguousCallCopies > 0 || routedMissedLegs.length > 0;
  const routedIds = new Set(routedMissedLegs.map((a) => a.id));
  const callsLow = routedIds.size ? calls.filter((c) => !routedIds.has(c.id)) : calls;
  const callsHigh = uncertain ? otherReading({ separateLegs: true, keepAllLegs: true }, () => true) : calls;
  const callReadingDiffs = new Map<string, number[]>();
  if (callsHigh !== callsLow) {
    const inLow = new Set(callsLow.map((c) => c.id));
    for (const c of callsHigh) {
      if (inLow.has(c.id)) continue;
      const list = callReadingDiffs.get(c.ownerId);
      if (list) list.push(c.occurredAt.getTime());
      else callReadingDiffs.set(c.ownerId, [c.occurredAt.getTime()]);
    }
  }

  // --- Deals ---
  const repSales = dataset.sales.filter((s) => repById.has(s.repId));
  const deals = groupDeals(repSales);

  const dataQuality: DataQuality = {
    leadsWithoutProductLine: leads.filter((l) => !l.productLine).length,
    quotedOppsWithoutProductLine: quotedOpps.filter((q) => !q.productLine).length,
    quotedOppsWithoutAmount: quotedOpps.filter((q) => q.amount === null).length,
    callsWithUnknownResult: calls.filter((c) => !c.result || c.result === "unknown").length,
    callsWithoutDuration: calls.filter((c) => c.durationSeconds === null).length,
    duplicateCallsRemoved,
    routedCallLegsRemoved,
    ambiguousCallCopies,
    callsWithConflictingLinks,
    missedLegsByAssumption: routedMissedLegs.filter((a) => repById.has(a.ownerId)).length,
    unansweredCallsRingingSeveral: sharedUnansweredKept.length,
    missedWithoutSessionBesideAnswered: missedWithoutSession.filter((a) => repById.has(a.ownerId)).length,
    quoteRevisionsGrouped: revisionsGrouped,
    transactionsGroupedIntoDeals: repSales.length - deals.length,
    recordsOwnedByNonRoster: nonRoster,
  };

  return {
    rules,
    cal,
    asOf,
    reps,
    repById,
    callsFrom,
    dataset,
    leads,
    leadById,
    oppById,
    quotedOpps,
    calls,
    callsAsSeparateLegs,
    callsLow,
    callsHigh,
    callReadingDiffs,
    provisionalCallIds,
    checkFirstCalls,
    callbackReadingDiffs,
    answeredNearbyWithoutSession,
    touchedByUncertainCalls,
    uncertainCallIds,
    removedCallLegs,
    deals,
    dataQuality,
    activitiesFor,
    leadRelationKeys,
    phoneLinks,
    returnKeys,
    sameCustomer,
    numberTooCommon: (p) => {
      const n = normalizePhone(p);
      return n !== null && phone.tooCommon.has(n);
    },
    phoneMatch: phone.stats,
  };
}

// ---------------------------------------------------------------------------
// Scope helpers
// ---------------------------------------------------------------------------

export function leadProductLine(ctx: MetricContext, lead: Lead): string | null {
  if (lead.productLine) return lead.productLine;
  const opp = lead.convertedOpportunityId ? ctx.oppById.get(lead.convertedOpportunityId) : undefined;
  return opp?.productLine ?? null;
}

export function scopeHasRep(scope: Scope, repId: string): boolean {
  return scope.repIds.includes(repId);
}

export function matchesProductLine(scope: Scope, productLine: string | null): boolean {
  return scope.productLine === null || productLine === scope.productLine;
}

/**
 * Activity volume (calls, talk time) is not tagged by product line. With a
 * product-line filter, volume metrics include all activity of the reps
 * assigned to that product line.
 */
export function repsForVolume(ctx: MetricContext, scope: Scope): string[] {
  if (!scope.productLine) return scope.repIds;
  return scope.repIds.filter((id) => ctx.repById.get(id)?.productLines.includes(scope.productLine as string));
}
