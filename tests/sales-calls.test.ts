import { describe, expect, it, vi } from "vitest";
import { computeCalls } from "@/lib/metrics/calls";
import { dedupeActivities, leadTouchedByUncertainCalls, oppTouchedByUncertainCalls } from "@/lib/metrics/context";
import { computeSales, salesSnapshot } from "@/lib/metrics/sales";
import { ALL, MARK, ONLY_A, REP_A, REP_B, call, ctx, et, lead, opp, range, sale } from "./helpers";

vi.mock("server-only", () => ({}));

const asOf = et("2026-12-11", "12:00");

describe("dollars sold and average deal size", () => {
  it("combines deposit and final invoices for the same order into one deal", () => {
    const c = ctx(
      {
        sales: [
          sale({ repId: REP_A, dealKey: "ORD-1", date: et("2026-11-03"), amount: 10000 }),
          sale({ repId: REP_A, dealKey: "ORD-1", date: et("2026-11-20"), amount: 40000 }),
          sale({ repId: REP_A, dealKey: "ORD-2", date: et("2026-11-10"), amount: 30000 }),
        ],
      },
      asOf,
    );
    const r = computeSales(c, ONLY_A, range("2026-11-01", "2026-11-30"));
    expect(r.deals).toBe(2);
    expect(r.dollars).toBe(80000);
    expect(r.avgDealSize).toBe(40000);
  });

  it("dates a deal by its first transaction", () => {
    const c = ctx(
      {
        sales: [
          sale({ repId: REP_A, dealKey: "ORD-1", date: et("2026-10-28"), amount: 5000 }),
          sale({ repId: REP_A, dealKey: "ORD-1", date: et("2026-11-05"), amount: 45000 }),
        ],
      },
      asOf,
    );
    expect(computeSales(c, ONLY_A, range("2026-10-01", "2026-10-31")).dollars).toBe(50000);
    expect(computeSales(c, ONLY_A, range("2026-11-01", "2026-11-30")).deals).toBe(0);
  });

  it("drops deals fully reversed by credits", () => {
    const c = ctx(
      {
        sales: [
          sale({ repId: REP_A, dealKey: "ORD-9", date: et("2026-11-03"), amount: 20000 }),
          sale({ repId: REP_A, dealKey: "ORD-9", date: et("2026-11-04"), amount: -20000 }),
        ],
      },
      asOf,
    );
    expect(computeSales(c, ONLY_A, range("2026-11-01", "2026-11-30")).deals).toBe(0);
  });

  it("team average deal size = total dollars ÷ total unique deals (not average of rep averages)", () => {
    const c = ctx(
      {
        sales: [
          sale({ repId: REP_A, dealKey: "A1", date: et("2026-11-03"), amount: 90000 }),
          sale({ repId: REP_B, dealKey: "B1", date: et("2026-11-03"), amount: 10000, productLine: "Kennels" }),
          sale({ repId: REP_B, dealKey: "B2", date: et("2026-11-04"), amount: 20000, productLine: "Kennels" }),
          sale({ repId: MARK, dealKey: "M1", date: et("2026-11-04"), amount: 500000 }),
        ],
      },
      asOf,
    );
    const team = computeSales(c, ALL, range("2026-11-01", "2026-11-30"));
    expect(team.dollars).toBe(120000); // Mark Zook excluded
    expect(team.avgDealSize).toBe(40000); // not (90000 + 15000) / 2
  });

  it("keeps two reps' identical order numbers apart", () => {
    const c = ctx(
      {
        sales: [
          sale({ repId: REP_A, dealKey: "1001", date: et("2026-11-03"), amount: 100 }),
          sale({ repId: REP_B, dealKey: "1001", date: et("2026-11-03"), amount: 100 }),
        ],
      },
      asOf,
    );
    expect(computeSales(c, ALL, range("2026-11-01", "2026-11-30")).deals).toBe(2);
  });

  it("product-line filter uses the deal's product line, falling back to the rep's assignment", () => {
    const c = ctx(
      {
        sales: [
          sale({ repId: REP_A, dealKey: "A1", date: et("2026-11-03"), amount: 100, productLine: "Sheds" }),
          sale({ repId: REP_B, dealKey: "B1", date: et("2026-11-03"), amount: 200, productLine: null }),
        ],
      },
      asOf,
    );
    expect(computeSales(c, { repIds: [REP_A, REP_B], productLine: "Kennels" }, range("2026-11-01", "2026-11-30")).dollars).toBe(200);
    expect(computeSales(c, { repIds: [REP_A, REP_B], productLine: "Sheds" }, range("2026-11-01", "2026-11-30")).dollars).toBe(100);
  });

  it("snapshot gives month-to-date, pace and history", () => {
    const c = ctx({ sales: [sale({ repId: REP_A, dealKey: "A1", date: et("2026-12-02"), amount: 70000 })] }, asOf);
    const s = salesSnapshot(c, ONLY_A, 3);
    expect(s.thisMonth).toBe(70000);
    expect(s.monthBusinessDaysElapsed).toBe(9);
    expect(s.monthBusinessDays).toBe(22);
    expect(s.projectedMonth).toBeCloseTo((70000 / 9) * 22);
    expect(s.history.map((h) => h.monthKey)).toEqual(["2026-10-01", "2026-11-01", "2026-12-01"]);
  });
});

