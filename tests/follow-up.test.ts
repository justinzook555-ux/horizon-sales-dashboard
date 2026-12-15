import { describe, expect, it } from "vitest";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import { computeFollowUp } from "@/lib/metrics/follow-up";
import { ONLY_A, REP_A, call, ctx, email, et, lost, opp, quote, range, won } from "./helpers";

const asOf = et("2026-12-11", "12:00");
// Quote sent Tue Oct 6, 2026 10:00 ET.
// Day-2 window: Oct 6 10:00 → Thu Oct 8 17:00
// Day-7 window: Oct 11 → Oct 15 (calendar days 5–9)
// Day-14 window: Oct 18 → Oct 22 (calendar days 12–16)
const Q = et("2026-10-06", "10:00");
const R = range("2026-10-01", "2026-10-31");

function setup(acts: (oppId: string) => ReturnType<typeof call>[], o = opp({ ownerId: REP_A }), rules = {}) {
  return { o, c: ctx({ opportunities: [o], quotes: [quote(o.id, Q)], activities: acts(o.id) }, asOf, rules) };
}

describe("follow-up compliance", () => {
  it("completes every milestone when follow-up happens inside each window", () => {
    const { c } = setup((id) => [
      call({ ownerId: REP_A, occurredAt: et("2026-10-07", "11:00"), direction: "outbound", result: "missed", durationSeconds: 0, opportunityId: id }),
      email({ ownerId: REP_A, occurredAt: et("2026-10-13", "09:00"), kind: "email_outbound", opportunityId: id }),
      call({ ownerId: REP_A, occurredAt: et("2026-10-20", "14:00"), direction: "outbound", opportunityId: id }),
    ]);
    const r = computeFollowUp(c, ONLY_A, R);
    expect(r.milestones.map((m) => m.completed)).toEqual([1, 1, 1]);
    expect(r.allMilestones.value).toBe(100);
  });

  it("tracks each milestone independently", () => {
    const { c } = setup((id) => [call({ ownerId: REP_A, occurredAt: et("2026-10-13", "09:00"), direction: "outbound", opportunityId: id })]);
    const r = computeFollowUp(c, ONLY_A, R);
    expect(r.milestones.map((m) => [m.completed, m.missed])).toEqual([[0, 1], [1, 0], [0, 1]]);
    expect(r.allMilestones.value).toBe(0);
  });

  it("passes a quote with a follow-up in any one window (management rule, 16 Dec 2026)", () => {
    const acts = (id: string) => [call({ ownerId: REP_A, occurredAt: et("2026-10-13", "09:00"), direction: "outbound", opportunityId: id })];
    const any = computeFollowUp(setup(acts).c, ONLY_A, R);
    expect(DEFAULT_BUSINESS_RULES.followUpAnyWindowPasses).toBe(true);
    expect(any.passed).toEqual({ num: 1, den: 1, value: 100 });
    expect(any.rows[0]).toMatchObject({ passed: true, anyComplete: true, allComplete: false });
    expect(any.allMilestones.value).toBe(0);
    // With the rule switched off, every window needs a follow-up again.
    const every = computeFollowUp(setup(acts, undefined, { followUpAnyWindowPasses: false }).c, ONLY_A, R);
    expect(every.passed).toEqual({ num: 0, den: 1, value: 0 });
  });

  it("fails a quote only when no window had a follow-up", () => {
    const r = computeFollowUp(setup(() => []).c, ONLY_A, R);
    expect(r.passed).toEqual({ num: 0, den: 1, value: 0 });
    expect(r.rows[0].passed).toBe(false);
  });

  it("judges a quote only once all its windows have closed, even if it passed early", () => {
    const o = opp({ ownerId: REP_A });
    const sent = et("2026-12-01", "10:00");
    const early = call({ ownerId: REP_A, occurredAt: et("2026-12-02", "10:00"), direction: "outbound", opportunityId: o.id });
    const c = ctx({ opportunities: [o], quotes: [quote(o.id, sent)], activities: [early] }, asOf);
    const r = computeFollowUp(c, ONLY_A, range("2026-12-01", "2026-12-11"));
    expect(r.rows[0].milestones[0].status).toBe("completed");
    expect(r.rows[0].passed).toBeNull();
    expect(r.passed.den).toBe(0);
  });

  it("does not let one activity satisfy two milestones, even if windows overlap", () => {
    const rules = {
      followUpMilestones: [
        { key: "a", label: "A", basis: "calendar_days" as const, startOffset: 0, endOffset: 5 },
        { key: "b", label: "B", basis: "calendar_days" as const, startOffset: 3, endOffset: 8 },
      ],
    };
    const { c } = setup((id) => [call({ ownerId: REP_A, occurredAt: et("2026-10-10", "09:00"), direction: "outbound", opportunityId: id })], undefined, rules);
    const r = computeFollowUp(c, ONLY_A, R);
    expect(r.milestones.map((m) => m.completed)).toEqual([1, 0]);
    expect(r.milestones[1].missed).toBe(1);
  });

  it("excludes milestones that became due after the quote was already won or lost", () => {
    const o = lost(opp({ ownerId: REP_A }), et("2026-10-09", "12:00")); // closed after day-2 window, before day-7
    const { c } = setup((id) => [call({ ownerId: REP_A, occurredAt: et("2026-10-07", "09:00"), direction: "outbound", opportunityId: id })], o);
    const r = computeFollowUp(c, ONLY_A, R);
    expect(r.milestones.map((m) => m.notApplicable)).toEqual([0, 1, 1]);
    expect(r.allMilestones).toEqual({ num: 1, den: 1, value: 100 });
  });

  it("a quote closed inside a window before any follow-up does not count as missed", () => {
    const o = won(opp({ ownerId: REP_A }), et("2026-10-07", "09:00"));
    const { c } = setup(() => [], o);
    const r = computeFollowUp(c, ONLY_A, R);
    expect(r.milestones[0].notApplicable).toBe(1);
    expect(r.allMilestones.den).toBe(0);
  });

  it("leaves windows that are still open out of the rate", () => {
    const o = opp({ ownerId: REP_A });
    const sent = et("2026-12-09", "10:00");
    const c = ctx(
      { opportunities: [o], quotes: [quote(o.id, sent)], activities: [call({ ownerId: REP_A, occurredAt: et("2026-12-10", "10:00"), direction: "outbound", opportunityId: o.id })] },
      asOf,
    );
    const r = computeFollowUp(c, ONLY_A, range("2026-12-01", "2026-12-11"));
    // Day-2 window (to Fri Dec 11 5pm) is still open at noon Friday, even though follow-up happened.
    expect(r.milestones[0].inProgress).toBe(1);
    expect(r.milestones[0].rate.den).toBe(0);
    expect(r.rows[0].milestones[0].status).toBe("completed");
    expect(r.allMilestones.den).toBe(0);
  });

  it("does not count inbound calls or connected-inbound by default, but can be configured to", () => {
    const acts = (id: string) => [call({ ownerId: REP_A, occurredAt: et("2026-10-07", "09:00"), direction: "inbound", opportunityId: id })];
    expect(computeFollowUp(setup(acts).c, ONLY_A, R).milestones[0].completed).toBe(0);
    expect(computeFollowUp(setup(acts, undefined, { followUpCountsConnectedInboundCalls: true }).c, ONLY_A, R).milestones[0].completed).toBe(1);
  });

  it("counts automated emails such as sequences, unless the rule is turned off", () => {
    const acts = (id: string) => [email({ ownerId: REP_A, occurredAt: et("2026-10-07", "09:00"), kind: "email_outbound", isAutomated: true, opportunityId: id })];
    expect(computeFollowUp(setup(acts).c, ONLY_A, R).milestones[0].completed).toBe(1);
    expect(computeFollowUp(setup(acts, undefined, { followUpCountsAutomatedEmails: false }).c, ONLY_A, R).milestones[0].completed).toBe(0);
  });

  it("never counts administrative records or automated calls", () => {
    const { c } = setup((id) => [
      email({ ownerId: REP_A, occurredAt: et("2026-10-07", "09:00"), kind: "email_outbound", isAdministrative: true, opportunityId: id }),
      call({ ownerId: REP_A, occurredAt: et("2026-10-13", "09:00"), direction: "outbound", isAutomated: true, opportunityId: id }),
    ]);
    expect(computeFollowUp(c, ONLY_A, R).milestones.map((m) => m.completed)).toEqual([0, 0, 0]);
  });

  it("reports the historical call-based measure separately (outbound call within 14 days)", () => {
    const { c } = setup((id) => [
      email({ ownerId: REP_A, occurredAt: et("2026-10-07", "09:00"), kind: "email_outbound", opportunityId: id }),
      call({ ownerId: REP_A, occurredAt: et("2026-10-19", "09:00"), direction: "outbound", opportunityId: id }),
    ]);
    const r = computeFollowUp(c, ONLY_A, R);
    expect(r.legacyCallWithin14.value).toBe(100);
  });

  it("excludes quotes before call data exists", () => {
    const o = opp({ ownerId: REP_A });
    const c = ctx({ opportunities: [o], quotes: [quote(o.id, et("2026-09-01"))] }, asOf);
    const r = computeFollowUp(c, ONLY_A, range("2026-09-01", "2026-09-30"));
    expect(r.excludedBeforeCoverage).toBe(1);
    expect(r.coverage.partial).toBe(true);
  });

  describe("quotes that need a phone call", () => {
    const followUp = (id: string) => [
      email({ ownerId: REP_A, occurredAt: et("2026-10-07", "09:00"), kind: "email_outbound", opportunityId: id }),
      email({ ownerId: REP_A, occurredAt: et("2026-10-13", "09:00"), kind: "email_outbound", isAutomated: true, opportunityId: id }),
      call({ ownerId: REP_A, occurredAt: et("2026-10-20", "14:00"), direction: "outbound", result: "voicemail", durationSeconds: 0, opportunityId: id }),
    ];

    it("a 3-D builder quote only counts phone calls", () => {
      const { c } = setup(followUp, opp({ ownerId: REP_A, is3d: true }));
      const r = computeFollowUp(c, ONLY_A, R);
      expect(r.milestones.map((m) => [m.completed, m.missed])).toEqual([[0, 1], [0, 1], [1, 0]]);
      expect(r.rows[0].phoneOnly).toEqual({ reason: "3d", since: Q });
    });

    it("a quote is 3-D when the lead it came from is marked", () => {
      const o = opp({ ownerId: REP_A, leadId: "00QLEAD3D" });
      const lead = { id: "00QLEAD3D", ownerId: REP_A, createdAt: et("2026-10-01", "09:00"), name: "L", productLine: null, status: null, isConverted: true, convertedOpportunityId: o.id, convertedContactId: null, convertedAccountId: null, is3d: true };
      const c = ctx({ opportunities: [o], leads: [lead], quotes: [quote(o.id, Q)], activities: followUp(o.id) }, asOf);
      expect(computeFollowUp(c, ONLY_A, R).rows[0].phoneOnly?.reason).toBe("3d");
    });

    it("after a phone conversation, emails stop counting; calls still do", () => {
      const { c } = setup((id) => [
        email({ ownerId: REP_A, occurredAt: et("2026-10-07", "09:00"), kind: "email_outbound", opportunityId: id }),
        // A real conversation between the day-2 and day-7 windows (customer called in, 3 minutes).
        call({ ownerId: REP_A, occurredAt: et("2026-10-09", "11:00"), direction: "inbound", result: "connected", durationSeconds: 180, opportunityId: id }),
        email({ ownerId: REP_A, occurredAt: et("2026-10-13", "09:00"), kind: "email_outbound", opportunityId: id }),
        call({ ownerId: REP_A, occurredAt: et("2026-10-20", "14:00"), direction: "outbound", result: "voicemail", durationSeconds: 0, opportunityId: id }),
      ]);
      const r = computeFollowUp(c, ONLY_A, R);
      expect(r.milestones.map((m) => [m.completed, m.missed])).toEqual([[1, 0], [0, 1], [1, 0]]);
      expect(r.rows[0].phoneOnly).toEqual({ reason: "conversation", since: et("2026-10-09", "11:00") });
    });

    it("a conversation before the quote means calls from the start; the conversation call itself counts when it was outbound", () => {
      const { c } = setup((id) => [
        call({ ownerId: REP_A, occurredAt: et("2026-10-02", "10:00"), direction: "inbound", result: "connected", durationSeconds: 300, opportunityId: id }),
        email({ ownerId: REP_A, occurredAt: et("2026-10-07", "09:00"), kind: "email_outbound", opportunityId: id }),
        call({ ownerId: REP_A, occurredAt: et("2026-10-12", "10:00"), direction: "outbound", result: "connected", durationSeconds: 240, opportunityId: id }),
      ]);
      expect(computeFollowUp(c, ONLY_A, R).milestones.map((m) => m.completed)).toEqual([0, 1, 0]);
    });

    it("a short connected call is not a conversation", () => {
      const { c } = setup((id) => [
        call({ ownerId: REP_A, occurredAt: et("2026-10-02", "10:00"), direction: "inbound", result: "connected", durationSeconds: 30, opportunityId: id }),
        email({ ownerId: REP_A, occurredAt: et("2026-10-07", "09:00"), kind: "email_outbound", opportunityId: id }),
      ]);
      const r = computeFollowUp(c, ONLY_A, R);
      expect(r.milestones[0].completed).toBe(1);
      expect(r.rows[0].phoneOnly).toBeNull();
    });

    it("both rules can be turned off", () => {
      const rules = { followUpPhoneOnlyFor3D: false, followUpPhoneOnlyAfterConversation: false };
      const { c } = setup(followUp, opp({ ownerId: REP_A, is3d: true }), rules);
      const r = computeFollowUp(c, ONLY_A, R);
      expect(r.milestones.map((m) => m.completed)).toEqual([1, 1, 1]);
      expect(r.rows[0].phoneOnly).toBeNull();
    });
  });

  it("default milestones match the documented windows", () => {
    expect(DEFAULT_BUSINESS_RULES.followUpMilestones.map((m) => [m.basis, m.startOffset, m.endOffset])).toEqual([
      ["business_days", 0, 2],
      ["calendar_days", 5, 9],
      ["calendar_days", 12, 16],
    ]);
  });
});
