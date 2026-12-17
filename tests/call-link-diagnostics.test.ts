import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import { generateDemoWorld } from "@/lib/data/demo/generator";
import type { Activity, Dataset } from "@/lib/domain/types";
import {
  UNLINKED_CALL_CAUSES,
  diagnoseUnlinkedCalls,
  unlinkedCallCauses,
  type CallLinkDiagnostics,
  type UnlinkedCallCause,
} from "@/lib/metrics/call-link-diagnostics";
import { buildContext, type MetricContext } from "@/lib/metrics/context";
import { computeDataChecks } from "@/lib/metrics/data-checks";
import { MAX_CUSTOMERS_PER_NUMBER, matchCallsByPhone } from "@/lib/metrics/phone-match";
import { normalizePhone } from "@/lib/phone";
import type { DateRange } from "@/lib/time/ranges";
import { MARK, REP_A, activity, call, ctx, et, lead, opp, range } from "./helpers";

const asOf = et("2026-12-17", "12:00");
const december = range("2026-12-01", "2026-12-17");
const team = (c: MetricContext) => ({ repIds: c.reps.map((r) => r.id), productLine: null });

const count = (d: CallLinkDiagnostics, cause: UnlinkedCallCause) => d.causes.find((x) => x.cause === cause)!.count;

/** The diagnostic's totals agree with Data checks, its causes add up, and every unlinked log has exactly one cause. */
function expectReconciles(c: MetricContext, r: DateRange) {
  const d = diagnoseUnlinkedCalls(c, team(c), r);
  const checks = computeDataChecks(c, r);
  const row = checks.activityByKind.find((k) => k.kind === "Outbound calls")!;
  expect(d.totals).toEqual({ outbound: row.total, direct: row.linked, phoneMatched: row.byPhone, unlinked: row.total - row.linked - row.byPhone });
  const fig = (label: string) => Number(checks.checks.find((x) => x.key === "linking")!.figures.find((f) => f.label === label)!.value.replace(/,/g, ""));
  expect([fig("Outbound calls"), fig("Attached in Salesforce"), fig("Matched by phone number"), fig("Not linked")]).toEqual([
    d.totals.outbound,
    d.totals.direct,
    d.totals.phoneMatched,
    d.totals.unlinked,
  ]);

  // Exclusive and complete: one cause per unlinked log, and the counts add up.
  expect(d.causes.map((x) => x.cause)).toEqual(UNLINKED_CALL_CAUSES);
  expect(d.causes.reduce((s, x) => s + x.count, 0)).toBe(d.totals.unlinked);
  const each = unlinkedCallCauses(c, team(c), r);
  expect(each).toHaveLength(d.totals.unlinked);
  expect(new Set(each.map((u) => u.id)).size).toBe(each.length);
  for (const x of d.causes) {
    expect(each.filter((u) => u.cause === x.cause)).toHaveLength(x.count);
    expect(x.exampleCallIds.length).toBe(Math.min(5, x.count));
    for (const id of x.exampleCallIds) expect(each.find((u) => u.id === id)?.cause).toBe(x.cause);
  }
  expect(count(d, "unexplained")).toBe(0);
  return { d, each };
}

