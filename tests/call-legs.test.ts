import { describe, expect, it, vi } from "vitest";
import type { Activity } from "@/lib/domain/types";
import { computeCalls } from "@/lib/metrics/calls";
import { buildActionItems } from "@/lib/metrics/action-center";
import { buildChecklist, findTask, isProvisionalCallback, removedCallReason, returnCallTask, taskKey } from "@/lib/metrics/checklist";
import { dedupeActivities } from "@/lib/metrics/context";
import { computeFollowUp } from "@/lib/metrics/follow-up";
import { computeSpeedToContact } from "@/lib/metrics/speed-to-contact";
import { computeTalkBeforeQuote } from "@/lib/metrics/talk-before-quote";
import { REP_A, REP_B, activity, call, ctx, email, et, lead, opp, quote, range, rep } from "./helpers";

vi.mock("server-only", () => ({}));

/**
 * One RingCentral call reaches several phones, and each phone's leg is its
 * own Salesforce task sharing the call's session id (Call Object
 * Identifier). RingCentral's call log definitions: "Accepted" = answered on
 * this phone; "Stopped" = the attempt stopped because another phone answered
 * (Horizon's mapping counts Accepted/Answered as connected, Stopped as
 * missed). Before 21 Dec 2026 the dashboard kept one log per session id,
 * chosen by links and id, so an answered leg could vanish behind a
 * teammate's "Stopped" leg, which then showed as a missed call.
 *
 * Every record here is made up. These tests show what the code does with
 * such legs; they say nothing about how many such calls Horizon has.
 */

const REP_C = "005A00000000003AAA";
const REP_D = "005A00000000004AAA";
const REP_E = "005A00000000005AAA";
const EXCLUDED = "005A00000000006AAA";
const OFFICE_USER = "005Z00000000009AAA"; // a Salesforce user who isn't on the sales roster
const ROSTER = [
  rep(REP_A, "Rep A"),
  rep(REP_B, "Rep B"),
  rep(REP_C, "Rep C"),
  rep(REP_D, "Rep D"),
  rep(REP_E, "Rep E"),
  rep(EXCLUDED, "Excluded person", ["Barns"], { excluded: true }),
];

const CUSTOMER = "2155550101";
const CUSTOMER_2 = "2155550102";
const CUSTOMER_3 = "2155550103";
const OFFICE_LINE = "6105550100";

const asOf = et("2026-12-18", "16:00");
const WEEK = range("2026-12-14", "2026-12-18");
const at = (day: string, hm: string, seconds = 0) => new Date(et(day, hm).getTime() + seconds * 1000);
const only = (id: string) => ({ repIds: [id], productLine: null });

type LegInput = Partial<Activity> & { id: string; ownerId: string; direction: "inbound" | "outbound"; occurredAt: Date };
const leg = (p: LegInput) => call({ durationSeconds: 0, phoneNumber: CUSTOMER, ...p });

function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]));
}

/** What survives, independent of output order: id, owner, outcome and links. */
function survivors(acts: Activity[]) {
  return dedupeActivities(acts)
    .kept.filter((a) => a.kind === "call")
    .map((a) => ({ id: a.id, ownerId: a.ownerId, result: a.result, leadId: a.leadId, opportunityId: a.opportunityId, contactId: a.contactId, accountId: a.accountId }))
    .sort((x, y) => (x.id < y.id ? -1 : 1));
}

/** The same survivors, and the same reasons, whatever order the logs are read in. */
function expectOrderIndependent(acts: Activity[]) {
  const first = survivors(acts);
  const reasons = [...dedupeActivities(acts).removedLegs.entries()].sort();
  for (const order of permutations(acts)) {
    expect(survivors(order)).toEqual(first);
    expect([...dedupeActivities(order).removedLegs.entries()].sort()).toEqual(reasons);
  }
  return first;
}

const callbacks = (c: ReturnType<typeof ctx>) =>
  c.calls.map((x) => returnCallTask(c, x)).filter((t): t is NonNullable<typeof t> => t !== null);

