import { describe, expect, it, vi } from "vitest";
import type { ChecklistOutcome } from "@/lib/data/checklist-types";
import type { Activity } from "@/lib/domain/types";
import { buildActionItems } from "@/lib/metrics/action-center";
import { computeActionItems } from "@/lib/metrics/action-items";
import { computeCalls, talkMinutesSpan } from "@/lib/metrics/calls";
import { buildChecklist, isProvisionalCallback, removedCallReason, returnCallTask, taskKey, type ChecklistTask } from "@/lib/metrics/checklist";
import { dedupeActivities, type MetricContext } from "@/lib/metrics/context";
import { computeLeaderboard, PROVISIONAL_BOARD_NOTE } from "@/lib/metrics/leaderboard";
import { returnProof } from "@/lib/metrics/return-proof";
import { measureScope, talkHoursRangeFact } from "@/lib/metrics/scorecard";
import { factLine, factShown } from "@/lib/services/scorecard";
import { REP_A, REP_B, call, ctx, et, lead, opp, range, rep } from "./helpers";

vi.mock("server-only", () => ({}));

/**
 * Follow-ups to the call-leg review: the wording of ranges and "not counted"
 * claims, call backs logged at exactly the same moment, and two cautious
 * choices in Action items (pinned here as they stand, not endorsed).
 *
 * Every record here is made up.
 */

const REP_C = "005A00000000003AAA";
const ROSTER = [rep(REP_A, "Rep A"), rep(REP_B, "Rep B"), rep(REP_C, "Rep C")];
const asOf = et("2026-12-18", "16:00");
const WEEK = range("2026-12-14", "2026-12-18");
const DAY = range("2026-12-17", "2026-12-17");
const at = (day: string, hm: string, seconds = 0) => new Date(et(day, hm).getTime() + seconds * 1000);
const only = (id: string, productLine: string | null = null) => ({ repIds: [id], productLine });
const TEAM = { repIds: [REP_A, REP_B, REP_C], productLine: null };
const NUM = "2155550303";
type LegInput = Partial<Activity> & { id: string; ownerId: string; direction: "inbound" | "outbound"; occurredAt: Date };
const leg = (p: LegInput) => call({ durationSeconds: 0, phoneNumber: NUM, ...p });
const NOT_COUNTED = "not counted in Action items done";
const SAME = /\b(\d+(?:\.\d+)?) to \1 (talk minutes|hours)\b/;

/** Call-backs count only when "Action items done" is scored (it rests on the outbound-call data). */
function world(acts: Activity[], leads: ReturnType<typeof lead>[] = [], checklist?: ChecklistOutcome[], opportunities: ReturnType<typeof opp>[] = []): MetricContext {
  const c = ctx({ leads, opportunities, activities: acts }, asOf, { actionChecklistStart: "2026-12-01", minSampleSize: 1 }, ROSTER);
  c.rules = { ...c.rules, scorecard: { ...c.rules.scorecard, scoredMetrics: ["outbound_calls"] } };
  if (checklist) c.checklist = checklist;
  return c;
}

/** A saved Action Center item for a task, as the store keeps it. */
function saved(t: Pick<ChecklistTask, "key" | "repId" | "recordType" | "recordId">, state: "done" | "open" | "closed", closedReason: string | null = null): ChecklistOutcome {
  return {
    key: t.key, repId: t.repId, action: "return_call", recordType: t.recordType, recordId: t.recordId, dueAt: null,
    firstSeenAt: at("2026-12-17", "14:01").toISOString(), state, verification: "verified", review: null,
    snoozeUntil: null, closedReason, evidenceKind: state === "done" ? "call" : null,
    completedAt: state === "done" ? at("2026-12-17", "14:40").toISOString() : null,
    closedAt: state === "closed" ? at("2026-12-17", "15:00").toISOString() : null,
  };
}

const callKey = (a: Activity) => taskKey({ kind: "call", id: a.id, action: "return_call", milestone: null });

