import type { Activity, Lead, Opportunity } from "@/lib/domain/types";
import { normalizePhone } from "@/lib/phone";

/**
 * Matching calls to customers by phone number.
 *
 * RingCentral logs some calls in Salesforce with no lead, contact, account or
 * opportunity attached, so they count for nobody. When such a call's number
 * (the number dialed, or the caller's number) is the phone number of a lead
 * or of an opportunity's account or contact, the call is linked to that
 * customer, exactly as if it had been attached in Salesforce. Nothing is
 * written back to Salesforce.
 *
 * - Only calls with nothing attached are matched; a call attached in
 *   Salesforce keeps its own link.
 * - A lead and the account, contact or opportunity it was converted into are
 *   one customer, as are an account's opportunities.
 * - A number shared by more than MAX_CUSTOMERS_PER_NUMBER customers (an
 *   office switchboard, a builder's line, a number typed on many test leads)
 *   is too uncertain and is not matched.
 */
export const MAX_CUSTOMERS_PER_NUMBER = 3;

export interface PhoneMatchStats {
  /** Calls with no record attached in Salesforce. */
  unattached: number;
  /** ...of those, linked to a customer by their number. */
  matched: number;
  /** ...whose number belongs to too many customers to tell which. */
  shared: number;
  /** ...with no usable number on the call. */
  noNumber: number;
  /** ...whose number isn't on any lead or customer the dashboard has. */
  noMatch: number;
}

export interface PhoneMatches {
  /** Related-record keys ("lead:…", "opp:…", "account:…", "contact:…") per matched call id. */
  keysByActivity: Map<string, string[]>;
  /** Matched calls whose number belongs to more than one customer (all of them are in keysByActivity): which one called isn't known. */
  sharedByActivity: Set<string>;
  /** Numbers (10 digits) on more than MAX_CUSTOMERS_PER_NUMBER customers' records: too common to tell a customer by. */
  tooCommon: Set<string>;
  stats: PhoneMatchStats;
}

export const isAttached = (a: Pick<Activity, "leadId" | "opportunityId" | "contactId" | "accountId">) =>
  Boolean(a.leadId || a.opportunityId || a.contactId || a.accountId);

interface Owner {
  customer: string;
  keys: string[];
}

const k = (kind: string, id: string | null | undefined) => (id ? `${kind}:${id}` : null);
const present = (xs: (string | null)[]) => xs.filter((x): x is string => x !== null);

function leadOwner(l: Lead): Owner {
  return {
    customer: k("account", l.convertedAccountId) ?? k("contact", l.convertedContactId) ?? `lead:${l.id}`,
    keys: present([k("lead", l.id), k("opp", l.convertedOpportunityId), k("contact", l.convertedContactId), k("account", l.convertedAccountId)]),
  };
}

function oppOwner(o: Opportunity): Owner {
  return {
    customer: k("account", o.accountId) ?? k("contact", o.contactId) ?? `opp:${o.id}`,
    keys: present([k("opp", o.id), k("lead", o.leadId), k("contact", o.contactId), k("account", o.accountId)]),
  };
}

export function matchCallsByPhone(calls: Activity[], leads: Lead[], opportunities: Opportunity[]): PhoneMatches {
  const byNumber = new Map<string, Owner[]>();
  const add = (phones: string[] | undefined, owner: Owner) => {
    for (const raw of phones ?? []) {
      const p = normalizePhone(raw);
      if (!p) continue;
      const list = byNumber.get(p);
      if (list) list.push(owner);
      else byNumber.set(p, [owner]);
    }
  };
  for (const l of leads) add(l.phones, leadOwner(l));
  for (const o of opportunities) add(o.phones, oppOwner(o));

  const stats: PhoneMatchStats = { unattached: 0, matched: 0, shared: 0, noNumber: 0, noMatch: 0 };
  const keysByActivity = new Map<string, string[]>();
  const sharedByActivity = new Set<string>();
  // Work each number out once: many calls go to the same number.
  const resolved = new Map<string, { keys: string[]; customers: number } | "shared" | null>();
  for (const a of calls) {
    if (a.kind !== "call" || isAttached(a)) continue;
    stats.unattached++;
    const p = normalizePhone(a.phoneNumber);
    if (!p) {
      stats.noNumber++;
      continue;
    }
    let r = resolved.get(p);
    if (r === undefined) {
      const owners = byNumber.get(p) ?? [];
      if (!owners.length) r = null;
      else {
        const customers = new Set(owners.map((o) => o.customer)).size;
        r = customers > MAX_CUSTOMERS_PER_NUMBER ? "shared" : { keys: [...new Set(owners.flatMap((o) => o.keys))], customers };
      }
      resolved.set(p, r);
    }
    if (r === null) stats.noMatch++;
    else if (r === "shared") stats.shared++;
    else {
      stats.matched++;
      keysByActivity.set(a.id, r.keys);
      if (r.customers > 1) sharedByActivity.add(a.id);
    }
  }
  const tooCommon = new Set<string>();
  for (const [p, owners] of byNumber) if (new Set(owners.map((o) => o.customer)).size > MAX_CUSTOMERS_PER_NUMBER) tooCommon.add(p);
  return { keysByActivity, sharedByActivity, tooCommon, stats };
}