describe("call legs: true duplicates are still counted once", () => {
  it("the same leg logged twice is one call (two if they are separate legs: provisional); copies naming different records (a lead, an opportunity) aren't combined", () => {
    const acts = [
      leg({ id: "00T000000000011", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-15", "10:00"), callKey: "S-COPY", result: "connected", durationSeconds: 90, leadId: "00Q000000000001" }),
      leg({ id: "00T000000000012", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-15", "10:00"), callKey: "S-COPY", result: "connected", durationSeconds: 90, opportunityId: "006000000000001" }),
    ];
    const kept = expectOrderIndependent(acts);
    expect(kept).toHaveLength(1);
    // Kept: the lower id, with its own lead only. A lead can't belong to an opportunity, so the two copies may name two customers.
    expect(kept[0]).toMatchObject({ id: "00T000000000011", leadId: "00Q000000000001", opportunityId: null });
    const d = dedupeActivities(acts);
    // Same outcome and length don't prove a copy: flagged, and the separate-legs figures are kept alongside.
    expect([d.copiesRemoved, d.routedLegsRemoved, d.conflictingLinks, d.ambiguousCopies]).toEqual([1, 0, 1, 1]);
    const c = ctx({ activities: acts }, asOf, {}, ROSTER);
    const calls = computeCalls(c, only(REP_A), WEEK);
    expect(calls).toMatchObject({ outbound: 1, talkSeconds: 90, provisional: true });
    expect(calls.bounds).toMatchObject({ low: { outbound: 1, talkSeconds: 90 }, high: { outbound: 2, talkSeconds: 180 } });
    expect(c.dataQuality).toMatchObject({ duplicateCallsRemoved: 1, routedCallLegsRemoved: 0, callsWithConflictingLinks: 1, ambiguousCallCopies: 1 });
  });

  it("of two copies of one leg, the one with the answered outcome is kept", () => {
    const acts = [
      leg({ id: "00T000000000021", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-15", "11:00"), callKey: "S-COPY2", result: "missed", leadId: "00Q000000000002" }),
      leg({ id: "00T000000000022", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-15", "11:00"), callKey: "S-COPY2", result: "connected", durationSeconds: 120 }),
    ];
    const kept = expectOrderIndependent(acts);
    expect(kept).toEqual([expect.objectContaining({ id: "00T000000000022", result: "connected", leadId: "00Q000000000002" })]);
  });

  it("without a session id: same person, minute, length and number is a copy; another person's call that minute is not", () => {
    const acts = [
      leg({ id: "00T000000000031", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "09:00", 10), result: "connected", durationSeconds: 30 }),
      leg({ id: "00T000000000032", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "09:00", 40), result: "connected", durationSeconds: 30 }),
      leg({ id: "00T000000000033", ownerId: REP_B, direction: "outbound", occurredAt: at("2026-12-16", "09:00", 20), result: "connected", durationSeconds: 30 }),
    ];
    const kept = expectOrderIndependent(acts);
    expect(kept.map((k) => k.ownerId).sort()).toEqual([REP_A, REP_B].sort());
    expect(dedupeActivities(acts).copiesRemoved).toBe(1);
  });

  it("other activities pass through untouched, in their original order", () => {
    const e1 = email({ ownerId: REP_A, occurredAt: at("2026-12-15", "09:00"), kind: "email_outbound" });
    const e2 = email({ ownerId: REP_B, occurredAt: at("2026-12-15", "08:00"), kind: "email_outbound" });
    const conv = activity({ ownerId: REP_A, occurredAt: at("2026-12-15", "07:00"), kind: "conversation" });
    expect(dedupeActivities([e1, e2, conv]).kept).toEqual([e1, e2, conv]);
  });
});

describe("call legs: the 18 Dec 11:27 queue call (answered on one phone, Stopped on another)", () => {
  // The ring leg is linked to the lead and has the lower id, as in the audit, so the old rule kept it.
  const LEAD = "00Q0000000QUEUE";
  const ring = leg({ id: "00T0000000Q1127", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-18", "11:27", 3), callKey: "S-1127", result: "missed", durationSeconds: 12, leadId: LEAD });
  const answered = leg({ id: "00T0000000Q1128", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-18", "11:27", 5), callKey: "S-1127", result: "connected", durationSeconds: 236 });
  const callBack = leg({ id: "00T0000000Q1233", ownerId: REP_B, direction: "outbound", occurredAt: at("2026-12-18", "12:33"), result: "connected", durationSeconds: 45, leadId: LEAD });

  it("keeps the answered leg (with the lead link, same caller) and leaves out the Stopped leg, in every order", () => {
    const kept = expectOrderIndependent([ring, answered]);
    expect(kept).toEqual([expect.objectContaining({ id: answered.id, ownerId: REP_A, result: "connected", leadId: LEAD })]);
    expect(dedupeActivities([ring, answered]).removedLegs.get(ring.id)).toBe("answered_elsewhere");
  });

  it("the same with the ids and links the other way round", () => {
    const ring2 = { ...ring, id: "00T0000000Q2000", leadId: null };
    const answered2 = { ...answered, id: "00T0000000Q1000", leadId: LEAD };
    expect(expectOrderIndependent([ring2, answered2])).toEqual([expect.objectContaining({ id: answered2.id, ownerId: REP_A, leadId: LEAD })]);
  });

  it("talk time and counts: the answering rep gets the call and its 236 seconds; the ringing rep gets no call and no missed call", () => {
    const c = ctx({ activities: [ring, answered, callBack] }, asOf, {}, ROSTER);
    expect(computeCalls(c, only(REP_A), WEEK)).toMatchObject({ inbound: 1, connectedInbound: 1, talkSeconds: 236, missedOrVoicemailInbound: 0 });
    expect(computeCalls(c, only(REP_B), WEEK)).toMatchObject({ inbound: 0, missedOrVoicemailInbound: 0, outbound: 1, talkSeconds: 45 });
    expect(c.dataQuality).toMatchObject({ duplicateCallsRemoved: 0, routedCallLegsRemoved: 1 });
  });

  it("the Stopped leg isn't a missed call as shown, but it may have been a separate one: a 'check first' call-back for Rep B (no definite item), never counted; a saved one stays rather than being closed. Rep A's answered leg two seconds later has the same session id, so it may be this same call: it doesn't prove a call back; B's separate 12:33 call does", () => {
    const c = ctx({ activities: [ring, answered, callBack] }, asOf, {}, ROSTER);
    expect(callbacks(c)).toEqual([]);
    const key = taskKey({ kind: "call", id: ring.id, action: "return_call", milestone: null });
    const t = findTask(c, key);
    expect(t).toMatchObject({ repId: REP_B, status: "done", title: "Check this call, then return it if needed", evidence: { activityId: callBack.id } });
    expect(t!.detail).toContain("another phone on this call answered it or took a voicemail");
    expect(isProvisionalCallback(c, key)).toBe(true);
    expect(removedCallReason(c, key)).toBeNull();
    expect(removedCallReason(c, taskKey({ kind: "call", id: answered.id, action: "return_call", milestone: null }))).toBeNull();
    expect(buildChecklist(c, { repIds: [REP_A, REP_B], productLine: null }).filter((x) => x.action === "return_call")).toEqual([]);
    // Before B's call back: open, although A's answered leg (same session id) started two seconds after the Stopped one.
    const before = ctx({ activities: [ring, answered] }, asOf, {}, ROSTER);
    expect(returnCallTask(before, ring)).toMatchObject({ status: "open", evidence: null });
    expect(buildChecklist(before, { repIds: [REP_A, REP_B], productLine: null }).filter((x) => x.action === "return_call").map((x) => [x.repId, x.status, x.title])).toEqual([
      [REP_B, "open", "Check this call, then return it if needed"],
    ]);
    const listed = buildActionItems(before, { repIds: [REP_A, REP_B], productLine: null }).filter((i) => i.reasons.some((r) => r.code === "missed_inbound_call"));
    expect(listed.map((i) => [i.repId, i.verified, i.reasons[0].label])).toEqual([[REP_B, false, expect.stringContaining("(check first: another phone on this call answered or took a voicemail; may be a separate call)")]]);
  });

  it("talk before quote: the answering rep's call counts for their own quote on that customer", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-10"), isConverted: true });
    const withLead = { ...ring, leadId: l.id };
    const o = opp({ ownerId: REP_A, leadId: l.id, createdAt: et("2026-12-10") });
    const c = ctx({ leads: [l], opportunities: [o], quotes: [quote(o.id, at("2026-12-18", "14:00"))], activities: [withLead, answered] }, asOf, {}, ROSTER);
    expect(computeTalkBeforeQuote(c, only(REP_A), WEEK).rows[0]).toMatchObject({ talked: true });
  });

  it("talk before quote: the ringing rep's quote gets no credit from it (a Stopped leg never was a conversation)", () => {
    const l = lead({ ownerId: REP_B, createdAt: et("2026-12-10"), isConverted: true });
    const o = opp({ ownerId: REP_B, leadId: l.id, createdAt: et("2026-12-10") });
    const c = ctx({ leads: [l], opportunities: [o], quotes: [quote(o.id, at("2026-12-18", "14:00"))], activities: [{ ...ring, leadId: l.id }, answered] }, asOf, {}, ROSTER);
    expect(computeTalkBeforeQuote(c, only(REP_B), WEEK).rows[0]).toMatchObject({ talked: false });
  });

  it("follow-up (when answered inbound calls count): the answered leg counts; the Stopped leg never did", () => {
    const o = opp({ ownerId: REP_A, createdAt: et("2026-12-01") });
    const quoted = at("2026-12-17", "10:00");
    const acts = [{ ...ring, leadId: null, opportunityId: o.id }, answered];
    const c = ctx({ opportunities: [o], quotes: [quote(o.id, quoted)], activities: acts }, asOf, { followUpCountsConnectedInboundCalls: true }, ROSTER);
    const row = computeFollowUp(c, only(REP_A), range("2026-12-14", "2026-12-18")).rows[0];
    expect(row.milestones[0].status).toBe("completed");
  });
});

describe("call legs: legs to the office line (internal routing) stay out", () => {
  it("15 Dec 7:53: an outbound leg to the office line, Stopped, while a teammate answered the customer's leg", () => {
    const office = leg({ id: "00T0000000D0753", ownerId: REP_D, direction: "outbound", occurredAt: at("2026-12-15", "07:53"), callKey: "S-0753", result: "missed", durationSeconds: 14, phoneNumber: OFFICE_LINE, leadId: "00Q0000000OFFIC" });
    const answered = leg({ id: "00T0000000C0753", ownerId: REP_C, direction: "inbound", occurredAt: at("2026-12-15", "07:53", 20), callKey: "S-0753", result: "connected", durationSeconds: 403, phoneNumber: CUSTOMER_2, opportunityId: "006000000000753" });
    const kept = expectOrderIndependent([office, answered]);
    // The office leg's link is not lent to the customer's leg: different numbers.
    expect(kept).toEqual([expect.objectContaining({ id: answered.id, leadId: null, opportunityId: "006000000000753" })]);
    const c = ctx({ activities: [office, answered] }, asOf, {}, ROSTER);
    expect(computeCalls(c, only(REP_D), WEEK)).toMatchObject({ outbound: 0, inbound: 0 });
    expect(computeCalls(c, only(REP_C), WEEK)).toMatchObject({ inbound: 1, connectedInbound: 1, talkSeconds: 403 });
  });

  it("18 Dec 12:09: an outbound leg to the office line, Stopped, while the call went to a teammate's voicemail", () => {
    const office = leg({ id: "00T0000000D1209", ownerId: REP_D, direction: "outbound", occurredAt: at("2026-12-18", "12:09"), callKey: "S-1209", result: "missed", durationSeconds: 7, phoneNumber: OFFICE_LINE });
    const vm = leg({ id: "00T0000000E1209", ownerId: REP_E, direction: "inbound", occurredAt: at("2026-12-18", "12:09", 15), callKey: "S-1209", result: "voicemail", durationSeconds: 97, phoneNumber: CUSTOMER_3 });
    expect(expectOrderIndependent([office, vm])).toEqual([expect.objectContaining({ id: vm.id, ownerId: REP_E, result: "voicemail" })]);
    const c = ctx({ activities: [office, vm] }, asOf, {}, ROSTER);
    expect(computeCalls(c, only(REP_D), WEEK).outbound).toBe(0);
    expect(computeCalls(c, only(REP_E), WEEK)).toMatchObject({ inbound: 1, voicemail: 1, missedOrVoicemailInbound: 1 });
    // The voicemail still asks for a call back, on the voicemail owner's list.
    expect(callbacks(c).map((t) => [t.repId, t.title])).toEqual([[REP_E, "Return this missed call"]]);
  });

  it("first contact: a lead's leg that rang through to the office and was answered elsewhere isn't contact; the rep's own call is", () => {
    const l = lead({ ownerId: REP_D, createdAt: at("2026-12-15", "07:30") });
    const office = leg({ id: "00T0000000D0800", ownerId: REP_D, direction: "outbound", occurredAt: at("2026-12-15", "08:00"), callKey: "S-0800", result: "missed", durationSeconds: 9, phoneNumber: OFFICE_LINE, leadId: l.id });
    const answered = leg({ id: "00T0000000C0800", ownerId: REP_C, direction: "inbound", occurredAt: at("2026-12-15", "08:00", 5), callKey: "S-0800", result: "connected", durationSeconds: 60, phoneNumber: OFFICE_LINE.replace("0100", "0199") });
    const own = leg({ id: "00T0000000D1000", ownerId: REP_D, direction: "outbound", occurredAt: at("2026-12-15", "10:00"), result: "voicemail", durationSeconds: 25, phoneNumber: CUSTOMER, leadId: l.id });
    const r = computeSpeedToContact(ctx({ leads: [l], activities: [office, answered, own] }, asOf, {}, ROSTER), only(REP_D), WEEK);
    expect(r.rows[0].firstContactAt).toEqual(own.occurredAt);
  });
});

describe("call legs: several real legs in one session are all kept", () => {
  it("answered, then transferred and answered again: both people's talk counts; a third phone's Stopped leg doesn't", () => {
    const first = leg({ id: "00T0000000T0001", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-16", "13:00"), callKey: "S-XFER", result: "connected", durationSeconds: 100 });
    const ringing = leg({ id: "00T0000000T0002", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-16", "13:00", 1), callKey: "S-XFER", result: "missed", durationSeconds: 8 });
    const second = leg({ id: "00T0000000T0003", ownerId: REP_C, direction: "inbound", occurredAt: at("2026-12-16", "13:02"), callKey: "S-XFER", result: "connected", durationSeconds: 200 });
    expect(expectOrderIndependent([first, ringing, second]).map((k) => k.id)).toEqual([first.id, second.id]);
    const c = ctx({ activities: [first, ringing, second] }, asOf, {}, ROSTER);
    expect(computeCalls(c, only(REP_A), WEEK).talkSeconds).toBe(100);
    expect(computeCalls(c, only(REP_C), WEEK).talkSeconds).toBe(200);
    expect(computeCalls(c, only(REP_B), WEEK)).toMatchObject({ inbound: 0, missedOrVoicemailInbound: 0 });
  });

  it("a rep's answered outbound call, then transferred to a teammate who answers: both kept", () => {
    const out = leg({ id: "00T0000000T0011", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "14:00"), callKey: "S-OUTX", result: "connected", durationSeconds: 300 });
    const inn = leg({ id: "00T0000000T0012", ownerId: REP_C, direction: "inbound", occurredAt: at("2026-12-16", "14:05"), callKey: "S-OUTX", result: "connected", durationSeconds: 120 });
    expect(expectOrderIndependent([out, inn]).map((k) => k.ownerId)).toEqual([REP_A, REP_C]);
  });

  it("answered, then transferred to a teammate's voicemail: the voicemail and its call-back item are kept", () => {
    const first = leg({ id: "00T0000000T0021", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "09:00"), callKey: "S-XVM", result: "connected", durationSeconds: 60 });
    const vm = leg({ id: "00T0000000T0022", ownerId: REP_C, direction: "inbound", occurredAt: at("2026-12-17", "09:01"), callKey: "S-XVM", result: "voicemail", durationSeconds: 40 });
    expect(expectOrderIndependent([first, vm]).map((k) => k.id)).toEqual([first.id, vm.id]);
    const c = ctx({ activities: [first, vm] }, asOf, {}, ROSTER);
    expect(callbacks(c).map((t) => t.repId)).toEqual([REP_C]);
  });

  it("an outcome the mapping doesn't recognise is kept: nothing shows it wasn't answered", () => {
    const answered = leg({ id: "00T0000000U0001", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "10:00"), callKey: "S-UNK", result: "connected", durationSeconds: 50 });
    const unknown = leg({ id: "00T0000000U0002", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "10:00"), callKey: "S-UNK", result: "unknown", durationSeconds: 50 });
    expect(expectOrderIndependent([answered, unknown]).map((k) => k.id)).toEqual([answered.id, unknown.id]);
  });

  it("the same person's Stopped leg in one direction and answered leg in the other: only the answered leg", () => {
    const stopped = leg({ id: "00T0000000P0001", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "11:00"), callKey: "S-SELF", result: "missed" });
    const out = leg({ id: "00T0000000P0002", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "11:00"), callKey: "S-SELF", result: "connected", durationSeconds: 70 });
    expect(expectOrderIndependent([stopped, out]).map((k) => k.id)).toEqual([out.id]);
  });
});

describe("call legs: Stopped plus voicemail, and calls nobody answered", () => {
  it("a voicemail on one phone and Stopped on another: one voicemail, one call-back item, for the voicemail's owner", () => {
    const vm = leg({ id: "00T0000000V0002", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "15:00", 20), callKey: "S-VM", result: "voicemail", durationSeconds: 40 });
    const stopped = leg({ id: "00T0000000V0001", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "15:00"), callKey: "S-VM", result: "missed", durationSeconds: 20, leadId: "00Q0000000VMAIL" });
    expect(expectOrderIndependent([vm, stopped])).toEqual([expect.objectContaining({ id: vm.id, leadId: "00Q0000000VMAIL" })]);
    const c = ctx({ activities: [vm, stopped] }, asOf, {}, ROSTER);
    expect(callbacks(c).map((t) => t.repId)).toEqual([REP_A]);
    expect(computeCalls(c, only(REP_B), WEEK).inbound).toBe(0);
  });

  it("voicemails on two people's legs of one session are both kept (the data can't tell one shared voicemail from two)", () => {
    const vmA = leg({ id: "00T0000000V0011", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "16:00"), callKey: "S-VM2", result: "voicemail", durationSeconds: 30 });
    const vmB = leg({ id: "00T0000000V0012", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "16:00"), callKey: "S-VM2", result: "voicemail", durationSeconds: 30 });
    expect(expectOrderIndependent([vmA, vmB]).map((k) => k.ownerId)).toEqual([REP_A, REP_B]);
  });

  it("rang three phones, nobody answered, no voicemail: one missed call (better-linked, then lower id) and one call-back item", () => {
    const a = leg({ id: "00T0000000N0003", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "12:00"), callKey: "S-NONE", result: "missed" });
    const b = leg({ id: "00T0000000N0002", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "12:00"), callKey: "S-NONE", result: "missed", leadId: "00Q0000000NONE1" });
    const cc = leg({ id: "00T0000000N0001", ownerId: REP_C, direction: "inbound", occurredAt: at("2026-12-17", "12:00"), callKey: "S-NONE", result: "missed" });
    const kept = expectOrderIndependent([a, b, cc]);
    expect(kept).toEqual([expect.objectContaining({ id: b.id, ownerId: REP_B })]);
    const d = dedupeActivities([a, b, cc]);
    expect([d.removedLegs.get(a.id), d.removedLegs.get(cc.id)]).toEqual(["unanswered_repeat", "unanswered_repeat"]);
    const c = ctx({ activities: [a, b, cc] }, asOf, {}, ROSTER);
    expect(callbacks(c).map((t) => t.repId)).toEqual([REP_B]);
    const team = { repIds: [REP_A, REP_B, REP_C], productLine: null };
    expect(computeCalls(c, team, WEEK)).toMatchObject({ inbound: 1, missedOrVoicemailInbound: 1 });
  });

  it("three legs each linked to a different record: the same leg is kept in all six orders, with its own link only (the old rule's pick depended on order and mixed links)", () => {
    const x = leg({ id: "00T0000000O0003", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "13:00"), callKey: "S-ORDER", result: "missed", leadId: "00Q0000000ORD01" });
    const y = leg({ id: "00T0000000O0002", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "13:00"), callKey: "S-ORDER", result: "missed", accountId: "0010000000ORD01" });
    const z = leg({ id: "00T0000000O0001", ownerId: REP_C, direction: "inbound", occurredAt: at("2026-12-17", "13:00"), callKey: "S-ORDER", result: "missed", opportunityId: "0060000000ORD01" });
    const kept = expectOrderIndependent([x, y, z]);
    expect(kept).toEqual([expect.objectContaining({ id: z.id, leadId: null, accountId: null, opportunityId: "0060000000ORD01" })]);
    expect(dedupeActivities([x, y, z]).conflictingLinks).toBe(1);
  });
});

