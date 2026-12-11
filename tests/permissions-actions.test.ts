import { describe, expect, it } from "vitest";
import {
  canCompareReps,
  canConfigureIntegrations,
  canExport,
  canManageGoals,
  canViewCustomerRecords,
  canViewLeaderboard,
  canViewRep,
  canViewSyncLogs,
  canViewTeamMetrics,
  visibleRepIds,
  type Viewer,
} from "@/lib/auth/permissions";
import { buildActionItems } from "@/lib/metrics/action-center";
import { isPermanentlyExcludedName } from "@/lib/config/roster";
import { ALL, ONLY_A, REP_A, REP_B, call, ctx, et, lead, opp, quote } from "./helpers";

const admin: Viewer = { userId: "u1", email: null, name: "Admin", role: "admin", repId: null };
const manager: Viewer = { userId: "u2", email: null, name: "Manager", role: "management", repId: null };
const repA: Viewer = { userId: "u3", email: null, name: "Rep A", role: "rep", repId: REP_A };
const unlinkedRep: Viewer = { userId: "u4", email: null, name: "New", role: "rep", repId: null };

describe("permissions", () => {
  it("administrators can do everything", () => {
    for (const f of [canManageGoals, canConfigureIntegrations, canViewSyncLogs, canExport, canCompareReps]) expect(f(admin)).toBe(true);
  });

  it("management can view and export but not manage goals, users or integrations", () => {
    expect(canViewRep(manager, REP_B)).toBe(true);
    expect(canViewCustomerRecords(manager, REP_B)).toBe(true);
    expect(canExport(manager)).toBe(true);
    expect(canCompareReps(manager)).toBe(true);
    expect(canManageGoals(manager)).toBe(false);
    expect(canConfigureIntegrations(manager)).toBe(false);
    expect(canViewSyncLogs(manager)).toBe(false);
  });

  it("reps see team metrics and only their own detail", () => {
    expect(canViewTeamMetrics(repA)).toBe(true);
    expect(canViewRep(repA, REP_A)).toBe(true);
    expect(canViewRep(repA, REP_B)).toBe(false);
    expect(canViewCustomerRecords(repA, REP_B)).toBe(false);
    expect(canCompareReps(repA)).toBe(false);
    expect(canExport(repA)).toBe(false);
    expect(canManageGoals(repA)).toBe(false);
  });

  it("a rep login not yet linked to a Salesforce user sees no individual data", () => {
    expect(canViewRep(unlinkedRep, REP_A)).toBe(false);
    expect(visibleRepIds(unlinkedRep, [REP_A, REP_B])).toEqual([]);
  });

  it("reps only see approved leaderboards", () => {
    expect(canViewLeaderboard(repA, "outbound_calls", ["outbound_calls"])).toBe(true);
    expect(canViewLeaderboard(repA, "win_rate", ["outbound_calls"])).toBe(false);
    expect(canViewLeaderboard(manager, "win_rate", [])).toBe(true);
  });

  it("narrows customer-level lists to a rep's own records", () => {
    expect(visibleRepIds(repA, [REP_A, REP_B])).toEqual([REP_A]);
    expect(visibleRepIds(manager, [REP_A, REP_B])).toEqual([REP_A, REP_B]);
  });

  it("blocks the permanently excluded names", () => {
    expect(isPermanentlyExcludedName(" mark  zook ")).toBe(true);
    expect(isPermanentlyExcludedName("Nicole Bucala")).toBe(true);
    expect(isPermanentlyExcludedName("Nate Zook")).toBe(false);
  });
});

