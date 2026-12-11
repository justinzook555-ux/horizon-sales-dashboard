import { describe, expect, it } from "vitest";
import { computeSpeedToContact } from "@/lib/metrics/speed-to-contact";
import { ONLY_A, REP_A, REP_B, activity, call, ctx, email, et, lead, range } from "./helpers";

const asOf = et("2026-12-11", "12:00"); // Friday noon

describe("speed to first contact", () => {
  it("measures business hours to the first outbound call or personal email", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-07", "16:00") });
    const c = ctx(
      {
        leads: [l],
        activities: [
          call({ ownerId: REP_A, occurredAt: et("2026-12-08", "09:30"), direction: "outbound", result: "missed", durationSeconds: 0, leadId: l.id }),
          email({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), kind: "email_outbound", leadId: l.id }),
        ],
      },
      asOf,
    );
    const r = computeSpeedToContact(c, ONLY_A, range("2026-12-01", "2026-12-11"));
    expect(r.rows[0].businessHours).toBeCloseTo(2.5); // 1h Mon + 1.5h Tue
    expect(r.rows[0].status).toBe("next_day");
    expect(r.sameDayRate.value).toBe(0);
  });

  it("ignores automated emails and administrative tasks", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-08", "09:00") });
    const c = ctx(
      {
        leads: [l],
        activities: [
          email({ ownerId: REP_A, occurredAt: et("2026-12-08", "09:01"), kind: "email_outbound", isAutomated: true, leadId: l.id }),
          activity({ ownerId: REP_A, occurredAt: et("2026-12-08", "09:02"), kind: "other", isAdministrative: true, leadId: l.id }),
          email({ ownerId: REP_A, occurredAt: et("2026-12-08", "13:00"), kind: "email_outbound", leadId: l.id }),
        ],
      },
      asOf,
    );
    const r = computeSpeedToContact(c, ONLY_A, range("2026-12-01", "2026-12-11"));
    expect(r.rows[0].firstContactAt).toEqual(et("2026-12-08", "13:00"));
    expect(r.rows[0].status).toBe("same_day");
  });

  it("an inbound call from the customer is not the rep's first contact", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-08", "09:00") });
    const c = ctx({ leads: [l], activities: [call({ ownerId: REP_A, occurredAt: et("2026-12-08", "09:05"), direction: "inbound", leadId: l.id })] }, asOf);
    expect(computeSpeedToContact(c, ONLY_A, range("2026-12-01", "2026-12-11")).rows[0].firstContactAt).toBeNull();
  });

  it("counts contact logged on the converted opportunity", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-08", "09:00"), isConverted: true, convertedOpportunityId: "006CONV" });
    const c = ctx({ leads: [l], activities: [call({ ownerId: REP_A, occurredAt: et("2026-12-08", "11:00"), direction: "outbound", opportunityId: "006CONV" })] }, asOf);
    expect(computeSpeedToContact(c, ONLY_A, range("2026-12-01", "2026-12-11")).rows[0].status).toBe("same_day");
  });

  it("treats a lead created after hours as due the next business day", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-07", "20:00") }); // Mon 8pm
    const c = ctx({ leads: [l], activities: [call({ ownerId: REP_A, occurredAt: et("2026-12-08", "15:00"), direction: "outbound", leadId: l.id })] }, asOf);
    const r = computeSpeedToContact(c, ONLY_A, range("2026-12-01", "2026-12-11"));
    expect(r.rows[0].status).toBe("same_day");
    expect(r.rows[0].businessHours).toBeCloseTo(7);
  });

  it("does not count brand-new uncontacted leads as failures, but does count overdue ones", () => {
    const fresh = lead({ ownerId: REP_A, createdAt: et("2026-12-11", "10:00") }); // due today 5pm
    const overdue = lead({ ownerId: REP_A, createdAt: et("2026-12-09", "10:00") });
    const quick = lead({ ownerId: REP_A, createdAt: et("2026-12-09", "10:00") });
    const c = ctx(
      {
        leads: [fresh, overdue, quick],
        activities: [call({ ownerId: REP_A, occurredAt: et("2026-12-09", "10:15"), direction: "outbound", leadId: quick.id })],
      },
      asOf,
    );
    const r = computeSpeedToContact(c, ONLY_A, range("2026-12-01", "2026-12-11"));
    expect(r.pending).toBe(1);
    expect(r.overdue).toBe(1);
    expect(r.notContacted).toBe(2);
    expect(r.sameDayRate).toEqual({ num: 1, den: 2, value: 50 });
  });

  it("buckets late contact as 'after one business day' and computes average and median", () => {
    const leads = [0, 1, 2].map(() => lead({ ownerId: REP_A, createdAt: et("2026-12-01", "09:00") }));
    const c = ctx(
      {
        leads,
        activities: [
          call({ ownerId: REP_A, occurredAt: et("2026-12-01", "10:00"), direction: "outbound", leadId: leads[0].id }), // 1h
          call({ ownerId: REP_A, occurredAt: et("2026-12-01", "12:00"), direction: "outbound", leadId: leads[1].id }), // 3h
          call({ ownerId: REP_A, occurredAt: et("2026-12-03", "09:00"), direction: "outbound", leadId: leads[2].id }), // 8h + 9h + 1h = 18h → late
        ],
      },
      asOf,
    );
    const r = computeSpeedToContact(c, ONLY_A, range("2026-12-01", "2026-12-11"));
    expect(r.medianHours).toBeCloseTo(3);
    expect(r.avgHours).toBeCloseTo((1 + 3 + 18) / 3);
    expect(r.contactedAfterOneBusinessDay).toBe(1);
  });

  it("can be limited to contact by the lead's owner", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-08", "09:00") });
    const ds = { leads: [l], activities: [call({ ownerId: REP_B, occurredAt: et("2026-12-08", "09:10"), direction: "outbound", leadId: l.id })] };
    expect(computeSpeedToContact(ctx(ds, asOf), ONLY_A, range("2026-12-01", "2026-12-11")).contacted).toBe(1);
    expect(computeSpeedToContact(ctx(ds, asOf, { customerActivityByAnyUser: false }), ONLY_A, range("2026-12-01", "2026-12-11")).contacted).toBe(0);
  });

  it("excludes leads created before call data exists instead of counting them as uncontacted", () => {
    const before = lead({ ownerId: REP_A, createdAt: et("2026-09-10", "09:00") });
    const after = lead({ ownerId: REP_A, createdAt: et("2026-09-20", "09:00") });
    const c = ctx({ leads: [before, after] }, asOf);
    const r = computeSpeedToContact(c, ONLY_A, range("2026-09-01", "2026-09-30"));
    expect(r.excludedBeforeCoverage).toBe(1);
    expect(r.leads).toBe(1);
    expect(r.coverage.partial).toBe(true);

    const none = computeSpeedToContact(c, ONLY_A, range("2026-08-01", "2026-08-31"));
    expect(none.coverage.unavailable).toBe(true);
    expect(none.sameDayRate.value).toBeNull();
  });
});