describe("call legs: missing or incomplete sibling legs (limits of the data)", () => {
  const stopped = leg({ id: "00T0000000M0001", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-18", "10:00"), callKey: "S-MISS", result: "missed", durationSeconds: 11 });
  const answered = leg({ id: "00T0000000M0002", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-18", "10:00", 2), callKey: "S-MISS", result: "connected", durationSeconds: 180 });

  it("a Stopped leg whose answered sibling isn't in the data yet stays a missed call: the stored outcome can't show it was Stopped", () => {
    const c = ctx({ activities: [stopped] }, asOf, {}, ROSTER);
    expect(computeCalls(c, only(REP_B), WEEK)).toMatchObject({ inbound: 1, missedOrVoicemailInbound: 1 });
    expect(callbacks(c).map((t) => t.repId)).toEqual([REP_B]);
  });

  it("once the answered sibling arrives, the Stopped leg stops counting as a missed call (0 to 1: provisional); its call-back stays listed 'check first' rather than closed, and isn't counted", () => {
    const c = ctx({ activities: [stopped, answered] }, asOf, {}, ROSTER);
    expect(computeCalls(c, only(REP_B), WEEK)).toMatchObject({ inbound: 0, missedOrVoicemailInbound: 0, provisional: true, bounds: { low: { missedOrVoicemailInbound: 0 }, high: { missedOrVoicemailInbound: 1 } } });
    const key = taskKey({ kind: "call", id: stopped.id, action: "return_call", milestone: null });
    // Open: the answered leg two seconds later has the same session id, so it isn't proof of a call back.
    expect(findTask(c, key)).toMatchObject({ repId: REP_B, status: "open", title: "Check this call, then return it if needed", evidence: null });
    expect(isProvisionalCallback(c, key)).toBe(true);
    expect(removedCallReason(c, key)).toBeNull();
    // With no number and no record there's nobody to call back: no item, and a saved one is closed with the reason.
    const bare = ctx({ activities: [{ ...stopped, phoneNumber: null }, answered] }, asOf, {}, ROSTER);
    expect(findTask(bare, key)).toBeNull();
    expect(removedCallReason(bare, key)).toMatch(/another leg of the same call/);
  });

  it("an answered sibling logged without a session id can't be matched: both stay, the Stopped leg as a missed call", () => {
    const noKey = { ...answered, callKey: null };
    expect(expectOrderIndependent([stopped, noKey]).map((k) => k.id)).toEqual([stopped.id, answered.id]);
  });

  it("answered by office staff or an excluded person: the rep's Stopped leg drops out, and nobody on the roster gets the call", () => {
    for (const who of [OFFICE_USER, EXCLUDED]) {
      const c = ctx({ activities: [stopped, { ...answered, ownerId: who }] }, asOf, {}, ROSTER);
      expect(computeCalls(c, only(REP_B), WEEK)).toMatchObject({ inbound: 0, missedOrVoicemailInbound: 0 });
      expect(c.calls).toEqual([]);
      expect(callbacks(c)).toEqual([]);
      // B's Stopped leg may still have been a separate missed call: one "check first" item, for B.
      expect(buildChecklist(c, { repIds: [REP_A, REP_B], productLine: null }).filter((x) => x.action === "return_call").map((x) => [x.repId, x.title])).toEqual([
        [REP_B, "Check this call, then return it if needed"],
      ]);
    }
  });
});

describe("call legs: Action items done leaves out call-backs for legs that aren't counted", () => {
  it("a saved, already-done call-back for a Stopped leg no longer counts; one for a real missed call still does (no saved item is changed)", async () => {
    const { computeActionItems } = await import("@/lib/metrics/action-items");
    const ring = leg({ id: "00T0000000AI001", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-18", "11:27", 3), callKey: "S-AI", result: "missed", durationSeconds: 12 });
    const answered = leg({ id: "00T0000000AI002", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-18", "11:27", 5), callKey: "S-AI", result: "connected", durationSeconds: 236 });
    const realMiss = leg({ id: "00T0000000AI003", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-18", "13:00"), result: "missed", phoneNumber: CUSTOMER_2 });
    const saved = (id: string) => ({
      key: taskKey({ kind: "call", id, action: "return_call", milestone: null }),
      repId: REP_B,
      action: "return_call" as const,
      recordType: "Task",
      recordId: id,
      dueAt: null,
      firstSeenAt: at("2026-12-18", "13:05").toISOString(),
      state: "done" as const,
      verification: "verified" as const,
      review: null,
      snoozeUntil: null,
      closedReason: null,
      evidenceKind: "call",
      completedAt: at("2026-12-18", "13:30").toISOString(),
      closedAt: null,
    });
    const { DEFAULT_BUSINESS_RULES } = await import("@/lib/config/business-rules");
    // Call-backs rest on outbound call data: count them, as when management has marked it verified.
    const rules = { actionChecklistStart: "2026-12-01", scorecard: { ...DEFAULT_BUSINESS_RULES.scorecard, scoredMetrics: ["outbound_calls"] } };
    const c = ctx({ activities: [ring, answered, realMiss] }, asOf, rules, ROSTER);
    c.checklist = [saved(ring.id), saved(realMiss.id)];
    const r = computeActionItems(c, only(REP_B), range("2026-12-18", "2026-12-18"));
    // The Stopped leg's item is now "check first" (it may have been a separate call): counted neither way, so the period isn't scored.
    expect(isProvisionalCallback(c, saved(ring.id).key)).toBe(true);
    expect(r).toMatchObject({ done: 1, rate: { num: 1, den: 1 }, callLogsUnclear: true });
  });
});

// ---------------------------------------------------------------------------
// Review cases (21 Dec 2026). All made up. Where the stored data can't tell two
// situations apart, the test pins what the code does and the count that
// surfaces it in the data checks.
// ---------------------------------------------------------------------------

describe("review: one person's several logs in one call", () => {
  it("Stopped on one of the person's phones, answered on another: one answered call and no missed call as shown; copy or separate leg makes no difference, but whether the Stopped leg was a real miss rests on the session rule, so the missed figures are provisional", () => {
    const desk = leg({ id: "00T0000000R0001", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-16", "10:00"), callKey: "S-DEV", result: "missed", durationSeconds: 9, leadId: "00Q0000000R0001" });
    const app = leg({ id: "00T0000000R0002", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-16", "10:00", 1), callKey: "S-DEV", result: "connected", durationSeconds: 140 });
    expect(expectOrderIndependent([desk, app])).toEqual([expect.objectContaining({ id: app.id, result: "connected", leadId: "00Q0000000R0001" })]);
    const c = ctx({ activities: [desk, app] }, asOf, {}, ROSTER);
    expect(computeCalls(c, only(REP_A), WEEK)).toMatchObject({ inbound: 1, missedOrVoicemailInbound: 0, talkSeconds: 140 });
    expect(callbacks(c)).toEqual([]);
    // The Stopped leg gets a "check first" call-back, open: the answered leg a second later has the same session id, so it isn't proof of a call back.
    expect(buildChecklist(c, { repIds: [REP_A], productLine: null }).filter((x) => x.action === "return_call").map((x) => [x.repId, x.status, x.title])).toEqual([
      [REP_A, "open", "Check this call, then return it if needed"],
    ]);
    // As separate legs, the Stopped leg is answered elsewhere (on the person's other phone): the copy question doesn't matter here.
    const legs = dedupeActivities([desk, app], { separateLegs: true });
    expect(legs.kept.map((k) => k.id)).toEqual([app.id]);
    expect(legs.removedLegs.get(desk.id)).toBe("answered_elsewhere");
    expect(c.dataQuality.ambiguousCallCopies).toBe(0);
    // But a missed leg beside an answered one isn't proven answered elsewhere: 0 or 1 missed call, so those figures are provisional.
    expect(c.dataQuality.missedLegsByAssumption).toBe(1);
    const calls = computeCalls(c, only(REP_A), WEEK);
    expect(calls.provisional).toBe(true);
    expect(calls.bounds).toMatchObject({ low: { inbound: 1, missedOrVoicemailInbound: 0, talkSeconds: 140 }, high: { inbound: 2, missedOrVoicemailInbound: 1, talkSeconds: 140 } });
  });

  it("answered, transferred, transferred back and answered again: counted once for that person and flagged (one leg logged twice looks the same)", () => {
    const first = leg({ id: "00T0000000R0011", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-16", "11:00"), callKey: "S-BACK", result: "connected", durationSeconds: 60 });
    const middle = leg({ id: "00T0000000R0012", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-16", "11:00"), callKey: "S-BACK", result: "connected", durationSeconds: 120 });
    const back = leg({ id: "00T0000000R0013", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-16", "11:00"), callKey: "S-BACK", result: "connected", durationSeconds: 200 });
    const kept = expectOrderIndependent([first, middle, back]);
    expect(kept.map((k) => k.id)).toEqual([first.id, middle.id]); // the lower id: its 60 s count, the 200 s don't
    const c = ctx({ activities: [first, middle, back] }, asOf, {}, ROSTER);
    expect(computeCalls(c, only(REP_A), WEEK)).toMatchObject({ inbound: 1, talkSeconds: 60 });
    expect(computeCalls(c, only(REP_B), WEEK)).toMatchObject({ inbound: 1, talkSeconds: 120 });
    expect(c.dataQuality).toMatchObject({ ambiguousCallCopies: 1, duplicateCallsRemoved: 1 });
  });

  it("two identical answered logs (same outcome and length) may still be two legs: 1 call / 75 s or 2 calls / 150 s, flagged and provisional", () => {
    const one = leg({ id: "00T0000000R0021", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "12:00"), callKey: "S-SAME", result: "connected", durationSeconds: 75 });
    const two = { ...one, id: "00T0000000R0022" };
    const c = ctx({ activities: [one, two] }, asOf, {}, ROSTER);
    const calls = computeCalls(c, only(REP_A), WEEK);
    expect(calls).toMatchObject({ outbound: 1, talkSeconds: 75, provisional: true });
    expect(calls.bounds).toMatchObject({ low: { outbound: 1, talkSeconds: 75 }, high: { outbound: 2, talkSeconds: 150 } });
    expect(c.dataQuality).toMatchObject({ ambiguousCallCopies: 1, duplicateCallsRemoved: 1 });
  });

  it("answered, then the same person's voicemail in the same call: counted once as answered and flagged; the voicemail's call-back is listed 'check first', never scored (can't tell a copy from a transfer back to voicemail)", () => {
    const ans = leg({ id: "00T0000000R0031", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-16", "13:00"), callKey: "S-AVM", result: "connected", durationSeconds: 50 });
    const vm = leg({ id: "00T0000000R0032", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-16", "13:00"), callKey: "S-AVM", result: "voicemail", durationSeconds: 25 });
    expect(expectOrderIndependent([ans, vm]).map((k) => k.id)).toEqual([ans.id]);
    const c = ctx({ activities: [ans, vm] }, asOf, {}, ROSTER);
    expect(callbacks(c)).toEqual([]);
    expect(c.dataQuality.ambiguousCallCopies).toBe(1);
    // As separate legs the voicemail stands, so its call-back may be needed: kept visible, marked.
    expect(c.provisionalCallIds).toEqual(new Set([vm.id]));
    const separate = c.callsAsSeparateLegs.find((x) => x.id === vm.id)!;
    expect(returnCallTask(c, separate)).toMatchObject({ title: "Check this call, then return it if needed" });
  });

  it("three copies with different outcomes (missed, unknown, answered), read in any order: the answered one is kept, no call-back", () => {
    const base = { ownerId: REP_C, direction: "inbound" as const, occurredAt: at("2026-12-16", "14:00"), callKey: "S-3COPY" };
    const logs = [
      leg({ ...base, id: "00T0000000R0041", result: "missed" }),
      leg({ ...base, id: "00T0000000R0042", result: "unknown" }),
      leg({ ...base, id: "00T0000000R0043", result: "connected", durationSeconds: 33 }),
    ];
    expect(expectOrderIndependent(logs).map((k) => k.id)).toEqual(["00T0000000R0043"]);
    const d = dedupeActivities(logs);
    expect([...d.removedLegs.values()]).toEqual(["copy", "copy"]);
    expect(callbacks(ctx({ activities: logs }, asOf, {}, ROSTER))).toEqual([]);
  });
});

describe("review: logs with no owner", () => {
  // The database requires an owner and the sync skips tasks without one, so
  // these can't come from Salesforce today; the rule is defensive.
  for (const none of [null, ""] as const) {
    const label = none === null ? "null" : "blank";
    it(`an answered leg with a ${label} owner doesn't hide a rep's missed leg, and counts for nobody`, () => {
      const noOwner = leg({ id: "00T0000000U0001", ownerId: none as unknown as string, direction: "inbound", occurredAt: at("2026-12-17", "09:30"), callKey: "S-NOOWN", result: "connected", durationSeconds: 80 });
      const missed = leg({ id: "00T0000000U0002", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "09:30"), callKey: "S-NOOWN", result: "missed", leadId: "00Q0000000U0001" });
      expect(expectOrderIndependent([noOwner, missed]).map((k) => k.id)).toEqual([noOwner.id, missed.id]);
      const c = ctx({ activities: [noOwner, missed] }, asOf, {}, ROSTER);
      expect(computeCalls(c, only(REP_A), WEEK)).toMatchObject({ inbound: 1, missedOrVoicemailInbound: 1 });
      expect(callbacks(c).map((t) => t.repId)).toEqual([REP_A]);
      expect(c.calls.map((x) => x.id)).toEqual([missed.id]);
    });

    it(`a missed leg with a ${label} owner is never the one kept for an unanswered call: the rep's leg and its call-back stay`, () => {
      const noOwner = leg({ id: "00T0000000U0011", ownerId: none as unknown as string, direction: "inbound", occurredAt: at("2026-12-17", "09:40"), callKey: "S-NOOWN2", result: "missed", leadId: "00Q0000000U0011", opportunityId: "0060000000U0011" });
      const repLeg = leg({ id: "00T0000000U0012", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "09:40"), callKey: "S-NOOWN2", result: "missed" });
      expect(expectOrderIndependent([noOwner, repLeg]).map((k) => k.id)).toEqual([noOwner.id, repLeg.id]);
      expect(callbacks(ctx({ activities: [noOwner, repLeg] }, asOf, {}, ROSTER)).map((t) => t.repId)).toEqual([REP_B]);
    });
  }
});

describe("review: mixed outcomes in one session", () => {
  it("answered, Stopped, voicemail and unrecognised legs: the Stopped leg alone drops; one call-back, for the voicemail", () => {
    const k = { direction: "inbound" as const, occurredAt: at("2026-12-17", "10:30"), callKey: "S-MIX" };
    const logs = [
      leg({ ...k, id: "00T0000000X0001", ownerId: REP_A, result: "connected", durationSeconds: 95 }),
      leg({ ...k, id: "00T0000000X0002", ownerId: REP_B, result: "missed" }),
      leg({ ...k, id: "00T0000000X0003", ownerId: REP_C, result: "voicemail", durationSeconds: 20 }),
      leg({ ...k, id: "00T0000000X0004", ownerId: REP_D, result: "unknown" }),
    ];
    expect(expectOrderIndependent(logs).map((x) => x.id)).toEqual(["00T0000000X0001", "00T0000000X0003", "00T0000000X0004"]);
    const c = ctx({ activities: logs }, asOf, {}, ROSTER);
    expect(callbacks(c).map((t) => t.repId)).toEqual([REP_C]);
    expect(c.removedCallLegs.get("00T0000000X0002")).toBe("answered_elsewhere");
  });
});

describe("review: links that disagree are never combined", () => {
  it("copies of one leg linked to two different leads (one per matching record): the kept log keeps its own lead; flagged", () => {
    const k = { ownerId: REP_A, direction: "inbound" as const, occurredAt: at("2026-12-17", "11:00"), callKey: "S-2LEADS", result: "missed" as const };
    const l1 = leg({ ...k, id: "00T0000000L0001", leadId: "00Q0000000L0001" });
    const l2 = leg({ ...k, id: "00T0000000L0002", leadId: "00Q0000000L0002" });
    expect(expectOrderIndependent([l1, l2])).toEqual([expect.objectContaining({ id: l1.id, leadId: "00Q0000000L0001" })]);
    const c = ctx({ activities: [l1, l2] }, asOf, {}, ROSTER);
    expect(callbacks(c).map((t) => t.recordId)).toEqual(["00Q0000000L0001"]);
    expect(c.dataQuality.callsWithConflictingLinks).toBe(1);
  });

  it("an answered leg with no links, while two Stopped legs from the same number name different leads: it takes neither (phone matching may still link it)", () => {
    const k = { direction: "inbound" as const, occurredAt: at("2026-12-17", "11:30"), callKey: "S-HYB" };
    const ans = leg({ ...k, id: "00T0000000H0001", ownerId: REP_A, result: "connected", durationSeconds: 70 });
    const s1 = leg({ ...k, id: "00T0000000H0002", ownerId: REP_B, result: "missed", leadId: "00Q0000000H0001" });
    const s2 = leg({ ...k, id: "00T0000000H0003", ownerId: REP_C, result: "missed", leadId: "00Q0000000H0002" });
    expect(expectOrderIndependent([ans, s1, s2])).toEqual([expect.objectContaining({ id: ans.id, leadId: null, opportunityId: null, contactId: null, accountId: null })]);
    expect(dedupeActivities([ans, s1, s2]).conflictingLinks).toBe(1);
  });

  it("logs that agree: the kept log takes the fullest set (a contact and its account), which contains every other log's", () => {
    const k = { ownerId: REP_A, direction: "inbound" as const, occurredAt: at("2026-12-17", "12:30"), callKey: "S-AGREE" };
    const ans = leg({ ...k, id: "00T0000000G0001", result: "connected", durationSeconds: 45, contactId: "0030000000G0001" });
    const cp = leg({ ...k, id: "00T0000000G0002", result: "missed", contactId: "0030000000G0001", accountId: "0010000000G0001" });
    expect(expectOrderIndependent([ans, cp])).toEqual([expect.objectContaining({ id: ans.id, contactId: "0030000000G0001", accountId: "0010000000G0001" })]);
    expect(dedupeActivities([ans, cp]).conflictingLinks).toBe(0);
  });

  it("a leg from a different number (e.g. the office line) never lends its links, agreeing or not", () => {
    const k = { direction: "inbound" as const, occurredAt: at("2026-12-17", "13:30"), callKey: "S-OFFICE" };
    const ans = leg({ ...k, id: "00T0000000F0001", ownerId: REP_A, result: "connected", durationSeconds: 30 });
    const office = leg({ ...k, id: "00T0000000F0002", ownerId: OFFICE_USER, result: "connected", durationSeconds: 30, phoneNumber: OFFICE_LINE, leadId: "00Q0000000F0001" });
    expect(survivors([ans, office]).find((x) => x.id === ans.id)).toMatchObject({ leadId: null });
  });
});

describe("review: call-back credit exactly once", () => {
  it("nobody answered a call that rang three reps (one leg logged twice): one call-back item in all, done once when any rep calls back", () => {
    const k = { direction: "inbound" as const, occurredAt: at("2026-12-17", "14:00"), callKey: "S-ONCE", result: "missed" as const, leadId: "00Q0000000C0001" };
    const a = leg({ ...k, id: "00T0000000C0001", ownerId: REP_A });
    const aCopy = leg({ ...k, id: "00T0000000C0002", ownerId: REP_A });
    const b = leg({ ...k, id: "00T0000000C0003", ownerId: REP_B, leadId: null });
    const cc = leg({ ...k, id: "00T0000000C0004", ownerId: REP_C, leadId: null });
    const callBack = leg({ id: "00T0000000C0005", ownerId: REP_C, direction: "outbound", occurredAt: at("2026-12-17", "14:20"), result: "connected", durationSeconds: 90, leadId: "00Q0000000C0001" });
    for (const order of [[a, aCopy, b, cc, callBack], [callBack, cc, b, aCopy, a]]) {
      const c = ctx({ activities: order }, asOf, {}, ROSTER);
      const items = callbacks(c);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ repId: REP_A, status: "done", evidence: expect.objectContaining({ activityId: callBack.id }) });
      expect(computeCalls(c, only(REP_C), WEEK)).toMatchObject({ outbound: 1 }); // the call back itself still counts as the caller's work
    }
  });

  it("answered on one phone, Stopped on two others: no call-back item at all", () => {
    const k = { direction: "inbound" as const, occurredAt: at("2026-12-17", "14:30"), callKey: "S-NONEDUE", leadId: "00Q0000000C0011" };
    const logs = [
      leg({ ...k, id: "00T0000000C0011", ownerId: REP_A, result: "missed" }),
      leg({ ...k, id: "00T0000000C0012", ownerId: REP_B, result: "connected", durationSeconds: 61 }),
      leg({ ...k, id: "00T0000000C0013", ownerId: REP_C, result: "missed" }),
    ];
    expect(callbacks(ctx({ activities: logs }, asOf, {}, ROSTER))).toEqual([]);
  });

  it("a rep's real return call for a leg that later turns out to be Stopped still counts as an outbound call; only the call-back item stops counting", async () => {
    const { computeActionItems } = await import("@/lib/metrics/action-items");
    const { DEFAULT_BUSINESS_RULES } = await import("@/lib/config/business-rules");
    const ring = leg({ id: "00T0000000C0021", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-18", "09:00"), callKey: "S-LATE", result: "missed", leadId: "00Q0000000C0021" });
    const lateAnswer = leg({ id: "00T0000000C0022", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-18", "09:00"), callKey: "S-LATE", result: "connected", durationSeconds: 100 });
    const returned = leg({ id: "00T0000000C0023", ownerId: REP_B, direction: "outbound", occurredAt: at("2026-12-18", "09:30"), result: "connected", durationSeconds: 45, leadId: "00Q0000000C0021" });
    const rules = { actionChecklistStart: "2026-12-01", scorecard: { ...DEFAULT_BUSINESS_RULES.scorecard, scoredMetrics: ["outbound_calls"] } };
    const doneItem = {
      key: taskKey({ kind: "call", id: ring.id, action: "return_call", milestone: null }),
      repId: REP_B, action: "return_call" as const, recordType: "Lead", recordId: "00Q0000000C0021", dueAt: null,
      firstSeenAt: at("2026-12-18", "09:01").toISOString(), state: "done" as const, verification: "verified" as const, review: null,
      snoozeUntil: null, closedReason: null, evidenceKind: "call", completedAt: at("2026-12-18", "09:30").toISOString(), closedAt: null,
    };
    // Before the answered sibling arrived: the item counts, 1 of 1.
    const before = ctx({ activities: [ring, returned] }, asOf, rules, ROSTER);
    before.checklist = [doneItem];
    expect(computeActionItems(before, only(REP_B), range("2026-12-18", "2026-12-18"))).toMatchObject({ done: 1, rate: { num: 1, den: 1 } });
    // After: the item leaves both sides (no credit, no penalty); the saved item itself is unchanged; the return call still counts.
    const after = ctx({ activities: [ring, lateAnswer, returned] }, asOf, rules, ROSTER);
    after.checklist = [doneItem];
    expect(computeActionItems(after, only(REP_B), range("2026-12-18", "2026-12-18"))).toMatchObject({ done: 0, rate: { num: 0, den: 0 } });
    expect(after.checklist[0]).toBe(doneItem);
    expect(computeCalls(after, only(REP_B), WEEK)).toMatchObject({ outbound: 1, inbound: 0, missedOrVoicemailInbound: 0 });
  });
});
