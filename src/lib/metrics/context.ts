import type { ChecklistOutcome } from "@/lib/data/checklist-types";
import type { BusinessRules } from "@/lib/config/business-rules";
import type { Activity, Dataset, Lead, Opportunity, Quote, SaleTransaction, SalesRep } from "@/lib/domain/types";
import { calendarFromRules, dateKeyInTz, startOfDayInTz, type BusinessCalendar } from "@/lib/time/calendar";
import type { Scope } from "./common";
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
  duplicateCallsRemoved: number;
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
  deals: Deal[];
  dataQuality: DataQuality;
  activitiesFor(keys: string[]): Activity[];
  leadRelationKeys(lead: Lead): string[];
  /** Records a call with nothing attached in Salesforce was linked to by its phone number (empty if none). */
  phoneLinks(a: Activity): string[];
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

function activityKeys(a: Activity): string[] {
  return [
    relKey("opp", a.opportunityId),
    relKey("lead", a.leadId),
    relKey("contact", a.contactId),
    relKey("account", a.accountId),
  ].filter((k): k is string => k !== null);
}

/**
 * Removes duplicate call logs. RingCentral can log the same call more than
 * once (e.g. re-sync, or once per related record). Calls with the same
 * telephony session id are one call; without a session id, calls by the
 * same user in the same direction, starting in the same minute, with the
 * same duration and number, are treated as one call.
 */
export function dedupeActivities(activities: Activity[]): { kept: Activity[]; removed: number } {
  const byKey = new Map<string, Activity>();
  const out: Activity[] = [];
  let removed = 0;
  for (const a of activities) {
    if (a.kind !== "call") {
      out.push(a);
      continue;
    }
    const key = a.callKey
      ? `ck:${a.callKey}`
      : `cmp:${a.ownerId}|${a.direction}|${Math.floor(a.occurredAt.getTime() / 60000)}|${a.durationSeconds ?? ""}|${a.phoneNumber ?? ""}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, a);
      continue;
    }
    removed++;
    // Keep the copy with more related records (better linking), then the lower id.
    const better =
      activityKeys(a).length > activityKeys(prev).length ||
      (activityKeys(a).length === activityKeys(prev).length && a.id < prev.id);
    if (better) {
      byKey.set(key, { ...a, leadId: a.leadId ?? prev.leadId, opportunityId: a.opportunityId ?? prev.opportunityId, contactId: a.contactId ?? prev.contactId, accountId: a.accountId ?? prev.accountId });
    } else {
      byKey.set(key, { ...prev, leadId: prev.leadId ?? a.leadId, opportunityId: prev.opportunityId ?? a.opportunityId, contactId: prev.contactId ?? a.contactId, accountId: prev.accountId ?? a.accountId });
    }
  }
  return { kept: [...out, ...byKey.values()], removed };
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
  const { kept: activities, removed: duplicateCallsRemoved } = dedupeActivities(dataset.activities);
  // Calls logged with nothing attached are linked by their phone number where it identifies the customer.
  const phone = matchCallsByPhone(activities, dataset.leads, dataset.opportunities);
  const phoneLinks = (a: Activity): string[] => phone.keysByActivity.get(a.id) ?? [];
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
    deals,
    dataQuality,
    activitiesFor,
    leadRelationKeys,
    phoneLinks,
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