describe("talk-time ranges in words: two figures that round the same aren't shown as 'X to X'", () => {
  /** Rep A: one plain 600 s call, and two same-looking answered logs of `pair` s each under one session id (one call logged twice, or two legs: the data can't tell). Rep B: one plain call. */
  function talkWorld(pair: number | null) {
    const base = leg({ id: "00T0000000W0001", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "10:00"), callKey: "S-W-BASE", result: "connected", durationSeconds: 600, phoneNumber: "2155550311" });
    const bCall = leg({ id: "00T0000000W0004", ownerId: REP_B, direction: "outbound", occurredAt: at("2026-12-16", "11:00"), callKey: "S-W-B", result: "connected", durationSeconds: 300, phoneNumber: "2155550313" });
    if (pair === null) return world([base, bCall]);
    const one = leg({ id: "00T0000000W0002", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "12:00"), callKey: "S-W-PAIR", result: "connected", durationSeconds: pair, phoneNumber: "2155550312" });
    return world([base, one, { ...one, id: "00T0000000W0003" }, bCall]);
  }
  const talkFacts = (c: MetricContext) => measureScope(c, only(REP_A), WEEK).talk_time.facts.filter(factShown).map(factLine);

  it.each([
    // pair length, lowest and highest talk seconds, the calls note's words, the score fact's words
    [10, 610, 620, "about 10 talk minutes either way (under a minute apart)", "0.2 hours either way by how some call logs are read (under 6 minutes apart; the data can't tell)"],
    [75, 675, 750, "11 to 13 talk minutes", "0.2 hours either way by how some call logs are read (under 6 minutes apart; the data can't tell)"],
    [400, 1000, 1400, "17 to 23 talk minutes", "0.3 to 0.4 hours by how some call logs are read (the data can't tell)"],
  ])("a %i s pair: %i to %i s of talk reads '%s' in the calls note and '%s' in the score's facts", (pair, low, high, minutes, hours) => {
    const c = talkWorld(pair);
    const calls = computeCalls(c, only(REP_A), WEEK);
    expect(calls.bounds).toMatchObject({ low: { talkSeconds: low }, high: { talkSeconds: high } });
    expect(calls.provisional).toBe(true);
    expect(calls.coverage.note).toContain(minutes);
    expect(calls.coverage.note).not.toMatch(SAME);
    const facts = talkFacts(c);
    expect(facts).toContain(hours);
    expect(facts.join(" | ")).not.toMatch(SAME);
  });

  it("the wording helpers: unequal, equal, one minute or hour, and both under half a minute", () => {
    expect(talkMinutesSpan(610, 620)).toBe("about 10 talk minutes either way (under a minute apart)");
    expect(talkMinutesSpan(675, 750)).toBe("11 to 13 talk minutes");
    expect(talkMinutesSpan(55, 80)).toBe("about 1 talk minute either way (under a minute apart)");
    expect(talkMinutesSpan(5, 20)).toBe("under a minute of talk either way");
    expect(factLine(talkHoursRangeFact(5600, 5900))).toBe("1.6 hours either way by how some call logs are read (under 6 minutes apart; the data can't tell)");
    expect(factLine(talkHoursRangeFact(3600, 3700))).toBe("1 hour either way by how some call logs are read (under 6 minutes apart; the data can't tell)");
    expect(factLine(talkHoursRangeFact(5600, 6100))).toBe("1.6 to 1.7 hours by how some call logs are read (the data can't tell)");
  });

  it("the calls note in full, and no note when nothing is uncertain", () => {
    expect(computeCalls(talkWorld(75), only(REP_A), WEEK).coverage.note).toContain(
      "Provisional: some call logs can be read more than one way (one call logged twice or separate calls; a missed leg answered on another phone or not; whose missed call it was, when a call rang several people and nobody answered), and the data can't tell which. Any reading gives 2 to 3 outbound, 11 to 13 talk minutes; rates and per-week figures change with them.",
    );
    const plain = computeCalls(talkWorld(null), only(REP_A), WEEK);
    expect(plain).toMatchObject({ provisional: false, bounds: null, talkSeconds: 600 });
    expect(plain.coverage.note ?? "").not.toContain("Provisional");
  });

  it("leaderboard: Rep A's figures are marked provisional (also when talk differs by under a minute), Rep B's aren't; the team is; the note shows under the board; none of it without uncertain logs", () => {
    for (const pair of [10, 75]) {
      const c = talkWorld(pair);
      for (const key of ["outbound_calls", "talk_time"] as const) {
        const board = computeLeaderboard(key, c, { repIds: [REP_A, REP_B], productLine: null }, WEEK);
        const entries = [...board.ranked, ...board.unranked];
        expect(entries.find((e) => e.repId === REP_A)?.provisional).toBe(true);
        expect(entries.find((e) => e.repId === REP_B)?.provisional).toBe(false);
        expect(board.teamProvisional).toBe(true);
        expect(board.provisionalNote).toBe(PROVISIONAL_BOARD_NOTE);
      }
    }
    const plain = talkWorld(null);
    for (const key of ["outbound_calls", "talk_time"] as const) {
      const board = computeLeaderboard(key, plain, { repIds: [REP_A, REP_B], productLine: null }, WEEK);
      expect([...board.ranked, ...board.unranked].every((e) => e.provisional === false)).toBe(true);
      expect(board.ranked.length + board.unranked.length).toBe(2);
      expect(board).toMatchObject({ teamProvisional: false, provisionalNote: null });
    }
  });
});

