import { describe, expect, it, vi } from "vitest";
import { computeCalls } from "@/lib/metrics/calls";
import { customerOfKeys, dedupeActivities } from "@/lib/metrics/context";
import { REP_A, REP_B, call, ctx, email, et, lead, opp, range, rep } from "./helpers";

vi.mock("server-only", () => ({}));

/**
 * Exact results of reading call logs, for the shortcuts that save time
 * (a call with one log; the tie-break's link counts and the customer
 * grouping worked out only when needed; a reading's range counted without
 * its day-by-day series). Each case has the result written out, so a
 * shortcut that changed one would fail here. Every record is made up.
 */

const REP_C = "005A00000000003AAA";
const ROSTER = [rep(REP_A, "Rep A"), rep(REP_B, "Rep B"), rep(REP_C, "Rep C")];
const asOf = et("2026-12-18", "16:00");
const at = (day: string, hm: string, seconds = 0) => new Date(et(day, hm).getTime() + seconds * 1000);
const only = (id: string) => ({ repIds: [id], productLine: null });

const L = lead({ id: "00Q0000000R0011", ownerId: REP_A, createdAt: at("2026-12-01", "09:00"), isConverted: true, convertedOpportunityId: "006000000R0011", convertedAccountId: "001000000R0011", phones: [] });
const O = opp({ id: "006000000R0011", ownerId: REP_A, accountId: "001000000R0011" });
const OTHER = opp({ id: "006000000R0012", ownerId: REP_A, accountId: "001000000R0012" });
const customerOf = customerOfKeys([L], [O, OTHER]);

describe("a call with one log", () => {
  const solo = call({
    id: "00T0000000R0001", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-16", "10:00"), callKey: "S-R1", result: "voicemail", durationSeconds: 42,
    phoneNumber: "2155550909", leadId: "00Q0000000R0001", opportunityId: "006000000R0001", contactId: "003000000R0001", accountId: "001000000R0001", subject: "Voicemail from customer",
  });
  const mail = email({ id: "02s0000000R0001", ownerId: REP_A, occurredAt: at("2026-12-16", "10:05"), kind: "email_outbound", leadId: "00Q0000000R0001" });

  it("is kept as it is, in every reading: the same log, every link and detail, nothing removed, combined or flagged", () => {
    const original = structuredClone(solo);
    for (const opts of [{ customerOf }, { separateLegs: true, customerOf }, { separateLegs: true, keepAllLegs: true, customerOf }, {}]) {
      const d = dedupeActivities([solo, mail], opts);
      expect(d.kept).toHaveLength(2);
      expect(d.kept[0]).toBe(solo);
      expect(d.kept[1]).toBe(mail);
      expect([d.removed, d.copiesRemoved, d.routedLegsRemoved, d.ambiguousCopies, d.conflictingLinks, d.removedLegs.size, d.uncertainLogs.length]).toEqual([0, 0, 0, 0, 0, 0, 0]);
    }
    expect(solo).toEqual(original);
  });

  it("still takes another leg's links, as a leg of a session with the same number (one log of its own, so nothing to combine as copies)", () => {
    const bare = { ...solo, id: "00T0000000R0002", leadId: null, opportunityId: null, contactId: null, accountId: null, result: "connected" as const, durationSeconds: 300 };
    const vmB = { ...solo, id: "00T0000000R0003", ownerId: REP_B };
    const d = dedupeActivities([bare, vmB], { customerOf });
    expect(d.kept.map((x) => x.id)).toEqual([bare.id, vmB.id]);
    expect(d.kept[0]).toEqual({ ...bare, leadId: solo.leadId, opportunityId: solo.opportunityId, contactId: solo.contactId, accountId: solo.accountId });
    expect(d.kept[1]).toBe(vmB);
    // Another number: nothing lent, the same log kept.
    const elsewhere = { ...bare, phoneNumber: "2155550910" };
    expect(dedupeActivities([elsewhere, vmB], { customerOf }).kept[0]).toBe(elsewhere);
  });
});