describe("action center", () => {
  const asOf = et("2026-12-11", "12:00");

  it("flags uncontacted leads, high priority once past the response target", () => {
    const fresh = lead({ ownerId: REP_A, createdAt: et("2026-12-11", "10:00") });
    const old = lead({ ownerId: REP_A, createdAt: et("2026-12-09", "10:00") });
    const ignored = lead({ ownerId: REP_A, createdAt: et("2026-12-09", "10:00"), status: "Unqualified" });
    const items = buildActionItems(ctx({ leads: [fresh, old, ignored] }, asOf), ONLY_A);
    expect(items.map((i) => [i.recordId, i.priority, i.reasons[0].code])).toEqual([
      [old.id, "high", "lead_overdue"],
      [fresh.id, "medium", "lead_not_contacted"],
    ]);
  });

  it("flags a missed follow-up only if nothing has happened since", () => {
    const o1 = opp({ ownerId: REP_A, amount: 20000 });
    const o2 = opp({ ownerId: REP_A, amount: 20000 });
    const sent = et("2026-11-23", "10:00"); // day-2 window closes Wed Nov 25
    const items = buildActionItems(
      ctx(
        {
          opportunities: [o1, o2],
          quotes: [quote(o1.id, sent, 20000), quote(o2.id, sent, 20000)],
          activities: [
            call({ ownerId: REP_A, occurredAt: et("2026-11-24"), direction: "inbound", opportunityId: o1.id }),
            call({ ownerId: REP_A, occurredAt: et("2026-11-24"), direction: "inbound", opportunityId: o2.id }),
            call({ ownerId: REP_A, occurredAt: et("2026-12-10"), direction: "outbound", opportunityId: o2.id }),
          ],
        },
        asOf,
      ),
      ONLY_A,
    );
    const codes = (id: string) => items.find((i) => i.recordId === id)?.reasons.map((r) => r.code) ?? [];
    expect(codes(o1.id)).toContain("follow_up_missed");
    expect(codes(o2.id)).not.toContain("follow_up_missed");
  });

  it("flags high-value open quotes without recent activity", () => {
    const o = opp({ ownerId: REP_A });
    const items = buildActionItems(ctx({ opportunities: [o], quotes: [quote(o.id, et("2026-11-02"), 80000)] }, asOf), ONLY_A);
    expect(items[0].reasons.map((r) => r.code)).toContain("high_value_stale");
    expect(items[0].daysSinceLastActivity).toBe(39);
    expect(items[0].priority).toBe("high");
  });

  it("does not list open quotes first sent before the lookback period", () => {
    const o = opp({ ownerId: REP_A });
    // Default lookback is 60 days; Aug 1 is well before it.
    const items = buildActionItems(ctx({ opportunities: [o], quotes: [quote(o.id, et("2026-08-01"), 80000)] }, asOf), ONLY_A);
    expect(items).toEqual([]);
  });

  it("flags missed inbound calls that were never returned", () => {
    const items = buildActionItems(
      ctx(
        {
          activities: [
            call({ ownerId: REP_A, occurredAt: et("2026-12-10", "09:00"), direction: "inbound", result: "missed", leadId: "00QX" }),
            call({ ownerId: REP_A, occurredAt: et("2026-12-10", "09:30"), direction: "inbound", result: "voicemail", leadId: "00QY" }),
            call({ ownerId: REP_A, occurredAt: et("2026-12-10", "11:00"), direction: "outbound", leadId: "00QY" }),
            call({ ownerId: REP_A, occurredAt: et("2026-12-10", "12:00"), direction: "inbound", result: "missed" }), // unidentifiable
          ],
        },
        asOf,
      ),
      ONLY_A,
    );
    expect(items.map((i) => i.recordId)).toEqual(["00QX"]);
  });

  it("only shows the viewer's own items when scoped to one rep", () => {
    const l1 = lead({ ownerId: REP_A, createdAt: et("2026-12-10") });
    const l2 = lead({ ownerId: REP_B, createdAt: et("2026-12-10"), productLine: "Kennels" });
    const c = ctx({ leads: [l1, l2] }, asOf);
    expect(buildActionItems(c, ONLY_A).map((i) => i.repId)).toEqual([REP_A]);
    expect(buildActionItems(c, ALL)).toHaveLength(2);
  });
});
