import { describe, expect, it } from "vitest";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import { agedOutReason, type ChecklistOutcome } from "@/lib/data/checklist-types";
import { computeActionItems } from "@/lib/metrics/action-items";
import type { MetricContext } from "@/lib/metrics/context";
import { computeScorecard } from "@/lib/metrics/scorecard";
import type { TargetRecord } from "@/lib/metrics/targets";
import { REP_A, REP_B, ctx, et, lead, range } from "./helpers";

/**
 * "Action items done" (17 December 2026, replacing talk after quote): the
 * share of Action Center items due in the period that are done. Done means
 * proved by the data, or explained and approved; late still counts; a
 * postponed item counts on its new date.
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
    ...rest,
  };
}
const done = (due: string, p: Partial<ChecklistOutcome> = {}) => item({ due, state: "done", verification: "verified", evidenceKind: "call", ...p });
const explained = (due: string, review: ChecklistOutcome["review"]) => item({ due, state: "done", verification: "manual", review });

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
    item({ due: "2026-12-22" }), // due today: not judged yet
    item({ due: "2026-12-29" }), // not due yet
    done("2026-12-29"), // done ahead of time: counts
    done("2026-12-10", { repId: REP_B }), // someone else's
  ];

  it("counts proved, approved and late completions; explanations waiting for review don't count yet", () => {
    const r = computeActionItems(withItems(items), A, DEC);
    expect(r).toMatchObject({ done: 5, notDone: 3, awaitingReview: 1, pending: 2, available: true });
    expect(r.rate).toEqual({ num: 5, den: 9, value: (5 / 9) * 100 });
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
    // Postponed to a day still ahead: not judged yet.
    const ahead = item({ due: "2026-12-10", state: "snoozed", snoozeUntil: "2026-12-28" });
    expect(computeActionItems(withItems([ahead]), A, DEC)).toMatchObject({ pending: 1, rate: { den: 0, value: null } });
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