describe("copies of one leg (one person, one session id, one direction)", () => {
  const onLead = call({ id: "00T0000000R0011", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "11:00"), callKey: "S-R11", result: "connected", durationSeconds: 90, phoneNumber: "2155550911", leadId: L.id });
  const onOpp = { ...onLead, id: "00T0000000R0012", leadId: null, opportunityId: O.id };

  it("one customer (the lead and the opportunity it became): one log kept, with both records", () => {
    const d = dedupeActivities([onOpp, onLead], { customerOf });
    expect(d.kept).toEqual([{ ...onLead, opportunityId: O.id }]);
    expect([d.copiesRemoved, d.conflictingLinks, d.removedLegs.get(onOpp.id)]).toEqual([1, 0, "copy"]);
  });

  it("another customer, or a record not in the data: one log kept with its own link only, counted as conflicting", () => {
    for (const opportunityId of [OTHER.id, "006000000R0099"]) {
      const d = dedupeActivities([onLead, { ...onOpp, opportunityId }], { customerOf });
      expect(d.kept).toHaveLength(1);
      expect(d.kept[0]).toBe(onLead);
      expect(d.conflictingLinks).toBe(1);
    }
    // Two opportunities on one account, with no lead between them, are one customer too; so are an opportunity and its account.
    const OA = opp({ id: "006000000R0013", ownerId: REP_A, accountId: "001000000R0013" });
    const OB = opp({ id: "006000000R0014", ownerId: REP_A, accountId: "001000000R0013" });
    const byAccount = customerOfKeys([], [OA, OB]);
    expect(byAccount(`opp:${OA.id}`)).toBeDefined();
    expect([byAccount(`opp:${OB.id}`), byAccount(`account:${OA.accountId}`)]).toEqual([byAccount(`opp:${OA.id}`), byAccount(`opp:${OA.id}`)]);
    const onA = { ...onLead, leadId: null, opportunityId: OA.id };
    const onB = { ...onLead, id: "00T0000000R0013", leadId: null, opportunityId: OB.id };
    const twoOpps = dedupeActivities([onB, onA], { customerOf: byAccount });
    expect([twoOpps.kept, twoOpps.conflictingLinks, twoOpps.removedLegs.get(onB.id)]).toEqual([[onA], 0, "copy"]);
    const onAccount = { ...onLead, id: "00T0000000R0013", leadId: null, accountId: OA.accountId };
    const withAccount = dedupeActivities([onAccount, onA], { customerOf: byAccount });
    expect([withAccount.kept, withAccount.conflictingLinks]).toEqual([[{ ...onA, accountId: OA.accountId }], 0]);
    // Without the customer grouping (no records to group): never combined.
    expect(dedupeActivities([onLead, onOpp]).kept[0]).toBe(onLead);
    expect(dedupeActivities([onLead, onOpp], { customerOf: customerOfKeys([], []) }).conflictingLinks).toBe(1);
  });
});

describe("nobody answered a call that rang several people", () => {
  const k = { direction: "inbound" as const, occurredAt: at("2026-12-16", "12:00"), callKey: "S-R21", result: "missed" as const, phoneNumber: "2155550921", durationSeconds: 0 };
  const a = call({ ...k, id: "00T0000000R0023", ownerId: REP_A });
  const b = call({ ...k, id: "00T0000000R0022", ownerId: REP_B, leadId: L.id, opportunityId: O.id });
  const c = call({ ...k, id: "00T0000000R0021", ownerId: REP_C, leadId: L.id, opportunityId: O.id });
  const read = (xs: ReturnType<typeof call>[]) => dedupeActivities(xs, { customerOf });

  it("keeps the leg with the most links of its own, then the lower id, whatever order the logs come in; the others are repeats", () => {
    for (const order of [[a, b, c], [c, b, a], [b, a, c]]) {
      const d = read(order);
      expect(d.kept.map((x) => x.id)).toEqual([c.id]);
      expect([d.removedLegs.get(a.id), d.removedLegs.get(b.id)]).toEqual(["unanswered_repeat", "unanswered_repeat"]);
      expect(d.sharedUnansweredKept).toEqual([c.id]);
    }
    // More links of its own wins over a lower id.
    const a3 = { ...a, leadId: L.id, opportunityId: O.id, accountId: O.accountId };
    expect(read([a3, b, c]).kept.map((x) => x.id)).toEqual([a3.id]);
  });

  it("counts each log's own links, not links combined from its copies: Rep B's kept log has one of its own (two after combining), so Rep C's leg with two of its own is kept", () => {
    const bLead = call({ ...k, id: "00T0000000R0026", ownerId: REP_B, leadId: L.id });
    const bOpp = call({ ...k, id: "00T0000000R0027", ownerId: REP_B, opportunityId: O.id });
    const c2 = call({ ...k, id: "00T0000000R0028", ownerId: REP_C, leadId: L.id, opportunityId: O.id });
    const d = read([bLead, bOpp, c2]);
    expect(d.kept.map((x) => x.id)).toEqual([c2.id]);
    expect([d.removedLegs.get(bLead.id), d.removedLegs.get(bOpp.id)]).toEqual(["unanswered_repeat", "copy"]);
    // With Rep C's leg on one record only, the tie goes to the lower id: Rep B's.
    const c1 = { ...c2, opportunityId: null };
    expect(read([bLead, bOpp, c1]).kept.map((x) => x.id)).toEqual([bLead.id]);
  });
});