describe("why calls aren't linked: demonstration data", () => {
  it("reconciles with Data checks for December and November", () => {
    const { reps, dataset } = generateDemoWorld(asOf);
    const c = buildContext(dataset, reps, DEFAULT_BUSINESS_RULES, asOf);
    const { d } = expectReconciles(c, december);
    expectReconciles(c, range("2026-11-01", "2026-11-30"));
    // The demonstration records carry no phone numbers, so every unlinked call is a duplicate log or has no number.
    expect(d.customerPhonesLoaded).toBe(false);
    expect(d.totals.phoneMatched).toBe(0);
    expect(count(d, "duplicate_copy") + count(d, "no_number")).toBe(d.totals.unlinked);
    expect(count(d, "duplicate_copy")).toBeGreaterThan(0);
  });

  it("reconciles, and agrees with phone matching cause by cause, once phone numbers are added", () => {
    const { reps, dataset } = generateDemoWorld(asOf);
    const ds = withPhones(dataset);
    const c = buildContext(ds, reps, DEFAULT_BUSINESS_RULES, asOf);
    const { d, each } = expectReconciles(c, december);
    expect(d.customerPhonesLoaded).toBe(true);
    expect(d.totals.phoneMatched).toBeGreaterThan(0);
    for (const cause of UNLINKED_CALL_CAUSES.filter((x) => x !== "unexplained")) expect(count(d, cause)).toBeGreaterThan(0);

    // Phone matching itself gives the same verdict for each cause.
    const kept = new Map(c.calls.map((a) => [a.id, a]));
    const callsWith = (...causes: UnlinkedCallCause[]) => each.filter((u) => causes.includes(u.cause)).map((u) => kept.get(u.id)!);
    const stats = (calls: Activity[]) => matchCallsByPhone(calls, ds.leads, ds.opportunities).stats;
    expect(each.filter((u) => u.cause === "duplicate_copy").every((u) => !kept.has(u.id))).toBe(true);
    expect(stats(callsWith("no_number", "hand_logged_no_number", "unusable_number")).noNumber).toBe(
      count(d, "no_number") + count(d, "hand_logged_no_number") + count(d, "unusable_number"),
    );
    expect(stats(callsWith("shared_number")).shared).toBe(count(d, "shared_number"));
    expect(stats(callsWith("number_on_attached_call", "number_on_attached_calls_several_customers", "not_found")).noMatch).toBe(
      count(d, "number_on_attached_call") + count(d, "number_on_attached_calls_several_customers") + count(d, "not_found"),
    );

    // A number on more than the limit of customers is never linked, on any call.
    for (const a of c.calls) {
      if (normalizePhone(a.phoneNumber) === SHARED) expect(c.phoneLinks(a)).toEqual([]);
    }
  });
});

