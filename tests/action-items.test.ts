import { describe, expect, it } from "vitest";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import { agedOutReason, type ChecklistOutcome } from "@/lib/data/checklist-types";
import { computeActionItems, countsOn, isPastDue, onPeriodList, outcomeOf, periodBounds } from "@/lib/metrics/action-items";
import { addDaysToKey, startOfDayInTz } from "@/lib/time/calendar";
import { timingFor } from "@/lib/metrics/action-center";
import { adviseCircle } from "@/lib/metrics/score-advice";
import { rangeFromKeys } from "@/lib/time/ranges";
import type { MetricContext } from "@/lib/metrics/context";
import { computeScorecard, type MetricScore, type Scorecard } from "@/lib/metrics/scorecard";
import type { TargetRecord } from "@/lib/metrics/targets";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CircleCell } from "@/components/scoreboard/scoreboard";
import { buildBoard, type BoardCell } from "@/lib/metrics/board";
import { REP_A, REP_B, ctx, et, lead, range } from "./helpers";

/**
 * "Action items done" (17 December 2026, replacing talk after quote; 18
 * December 2026: the period's whole list, judged now): of everything on the
 * Action Center list for the period (items due in it, plus overdue items
 * still open when it began), the share done. Done means proved by the
 * data, or explained and approved; late still counts; a postponed item
 * counts on its new date. Open items count straight away as not done yet.
 */

const AS_OF = et("2026-12-22", "10:00");
const DEC = range("2026-12-01", "2026-12-31");
const A = { repIds: [REP_A], productLine: null };

let n = 0;
function item(p: Partial<ChecklistOutcome> & { due: string }): ChecklistOutcome {
  const { due, ...rest } = p;
  const key = `item-${++n}`;
  return {
    key,
    repId: REP_A,
    action: "follow_up",
    recordType: "Task",
    recordId: key,
    dueAt: et(due, "17:00").toISOString(),
    firstSeenAt: et(due, "08:00").toISOString(),
    state: "open",
    verification: null,
    review: null,
    snoozeUntil: null,
    closedReason: null,
    evidenceKind: null,
    completedAt: null,
    closedAt: null,
    ...rest,
  };
}
const done = (due: string, p: Partial<ChecklistOutcome> = {}) =>
  item({ due, state: "done", verification: "verified", evidenceKind: "call", completedAt: et(due, "12:00").toISOString(), ...p });
const explained = (due: string, review: ChecklistOutcome["review"]) => item({ due, state: "done", verification: "manual", review, completedAt: et(due, "12:00").toISOString() });

/** Follow-up and first-contact data marked verified, so their items are on salespeople's lists. */
const TRUSTED = { scorecard: { ...DEFAULT_BUSINESS_RULES.scorecard, scoredMetrics: ["follow_up", "first_contact"] } };

function withItems(items: ChecklistOutcome[] | null, base: MetricContext = ctx({}, AS_OF, TRUSTED)): MetricContext {
  return { ...base, checklist: items };
}

describe("which items count as done", () => {
  const items = [
    done("2026-12-10"), // proved by the data
    explained("2026-12-10", "approved"), // explained, then approved by a manager
    explained("2026-12-11", "verified_later"), // explained, then the data proved it
    done("2026-12-08", { dueAt: et("2026-12-10", "17:00").toISOString() }), // done days late: still done
    explained("2026-12-10", "pending"), // explained, waiting for review: not yet
    item({ due: "2026-12-10" }), // never done
    item({ due: "2026-12-12", state: "clarification" }), // the manager asked a question
    item({ due: "2026-12-10", state: "closed", closedReason: agedOutReason(30) }), // came off the list for being too old
    item({ due: "2026-12-10", state: "closed", closedReason: "Replaced by the next follow-up window." }),
    item({ due: "2026-12-10", state: "closed", closedReason: "The customer record is no longer in the data." }),
    done("2026-12-10", { evidenceKind: "status" }), // Salesforce closed the record first: nothing left to do
    item({ due: "2026-12-22" }), // due today at 5 PM, still open: on the list, not done yet
    item({ due: "2026-12-29" }), // due later in the period, still open: on the list, not done yet
    done("2026-12-29"), // done ahead of time: counts
    done("2026-12-10", { repId: REP_B }), // someone else's
  ];

  it("counts proved, approved and late completions; open items and explanations waiting for review count as not done yet", () => {
    const r = computeActionItems(withItems(items), A, DEC);
    // Before 18 December 2026 the two open items not yet past their day were left out (5 of 9).
    expect(r).toMatchObject({ done: 5, overdue: 2, dueLater: 2, agedOut: 1, notDone: 5, awaitingReview: 1, carriedIn: 0, available: true });
    expect(r.rate).toEqual({ num: 5, den: 11, value: (5 / 11) * 100 });
  });

  it("an explanation counts once it is approved", () => {
    const before = computeActionItems(withItems([explained("2026-12-10", "pending")]), A, DEC);
    const after = computeActionItems(withItems([explained("2026-12-10", "approved")]), A, DEC);
    expect(before.rate.value).toBe(0);
    expect(after.rate.value).toBe(100);
  });

  it("leaves out items kept off salespeople's lists because their data isn't verified", () => {
    const talk = { ...item({ due: "2026-12-10" }), action: "conversation" as const }; // talk-after-quote data
    expect(computeActionItems(withItems([talk, done("2026-12-10")]), A, DEC).rate).toMatchObject({ num: 1, den: 1 });
    const trusted = ctx({}, AS_OF, { scorecard: { ...DEFAULT_BUSINESS_RULES.scorecard, scoredMetrics: ["follow_up", "engagement"] } });
    expect(computeActionItems(withItems([talk, done("2026-12-10")], trusted), A, DEC).rate).toMatchObject({ num: 1, den: 2 });
  });

  it("reads each rep's own items", () => {
    const r = computeActionItems(withItems(items), { repIds: [REP_B], productLine: null }, DEC);
    expect(r.rate).toEqual({ num: 1, den: 1, value: 100 });
  });
});

