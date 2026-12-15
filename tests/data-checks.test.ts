import { describe, expect, it } from "vitest";
import { computeDataChecks } from "@/lib/metrics/data-checks";
import { REP_A, REP_B, call, ctx, email, et, lead, range } from "./helpers";

// December 2026: call data is available (from Sep 16), Dec 7–11 is a full work week.
const asOf = et("2026-12-14", "12:00");
const week = range("2026-12-07", "2026-12-11");

describe("data checks", () => {
  it("flags missing emails, unlinked calls and leads with nothing logged", () => {
    const l1 = lead({ ownerId: REP_A, createdAt: et("2026-12-07", "09:00") });
    const l2 = lead({ ownerId: REP_A, createdAt: et("2026-12-08", "09:00") });
    const l3 = lead({ ownerId: REP_B, createdAt: et("2026-12-09", "09:00") });
    const c = ctx(
      {
        leads: [l1, l2, l3],
        activities: [
          call({ ownerId: REP_A, occurredAt: et("2026-12-07", "10:00"), direction: "outbound", leadId: l1.id }),
          call({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), direction: "outbound" }), // not linked to anything
        ],
      },
      asOf,
    );
    const d = computeDataChecks(c, week);
    const by = new Map(d.checks.map((x) => [x.key, x]));
    expect(by.get("emails")?.level).toBe("problem");
    expect(by.get("linking")?.level).toBe("problem");
    expect(by.get("linking")?.finding).toMatch(/1 attached in Salesforce and 0 matched by the number dialed\. 1 is still not linked/);
    expect(by.get("lead_activity")?.finding).toMatch(/33.3% of 3 new leads/);
    expect(d.leadFunnel.map((s) => s.count)).toEqual([3, 3, 1, 1, 1]);
    expect(d.activityByKind.find((a) => a.kind === "Outbound calls")).toEqual({ kind: "Outbound calls", total: 2, linked: 1, byPhone: 0 });
  });

  it("is satisfied when emails are imported and every lead is reached", () => {
    const l1 = lead({ ownerId: REP_A, createdAt: et("2026-12-07", "09:00") });
    const c = ctx(
      {
        leads: [l1],
        activities: [
          email({ ownerId: REP_A, occurredAt: et("2026-12-07", "09:30"), kind: "email_outbound", leadId: l1.id }),
          call({ ownerId: REP_A, occurredAt: et("2026-12-07", "10:00"), direction: "outbound", leadId: l1.id }),
          call({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), direction: "outbound", leadId: l1.id }),
        ],
      },
      asOf,
    );
    const by = new Map(computeDataChecks(c, week).checks.map((x) => [x.key, x]));
    expect(by.get("emails")?.level).toBe("ok");
    expect(by.get("linking")?.level).toBe("ok");
    expect(by.get("lead_activity")?.level).toBe("ok");
    expect(by.get("capacity")?.level).toBe("ok");
  });

  it("warns when there are fewer outbound calls than new leads", () => {
    const leads = Array.from({ length: 10 }, (_, i) => lead({ ownerId: REP_A, createdAt: et("2026-12-07", `${String(9 + (i % 8)).padStart(2, "0")}:00`) }));
    const c = ctx({ leads, activities: [call({ ownerId: REP_A, occurredAt: et("2026-12-07", "10:00"), direction: "outbound", leadId: leads[0].id })] }, asOf);
    const capacity = computeDataChecks(c, week).checks.find((x) => x.key === "capacity")!;
    expect(capacity.level).toBe("warning");
    expect(capacity.finding).toMatch(/About 2 new leads per working day and 0 outbound calls/);
  });
});