describe("a reading's range has the same counts as the full figures for that reading, beside the day-by-day series", () => {
  // 23:59:59 on Dec 16 and 00:00:00 on Dec 17 (Eastern): different days. The midnight call has two logs and no
  // session id (one call logged twice, or two calls); Rep B's missed leg beside Rep A's answer may be a separate call.
  const night = call({ id: "00T0000000R0031", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "23:59", 59), callKey: null, result: "connected", durationSeconds: 120, phoneNumber: "2155550931" });
  const midnight = call({ id: "00T0000000R0032", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "00:00"), callKey: null, result: "connected", durationSeconds: 60, phoneNumber: "2155550932" });
  const twice = { ...midnight, id: "00T0000000R0033" };
  const answered = call({ id: "00T0000000R0034", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "10:00"), callKey: "S-R31", result: "connected", durationSeconds: 240, phoneNumber: "2155550933" });
  const missedB = { ...answered, id: "00T0000000R0035", ownerId: REP_B, result: "missed" as const, durationSeconds: 0 };
  const c = ctx({ activities: [night, midnight, twice, answered, missedB] }, asOf, {}, ROSTER);
  const WEEK = range("2026-12-14", "2026-12-18");
  const counts = (r: ReturnType<typeof computeCalls>) => {
    const { daily: _d, coverage: _c, provisional: _p, bounds: _b, ...rest } = r;
    return rest;
  };

  it("week, Rep A: the series splits the calls at midnight; the range is 2 to 3 outbound calls; each end equals a full count of that reading", () => {
    const r = computeCalls(c, only(REP_A), WEEK);
    expect(r.daily.filter((d) => d.outbound || d.inbound)).toEqual([
      { dateKey: "2026-12-16", label: expect.any(String), outbound: 1, inbound: 0, connected: 1, talkMinutes: 2 },
      { dateKey: "2026-12-17", label: expect.any(String), outbound: 1, inbound: 1, connected: 2, talkMinutes: 5 },
    ]);
    expect(r.daily.map((d) => d.dateKey)).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]);
    expect(r).toMatchObject({ outbound: 2, inbound: 1, talkSeconds: 420, provisional: true, bounds: { low: { outbound: 2, talkSeconds: 420 }, high: { outbound: 3, talkSeconds: 480 } } });
    const plain = (calls: typeof c.calls) => counts(computeCalls({ ...c, calls, callReadingDiffs: new Map() }, only(REP_A), WEEK));
    expect(r.bounds!.low).toEqual(plain(c.callsLow));
    expect(r.bounds!.high).toEqual(plain(c.callsHigh));
  });

  it("Rep B: 0 or 1 missed calls; one day at a time, the range covers only the day the uncertain logs are on", () => {
    expect(computeCalls(c, only(REP_B), WEEK)).toMatchObject({ missedOrVoicemailInbound: 0, bounds: { low: { missedOrVoicemailInbound: 0 }, high: { missedOrVoicemailInbound: 1 } } });
    const dec16 = computeCalls(c, only(REP_A), range("2026-12-16", "2026-12-16"));
    expect(dec16).toMatchObject({ outbound: 1, talkSeconds: 120, bounds: null, provisional: false });
    expect(dec16.daily.map((d) => [d.dateKey, d.outbound])).toEqual([["2026-12-16", 1]]);
    const dec17 = computeCalls(c, only(REP_A), range("2026-12-17", "2026-12-17"));
    expect(dec17).toMatchObject({ outbound: 1, bounds: { low: { outbound: 1 }, high: { outbound: 2 } } });
    expect(dec17.daily.map((d) => [d.dateKey, d.outbound, d.inbound])).toEqual([["2026-12-17", 1, 1]]);
  });
});
