import { DEFAULT_BUSINESS_RULES, type BusinessRules } from "@/lib/config/business-rules";
import type { Activity, Dataset, Lead, Opportunity, Quote, SaleTransaction, SalesRep } from "@/lib/domain/types";
import { buildContext, type MetricContext } from "@/lib/metrics/context";
import { zonedInstant } from "@/lib/time/calendar";
import { rangeFromKeys } from "@/lib/time/ranges";

export const TZ = "America/New_York";

/** Instant for a local Eastern wall-clock time, e.g. et("2026-12-07", "09:30"). */
export function et(key: string, hm = "09:00"): Date {
  const [h, m] = hm.split(":").map(Number);
  return zonedInstant(key, h * 60 + m, TZ);
}

export function range(startKey: string, endKey: string) {
  return rangeFromKeys(startKey, endKey, TZ);
}

export const REP_A = "005A00000000001AAA";
export const REP_B = "005A00000000002AAA";
export const MARK = "005A0000000000MARK";

export function rep(id: string, name: string, productLines = ["Barns", "Sheds"], extra: Partial<SalesRep> = {}): SalesRep {
  return { id, name, productLines, active: true, excluded: false, ...extra };
}

export const REPS: SalesRep[] = [
  rep(REP_A, "Rep A"),
  rep(REP_B, "Rep B", ["Kennels"]),
  rep(MARK, "Mark Zook", ["Barns"], { excluded: true }),
];

let seq = 0;
const nextId = (p: string) => `${p}${String(++seq).padStart(6, "0")}`;

export function lead(p: Partial<Lead> & { ownerId: string; createdAt: Date }): Lead {
  return {
    id: nextId("00Q"),
    name: "Test Lead",
    productLine: "Barns",
    status: "Open",
    isConverted: false,
    convertedOpportunityId: null,
    convertedContactId: null,
    convertedAccountId: null,
    ...p,
  };
}

export function opp(p: Partial<Opportunity> & { ownerId: string }): Opportunity {
  return {
    id: nextId("006"),
    name: "Test Opp",
    accountId: null,
    accountName: "Customer",
    contactId: null,
    leadId: null,
    productLine: "Barns",
    stage: "Quoted",
    isClosed: false,
    isWon: false,
    closedAt: null,
    createdAt: new Date("2026-10-01T14:00:00Z"),
    amount: null,
    ...p,
  };
}

export function won(o: Opportunity, at: Date): Opportunity {
  return { ...o, isClosed: true, isWon: true, closedAt: at, stage: "Closed Won" };
}

export function lost(o: Opportunity, at: Date): Opportunity {
  return { ...o, isClosed: true, isWon: false, closedAt: at, stage: "Closed Lost" };
}

export function quote(opportunityId: string, createdAt: Date, amount: number | null = 10000, p: Partial<Quote> = {}): Quote {
  return { id: nextId("0Q0"), opportunityId, createdAt, sentAt: null, amount, status: "Presented", name: null, ...p };
}

const baseActivity = {
  leadId: null,
  opportunityId: null,
  contactId: null,
  accountId: null,
  direction: null,
  result: null,
  durationSeconds: null,
  callKey: null,
  phoneNumber: null,
  isAutomated: false,
  isAdministrative: false,
  subject: null,
} as const;

export function call(
  p: Partial<Activity> & { ownerId: string; occurredAt: Date; direction: "inbound" | "outbound" },
): Activity {
  return {
    ...baseActivity,
    id: nextId("00T"),
    kind: "call",
    source: "ringcentral",
    result: "connected",
    durationSeconds: 120,
    ...p,
  };
}

export function email(
  p: Partial<Activity> & { ownerId: string; occurredAt: Date; kind: "email_outbound" | "email_inbound" },
): Activity {
  return { ...baseActivity, id: nextId("02s"), source: "salesforce_email", ...p };
}

export function activity(p: Partial<Activity> & { ownerId: string; occurredAt: Date; kind: Activity["kind"] }): Activity {
  return { ...baseActivity, id: nextId("00T"), source: "salesforce_task", ...p };
}

export function sale(p: Partial<SaleTransaction> & { repId: string; dealKey: string; date: Date; amount: number }): SaleTransaction {
  return { id: nextId("qb:"), customerName: "Customer", productLine: "Barns", opportunityId: null, ...p };
}

export function dataset(p: Partial<Dataset>): Dataset {
  return { leads: [], opportunities: [], quotes: [], activities: [], sales: [], salesSource: "quickbooks", isDemo: false, ...p };
}

export function ctx(ds: Partial<Dataset>, asOf: Date, rules: Partial<BusinessRules> = {}, reps: SalesRep[] = REPS): MetricContext {
  return buildContext(dataset(ds), reps, { ...DEFAULT_BUSINESS_RULES, ...rules }, asOf);
}

export const ALL = { repIds: [REP_A, REP_B, MARK], productLine: null };
export const ONLY_A = { repIds: [REP_A], productLine: null };
