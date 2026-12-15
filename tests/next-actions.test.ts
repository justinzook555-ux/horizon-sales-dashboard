import { describe, expect, it } from "vitest";
import { applyVerification, buildActionItems, type ActionItem, type ActionReason } from "@/lib/metrics/action-center";
import { buildNextActions, type NextActionsInput } from "@/lib/metrics/next-actions";
import { ONLY_A, REP_A, TZ, call, ctx, et, lead, opp, quote } from "./helpers";

// Friday Dec 11, 2026, noon Eastern.
const AS_OF = et("2026-12-11", "12:00");

describe("Action Center timing", () => {
  it("puts uncontacted leads in today, overdue or upcoming by their same-business-day deadline", () => {
    const fresh = lead({ ownerId: REP_A, createdAt: et("2026-12-11", "10:00") });
    const old = lead({ ownerId: REP_A, createdAt: et("2026-12-09", "10:00") });
    const items = buildActionItems(ctx({ leads: [fresh, old] }, AS_OF), ONLY_A);
    const byId = new Map(items.map((i) => [i.recordId, i]));
    expect(byId.get(fresh.id)?.timing).toBe("today");
    expect(byId.get(old.id)?.timing).toBe("overdue");

    // A lead that arrives after closing on Friday is due by close of business Monday.
    const late = lead({ ownerId: REP_A, createdAt: et("2026-12-11", "19:00") });
    const evening = buildActionItems(ctx({ leads: [late] }, et("2026-12-11", "20:00")), ONLY_A);
    expect(evening[0].timing).toBe("upcoming");
    expect(evening[0].due?.toISOString()).toBe(et("2026-12-14", "17:00").toISOString());
  });

  it("lists an open follow-up window as work still possible, and a closed one as already missed", () => {
    const fresh = opp({ ownerId: REP_A, amount: 20000 });
    const stale = opp({ ownerId: REP_A, amount: 20000 });
    const items = buildActionItems(
      ctx(
        {
          opportunities: [fresh, stale],
          // Wed Dec 9: day-2 window (business days 0–2) closes Fri Dec 11 at close of business.
          // Mon Nov 23: every window has closed with nothing logged.
          quotes: [quote(fresh.id, et("2026-12-09", "10:00"), 20000), quote(stale.id, et("2026-11-23", "10:00"), 20000)],
        },
        AS_OF,
      ),
      ONLY_A,
    );
    const f = items.find((i) => i.recordId === fresh.id)!;
    expect(f.reasons.map((r) => [r.code, r.timing])).toEqual([["follow_up_due", "today"]]);
    expect(f.timing).toBe("today");

    const s = items.find((i) => i.recordId === stale.id)!;
    expect(s.reasons.every((r) => r.timing === "expired")).toBe(true);
    expect(s.reasons.map((r) => r.code)).toEqual(expect.arrayContaining(["follow_up_missed", "no_engagement"]));
    expect(s.timing).toBe("expired");
    // Work still possible is listed before misses that can no longer change.
    expect(items.indexOf(f)).toBeLessThan(items.indexOf(s));
  });

  it("does not ask for a follow-up once one has been logged in the open window", () => {
    const o = opp({ ownerId: REP_A });
    const items = buildActionItems(
      ctx(
        {
          opportunities: [o],
          quotes: [quote(o.id, et("2026-12-09", "10:00"))],
          activities: [call({ ownerId: REP_A, occurredAt: et("2026-12-10", "11:00"), direction: "outbound", opportunityId: o.id, result: "connected", durationSeconds: 300 })],
        },
        AS_OF,
      ),
      ONLY_A,
    );
    expect(items.flatMap((i) => i.reasons.map((r) => r.code))).not.toContain("follow_up_due");
  });

  it("takes an item's priority from work still possible, not from a miss that can no longer change", () => {
    const o = opp({ ownerId: REP_A, amount: 20000 });
    // Sent Thu Nov 26: the day-7 window (Dec 1–5) closed with nothing logged; day 14 (Dec 8–12) is open until Saturday.
    // Under "every window must have a follow-up", that day-7 miss is final.
    const everyWindow = { followUpAnyWindowPasses: false };
    const items = buildActionItems(ctx({ opportunities: [o], quotes: [quote(o.id, et("2026-11-26", "10:00"), 20000)] }, et("2026-12-10", "12:00"), everyWindow), ONLY_A);
    const i = items[0];
    expect(i.reasons.map((r) => [r.code, r.timing, r.priority])).toEqual(
      expect.arrayContaining([
        ["follow_up_due", "upcoming", "low"],
        ["follow_up_missed", "expired", "medium"],
      ]),
    );
    expect(i.timing).toBe("upcoming");
    expect(i.priority).toBe("low");
    expect(applyVerification(items, ["follow_up", "engagement"])[0].priority).toBe("low");
  });

  it("with one window enough, an earlier miss isn't final while a later window is open", () => {
    const o = opp({ ownerId: REP_A, amount: 20000 });
    const q = quote(o.id, et("2026-11-26", "10:00"), 20000);
    // Dec 10: windows 1 and 2 missed, window 3 (Dec 8–12) open. Still possible: no "already missed".
    const open = buildActionItems(ctx({ opportunities: [o], quotes: [q] }, et("2026-12-10", "12:00")), ONLY_A)[0];
    expect(open.reasons.map((r) => [r.code, r.timing])).toEqual(expect.arrayContaining([["follow_up_due", "upcoming"]]));
    expect(open.reasons.some((r) => r.code === "follow_up_missed")).toBe(false);
    // Dec 14: every window closed with none met: now it has failed, on record.
    const failed = buildActionItems(ctx({ opportunities: [o], quotes: [q] }, et("2026-12-14", "12:00")), ONLY_A)[0];
    const miss = failed.reasons.find((r) => r.code === "follow_up_missed");
    expect(miss).toMatchObject({ timing: "expired", label: "Missed follow-up: no follow-up in any window" });
    expect(failed.reasons.some((r) => r.code === "follow_up_due")).toBe(false);
  });

  it("with one window enough, a quote followed up once needs nothing more", () => {
    const o = opp({ ownerId: REP_A, amount: 20000 });
    const q = quote(o.id, et("2026-11-26", "10:00"), 20000);
    const done = call({ ownerId: REP_A, occurredAt: et("2026-11-27", "10:00"), direction: "outbound", opportunityId: o.id });
    const items = buildActionItems(ctx({ opportunities: [o], quotes: [q], activities: [done] }, et("2026-12-10", "12:00")), ONLY_A);
    expect(items.flatMap((i) => i.reasons.map((r) => r.code)).filter((c) => c.startsWith("follow_up"))).toEqual([]);
  });

  it("works out an item's timing from verified reasons only", () => {
    const o = opp({ ownerId: REP_A, amount: 20000 });
    const items = buildActionItems(ctx({ opportunities: [o], quotes: [quote(o.id, et("2026-12-09", "10:00"), 20000)] }, AS_OF), ONLY_A);
    expect(applyVerification(items, [])[0]).toMatchObject({ verified: false, timing: "today" });
    expect(applyVerification(items, ["follow_up"])[0]).toMatchObject({ verified: true, timing: "today" });
  });
});