describe("dates", () => {
  it("a postponed item counts on its new date, not the original", () => {
    const moved = item({ due: "2026-12-10", state: "snoozed", snoozeUntil: "2026-12-18" });
    const firstHalf = range("2026-12-01", "2026-12-15");
    const secondHalf = range("2026-12-16", "2026-12-31");
    expect(computeActionItems(withItems([moved]), A, firstHalf).rate.den).toBe(0);
    expect(computeActionItems(withItems([moved]), A, secondHalf)).toMatchObject({ notDone: 1 });
    // Postponed to a day still ahead but inside the period: on the list, not done yet.
    const ahead = item({ due: "2026-12-10", state: "snoozed", snoozeUntil: "2026-12-28" });
    expect(computeActionItems(withItems([ahead]), A, DEC)).toMatchObject({ dueLater: 1, rate: { num: 0, den: 1, value: 0 } });
    // Done after being postponed: still on the new date.
    const doneLater = done("2026-12-10", { snoozeUntil: "2026-12-18" });
    expect(computeActionItems(withItems([doneLater]), A, firstHalf).rate.den).toBe(0);
    expect(computeActionItems(withItems([doneLater]), A, secondHalf).rate).toMatchObject({ num: 1, den: 1 });
  });

  it("an item with no due date counts on the day it first appeared", () => {
    const o = { ...item({ due: "2026-12-14" }), dueAt: null };
    expect(computeActionItems(withItems([o]), A, range("2026-12-14", "2026-12-14"))).toMatchObject({ notDone: 1 });
  });

  it("has no figure before the Action Center checklist began, or when its items can't be read", () => {
    const nov = computeActionItems(withItems([done("2026-11-20")]), A, range("2026-11-01", "2026-11-30"));
    expect(nov).toMatchObject({ available: false, rate: { den: 0, value: null } });
    expect(DEFAULT_BUSINESS_RULES.actionChecklistStart).toBe("2026-12-09");
    expect(computeActionItems(withItems(null), A, DEC)).toMatchObject({ available: false, rate: { value: null } });
  });
});

describe("product lines", () => {
  it("follows the lead's or quote's product line; items without one only count with all product lines", () => {
    const barns = lead({ ownerId: REP_A, createdAt: et("2026-12-01"), productLine: "Barns" });
    const sheds = lead({ ownerId: REP_A, createdAt: et("2026-12-01"), productLine: "Sheds" });
    const base = ctx({ leads: [barns, sheds] }, AS_OF, TRUSTED);
    const items = [
      done("2026-12-10", { recordType: "Lead", recordId: barns.id }),
      item({ due: "2026-12-10", recordType: "Lead", recordId: sheds.id }),
      done("2026-12-10"), // a task with no product line
    ];
    expect(computeActionItems(withItems(items, base), { repIds: [REP_A], productLine: "Barns" }, DEC).rate).toMatchObject({ num: 1, den: 1 });
    expect(computeActionItems(withItems(items, base), { repIds: [REP_A], productLine: "Sheds" }, DEC).rate).toMatchObject({ num: 0, den: 1 });
    expect(computeActionItems(withItems(items, base), A, DEC).rate).toMatchObject({ num: 2, den: 3 });
  });
});

describe("on the scorecard", () => {
  const target: TargetRecord = {
    id: "t1",
    measure: "action_items_done_pct",
    scope: "company",
    scopeId: null,
    kind: "target",
    status: "approved",
    value: 85,
    effectiveFrom: "2026-12-01",
    effectiveTo: null,
    source: "test",
    notes: null,
    createdAt: "2026-12-17T00:00:00Z",
    createdBy: null,
  };
  const ten = (repId: string, doneCount: number, rest: (due: string) => ChecklistOutcome) =>
    Array.from({ length: 10 }, (_, i) => {
      const due = `2026-12-${String(10 + i).padStart(2, "0")}`;
      return i < doneCount ? done(due, { repId }) : { ...rest(due), repId };
    });
  const score = (items: ChecklistOutcome[] | null, scored = ["action_items", "follow_up"]) => {
    const c = withItems(items, ctx({}, AS_OF, { scorecard: { ...DEFAULT_BUSINESS_RULES.scorecard, scoredMetrics: scored } }));
    return computeScorecard(c, [target], { range: DEC, repIds: [REP_A, REP_B], productLine: null });
  };
  const cell = (card: ReturnType<typeof score>, repId: string) => card.reps.find((r) => r.repId === repId)!.metrics.action_items;

  it("earns the point at 85% or better", () => {
    // A: 9 of 10 done (90%). B: 8 done, 2 explained and waiting for review (80%).
    const card = score([...ten(REP_A, 9, (d) => item({ due: d })), ...ten(REP_B, 8, (d) => explained(d, "pending"))]);
    expect(cell(card, REP_A)).toMatchObject({ value: 90, target: 85, color: "green", point: 1 });
    expect(cell(card, REP_B)).toMatchObject({ value: 80, color: "red", point: 0 });
    expect(card.categories.action_items).toMatchObject({ enabled: true, repsMet: 1, repsScored: 2 });
  });

  it("a manager approving the explanations moves the rep to green", () => {
    const card = score(ten(REP_B, 8, (d) => explained(d, "approved")));
    expect(cell(card, REP_B)).toMatchObject({ value: 100, color: "green", point: 1 });
  });

  it("is not scored until its data is marked verified, or when the items can't be read", () => {
    const items = ten(REP_A, 9, (d) => item({ due: d }));
    expect(cell(score(items, ["follow_up"]), REP_A)).toMatchObject({ value: 90, point: null, reason: "not_verified" });
    expect(cell(score(null), REP_A)).toMatchObject({ value: null, point: null, color: "gray" });
  });
});