describe("why calls aren't linked: each cause", () => {
  const NUMBER = "7175551234";
  const SHARED_NUMBER = "6105550000";
  let minute = 0;
  // A distinct minute for each call, so none is taken for a duplicate by accident.
  const at = () => et("2026-12-08", `${String(9 + Math.floor(minute / 60)).padStart(2, "0")}:${String(minute++ % 60).padStart(2, "0")}`);
  const out = (p: Partial<Omit<Activity, "direction">> = {}) => call({ ownerId: REP_A, occurredAt: at(), direction: "outbound", ...p });

  function world() {
    const main = lead({ ownerId: REP_A, createdAt: et("2026-12-01"), phones: [NUMBER] });
    const sharers = Array.from({ length: MAX_CUSTOMERS_PER_NUMBER + 1 }, () => lead({ ownerId: REP_A, createdAt: et("2026-12-01"), phones: [SHARED_NUMBER] }));
    const pair = [0, 1].map(() => lead({ ownerId: REP_A, createdAt: et("2026-12-01"), phones: ["4125550147"] }));
    const [x, y, z] = [0, 1, 2].map(() => lead({ ownerId: REP_A, createdAt: et("2026-12-01") }));
    const o = opp({ ownerId: REP_A, accountId: "001A", contactId: "003A" });
    const calls = {
      direct: out({ leadId: main.id }),
      contactOnly: out({ contactId: "003A" }),
      orphanAccount: out({ accountId: "001ORPHAN" }),
      evidenceX: out({ leadId: x.id, phoneNumber: "484-555-0101" }),
      evidenceY: call({ ownerId: REP_A, occurredAt: at(), direction: "inbound", leadId: y.id, phoneNumber: "2155550199" }),
      evidenceZ: out({ leadId: z.id, phoneNumber: "(215) 555-0199" }),
      matched: out({ phoneNumber: "(717) 555-1234" }),
      matchedPair: out({ phoneNumber: "412-555-0147" }),
      noNumber: out(),
      handLogged: activity({ ownerId: REP_A, occurredAt: at(), kind: "call", direction: "outbound", result: "unknown" }),
      unusable: out({ phoneNumber: "555-1234" }),
      shared: out({ phoneNumber: "+1 610 555 0000" }),
      seenOnce: out({ phoneNumber: "4845550101" }),
      seenTwice: out({ phoneNumber: "215.555.0199" }),
      notFound1: out({ phoneNumber: "814-555-0123" }),
      notFound2: out({ phoneNumber: "1 (814) 555-0123" }),
      dupKept: out({ callKey: "RC-DUP" }),
      dupCopy: out({ callKey: "RC-DUP" }),
    };
    const notCounted = [
      call({ ownerId: REP_A, occurredAt: at(), direction: "inbound" }),
      out({ isAutomated: true }),
      call({ ownerId: REP_A, occurredAt: et("2026-11-20", "10:00"), direction: "outbound" }),
      call({ ownerId: MARK, occurredAt: at(), direction: "outbound" }),
    ];
    const c = ctx({ leads: [main, ...sharers, ...pair, x, y, z], opportunities: [o], activities: [...Object.values(calls), ...notCounted] }, asOf);
    return { c, calls, main };
  }

  it("puts every unlinked call under exactly one cause, and the totals match Data checks", () => {
    const { c, calls } = world();
    const { d, each } = expectReconciles(c, december);
    // Attached: direct, contactOnly, orphanAccount, evidenceX, evidenceZ (evidenceY is inbound).
    expect(d.totals).toEqual({ outbound: 17, direct: 5, phoneMatched: 2, unlinked: 10 });
    const causeOf = (a: Activity) => each.find((u) => u.id === a.id)?.cause;
    expect(causeOf(calls.dupCopy)).toBe("duplicate_copy");
    expect(causeOf(calls.dupKept)).toBe("no_number");
    expect(causeOf(calls.noNumber)).toBe("no_number");
    expect(causeOf(calls.handLogged)).toBe("hand_logged_no_number");
    expect(causeOf(calls.unusable)).toBe("unusable_number");
    expect(causeOf(calls.shared)).toBe("shared_number");
    expect(causeOf(calls.seenOnce)).toBe("number_on_attached_call");
    expect(causeOf(calls.seenTwice)).toBe("number_on_attached_calls_several_customers");
    expect(causeOf(calls.notFound1)).toBe("not_found");
    expect(causeOf(calls.notFound2)).toBe("not_found");
    expect(Object.fromEntries(d.causes.map((x) => [x.cause, x.count]))).toEqual({
      duplicate_copy: 1,
      hand_logged_no_number: 1,
      no_number: 2,
      unusable_number: 1,
      shared_number: 1,
      number_on_attached_call: 1,
      number_on_attached_calls_several_customers: 1,
      not_found: 2,
      unexplained: 0,
    });
    // Newest first, ids only.
    expect(d.causes.find((x) => x.cause === "not_found")!.exampleCallIds).toEqual([calls.notFound2.id, calls.notFound1.id]);
    expect(d.causes.find((x) => x.cause === "no_number")!.exampleCallIds).toEqual([calls.dupKept.id, calls.noNumber.id]);
  });

  it("reports calls attached only to an account or contact, and numbers linked to several customers", () => {
    const { c, calls } = world();
    const d = diagnoseUnlinkedCalls(c, team(c), december);
    // Both are "attached in Salesforce"; only the account no lead or opportunity points to reaches nothing.
    expect(d.attachedOnlyToAccountOrContact).toEqual({ count: 2, reachingNoLeadOrOpportunity: 1, exampleCallIds: [calls.orphanAccount.id] });
    // A number on two leads is linked to both under the current rule.
    expect(c.phoneLinks(calls.matchedPair)).toHaveLength(2);
    expect(d.phoneMatchedToSeveralCustomers).toBe(1);
  });

  it("never links an ambiguous number", () => {
    const { c, calls } = world();
    // On more customers than the limit: phone matching skips it.
    expect(c.phoneLinks(calls.shared)).toEqual([]);
    expect(matchCallsByPhone([calls.shared], c.dataset.leads, c.dataset.opportunities).stats.shared).toBe(1);
    // Seen on calls attached to different customers: reported, not linked.
    expect(c.phoneLinks(calls.seenTwice)).toEqual([]);
    const each = unlinkedCallCauses(c, team(c), december);
    expect(each.find((u) => u.id === calls.shared.id)?.cause).toBe("shared_number");
    expect(each.find((u) => u.id === calls.seenTwice.id)?.cause).toBe("number_on_attached_calls_several_customers");
    // The diagnostic changes no link: matched and attached counts are Data checks' own.
    expect(computeDataChecks(c, december).checks.find((x) => x.key === "linking")!.figures.find((f) => f.label === "Not linked")!.value).toBe("10");
  });

  it("treats +1, dashes, dots, spaces and parentheses as the same number", () => {
    const variants = ["7175551234", "(717) 555-1234", "717-555-1234", "717.555.1234", "+1 717 555 1234", "+1 (717) 555-1234", "1-717-555-1234", "17175551234"];
    for (const v of variants) expect(normalizePhone(v)).toBe(NUMBER);

    // Each variant on a call links it to the lead with that number.
    const { c: base, main } = world();
    const variantCalls = variants.map((v) => out({ phoneNumber: v }));
    const c = buildContext({ ...base.dataset, activities: [...base.dataset.activities, ...variantCalls] }, base.reps, base.rules, asOf);
    for (const a of variantCalls) expect(c.phoneLinks(a)).toContain(`lead:${main.id}`);

    // Variants of a number on no record count as one number.
    const unknown = ["(814) 555-0177", "814-555-0177", "+1 814.555.0177"].map((v) => out({ phoneNumber: v }));
    const c2 = buildContext({ ...base.dataset, activities: [...base.dataset.activities, ...unknown] }, base.reps, base.rules, asOf);
    const notFound = diagnoseUnlinkedCalls(c2, team(c2), december).causes.find((x) => x.cause === "not_found")!;
    expect(notFound.count).toBe(5);
    expect(notFound.distinctNumbers).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Phone numbers for the demonstration records (they have none), so every cause occurs.

const SHARED = "6105550000";
const SEVERAL = "4845550101";

function withPhones(ds: Dataset): Dataset {
  const num = (area: string, i: number) => `${area}${200 + (Math.floor(i / 10000) % 700)}${String(i % 10000).padStart(4, "0")}`;
  const leadIndex = new Map(ds.leads.map((l, i) => [l.id, i]));
  const oppIndex = new Map(ds.opportunities.map((o, j) => [o.id, j]));
  // Four leads (four customers) share one number: more than the limit.
  const leads = ds.leads.map((l, i) => ({ ...l, phones: i < MAX_CUSTOMERS_PER_NUMBER + 1 ? [num("717", i), SHARED] : [num("717", i)] }));
  const leadNumber = (id: string | null) => (id && leadIndex.has(id) ? num("717", leadIndex.get(id)!) : null);
  const opportunities = ds.opportunities.map((o, j) => ({ ...o, phones: [leadNumber(o.leadId) ?? num("610", j)] }));

  // Calls attached in Salesforce carry their customer's number; some carry a
  // number on no record (one customer's, or one number across many leads).
  const alternates: string[] = [];
  const attached = new Map<string, string | null>();
  for (const a of ds.activities) {
    if (a.kind !== "call" || !(a.leadId || a.opportunityId || a.contactId || a.accountId)) continue;
    const j = a.opportunityId ? oppIndex.get(a.opportunityId) : undefined;
    let phone: string | null;
    if (j !== undefined) {
      phone = j % 7 === 0 ? num("215", j) : opportunities[j].phones[0];
      if (j % 7 === 0) alternates.push(phone);
    } else {
      const i = a.leadId ? leadIndex.get(a.leadId) : undefined;
      phone = i !== undefined && i % 50 === 0 ? SEVERAL : leadNumber(a.leadId);
    }
    attached.set(a.id, phone);
  }

  // Calls with nothing attached cycle through every kind of number.
  let u = 0;
  const activities = ds.activities.map((a): Activity => {
    if (a.kind !== "call") return a;
    if (attached.has(a.id)) return { ...a, phoneNumber: attached.get(a.id) ?? null };
    const k = u++;
    switch (k % 7) {
      case 0:
        return { ...a, phoneNumber: num("717", k % leads.length) };
      case 1:
        return { ...a, phoneNumber: "+1 (610) 555-0000" };
      case 2:
        return { ...a, phoneNumber: num("814", k) };
      case 3:
        return k % 2 === 0
          ? { ...a, phoneNumber: null, source: "salesforce_task", callKey: null, durationSeconds: null, result: "unknown" }
          : { ...a, phoneNumber: null };
      case 4:
        return { ...a, phoneNumber: "555-1234" };
      case 5:
        return { ...a, phoneNumber: alternates[k % alternates.length] };
      default:
        return { ...a, phoneNumber: SEVERAL };
    }
  });
  return { ...ds, leads, opportunities, activities };
}