// ---------------------------------------------------------------------------

let id = 0;
function item(reasons: Partial<ActionReason>[], verified = true): ActionItem {
  const rs: ActionReason[] = reasons.map((r) => ({ code: "lead_not_contacted", label: "x", priority: "medium", verified, due: null, timing: "today", ...r }));
  return {
    id: `i${++id}`,
    recordType: "Lead",
    recordId: `r${id}`,
    customerName: "C",
    repId: REP_A,
    productLine: null,
    quoteValue: null,
    daysSinceLastActivity: 0,
    reasons: rs,
    priority: "medium",
    verified,
    timing: rs[0].timing,
    due: rs[0].due,
    flaggedAt: AS_OF,
  };
}

const base = (p: Partial<NextActionsInput>): NextActionsInput => ({
  items: [],
  weekly: [],
  asOf: AS_OF,
  timezone: TZ,
  staleDays: 7,
  engagementDays: 14,
  actionHref: (reason, when) => `/action-center?rep=${REP_A}&reason=${reason}&when=${when}`,
  ...p,
});

describe("rep next actions", () => {
  const close = et("2026-12-11", "17:00");

  it("gives at most three specific actions, each with a number, a deadline and a filtered link", () => {
    const r = buildNextActions(
      base({
        items: [
          item([{ code: "lead_not_contacted", timing: "today", due: close }]),
          item([{ code: "lead_not_contacted", timing: "today", due: et("2026-12-11", "17:00") }]),
          item([{ code: "lead_overdue", timing: "overdue", due: et("2026-12-09", "17:00") }]),
          item([{ code: "follow_up_due", timing: "upcoming", due: et("2026-12-16", "17:00") }]),
          item([{ code: "follow_up_due", timing: "today", due: close }]),
          item([{ code: "missed_inbound_call", timing: "today" }]),
        ],
      }),
    );
    expect(r.actions).toHaveLength(3);
    expect(r.more).toBe(2);
    expect(r.actions.map((a) => [a.text, a.dueText])).toEqual([
      ["Contact 1 lead still waiting for a first contact", "Overdue"],
      ["Return 1 missed call from today", "Today"],
      ["Contact 2 new leads today", "By 5:00 PM today"],
    ]);
    expect(r.actions[2].href).toBe(`/action-center?rep=${REP_A}&reason=lead_not_contacted&when=today`);
  });

  it("keeps misses whose window has closed apart from work still possible", () => {
    const r = buildNextActions(
      base({
        items: [
          item([
            { code: "follow_up_due", timing: "upcoming", due: et("2026-12-16", "17:00") },
            { code: "follow_up_missed", timing: "expired", due: et("2026-12-04", "17:00") },
          ]),
          item([{ code: "no_engagement", timing: "expired" }]),
        ],
      }),
    );
    expect(r.actions.map((a) => [a.text, a.dueText])).toEqual([["Follow up on 1 quote with an open follow-up window", "By Wed, Dec 16"]]);
    expect(r.expired.map((e) => e.text)).toEqual([
      "1 open quote missed follow-up, with nothing logged since",
      "1 open quote had no conversation within 14 days of the quote",
    ]);
    expect(r.actions.some((a) => /missed|engagement/i.test(a.text))).toBe(false);
  });

  it("leaves items resting on unverified data out of the rep's actions and counts them for management", () => {
    const r = buildNextActions(base({ items: [item([{ code: "lead_overdue", timing: "overdue" }], false), item([{ code: "lead_overdue", timing: "overdue" }], false)] }));
    expect(r.actions).toEqual([]);
    expect(r.expired).toEqual([]);
    expect(r.unverified).toBe(2);
  });

  it("turns a weekly call target into a number and a deadline the rep can still reach", () => {
    // Wednesday: three working days left (Wed, Thu, Fri).
    const r = buildNextActions(
      base({
        asOf: et("2026-12-16", "09:00"),
        weekly: [
          { key: "outbound_calls", target: 20, done: 8, deadline: et("2026-12-18", "17:00"), workDaysLeft: 3, href: "/metrics/outbound_calls" },
          { key: "talk_time", target: 120, done: 130, deadline: et("2026-12-18", "17:00"), workDaysLeft: 3, href: "/metrics/talk_time" },
        ],
      }),
    );
    expect(r.actions.map((a) => [a.text, a.dueText, a.timing])).toEqual([["Make 12 more outbound calls to reach 20 this week (about 4 a day)", "By Fri, Dec 18", "upcoming"]]);
  });

  it("says nothing is due when there is no verified work", () => {
    expect(buildNextActions(base({})).actions).toEqual([]);
  });
});