describe(`"${NOT_COUNTED}": every call-back task that says so counts neither done nor not done, and every one that doesn't say so counts`, () => {
  const L = lead({ id: "00Q0000000W0101", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [NUM] });
  const k = { direction: "inbound" as const, occurredAt: at("2026-12-17", "14:00"), result: "missed" as const };
  // Each scenario: the logs, the leads, and the log whose call-back task is checked.
  const ringAll = (id: string, ownerId: string, leadId: string | null) => leg({ ...k, id, ownerId, callKey: "S-W-RING", leadId });
  const ringA = ringAll("00T0000000W0131", REP_A, L.id);
  const ringB = ringAll("00T0000000W0132", REP_B, null);
  const ringC = ringAll("00T0000000W0133", REP_C, null);
  const ans = leg({ ...k, id: "00T0000000W0141", ownerId: REP_A, callKey: "S-W-COPY", result: "connected", durationSeconds: 50, leadId: L.id });
  const scenarios: { name: string; acts: Activity[]; leads: ReturnType<typeof lead>[]; log: Activity; says: string }[] = [
    {
      name: "answered by another phone, no session id to tell (answered nearby)",
      acts: [leg({ ...k, id: "00T0000000W0111", ownerId: REP_A, callKey: null }), leg({ ...k, id: "00T0000000W0112", ownerId: REP_B, callKey: null, occurredAt: at("2026-12-17", "14:00", 5), result: "connected", durationSeconds: 300 })],
      leads: [L],
      log: leg({ ...k, id: "00T0000000W0111", ownerId: REP_A, callKey: null }),
      says: "which may be this same call (no call session id to tell)",
    },
    {
      name: "answered by another phone on the same session (answered_elsewhere)",
      acts: [leg({ ...k, id: "00T0000000W0121", ownerId: REP_A, callKey: "S-W-ELSE", leadId: L.id }), leg({ ...k, id: "00T0000000W0122", ownerId: REP_B, callKey: "S-W-ELSE", result: "connected", durationSeconds: 120 })],
      leads: [L],
      log: leg({ ...k, id: "00T0000000W0121", ownerId: REP_A, callKey: "S-W-ELSE", leadId: L.id }),
      says: "another phone on this call answered it or took a voicemail (same session id)",
    },
    { name: "rang several people, nobody answered: the kept leg (shared ring)", acts: [ringA, ringB, ringC], leads: [L], log: ringA, says: "rang several people and nobody answered" },
    { name: "rang several people: a repeat leg not covered by the kept one (unanswered_repeat)", acts: [ringA, ringB, ringC], leads: [], log: ringB, says: "another missed leg of this call (same session id) is listed" },
    {
      name: "a second log of a call already counted (one person's answered log and voicemail log, same session)",
      acts: [ans, leg({ ...k, id: "00T0000000W0142", ownerId: REP_A, callKey: "S-W-COPY", result: "voicemail", durationSeconds: 25, leadId: L.id })],
      leads: [L],
      log: leg({ ...k, id: "00T0000000W0142", ownerId: REP_A, callKey: "S-W-COPY", result: "voicemail", durationSeconds: 25, leadId: L.id }),
      says: "may be a second log of a call already counted",
    },
  ];

  it.each(scenarios.map((s) => [s.name, s] as const))("%s: says so, and a saved item for it (done or open) counts neither way; the day is marked unclear", (_name, s) => {
    const c = world(s.acts, s.leads);
    const t = returnCallTask(c, s.log)!;
    expect(t).not.toBeNull();
    expect(t.detail).toContain(s.says);
    expect(t.detail).toContain(NOT_COUNTED);
    expect(isProvisionalCallback(c, t.key)).toBe(true);
    for (const state of ["done", "open"] as const) {
      const r = computeActionItems(world(s.acts, s.leads, [saved(t, state)]), only(t.repId), DAY);
      expect(r).toMatchObject({ done: 0, overdue: 0, dueLater: 0, rate: { num: 0, den: 0 }, callLogsUnclear: true });
      expect(r.bounds?.uncertainItems).toBeGreaterThanOrEqual(1);
    }
  });

  it("control: a plain missed call doesn't say so, and its saved item counts (done 1 of 1; open 0 of 1)", () => {
    const miss = leg({ ...k, id: "00T0000000W0151", ownerId: REP_A, callKey: "S-W-PLAIN", leadId: L.id });
    const t = returnCallTask(world([miss], [L]), miss)!;
    expect(t.detail).not.toContain(NOT_COUNTED);
    expect(isProvisionalCallback(world([miss], [L]), t.key)).toBe(false);
    expect(computeActionItems(world([miss], [L], [saved(t, "done")]), only(REP_A), DAY)).toMatchObject({ done: 1, rate: { num: 1, den: 1 }, callLogsUnclear: false });
    expect(computeActionItems(world([miss], [L], [saved(t, "open")]), only(REP_A), DAY)).toMatchObject({ done: 0, rate: { num: 0, den: 1 }, callLogsUnclear: false });
  });

  it("in every scenario, a task says it isn't counted exactly when Action items leaves it out", () => {
    for (const s of [...scenarios, { acts: [leg({ ...k, id: "00T0000000W0151", ownerId: REP_A, callKey: "S-W-PLAIN", leadId: L.id })], leads: [L] }]) {
      const c = world(s.acts, s.leads);
      const logs = [...c.calls, ...c.checkFirstCalls];
      let checked = 0;
      for (const log of logs) {
        const t = returnCallTask(c, log);
        if (!t) continue;
        checked++;
        const leftOut = isProvisionalCallback(c, t.key) || removedCallReason(c, t.key) !== null;
        expect([log.id, t.detail.includes(NOT_COUNTED)]).toEqual([log.id, leftOut]);
        const r = computeActionItems(world(s.acts, s.leads, [saved(t, "done")]), only(t.repId), DAY);
        expect([log.id, r.rate.den]).toEqual([log.id, leftOut ? 0 : 1]);
      }
      expect(checked).toBeGreaterThan(0);
    }
  });
});