describe("calls and talk time", () => {
  const R = range("2026-12-07", "2026-12-11"); // 5 business days, asOf Friday noon

  // One call (one session id, one person, one direction) logged twice, once on each of two records. Whether the
  // two logs' links are combined depends on whether Salesforce shows the records are one customer.
  const twoLogs = (first: { leadId?: string; opportunityId?: string }, second: { leadId?: string; opportunityId?: string }) => [
    call({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), direction: "outbound", callKey: "RC-1", ...first }),
    call({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), direction: "outbound", callKey: "RC-1", ...second }),
    call({ ownerId: REP_A, occurredAt: et("2026-12-08", "11:00"), direction: "outbound", callKey: "RC-2" }),
  ];

  it("de-duplicates the same RingCentral call logged twice, on a lead and on the opportunity that lead was converted into: the kept log counts for both (positive control)", () => {
    // Evidence they are one customer: the lead's ConvertedOpportunityId names the opportunity.
    const L = lead({ id: "00Q1", ownerId: REP_A, createdAt: et("2026-12-01", "09:00"), isConverted: true, convertedOpportunityId: "0061" });
    const O = opp({ id: "0061", ownerId: REP_A });
    const acts = twoLogs({ leadId: "00Q1" }, { opportunityId: "0061" });
    const c = ctx({ leads: [L], opportunities: [O], activities: acts }, asOf);
    expect(computeCalls(c, ONLY_A, R).outbound).toBe(2);
    expect(c.dataQuality).toMatchObject({ duplicateCallsRemoved: 1, callsWithConflictingLinks: 0 });
    const kept = c.calls.find((x) => x.callKey === "RC-1");
    expect([kept?.leadId, kept?.opportunityId]).toEqual(["00Q1", "0061"]);
    // As shown, both records have the call as evidence; read as two legs, each log still names one of them.
    expect(c.activitiesFor(["opp:0061"]).map((a) => a.id)).toEqual([kept!.id]);
    expect(c.activitiesFor(["lead:00Q1"]).map((a) => a.id)).toEqual([kept!.id]);
    const asLegs = dedupeActivities(acts, { separateLegs: true }).kept.filter((a) => a.callKey === "RC-1");
    expect(asLegs.map((a) => [a.leadId, a.opportunityId])).toEqual([["00Q1", null], [null, "0061"]]);
  });

  it("does not combine the links of two logs of one call naming two unrelated customers' records (negative control): each record is evidence under one reading only", () => {
    // Nothing links the lead and the opportunity (no conversion; different account).
    const L = lead({ id: "00Q1", ownerId: REP_A, createdAt: et("2026-12-01", "09:00") });
    const O = opp({ id: "0062", ownerId: REP_A, accountId: "0012" });
    const acts = twoLogs({ leadId: "00Q1" }, { opportunityId: "0062" });
    const c = ctx({ leads: [L], opportunities: [O], activities: acts }, asOf);
    expect(computeCalls(c, ONLY_A, R).outbound).toBe(2);
    expect(c.dataQuality).toMatchObject({ duplicateCallsRemoved: 1, callsWithConflictingLinks: 1, ambiguousCallCopies: 1 });
    // The kept log (the session rule's tie-break: as many links, lower id) keeps its own link only.
    const kept = c.calls.find((x) => x.callKey === "RC-1");
    expect([kept?.id, kept?.leadId, kept?.opportunityId]).toEqual([acts[0].id, "00Q1", null]);
    // As shown, the opportunity has no call; read as two legs, it has one. So it is marked as touched by an unclear call.
    expect(c.activitiesFor(["opp:0062"])).toEqual([]);
    expect(dedupeActivities(acts, { separateLegs: true }).kept.filter((a) => a.opportunityId === "0062")).toHaveLength(1);
    expect(oppTouchedByUncertainCalls(c, "0062")).toBe(true);
    // The lead has the call either way, but it is named by logs that may be one call or two, so it is marked too.
    expect(c.activitiesFor(["lead:00Q1"]).map((a) => a.id)).toEqual([kept!.id]);
    expect(leadTouchedByUncertainCalls(c, "00Q1")).toBe(true);
  });

  it("records not in the data can't be shown to be one customer: their links aren't combined either", () => {
    const c = ctx({ activities: twoLogs({ leadId: "00Q1" }, { opportunityId: "0061" }) }, asOf);
    const kept = c.calls.find((x) => x.callKey === "RC-1");
    expect([kept?.leadId, kept?.opportunityId]).toEqual(["00Q1", null]);
    expect(c.dataQuality.callsWithConflictingLinks).toBe(1);
  });

  it("de-duplicates the same RingCentral call logged twice with links that agree: the kept log takes the fuller set", () => {
    const c = ctx({ activities: twoLogs({ leadId: "00Q1" }, { leadId: "00Q1", opportunityId: "0061" }) }, asOf);
    const kept = c.calls.find((x) => x.callKey === "RC-1");
    expect([kept?.leadId, kept?.opportunityId]).toEqual(["00Q1", "0061"]);
    expect(c.dataQuality.callsWithConflictingLinks).toBe(0);
  });

  it("de-duplicates calls without a session id by user, time, direction, duration and number", () => {
    const c = ctx(
      {
        activities: [
          call({ ownerId: REP_A, occurredAt: new Date("2026-12-08T15:00:05Z"), direction: "inbound", durationSeconds: 75, phoneNumber: "5551234" }),
          call({ ownerId: REP_A, occurredAt: new Date("2026-12-08T15:00:40Z"), direction: "inbound", durationSeconds: 75, phoneNumber: "5551234" }),
        ],
      },
      asOf,
    );
    expect(computeCalls(c, ONLY_A, R).inbound).toBe(1);
  });

  it("computes counts, rates, talk time and per-rep-per-week figures", () => {
    const c = ctx(
      {
        activities: [
          call({ ownerId: REP_A, occurredAt: et("2026-12-07", "10:00"), direction: "outbound", durationSeconds: 300 }),
          call({ ownerId: REP_A, occurredAt: et("2026-12-07", "11:00"), direction: "outbound", durationSeconds: 45 }),
          call({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), direction: "outbound", result: "voicemail", durationSeconds: 30 }),
          call({ ownerId: REP_A, occurredAt: et("2026-12-08", "12:00"), direction: "outbound", result: "missed", durationSeconds: 0 }),
          call({ ownerId: REP_A, occurredAt: et("2026-12-09", "10:00"), direction: "inbound", durationSeconds: 255 }),
          call({ ownerId: REP_A, occurredAt: et("2026-12-09", "11:00"), direction: "inbound", result: "missed", durationSeconds: 0 }),
        ],
      },
      asOf,
    );
    const r = computeCalls(c, ONLY_A, R);
    expect([r.outbound, r.inbound, r.connected, r.missed, r.voicemail]).toEqual([4, 2, 3, 2, 1]);
    expect(r.talkSeconds).toBe(600); // voicemail time is not talk time
    expect(r.avgCallSeconds).toBe(200);
    expect(r.meaningfulOutbound).toBe(1); // only the 300s call is > 60s
    expect(r.outboundConnectionRate.value).toBe(50);
    expect(r.inboundAnswerRate.value).toBe(50);
    expect(r.inboundMissedRate.value).toBe(50);
    expect(r.businessDays).toBe(5);
    expect(r.perWeek.outbound).toBe(4);
    expect(r.perWeek.talkMinutes).toBe(10);
    expect(r.perDay.outbound).toBeCloseTo(0.8);
  });

  it("reports N/A (not zero) for periods before call data exists", () => {
    const c = ctx({ activities: [] }, asOf);
    const r = computeCalls(c, ONLY_A, range("2026-08-01", "2026-08-31"));
    expect(r.coverage.unavailable).toBe(true);
    expect(r.perWeek.outbound).toBeNull();
    expect(r.daily).toEqual([]);
  });

  it("only counts business days with data when the range straddles the start of call data", () => {
    const c = ctx({ activities: [call({ ownerId: REP_A, occurredAt: et("2026-09-16", "10:00"), direction: "outbound" })] }, asOf);
    const r = computeCalls(c, ONLY_A, range("2026-09-01", "2026-09-30"));
    expect(r.coverage.partial).toBe(true);
    expect(r.businessDays).toBe(11); // Sep 16–30
    expect(r.daily[0].dateKey).toBe("2026-09-16");
  });

  it("says when call outcomes aren't mapped instead of reporting 0% connected", () => {
    const c = ctx({ activities: [call({ ownerId: REP_A, occurredAt: et("2026-12-08"), direction: "outbound", result: "unknown" })] }, asOf);
    const r = computeCalls(c, ONLY_A, R);
    expect(r.resultMappingMissing).toBe(true);
    expect(r.outboundConnectionRate.value).toBeNull();
    expect(r.perWeek.talkMinutes).toBeNull();
    expect(r.perWeek.outbound).toBe(1);
  });

  it("leaves out inbound calls missed outside office hours, but keeps everything else", () => {
    const acts = [
      // In office hours (Mon–Fri 8–5 ET): all count.
      call({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), direction: "inbound", result: "connected", durationSeconds: 120 }),
      call({ ownerId: REP_A, occurredAt: et("2026-12-08", "11:00"), direction: "inbound", result: "missed", durationSeconds: 0 }),
      call({ ownerId: REP_A, occurredAt: et("2026-12-08", "16:59"), direction: "inbound", result: "voicemail", durationSeconds: 20 }),
      // Outside office hours: missed and voicemail inbound calls are left out...
      call({ ownerId: REP_A, occurredAt: et("2026-12-08", "17:00"), direction: "inbound", result: "missed", durationSeconds: 0 }),
      call({ ownerId: REP_A, occurredAt: et("2026-12-09", "06:30"), direction: "inbound", result: "voicemail", durationSeconds: 30 }),
      call({ ownerId: REP_A, occurredAt: et("2026-12-06", "10:00"), direction: "inbound", result: "missed", durationSeconds: 0 }), // Sunday
      // ...but an answered after-hours call and the rep's own outbound calls still count.
      call({ ownerId: REP_A, occurredAt: et("2026-12-09", "18:00"), direction: "inbound", result: "connected", durationSeconds: 60 }),
      call({ ownerId: REP_A, occurredAt: et("2026-12-09", "19:00"), direction: "outbound", result: "missed", durationSeconds: 0 }),
    ];
    const week = range("2026-12-06", "2026-12-11");

    const on = computeCalls(ctx({ activities: acts }, asOf), ONLY_A, week);
    expect(on.afterHoursMissedInbound).toBe(3);
    expect([on.inbound, on.outbound, on.missed, on.voicemail, on.missedOrVoicemailInbound]).toEqual([4, 1, 2, 1, 2]);
    expect(on.inboundAnswerRate.value).toBe(50); // 2 answered of 4
    expect(on.inboundMissedRate.value).toBe(50);
    expect(on.daily.find((d) => d.dateKey === "2026-12-06")).toBeUndefined(); // the Sunday call left no trace
    expect(on.coverage.note).toMatch(/3 inbound calls missed outside office hours are not counted/);

    const off = computeCalls(ctx({ activities: acts }, asOf, { ignoreAfterHoursMissedCalls: false }), ONLY_A, week);
    expect(off.afterHoursMissedInbound).toBe(0);
    expect([off.inbound, off.missedOrVoicemailInbound]).toEqual([7, 5]);
    expect(off.inboundAnswerRate.value).toBeCloseTo((2 / 7) * 100);
    expect(off.coverage.note ?? "").not.toMatch(/office hours/);
  });

  it("team per-week figures are per rep (combined calls ÷ combined rep-weeks)", () => {
    const acts = [
      ...Array.from({ length: 30 }, (_, i) => call({ ownerId: REP_A, occurredAt: et("2026-12-08", `09:${String(i).padStart(2, "0")}`), direction: "outbound" })),
      ...Array.from({ length: 10 }, (_, i) => call({ ownerId: REP_B, occurredAt: et("2026-12-08", `10:${String(i).padStart(2, "0")}`), direction: "outbound" })),
    ];
    const c = ctx({ activities: acts }, asOf);
    expect(computeCalls(c, { repIds: [REP_A, REP_B], productLine: null }, R).perWeek.outbound).toBe(20);
  });
});

describe("calls on the scorecard", () => {
  it("explains how a total becomes the weekly figure that is scored", async () => {
    const { measureScope } = await import("@/lib/metrics/scorecard");
    const { factLine } = await import("@/lib/services/scorecard");
    const days = ["01", "02", "03", "04", "07", "08", "09", "10", "11", "14", "15", "16"];
    const c = ctx({ activities: days.map((d) => call({ ownerId: REP_A, occurredAt: et(`2026-12-${d}`, "10:00"), direction: "outbound" })) }, et("2026-12-16", "18:00"));
    const m = measureScope(c, ONLY_A, range("2026-12-01", "2026-12-16"));
    // 12 calls in 12 working days = 1 a day = 5 a week: the same numbers the Actual column shows.
    expect(m.outbound_calls.value).toBeCloseTo(5);
    expect(factLine(m.outbound_calls.facts[0])).toBe("12 outbound calls in 12 working days, which averages 5.0 a week");
    // 12 two-minute calls = 0.4 hours, shown in tenths rather than rounded away to 0.
    expect(factLine(m.talk_time.facts[0])).toBe("0.4 hours on connected calls in 12 working days, which averages 0.2 hours a week");
  });
});