describe("the period's list, judged now (18 December 2026)", () => {
  // AS_OF: Tuesday 22 December 2026, 10:00 AM Eastern.
  const TODAY = rangeFromKeys("2026-12-22", "2026-12-22", "America/New_York", "today", "Today");
  const at = (key: string, hm: string) => et(key, hm).toISOString();

  it("Today: open items count straight away, so it reads 100% only when nothing is left", () => {
    const list = [
      done("2026-12-22", { completedAt: at("2026-12-22", "09:30") }), // done this morning
      item({ due: "2026-12-22", dueAt: at("2026-12-22", "09:00") }), // deadline passed at 9: overdue
      item({ due: "2026-12-22" }), // deadline 5 PM: due later
      explained("2026-12-22", "pending"), // explained, waiting for approval
      item({ due: "2026-12-21" }), // overdue since yesterday: carried over
    ];
    // Before this change: 1 of 1 = 100% (only the done item was counted).
    const r = computeActionItems(withItems(list), A, TODAY);
    expect(r).toMatchObject({ done: 1, overdue: 2, dueLater: 1, awaitingReview: 1, agedOut: 0, carriedIn: 1 });
    expect(r.rate).toEqual({ num: 1, den: 5, value: 20 });
    // The same list once everything is done and approved.
    const finished = [
      done("2026-12-22", { completedAt: at("2026-12-22", "09:30") }),
      done("2026-12-22", { completedAt: at("2026-12-22", "09:45") }),
      done("2026-12-22", { completedAt: at("2026-12-22", "09:50") }),
      explained("2026-12-22", "approved"),
      done("2026-12-21", { completedAt: at("2026-12-22", "09:55") }), // yesterday's, done this morning: still on today's list
    ];
    expect(computeActionItems(withItems(finished), A, TODAY)).toMatchObject({ done: 5, carriedIn: 1, rate: { num: 5, den: 5, value: 100 } });
  });

  it("an overdue item counts in every period it sat on the list, until it was done", () => {
    const lateDone = done("2026-12-15", { completedAt: at("2026-12-21", "10:00") }); // due Tue 15th, done Mon 21st
    const stillOpen = item({ due: "2026-12-15" }); // due Tue 15th, still open
    const day = (k: string) => computeActionItems(withItems([lateDone, stillOpen]), A, range(k, k));
    expect(day("2026-12-14").rate).toEqual({ num: 0, den: 0, value: null }); // before either was due
    expect(day("2026-12-15")).toMatchObject({ done: 1, overdue: 1, carriedIn: 0 }); // due that day (late still counts)
    expect(day("2026-12-18")).toMatchObject({ done: 1, overdue: 1, carriedIn: 2 }); // both still on the list
    expect(day("2026-12-21")).toMatchObject({ done: 1, overdue: 1, carriedIn: 2 }); // done during the day: counts that day
    expect(day("2026-12-22")).toMatchObject({ done: 0, overdue: 1, carriedIn: 1 }); // done yesterday: off today's list
    // A week counts each item once.
    expect(computeActionItems(withItems([lateDone, stillOpen]), A, range("2026-12-14", "2026-12-18"))).toMatchObject({ done: 1, overdue: 1, carriedIn: 0, rate: { den: 2 } });
    expect(computeActionItems(withItems([lateDone, stillOpen]), A, range("2026-12-21", "2026-12-25"))).toMatchObject({ done: 1, overdue: 1, carriedIn: 2, rate: { den: 2 } });
  });

  it("an item taken off as too old stays not done in each period it sat on the list, and leaves the lists after", () => {
    const old = item({ due: "2026-12-10", state: "closed", closedReason: agedOutReason(30), closedAt: at("2026-12-20", "06:00") });
    const day = (k: string) => computeActionItems(withItems([old]), A, range(k, k));
    expect(day("2026-12-10")).toMatchObject({ agedOut: 1, carriedIn: 0, rate: { value: 0 } });
    expect(day("2026-12-19")).toMatchObject({ agedOut: 1, carriedIn: 1 });
    expect(day("2026-12-20")).toMatchObject({ agedOut: 1, carriedIn: 1 }); // taken off during the day
    expect(day("2026-12-21").rate.den).toBe(0);
  });

  it("an item that came off the list at an unknown time counts on its own day only", () => {
    const unknown = done("2026-12-15", { completedAt: null });
    expect(computeActionItems(withItems([unknown]), A, range("2026-12-15", "2026-12-15")).rate).toMatchObject({ num: 1, den: 1 });
    expect(computeActionItems(withItems([unknown]), A, range("2026-12-16", "2026-12-16")).rate.den).toBe(0);
  });

  it("isn't carried back into periods before it first appeared on the list", () => {
    const lateArrival = item({ due: "2026-12-10", firstSeenAt: at("2026-12-20", "08:00") });
    expect(computeActionItems(withItems([lateArrival]), A, range("2026-12-15", "2026-12-15")).rate.den).toBe(0);
    expect(computeActionItems(withItems([lateArrival]), A, range("2026-12-20", "2026-12-20"))).toMatchObject({ overdue: 1, carriedIn: 1 });
    // On its own due day it counts, as before.
    expect(computeActionItems(withItems([lateArrival]), A, range("2026-12-10", "2026-12-10"))).toMatchObject({ overdue: 1, carriedIn: 0 });
  });

  it("future items: due after the period, or postponed past it, aren't on its list", () => {
    const tomorrow = item({ due: "2026-12-23" });
    const postponed = item({ due: "2026-12-10", state: "snoozed", snoozeUntil: "2026-12-28" });
    expect(computeActionItems(withItems([tomorrow, postponed]), A, TODAY).rate).toEqual({ num: 0, den: 0, value: null });
  });

  it("items no longer needed stay off the list, also when overdue from before", () => {
    const list = [
      item({ due: "2026-12-15", state: "closed", closedReason: "Replaced by the next follow-up window.", closedAt: at("2026-12-22", "09:00") }),
      done("2026-12-15", { evidenceKind: "status", completedAt: at("2026-12-22", "09:00") }), // Salesforce closed the record
      { ...item({ due: "2026-12-15" }), action: "conversation" as const }, // data not marked verified
      item({ due: "2026-12-15", repId: REP_B }), // someone else's
    ];
    expect(computeActionItems(withItems(list), A, TODAY).rate).toEqual({ num: 0, den: 0, value: null });
  });

  it("past its deadline means what the Action Center shows as overdue", () => {
    const c = withItems([]);
    const cases = [
      item({ due: "2026-12-22", dueAt: at("2026-12-22", "09:00") }),
      item({ due: "2026-12-22" }),
      item({ due: "2026-12-21" }),
      item({ due: "2026-12-23" }),
      { ...item({ due: "2026-12-22" }), dueAt: null, firstSeenAt: at("2026-12-22", "08:00") },
      { ...item({ due: "2026-12-21" }), dueAt: null, firstSeenAt: at("2026-12-21", "08:00") },
      item({ due: "2026-12-22", dueAt: startOfDayInTz("2026-12-23", "America/New_York").toISOString() }), // midnight tonight: "by the end of today"
      item({ due: "2026-12-21", dueAt: startOfDayInTz("2026-12-22", "America/New_York").toISOString() }), // passed at midnight last night
    ];
    const seen = cases.map((o) => {
      const timing = timingFor(o.dueAt ? new Date(o.dueAt) : null, new Date(o.firstSeenAt), c);
      expect(isPastDue(o, AS_OF, "America/New_York")).toBe(timing === "overdue");
      // On today's list exactly when the Action Center shows it as due today or overdue (it is open and listed).
      const today = countsOn(o, "America/New_York") <= "2026-12-22";
      expect(today).toBe(timing === "today" || timing === "overdue");
      return timing;
    });
    expect(seen).toEqual(["overdue", "today", "overdue", "upcoming", "today", "overdue", "today", "overdue"]);
  });

  it("a deadline at midnight belongs to the day it ends (day-7 and day-14 follow-up windows)", () => {
    const tonight = item({ due: "2026-12-22", dueAt: startOfDayInTz("2026-12-23", "America/New_York").toISOString() });
    expect(countsOn(tonight, "America/New_York")).toBe("2026-12-22"); // before this review: the 23rd
    expect(computeActionItems(withItems([tonight]), A, TODAY)).toMatchObject({ dueLater: 1, carriedIn: 0, rate: { den: 1 } });
    expect(computeActionItems(withItems([tonight]), A, range("2026-12-21", "2026-12-21")).rate.den).toBe(0);
    // Still open tomorrow: carried over onto tomorrow's list.
    expect(computeActionItems(withItems([tonight]), A, range("2026-12-23", "2026-12-23"))).toMatchObject({ carriedIn: 1, rate: { den: 1 } });
  });

  it("time-zone and daylight-saving boundaries: a day runs midnight to midnight Eastern", () => {
    // Daylight saving starts Sunday 14 March 2027 (a 23-hour day) and ends Sunday 7 November 2027 (25 hours).
    const spring = periodBounds({ startKey: "2027-03-14", endKey: "2027-03-14" }, "America/New_York");
    expect(new Date(spring.startMs).toISOString()).toBe("2027-03-14T05:00:00.000Z");
    expect(new Date(spring.endMs).toISOString()).toBe("2027-03-15T04:00:00.000Z");
    const fall = periodBounds({ startKey: "2027-11-07", endKey: "2027-11-07" }, "America/New_York");
    expect((fall.endMs - fall.startMs) / 3_600_000).toBe(25);
    // Due Friday 12 March, done Sunday 14 March at 12:30 AM Eastern (05:30 UTC): on Saturday's and Sunday's lists, not Monday's.
    const o = done("2027-03-12", { completedAt: "2027-03-14T05:30:00.000Z" });
    const on = (k: string) => onPeriodList(o, countsOn(o, "America/New_York"), periodBounds({ startKey: k, endKey: k }, "America/New_York"));
    expect([on("2027-03-12"), on("2027-03-13"), on("2027-03-14"), on("2027-03-15")]).toEqual(["due", "carried_in", "carried_in", null]);
    // Done at 11:30 PM Eastern on Saturday 13 March (04:30 UTC on the 14th): off Sunday's list.
    const late = done("2027-03-12", { completedAt: "2027-03-14T04:30:00.000Z" });
    const onLate = (k: string) => onPeriodList(late, countsOn(late, "America/New_York"), periodBounds({ startKey: k, endKey: k }, "America/New_York"));
    expect([onLate("2027-03-13"), onLate("2027-03-14")]).toEqual(["carried_in", null]);
  });

  it("boundaries of late completion: done at the very start of a day is on that day's list; a moment before is not", () => {
    const at0 = done("2026-12-15", { completedAt: startOfDayInTz("2026-12-18", "America/New_York").toISOString() });
    const before = done("2026-12-15", { completedAt: new Date(startOfDayInTz("2026-12-18", "America/New_York").getTime() - 1).toISOString() });
    const day18 = range("2026-12-18", "2026-12-18");
    expect(computeActionItems(withItems([at0]), A, day18)).toMatchObject({ done: 1, carriedIn: 1 });
    expect(computeActionItems(withItems([before]), A, day18).rate.den).toBe(0);
  });

  it("done (by the proof's time) before it ever appeared on the list: not carried into days it was never listed", () => {
    // Due 10th; the proof is dated the 12th, but the item first appeared already done on the 15th.
    const o = done("2026-12-10", { completedAt: at("2026-12-12", "10:00"), firstSeenAt: at("2026-12-15", "08:00") });
    for (const k of ["2026-12-11", "2026-12-12", "2026-12-13", "2026-12-15"]) expect(computeActionItems(withItems([o]), A, range(k, k)).rate.den).toBe(0);
    expect(computeActionItems(withItems([o]), A, range("2026-12-10", "2026-12-10"))).toMatchObject({ done: 1 });
    // Same day: the proof is dated 10:00 on the 15th but the item only appeared (already done) at 15:00.
    const sameDay = done("2026-12-10", { completedAt: at("2026-12-15", "10:00"), firstSeenAt: at("2026-12-15", "15:00") });
    expect(computeActionItems(withItems([sameDay]), A, range("2026-12-15", "2026-12-15")).rate.den).toBe(0);
    expect(computeActionItems(withItems([sameDay]), A, range("2026-12-14", "2026-12-16")).rate.den).toBe(0);
    expect(computeActionItems(withItems([sameDay]), A, range("2026-12-10", "2026-12-15"))).toMatchObject({ done: 1, carriedIn: 0 });
    // Listed first, finished later the same day: carried in and done.
    const listedFirst = done("2026-12-10", { completedAt: at("2026-12-15", "15:00"), firstSeenAt: at("2026-12-15", "10:00") });
    expect(computeActionItems(withItems([listedFirst]), A, range("2026-12-15", "2026-12-15"))).toMatchObject({ done: 1, carriedIn: 1 });
  });

  it("no double counting: a period's list is exactly the items on any of its days' lists, each once, and the counts add up", () => {
    // A fixed pseudo-random mix of items around Christmas 2026.
    let seed = 20261218;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
    const days = Array.from({ length: 25 }, (_, i) => addDaysToKey("2026-12-09", i));
    const t = (k: string, h: number) => new Date(startOfDayInTz(k, "America/New_York").getTime() + h * 3_600_000).toISOString();
    const states: ChecklistOutcome["state"][] = ["open", "done", "closed", "snoozed", "clarification", "reopened"];
    const mix: ChecklistOutcome[] = Array.from({ length: 400 }, () => {
      const due = pick(days);
      const state = pick(states);
      const seenDay = addDaysToKey(due, -Math.floor(rnd() * 4) + Math.floor(rnd() * 3));
      const dueAt = rnd() < 0.15 ? null : t(due, pick([0, 9, 12, 17, 24]));
      const leftDay = addDaysToKey(due, Math.floor(rnd() * 12) - 2);
      const leftAt = rnd() < 0.08 ? null : t(leftDay, Math.floor(rnd() * 24));
      return item({
        due,
        dueAt,
        firstSeenAt: t(seenDay, 8),
        state,
        verification: state === "done" ? pick(["verified", "manual"] as const) : null,
        review: state === "done" ? pick([null, "pending", "approved", "verified_later"] as const) : null,
        evidenceKind: state === "done" && rnd() < 0.1 ? "status" : null,
        closedReason: state === "closed" ? pick([agedOutReason(30), "Replaced by the next follow-up window."]) : null,
        snoozeUntil: state === "snoozed" || rnd() < 0.1 ? addDaysToKey(due, 1 + Math.floor(rnd() * 6)) : null,
        completedAt: state === "done" ? leftAt : null,
        closedAt: state === "closed" ? leftAt : null,
      });
    });
    const tz = "America/New_York";
    const listed = (startKey: string, endKey: string) => {
      const p = periodBounds({ startKey, endKey }, tz);
      return new Set(mix.filter((o) => onPeriodList(o, countsOn(o, tz), p) && outcomeOf(o, AS_OF, tz) !== "excluded").map((o) => o.key));
    };
    for (let i = 0; i < 60; i++) {
      const a = pick(days);
      const b = addDaysToKey(a, Math.floor(rnd() * 9));
      const whole = listed(a, b);
      const union = new Set<string>();
      for (let k = a; k <= b; k = addDaysToKey(k, 1)) for (const key of listed(k, k)) union.add(key);
      expect([...whole].sort()).toEqual([...union].sort());
      const r = computeActionItems(withItems(mix), A, range(a, b));
      expect(r.rate.den).toBe(whole.size);
      expect(r.done + r.overdue + r.dueLater + r.awaitingReview + r.agedOut).toBe(r.rate.den);
      expect(r.notDone).toBe(r.overdue + r.dueLater + r.agedOut);
      expect(r.carriedIn).toBeLessThanOrEqual(r.rate.den);
      expect(r.rate.value === null).toBe(r.rate.den === 0);
    }
  });

  describe("on the scoreboard", () => {
    const target80: TargetRecord = {
      id: "t80",
      measure: "action_items_done_pct",
      scope: "company",
      scopeId: null,
      kind: "target",
      status: "approved",
      value: 80,
      effectiveFrom: "2026-12-01",
      effectiveTo: null,
      source: "test",
      notes: null,
      createdAt: "2026-12-18T00:00:00Z",
      createdBy: null,
    };
    const scoreToday = (items: ChecklistOutcome[]) => {
      const c = withItems(items, ctx({}, AS_OF, { scorecard: { ...DEFAULT_BUSINESS_RULES.scorecard, scoredMetrics: ["action_items", "follow_up"] } }));
      return computeScorecard(c, [target80], { range: TODAY, repIds: [REP_A], productLine: null }).reps[0].metrics.action_items;
    };
    const adviceCtx = { todayKey: "2026-12-22", engagementWindowDays: 14 };

    it("Today with open items is no longer 100%, and the circle says what it counts", () => {
      // 6 done today, 3 due later today, 2 overdue from before, 1 waiting for approval: 6 of 12.
      const items = [
        ...Array.from({ length: 6 }, () => done("2026-12-22", { completedAt: at("2026-12-22", "09:00") })),
        ...Array.from({ length: 3 }, () => item({ due: "2026-12-22" })),
        ...Array.from({ length: 2 }, () => item({ due: "2026-12-18" })),
        explained("2026-12-22", "pending"),
      ];
      const m = scoreToday(items);
      expect(m).toMatchObject({ value: 50, sample: 12, color: "red", point: 0 });
      const advice = adviseCircle(m, adviceCtx);
      expect(advice.lines).toEqual(
        expect.arrayContaining([
          { label: "Done", value: "50%", sub: "6 of 12 action items" },
          { label: "Left", value: "41.7%", sub: "5 of 12 still to do in the Action Center: 2 overdue · 3 due later" },
          { label: "Pending review", value: "8.3%", sub: "1 of 12: completed by the salesperson, waiting for a manager's approval or for the data to confirm it" },
          { label: "On the list", value: "12 action items", sub: "10 due today + 2 overdue from before, carried over" },
        ]),
      );
      expect(advice.lines.map((l) => l.label)).not.toContain("Actual");
      // 80% of 12 is 9.6, so 10 done: 4 more of the 5 still to do.
      expect(advice.action).toBe("Finish 4 of the 5 action items still to do in the Action Center to earn this point.");
    });

    it("an empty list gives no figure and isn't counted", () => {
      const m = scoreToday([]);
      expect(m).toMatchObject({ value: null, point: null, reason: "no_data" });
      expect(adviseCircle(m, adviceCtx).note).toBe("Not counted: nothing was on the Action Center list for this period, so there is no figure.");
    });

    it("too few items: shown with its list, not counted", () => {
      const m = scoreToday([done("2026-12-22", { completedAt: at("2026-12-22", "09:00") }), item({ due: "2026-12-22" })]);
      expect(m).toMatchObject({ value: 50, point: null, reason: "too_few" });
      expect(adviseCircle(m, adviceCtx).lines).toEqual(
        expect.arrayContaining([
          { label: "Done", value: "50%", sub: "1 of 2 action items" },
          { label: "Left", value: "50%", sub: "1 of 2 still to do in the Action Center: 1 due later" },
          { label: "On the list", value: "2 action items", sub: "2 due today" },
        ]),
      );
    });

    describe("each salesperson's cell: the list by where each item is now", () => {
      const rules = { scorecard: { ...DEFAULT_BUSINESS_RULES.scorecard, scoredMetrics: ["action_items", "follow_up"] } };
      const links = { rep: (id: string) => `/reps/${id}`, category: (k: string) => `/metrics/${k}`, cell: (k: string, id: string) => `/metrics/${k}?rep=${id}` };
      /**
       * Today's list as of 10:00: `d` done (09:00), `o` still open (deadline 17:00), `p` completed
       * and pending review, `t` taken off as too old this morning (due 10 Dec, still on the list then).
       */
      const boardFor = (d: number, o: number, p = 0, t = 0, overdue = 0) => {
        const items = [
          ...Array.from({ length: d }, () => done("2026-12-22", { completedAt: at("2026-12-22", "09:00") })),
          ...Array.from({ length: o }, () => item({ due: "2026-12-22" })),
          ...Array.from({ length: overdue }, () => item({ due: "2026-12-18" })),
          ...Array.from({ length: p }, () => ({ ...explained("2026-12-22", "pending"), completedAt: at("2026-12-22", "09:30") })),
          ...Array.from({ length: t }, () => item({ due: "2026-12-10", state: "closed", closedReason: agedOutReason(30), closedAt: at("2026-12-22", "06:00") })),
        ];
        const card = computeScorecard(withItems(items, ctx({}, AS_OF, rules)), [target80], { range: TODAY, repIds: [REP_A], productLine: null });
        const board = buildBoard(card, adviceCtx, links);
        const row = board.rows.find((r) => r.repId === REP_A)!;
        return { m: card.reps[0].metrics.action_items, row, cell: row.cells.action_items! };
      };
      const html = (cell: BoardCell) => renderToStaticMarkup(createElement(CircleCell, { cell }));
      const text = (h: string) => h.replace(/<[^>]+>/g, "");

      it("6 of 12 done, 6 still to do: 50% done and 50% left, labeled, and the score still judges % done", () => {
        const { m, row, cell } = boardFor(6, 6);
        expect(m).toMatchObject({ value: 50, point: 0, color: "red" });
        expect(cell).toMatchObject({ number: "50%", shares: { done: "50%", left: "50%", pending: null, takenOff: null }, color: "red", value: 50 });
        expect(cell.label).toContain(": 50% done, 50% left, target 80%. Missed, 0 points.");
        expect(row.points).toBe(0);
        expect(text(html(cell))).toBe("50% done50% left");
      });

      it("left means still to do in the Action Center: pending review and taken off are shown apart, and all four add up to 100%", () => {
        // 5 done, 3 due later today + 1 overdue (still to do), 1 completed and pending review, 1 taken off as too old: 11.
        const { m, row, cell } = boardFor(5, 3, 1, 1, 1);
        expect(m).toMatchObject({ sample: 11, point: 0, color: "red" });
        expect(m.value).toBeCloseTo((5 / 11) * 100, 10);
        // 5 of 11 is 45.45%, shown under the circle as 46% (as before); the other 54% splits exactly.
        expect(cell.shares).toEqual({ done: "46%", left: "36%", pending: "9%", takenOff: "9%" });
        expect(cell.label).toContain(": 46% done, 36% left, 9% pending review, 9% taken off, target 80%. Missed, 0 points.");
        expect(text(html(cell))).toBe("46% done36% left9% pending review9% taken off");
        expect(row.points).toBe(0);
        const lines = adviseCircle(m, adviceCtx).lines;
        expect(lines.slice(0, 5)).toEqual([
          { label: "Done", value: "45.5%", sub: "5 of 11 action items" },
          { label: "Left", value: "36.3%", sub: "4 of 11 still to do in the Action Center: 1 overdue · 3 due later" },
          { label: "Pending review", value: "9.1%", sub: "1 of 11: completed by the salesperson, waiting for a manager's approval or for the data to confirm it" },
          { label: "Taken off", value: "9.1%", sub: "1 of 11: taken off the Action Center as too old, so not done" },
          { label: "On the list", value: "11 action items", sub: "9 due today + 2 overdue from before, carried over" },
        ]);
        // 80% of 11 needs 9 done: all 4 still to do (the pending one could count instead once approved).
        expect(adviseCircle(m, adviceCtx).action).toBe("Finish all 4 action items still to do in the Action Center to earn this point.");
      });

      it("nothing left to do, but not all done: 0% left beside the pending and taken-off shares", () => {
        const { cell, m } = boardFor(8, 0, 1, 1);
        expect(cell.shares).toEqual({ done: "80%", left: "0%", pending: "10%", takenOff: "10%" });
        expect(m).toMatchObject({ value: 80, point: 1, color: "green" });
        expect(adviseCircle(m, adviceCtx).lines.find((l) => l.label === "Left")).toEqual({ label: "Left", value: "0%", sub: "Nothing left to do in the Action Center" });
      });

      it("all done: 100% done and 0% left; nothing done: 0% done and 100% left", () => {
        const all = boardFor(12, 0);
        expect(all.cell).toMatchObject({ number: "100%", shares: { done: "100%", left: "0%" }, color: "green" });
        expect(all.row.points).toBe(1);
        expect(boardFor(0, 12).cell).toMatchObject({ number: "0%", shares: { done: "0%", left: "100%" }, color: "red" });
      });

      it("never 100% done or 0% left while an item is open: 999 of 1,000 and 9,999 of 10,000", () => {
        const a = boardFor(999, 1);
        expect(a.m).toMatchObject({ value: 99.9, point: 1, color: "green" });
        expect(a.cell).toMatchObject({ number: "99.9%", shares: { done: "99.9%", left: "0.1%" } });
        expect(text(html(a.cell))).toBe("99.9% done0.1% left");
        const b = boardFor(9999, 1);
        expect(b.m.point).toBe(1);
        expect(b.cell).toMatchObject({ number: ">99.9%", shares: { done: ">99.9%", left: "<0.1%" } });
        expect(text(html(b.cell))).toBe("&gt;99.9% done&lt;0.1% left");
        expect(adviseCircle(b.m, adviceCtx).lines.slice(0, 2)).toEqual([
          { label: "Done", value: ">99.9%", sub: "9,999 of 10,000 action items" },
          { label: "Left", value: "<0.1%", sub: "1 of 10,000 still to do in the Action Center: 1 due later" },
        ]);
        // One pending review among 10,000: its own share, never 0%.
        expect(boardFor(9998, 1, 1).cell.shares).toEqual({ done: ">99.9%", left: "<0.1%", pending: "<0.1%", takenOff: null });
      });

      it("never 0% done or 100% left once one item is done: 1 of 1,000 and 1 of 10,000", () => {
        expect(boardFor(1, 999).cell).toMatchObject({ number: "0.1%", shares: { done: "0.1%", left: "99.9%" }, color: "red" });
        const b = boardFor(1, 9999);
        expect(b.cell).toMatchObject({ number: "<0.1%", shares: { done: "<0.1%", left: ">99.9%" }, color: "red" });
        expect(adviseCircle(b.m, adviceCtx).lines.find((l) => l.label === "Done")).toEqual({ label: "Done", value: "<0.1%", sub: "1 of 10,000 action items" });
      });

      it("an empty list shows no figure and no split", () => {
        // Someone else's list puts the column on the board; this salesperson's list is empty.
        const others = Array.from({ length: 12 }, () => done("2026-12-22", { repId: REP_B, completedAt: at("2026-12-22", "09:00") }));
        const card = computeScorecard(withItems(others, ctx({}, AS_OF, rules)), [target80], { range: TODAY, repIds: [REP_A, REP_B], productLine: null });
        const m = card.reps.find((r) => r.repId === REP_A)!.metrics.action_items;
        const cell = buildBoard(card, adviceCtx, links).rows.find((r) => r.repId === REP_A)!.cells.action_items!;
        expect(m).toMatchObject({ value: null, point: null });
        expect(cell).toMatchObject({ number: "—", shares: null, color: "gray" });
        expect(text(html(cell))).toBe("—");
        expect(cell.label).not.toContain("left");
      });

      it("other categories show their number alone, as before", () => {
        // Follow-up compliance scored too: a rate, but not the Action Center list.
        const items = [...Array.from({ length: 6 }, () => done("2026-12-22", { completedAt: at("2026-12-22", "09:00") })), ...Array.from({ length: 6 }, () => item({ due: "2026-12-22" }))];
        const card = computeScorecard(withItems(items, ctx({}, AS_OF, rules)), [target80], { range: TODAY, repIds: [REP_A], productLine: null });
        const followUp: MetricScore = { ...card.reps[0].metrics.follow_up, value: 50, target: 80, point: 0, color: "red", detail: { kind: "rate", num: 5, den: 10, pending: { won: 0, lost: 0, open: 0 }, open: false } };
        const withFollowUp: Scorecard = { ...card, active: [...card.active, "follow_up"], reps: card.reps.map((r) => ({ ...r, metrics: { ...r.metrics, follow_up: followUp } })) };
        const row = buildBoard(withFollowUp, adviceCtx, links).rows.find((r) => r.repId === REP_A)!;
        const other = row.cells.follow_up!;
        expect(other).toMatchObject({ number: "50%", shares: null });
        expect(text(html(other))).toBe("50%");
        expect(row.cells.action_items!.shares).not.toBeNull();
      });
    });

    it("every Action Center status: where it is now and how the list counts it", () => {
      // Today's list as of 10:00 on 22 Dec, one item in each status.
      const today = (p: Partial<ChecklistOutcome>) => item({ due: "2026-12-22", ...p });
      const cases: [string, ChecklistOutcome, string][] = [
        ["open, deadline later today (My Actions, Today)", today({}), "left"],
        ["open, deadline passed (My Actions, Overdue)", item({ due: "2026-12-18" }), "left"],
        ["reopened by a manager (My Actions)", today({ state: "reopened" }), "left"],
        ["question from management (My Actions)", today({ state: "clarification" }), "left"],
        ["Follow Up Later, back today (My Actions)", item({ due: "2026-12-19", state: "snoozed", snoozeUntil: "2026-12-22" }), "left"],
        ["Follow Up Later, back tomorrow (Scheduled)", item({ due: "2026-12-19", state: "snoozed", snoozeUntil: "2026-12-23" }), "not on today's list"],
        ["Verified Complete (Completed)", done("2026-12-22", { completedAt: at("2026-12-22", "09:00") }), "done"],
        ["Management-approved (Completed)", { ...explained("2026-12-22", "approved"), completedAt: at("2026-12-22", "09:00") }, "done"],
        ["Verified Complete after explanation (Completed)", { ...explained("2026-12-22", "verified_later"), completedAt: at("2026-12-22", "09:00") }, "done"],
        ["Manually Completed — Pending Review (Completed)", { ...explained("2026-12-22", "pending"), completedAt: at("2026-12-22", "09:00") }, "pending review"],
        ["Pending Verification (Completed)", { ...explained("2026-12-22", "pending_sync"), completedAt: at("2026-12-22", "09:00") }, "pending review"],
        ["Clarified — Pending Review (Completed)", { ...explained("2026-12-22", "clarified"), completedAt: at("2026-12-22", "09:00") }, "pending review"],
        ["taken off as too old this morning (gone)", item({ due: "2026-12-10", state: "closed", closedReason: agedOutReason(30), closedAt: at("2026-12-22", "06:00") }), "taken off"],
        ["Closed in Salesforce (Completed)", done("2026-12-22", { evidenceKind: "status", completedAt: at("2026-12-22", "09:00") }), "not on the list"],
        ["replaced by the next follow-up window (gone)", today({ state: "closed", closedReason: "Replaced by the next follow-up window.", closedAt: at("2026-12-22", "06:00") }), "not on the list"],
      ];
      const bucket = (o: ChecklistOutcome) => {
        const r = computeActionItems(withItems([o]), A, TODAY);
        if (r.rate.den === 0) return null;
        return r.done ? "done" : r.overdue + r.dueLater ? "left" : r.awaitingReview ? "pending review" : r.agedOut ? "taken off" : "?";
      };
      for (const [what, o, expected] of cases) {
        const got = bucket(o);
        expect(got === null ? (expected.startsWith("not on") ? expected : "missing") : got, what).toBe(expected);
      }
    });
  });
});