describe("call backs logged at exactly the same moment: the same answer whatever order the logs come in", () => {
  const L = lead({ id: "00Q0000000W0201", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [NUM] });
  const other = lead({ id: "00Q0000000W0202", ownerId: REP_B, createdAt: at("2026-12-10", "09:00"), phones: ["2155550399"] });
  const another = lead({ id: "00Q0000000W0203", ownerId: REP_C, createdAt: at("2026-12-10", "09:00"), phones: ["2155550398"] });
  const miss = leg({ id: "00T0000000W0210", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-W-MISS", result: "missed", leadId: L.id });
  const backAt = at("2026-12-17", "14:30");
  const out = (id: string, ownerId: string, callKey: string, leadId: string) =>
    leg({ id, ownerId, direction: "outbound", occurredAt: backAt, callKey, result: "connected", durationSeconds: 60, leadId });
  // Two call backs on the caller's lead, same second: either proves it. Ids chosen so the lower id is listed second.
  const proofHigh = out("00T0000000W0222", REP_A, "S-W-P1", L.id);
  const proofLow = out("00T0000000W0221", REP_B, "S-W-P2", L.id);
  // Calls to the caller's number logged on other customers' leads: they don't prove it.
  const doubtHigh = out("00T0000000W0232", REP_B, "S-W-D1", other.id);
  const doubtLow = out("00T0000000W0231", REP_C, "S-W-D2", another.id);
  const leads = [L, other, another];
  const orders = (xs: Activity[]) => [[miss, ...xs], [miss, ...[...xs].reverse()], [...[...xs].reverse(), miss]];
  const outcome = (acts: Activity[]) => {
    const c = world(acts, leads);
    const t = returnCallTask(c, miss)!;
    const p = returnProof(c, miss);
    return {
      status: t.status,
      evidence: t.evidence ? { activityId: t.evidence.activityId, label: t.evidence.label, link: t.evidence.link } : null,
      unclear: p.unclear?.id ?? null,
      unclearWhy: p.unclearWhy,
      lastTouch: t.lastTouch?.id ?? null,
      detail: t.detail,
      olderListShows: buildActionItems(c, TEAM).some((i) => i.id === `call:${miss.id}`),
      counted: computeActionItems(world(acts, leads, [saved(t, t.status === "done" ? "done" : "open")]), only(REP_A), DAY).rate,
    };
  };

  it("two call backs in the same second: done either way, and the same one shown as evidence (the lower id)", () => {
    const results = orders([proofHigh, proofLow]).map(outcome);
    for (const r of results) expect(r).toEqual(results[0]);
    expect(results[0]).toMatchObject({ status: "done", evidence: { activityId: proofLow.id }, unclear: null, olderListShows: false, counted: { num: 1, den: 1 } });
  });

  it("a call back and a call that doesn't prove it, in the same second: done either way, evidence the call back, no doubt shown", () => {
    const results = orders([doubtHigh, proofHigh]).map(outcome);
    for (const r of results) expect(r).toEqual(results[0]);
    expect(results[0]).toMatchObject({ status: "done", evidence: { activityId: proofHigh.id }, unclear: null, unclearWhy: null, counted: { num: 1, den: 1 } });
  });

  it("two calls that don't prove it, in the same second: open either way, and the same one named (the lower id)", () => {
    const results = orders([doubtHigh, doubtLow]).map(outcome);
    for (const r of results) expect(r).toEqual(results[0]);
    expect(results[0]).toMatchObject({ status: "open", evidence: null, unclear: doubtLow.id, unclearWhy: "other_customer", olderListShows: true, counted: { num: 0, den: 1 } });
    expect(results[0].detail).toContain("was logged on another customer's record, so it doesn't prove this call back");
  });
});

describe("cautious choices in Action items, pinned as they stand (each is a policy question, not settled here)", () => {
  const L = lead({ id: "00Q0000000W0301", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [NUM], productLine: "Barns" });
  const miss = leg({ id: "00T0000000W0310", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-W-M3", result: "missed", leadId: L.id });
  // Two same-looking answered logs of Rep A's on the same lead: one call logged twice, or two calls (the data can't tell).
  const pairOne = leg({ id: "00T0000000W0321", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "09:00"), callKey: "S-W-PAIR3", result: "connected", durationSeconds: 60, leadId: L.id });
  const pairTwo = { ...pairOne, id: "00T0000000W0322" };

  it("a saved item left out as 'excluded' (here closed) still counts as uncertain when it touches an unclear call: the day isn't scored, though under every reading its list is empty", () => {
    const t = returnCallTask(world([miss], [L]), miss)!;
    const closed = saved(t, "closed", "Closed: the lead was converted");
    const unclear = computeActionItems(world([miss, pairOne, pairTwo], [L], [closed]), only(REP_A), DAY);
    expect(unclear).toMatchObject({ rate: { num: 0, den: 0 }, callLogsUnclear: true, bounds: { fewestItems: 0, uncertainItems: 1 } });
    // Control: the same closed item with no unclear call on the lead isn't counted and marks nothing.
    expect(computeActionItems(world([miss], [L], [closed]), only(REP_A), DAY)).toMatchObject({ rate: { num: 0, den: 0 }, callLogsUnclear: false, bounds: null });
  });

  it("a saved item for a call answered on another phone (left out under the shown reading) counts as uncertain too: under the other reading it is a real item", () => {
    const vm = leg({ id: "00T0000000W0311", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-W-M3", result: "voicemail", durationSeconds: 25 });
    const c = world([miss, vm], [L]);
    const t = returnCallTask(c, miss)!;
    expect(removedCallReason(c, t.key)).not.toBeNull();
    expect(computeActionItems(world([miss, vm], [L], [saved(t, "done")]), only(REP_A), DAY)).toMatchObject({ rate: { num: 0, den: 0 }, callLogsUnclear: true, bounds: { uncertainItems: 1 } });
  });

  describe("product-line scopes", () => {
    // Rep A's missed leg beside Rep B's voicemail on one session: B's item covers the call, so A has none; as a separate
    // call it would add one to A's list (callbackReadingDiffs). A's call is on a Barns lead.
    const vm = leg({ id: "00T0000000W0312", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-W-M3", result: "voicemail", durationSeconds: 25, leadId: L.id });

    it("a call that only some reading adds to Rep A's list marks Rep A's Sheds scope unclear too, though the item would be a Barns item", () => {
      const c = world([miss, vm], [L], []);
      expect(c.callbackReadingDiffs.get(REP_A)).toEqual([{ id: miss.id, at: miss.occurredAt.getTime() }]);
      for (const line of [null, "Barns", "Sheds"]) {
        expect([line, computeActionItems(c, only(REP_A, line), DAY)]).toMatchObject([line, { rate: { den: 0 }, callLogsUnclear: true, bounds: { fewestItems: 0, uncertainItems: 1 } }]);
      }
      // Control: Rep A's definite Barns item on its own counts under Barns and isn't on the Sheds list at all.
      const t = returnCallTask(world([miss], [L]), miss)!;
      const plain = world([miss], [L], [saved(t, "done")]);
      expect(computeActionItems(plain, only(REP_A, "Barns"), DAY)).toMatchObject({ rate: { num: 1, den: 1 }, callLogsUnclear: false });
      expect(computeActionItems(plain, only(REP_A, "Sheds"), DAY)).toMatchObject({ rate: { num: 0, den: 0 }, callLogsUnclear: false });
    });

    it("why it's cautious: the records a call names can depend on the reading (copies combine links), so the product line of its call-back isn't fixed across readings", () => {
      const O = opp({ id: "006000000000W0350", ownerId: REP_A, productLine: "Sheds" });
      const k3 = { ownerId: REP_A, direction: "inbound" as const, occurredAt: at("2026-12-17", "14:00"), callKey: "S-W-LINKS", result: "voicemail" as const, durationSeconds: 20 };
      // Two logs of Rep A's under one session id with different numbers: as one call logged twice they share links;
      // as two legs, a leg lends its links only to a leg from the same number.
      const onLead = leg({ ...k3, id: "00T0000000W0341", leadId: L.id, phoneNumber: "2155550377" });
      const onBoth = leg({ ...k3, id: "00T0000000W0342", leadId: L.id, opportunityId: O.id });
      const asCopies = dedupeActivities([onLead, onBoth]).kept;
      const asLegs = dedupeActivities([onLead, onBoth], { separateLegs: true }).kept;
      expect(asCopies.map((a) => [a.leadId, a.opportunityId])).toEqual([[L.id, O.id]]);
      expect(asLegs.map((a) => [a.id, a.leadId, a.opportunityId])).toEqual([[onLead.id, L.id, null], [onBoth.id, L.id, O.id]]);
      const c = world([onLead, onBoth], [L], undefined, [O]);
      expect(c.dataQuality.ambiguousCallCopies).toBe(1);
      // Read as one call, its call-back is on the Sheds quote; the lead-only log, as a call of its own, is a Barns
      // check-first item. So a product-line filter on the call's shown records would miss the Barns reading.
      expect(c.calls.map((a) => a.id)).toEqual([onBoth.id]);
      expect(returnCallTask(c, c.calls[0])?.productLine).toBe("Sheds");
      expect(c.checkFirstCalls.map((a) => a.id)).toEqual([onLead.id]);
      expect(returnCallTask(c, onLead)?.productLine).toBe("Barns");
    });
  });
});
