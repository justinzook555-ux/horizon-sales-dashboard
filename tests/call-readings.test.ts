import { describe, expect, it, vi } from "vitest";
import { SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import type { Activity } from "@/lib/domain/types";
import { buildActionItems } from "@/lib/metrics/action-center";
import { computeActionItems } from "@/lib/metrics/action-items";
import { computeCalls } from "@/lib/metrics/calls";
import { buildChecklist, isProvisionalCallback, removedCallReason, returnCallTask, taskKey } from "@/lib/metrics/checklist";
import { activityKeys, copyGroupKey, customerOfKeys, dedupeActivities, leadTouchedByUncertainCalls, oppTouchedByUncertainCalls, type MetricContext } from "@/lib/metrics/context";
import { matchCallsByPhone } from "@/lib/metrics/phone-match";
import { returnProof } from "@/lib/metrics/return-proof";
import { computeEngagement } from "@/lib/metrics/engagement";
import { judge, measureScope, readingsDisagree } from "@/lib/metrics/scorecard";
import { computeFollowUp, milestoneWindow, quoteJudgedUnderEveryReading } from "@/lib/metrics/follow-up";
import { computeSpeedToContact, leadJudgedUnderEveryReading } from "@/lib/metrics/speed-to-contact";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import { REP_A, REP_B, call, ctx, email, et, lead, opp, quote, range, rep } from "./helpers";

vi.mock("server-only", () => ({}));

/**
 * One person can have several logs with the same call session id and
 * direction. Nothing stored tells whether they are one leg logged several
 * times ("copies") or separate legs (e.g. a call transferred back to them):
 * the same outcome and length don't prove copies, and different ones don't
 * prove separate legs. These tests check both readings, and every mix of
 * them (each group read either way, independently), against what the
 * dashboard shows, marks provisional, scores and lists.
 *
 * Every record here is made up.
 */

const REP_C = "005A00000000003AAA";
const ROSTER = [rep(REP_A, "Rep A"), rep(REP_B, "Rep B"), rep(REP_C, "Rep C")];
const CUSTOMER = "2155550101";
const asOf = et("2026-12-18", "16:00");
const WEEK = range("2026-12-14", "2026-12-18");
const at = (day: string, hm: string, seconds = 0) => new Date(et(day, hm).getTime() + seconds * 1000);
const only = (id: string) => ({ repIds: [id], productLine: null });
type LegInput = Partial<Activity> & { id: string; ownerId: string; direction: "inbound" | "outbound"; occurredAt: Date };
const leg = (p: LegInput) => call({ durationSeconds: 0, phoneNumber: CUSTOMER, ...p });
const approved = (value: number) => ({ value, scope: null, approved: true });

/** The context's calls if the given groups are separate legs and every other group is copies. */
function mixContext(c: MetricContext, acts: Activity[], separate: (groupKey: string) => boolean): MetricContext {
  const kept = dedupeActivities(acts, { separate }).kept;
  return { ...c, calls: kept.filter((a) => a.kind === "call" && c.repById.has(a.ownerId)), callReadingDiffs: new Map() };
}

describe("both readings of one person's several logs", () => {
  it("two same-looking answered logs (same outcome and length): 1 call and 75 s as copies, 2 calls and 150 s as two legs; marked provisional", () => {
    const one = leg({ id: "00T0000000M0001", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "12:00"), callKey: "S-SAME", result: "connected", durationSeconds: 75 });
    const two = { ...one, id: "00T0000000M0002" };
    const c = ctx({ activities: [one, two] }, asOf, {}, ROSTER);
    const calls = computeCalls(c, only(REP_A), WEEK);
    expect(calls).toMatchObject({ outbound: 1, connected: 1, talkSeconds: 75, provisional: true });
    expect(calls.bounds).toMatchObject({ low: { outbound: 1, connected: 1, talkSeconds: 75 }, high: { outbound: 2, connected: 2, talkSeconds: 150 } });
    expect(calls.coverage.note).toContain("Provisional");
    expect(c.dataQuality.ambiguousCallCopies).toBe(1);
    // The separate reading on its own, checked directly.
    expect(dedupeActivities([one, two], { separateLegs: true }).kept.map((a) => a.id).sort()).toEqual([one.id, two.id]);
  });

  it("outbound calls and talk time are judged on the number shown, also when the readings disagree (management decision, 23 Dec 2026: no gray circles for call logs)", () => {
    const one = leg({ id: "00T0000000M0011", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "12:00"), callKey: "S-SCORE", result: "connected", durationSeconds: 1800 });
    const two = { ...one, id: "00T0000000M0012" };
    const c = ctx({ activities: [one, two] }, asOf, {}, ROSTER);
    const m = measureScope(c, only(REP_A), WEEK);
    // One rep, five working days: 1 a week as copies, 2 a week as two legs.
    expect(m.outbound_calls.value).toBeCloseTo(1);
    expect(m.outbound_calls.bounds?.low).toBeCloseTo(1);
    expect(m.outbound_calls.bounds?.high).toBeCloseTo(2);
    const def = SCORE_METRIC_DEFS.outbound_calls;
    expect(judge(def, m.outbound_calls, approved(1), true)).toMatchObject({ point: 1, reason: null }); // both meet it
    expect(judge(def, m.outbound_calls, approved(3), true)).toMatchObject({ point: 0, reason: null }); // both miss it
    expect(readingsDisagree(def, m.outbound_calls, 1.5)).toBe(true);
    // They disagree: judged on the number shown (1 a week, the copies counted once), so missed.
    expect(judge(def, m.outbound_calls, approved(1.5), true)).toMatchObject({ point: 0, reason: null, color: "red" });
    expect(judge(def, m.outbound_calls, approved(1), true)).toMatchObject({ point: 1, reason: null, color: "green" });
    // Talk time (stored in minutes, judged as shown, in tenths of an hour): 30 minutes a week as copies, 60 as two legs.
    expect(m.talk_time.value).toBeCloseTo(30);
    expect(m.talk_time.bounds?.low).toBeCloseTo(30);
    expect(m.talk_time.bounds?.high).toBeCloseTo(60);
    const talk = SCORE_METRIC_DEFS.talk_time;
    expect(readingsDisagree(talk, m.talk_time, 45)).toBe(true);
    expect(judge(talk, m.talk_time, approved(45), true)).toMatchObject({ point: 0, reason: null }); // 30 shown, below 45
    expect(judge(talk, m.talk_time, approved(30), true)).toMatchObject({ point: 1, reason: null });
    expect(judge(talk, m.talk_time, approved(90), true)).toMatchObject({ point: 0, reason: null });
  });

  it("a call nobody can misread isn't flagged, and its figures have no other reading", () => {
    const solo = leg({ id: "00T0000000M0021", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "12:00"), callKey: "S-SOLO", result: "connected", durationSeconds: 60 });
    const c = ctx({ activities: [solo] }, asOf, {}, ROSTER);
    expect(computeCalls(c, only(REP_A), WEEK)).toMatchObject({ outbound: 1, bounds: null, provisional: false });
    expect(c.dataQuality.ambiguousCallCopies).toBe(0);
  });
});

describe("every mix of readings (seeded random calls)", () => {
  // A small deterministic generator: each call session rings one to three people, each with one to three logs.
  function rng(seed: number) {
    let t = seed >>> 0;
    return () => {
      t = (t + 0x6d2b79f5) >>> 0;
      let r = Math.imul(t ^ (t >>> 15), 1 | t);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }
  function makeCalls(seed: number): Activity[] {
    const r = rng(seed);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
    const people = [REP_A, REP_B, REP_C, ""]; // "" = no owner
    const results = ["connected", "voicemail", "missed", "unknown"] as const;
    const out: Activity[] = [];
    let n = 0;
    const id = () => `00T00000MIX${String(seed).padStart(2, "0")}${String(++n).padStart(2, "0")}`;
    for (let s = 0; s < 3; s++) {
      const direction = pick(["inbound", "outbound"] as const);
      const when = at("2026-12-16", `1${s}:00`);
      const owners = [...new Set(Array.from({ length: 1 + Math.floor(r() * 3) }, () => pick(people)))];
      for (const owner of owners) {
        const logs = 1 + Math.floor(r() * 3);
        for (let i = 0; i < logs; i++) {
          out.push(
            leg({
              id: id(),
              ownerId: owner,
              direction: r() < 0.85 ? direction : direction === "inbound" ? "outbound" : "inbound",
              occurredAt: when,
              callKey: `S-MIX-${seed}-${s}`,
              result: pick(results),
              durationSeconds: Math.floor(r() * 300),
              phoneNumber: r() < 0.8 ? CUSTOMER : "2155550199",
              leadId: r() < 0.3 ? pick(["00Q0000000X0001", "00Q0000000X0002"]) : null,
              opportunityId: r() < 0.15 ? "0060000000X0001" : null,
            }),
          );
        }
      }
    }
    // Logs without a session id that look the same (same person, minute, length and number).
    if (r() < 0.6) {
      const base = { ownerId: REP_A, direction: "inbound" as const, occurredAt: at("2026-12-16", "15:00"), durationSeconds: 40, result: "connected" as const };
      out.push(leg({ ...base, id: id() }), leg({ ...base, id: id() }));
    }
    return out;
  }

  type Tally = Record<string, number>;
  function tally(kept: Activity[]): Tally {
    const t: Tally = {};
    const add = (k: string, v: number) => (t[k] = (t[k] ?? 0) + v);
    for (const a of kept) {
      if (a.kind !== "call") continue;
      const who = a.ownerId || "(none)";
      add(`${who}|${a.direction}|calls`, 1);
      add(`${who}|${a.direction}|${a.result}`, 1);
      if (a.result === "connected") add(`${who}|talk`, a.durationSeconds ?? 0);
    }
    return t;
  }
  const at0 = (t: Tally, k: string) => t[k] ?? 0;

  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
    it(`seed ${seed}: every count and talk time lies between the two readings, and logs not flagged never change`, () => {
      const acts = makeCalls(seed);
      const asCopies = dedupeActivities(acts);
      const asLegs = dedupeActivities(acts, { separateLegs: true });
      const groups = [...new Set(acts.map(copyGroupKey))].filter((k) => acts.filter((a) => copyGroupKey(a) === k).length > 1);
      expect(groups.length).toBeLessThanOrEqual(10);
      const low = tally(asCopies.kept);
      const high = tally(asLegs.kept);
      const certain = acts.filter((a) => !asCopies.uncertainLogs.some((u) => u.id === a.id));
      const view = (kept: Activity[], a: Activity) => {
        const k = kept.find((x) => x.id === a.id);
        return k ? `${k.result}|${k.leadId}|${k.opportunityId}|${k.contactId}|${k.accountId}` : "left out";
      };
      for (let mask = 0; mask < 1 << groups.length; mask++) {
        const sep = new Set(groups.filter((_, i) => mask & (1 << i)));
        const kept = dedupeActivities(acts, { separate: (k) => sep.has(k) }).kept;
        const t = tally(kept);
        for (const k of new Set([...Object.keys(low), ...Object.keys(high), ...Object.keys(t)])) {
          expect(at0(t, k), `${k} (mix ${mask})`).toBeGreaterThanOrEqual(at0(low, k));
          expect(at0(t, k), `${k} (mix ${mask})`).toBeLessThanOrEqual(at0(high, k));
        }
        // A log outside every flagged call is kept or left out, with the same links, in every mix.
        for (const a of certain) expect(view(kept, a), `${a.id} (mix ${mask})`).toBe(view(asCopies.kept, a));
        if (mask === (1 << groups.length) - 1) expect(tally(kept)).toEqual(high);
      }
    });
  }

  it("a rate can cross a threshold in a mix even when both readings agree, so rates are marked provisional rather than bounded by the two readings", () => {
    // Call X: answered, logged twice for Rep A. Call Y: voicemail, logged twice for Rep A, nobody answered.
    const x1 = leg({ id: "00T0000000M0101", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-16", "09:00"), callKey: "S-X", result: "connected", durationSeconds: 60 });
    const x2 = { ...x1, id: "00T0000000M0102" };
    const y1 = leg({ id: "00T0000000M0103", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-16", "10:00"), callKey: "S-Y", result: "voicemail", durationSeconds: 20 });
    const y2 = { ...y1, id: "00T0000000M0104" };
    const acts = [x1, x2, y1, y2];
    const c = ctx({ activities: acts }, asOf, {}, ROSTER);
    const rate = (cx: MetricContext) => computeCalls(cx, only(REP_A), WEEK).inboundAnswerRate.value;
    const xKey = copyGroupKey(x1);
    const yKey = copyGroupKey(y1);
    // Both readings: 50% answered. Mixed: 67% (X as two legs) or 33% (Y as two legs).
    expect(rate(mixContext(c, acts, () => false))).toBeCloseTo(50);
    expect(rate(mixContext(c, acts, () => true))).toBeCloseTo(50);
    expect(rate(mixContext(c, acts, (k) => k === xKey))).toBeCloseTo(200 / 3);
    expect(rate(mixContext(c, acts, (k) => k === yKey))).toBeCloseTo(100 / 3);
    // So a 60% bar is met in one mix though neither reading meets it: the figure shown is marked provisional.
    const shown = computeCalls(c, only(REP_A), WEEK);
    expect(shown.provisional).toBe(true);
    expect(shown.coverage.note).toContain("Provisional");
  });
});

describe("opposite directions in one call", () => {
  it("a person's inbound and outbound logs in one call are different legs in both readings: both count, nothing flagged", () => {
    const inb = leg({ id: "00T0000000M0201", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-16", "09:00"), callKey: "S-OPP", result: "connected", durationSeconds: 60 });
    const outb = leg({ id: "00T0000000M0202", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "09:00"), callKey: "S-OPP", result: "connected", durationSeconds: 30 });
    const c = ctx({ activities: [inb, outb] }, asOf, {}, ROSTER);
    expect(computeCalls(c, only(REP_A), WEEK)).toMatchObject({ inbound: 1, outbound: 1, talkSeconds: 90, bounds: null });
    expect(c.dataQuality.ambiguousCallCopies).toBe(0);
  });

  it("with a second inbound log the inbound pair is unclear; the outbound leg counts in both readings, but a lead it alone links is provisional (the call's links depend on the reading)", () => {
    const L = lead({ id: "00Q0000000M0201", ownerId: REP_A, createdAt: at("2026-12-16", "08:30"), phones: [] });
    const inb = leg({ id: "00T0000000M0211", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-16", "09:00"), callKey: "S-OPP2", result: "connected", durationSeconds: 60, phoneNumber: null });
    const inb2 = { ...inb, id: "00T0000000M0212", durationSeconds: 45 };
    const outb = leg({ id: "00T0000000M0213", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "09:05"), callKey: "S-OPP2", result: "connected", durationSeconds: 30, leadId: L.id, phoneNumber: null });
    const c = ctx({ leads: [L], activities: [inb, inb2, outb] }, asOf, { minSampleSize: 1 }, ROSTER);
    const calls = computeCalls(c, only(REP_A), WEEK);
    expect(calls).toMatchObject({ outbound: 1, inbound: 1, talkSeconds: 90 });
    expect(calls.bounds).toMatchObject({ low: { outbound: 1, inbound: 1, talkSeconds: 90 }, high: { outbound: 1, inbound: 2, talkSeconds: 135 } });
    expect(c.dataQuality.ambiguousCallCopies).toBe(1);
    expect(leadTouchedByUncertainCalls(c, L.id)).toBe(true);
    const speed = computeSpeedToContact(c, only(REP_A), WEEK);
    expect(speed.rows.find((r) => r.leadId === L.id)).toMatchObject({ callLogsUnclear: true });
    expect(speed.callLogsUnclear).toBe(true);
  });
});

describe("incomplete siblings: a log that arrives later", () => {
  const rules = { actionChecklistStart: "2026-12-01", minSampleSize: 1 };

  it("an answered call, then the same person's voicemail log arrives: before, nothing flagged; after, flagged, a 'check first' call-back is listed but counted neither way", () => {
    const ans = leg({ id: "00T0000000M0301", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-18", "13:00"), callKey: "S-AVM", result: "connected", durationSeconds: 50, leadId: "00Q0000000M0301" });
    const vm = leg({ id: "00T0000000M0302", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-18", "13:00"), callKey: "S-AVM", result: "voicemail", durationSeconds: 25, leadId: "00Q0000000M0301" });
    const before = ctx({ activities: [ans] }, asOf, rules, ROSTER);
    expect(before.dataQuality.ambiguousCallCopies).toBe(0);
    expect(before.provisionalCallIds.size).toBe(0);
    expect(buildChecklist(before, only(REP_A)).filter((t) => t.action === "return_call")).toEqual([]);

    const after = ctx({ activities: [ans, vm] }, asOf, rules, ROSTER);
    expect(after.dataQuality.ambiguousCallCopies).toBe(1);
    // Copies: one answered call, nothing to return. Separate legs: a voicemail that may need a call back.
    expect(after.calls.map((x) => x.id)).toEqual([ans.id]);
    expect(after.provisionalCallIds).toEqual(new Set([vm.id]));
    const listed = buildChecklist(after, only(REP_A)).filter((t) => t.action === "return_call");
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ title: "Check this call, then return it if needed" });
    expect(listed[0].detail).toContain("may be a second log of a call already counted");
    const key = taskKey({ kind: "call", id: vm.id, action: "return_call", milestone: null });
    expect(isProvisionalCallback(after, key)).toBe(true);
    expect(removedCallReason(after, key)).toBeNull(); // not closed as "not counted": it may be real
    // A saved item for it (done or not) counts neither way, and the period's rate is marked unclear.
    const stored = (state: "done" | "open") => ({
      key, repId: REP_A, action: "return_call" as const, recordType: "Lead", recordId: "00Q0000000M0301", dueAt: null,
      firstSeenAt: at("2026-12-18", "13:01").toISOString(), state, verification: "verified" as const, review: null,
      snoozeUntil: null, closedReason: null, evidenceKind: state === "done" ? "call" : null, completedAt: state === "done" ? at("2026-12-18", "13:30").toISOString() : null, closedAt: null,
    });
    const scoredRules = { ...rules, scorecard: { ...after.rules.scorecard, scoredMetrics: ["outbound_calls" as const] } };
    for (const state of ["done", "open"] as const) {
      const cx = ctx({ activities: [ans, vm] }, asOf, scoredRules, ROSTER);
      cx.checklist = [stored(state)];
      expect(computeActionItems(cx, only(REP_A), range("2026-12-18", "2026-12-18"))).toMatchObject({ done: 0, rate: { num: 0, den: 0 }, callLogsUnclear: true });
    }
  });

  it("a real missed call's call-back still counts once, done by the rep's return call, while another call in the period is unclear", () => {
    const missed = leg({ id: "00T0000000M0311", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-18", "09:00"), callKey: "S-REAL", result: "missed", leadId: "00Q0000000M0311", phoneNumber: "2155550111" });
    const back = leg({ id: "00T0000000M0312", ownerId: REP_B, direction: "outbound", occurredAt: at("2026-12-18", "09:30"), result: "connected", durationSeconds: 40, leadId: "00Q0000000M0311", phoneNumber: "2155550111" });
    const x1 = leg({ id: "00T0000000M0313", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-18", "11:00"), callKey: "S-OTHER", result: "connected", durationSeconds: 30, phoneNumber: "2155550122" });
    const x2 = { ...x1, id: "00T0000000M0314" };
    const c = ctx({ activities: [missed, back, x1, x2] }, asOf, rules, ROSTER);
    const task = returnCallTask(c, c.calls.find((x) => x.id === missed.id)!);
    expect(task).toMatchObject({ status: "done", title: "Return this missed call" });
    const key = taskKey({ kind: "call", id: missed.id, action: "return_call", milestone: null });
    c.checklist = [
      {
        key, repId: REP_B, action: "return_call", recordType: "Lead", recordId: "00Q0000000M0311", dueAt: null,
        firstSeenAt: at("2026-12-18", "09:01").toISOString(), state: "done", verification: "verified", review: null,
        snoozeUntil: null, closedReason: null, evidenceKind: "call", completedAt: at("2026-12-18", "09:30").toISOString(), closedAt: null,
      },
    ];
    c.rules = { ...c.rules, scorecard: { ...c.rules.scorecard, scoredMetrics: ["outbound_calls"] } };
    // Rep B's item touches nothing unclear: counted once, scored.
    expect(computeActionItems(c, only(REP_B), range("2026-12-18", "2026-12-18"))).toMatchObject({ done: 1, rate: { num: 1, den: 1 }, callLogsUnclear: false });
  });

  it("a Stopped log, then the same person's answered log arrives: before, one missed call to return; after, one answered call as shown, the missed figure provisional (0 or 1), and the call-back 'check first' and still open (the answered log a second later has the same session id, so it isn't proof of a call back)", () => {
    const stopped = leg({ id: "00T0000000M0321", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-18", "10:00"), callKey: "S-DESK", result: "missed", durationSeconds: 8, leadId: "00Q0000000M0321" });
    const answered = leg({ id: "00T0000000M0322", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-18", "10:00", 1), callKey: "S-DESK", result: "connected", durationSeconds: 140 });
    const before = ctx({ activities: [stopped] }, asOf, rules, ROSTER);
    expect(buildChecklist(before, only(REP_A)).filter((t) => t.action === "return_call")).toHaveLength(1);
    const after = ctx({ activities: [stopped, answered] }, asOf, rules, ROSTER);
    // Copies: the Stopped log is a copy of the answered one. Separate legs: the Stopped leg was answered elsewhere (on the person's other phone).
    expect(dedupeActivities([stopped, answered]).removedLegs.get(stopped.id)).toBe("copy");
    expect(dedupeActivities([stopped, answered], { separateLegs: true }).removedLegs.get(stopped.id)).toBe("answered_elsewhere");
    expect(after.dataQuality.ambiguousCallCopies).toBe(0);
    expect(computeCalls(after, only(REP_A), WEEK)).toMatchObject({
      inbound: 1, missedOrVoicemailInbound: 0, talkSeconds: 140, provisional: true,
      bounds: { low: { missedOrVoicemailInbound: 0 }, high: { missedOrVoicemailInbound: 1 } },
    });
    expect(buildChecklist(after, only(REP_A)).filter((t) => t.action === "return_call").map((t) => [t.repId, t.status, t.title, t.detail.includes("second log")])).toEqual([
      [REP_A, "open", "Check this call, then return it if needed", true],
    ]);
  });
});

describe("evidence categories: unscored only when a record they judge is touched by an unclear call", () => {
  it("same-day contact: a lead reached by an unclear call makes Rep A's rate provisional, and with no certain lead the range can't be scored; Rep B's clean leads are scored", () => {
    const rules = { minSampleSize: 1 };
    const La = lead({ id: "00Q0000000M0401", ownerId: REP_A, createdAt: at("2026-12-15", "09:00"), phones: [] });
    const Lb = lead({ id: "00Q0000000M0402", ownerId: REP_B, createdAt: at("2026-12-15", "09:00"), phones: [] });
    const a1 = leg({ id: "00T0000000M0401", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-15", "09:30"), callKey: "S-FC", result: "connected", durationSeconds: 60, leadId: La.id, phoneNumber: null });
    const a2 = { ...a1, id: "00T0000000M0402" };
    const b1 = leg({ id: "00T0000000M0403", ownerId: REP_B, direction: "outbound", occurredAt: at("2026-12-15", "09:30"), callKey: "S-FC2", result: "connected", durationSeconds: 60, leadId: Lb.id, phoneNumber: null });
    const c = ctx({ leads: [La, Lb], activities: [a1, a2, b1] }, asOf, rules, ROSTER);
    const def = SCORE_METRIC_DEFS.first_contact;
    const mA = measureScope(c, only(REP_A), WEEK).first_contact;
    const mB = measureScope(c, only(REP_B), WEEK).first_contact;
    // Rep A's only lead could be judged and passed or judged and failed: 0% to 100%, from no certain lead. Its same-day
    // deadline has passed, so every reading judges it (reached, or overdue): 1 lead under every reading.
    expect(mA.bounds).toEqual({ low: 0, high: 100, fewestItems: 1, uncertainItems: 1 });
    expect(mA.callLogsUnclear).toBe(false);
    expect(mB.bounds).toBeNull();
    expect(mB.callLogsUnclear).toBe(false);
    expect(mA).toMatchObject({ value: 100, sample: 1 });
    expect(readingsDisagree(def, mA, 50)).toBe(true);
    expect(judge(def, mA, approved(50), true)).toMatchObject({ point: 1, reason: null }); // judged on the 100% shown
    expect(judge(def, mB, approved(50), true).point).not.toBeNull();
    expect(computeSpeedToContact(c, only(REP_A), WEEK).coverage.note).toContain("Provisional");
    expect(computeSpeedToContact(c, only(REP_B), WEEK).coverage.note ?? "").not.toContain("Provisional");
  });
});

describe("missed legs the session rule decides: each could count or not", () => {
  // RingCentral's company call log lists Answered Elsewhere, No Answer, Busy,
  // Missed, Stopped and Voicemail; Horizon's data stores "missed" for every
  // unanswered one, so a missed leg beside an answered leg may or may not
  // have been answered elsewhere, and which rep an unanswered call's one
  // missed call belongs to rests on a tie-break (links, then id).
  const rules = { actionChecklistStart: "2026-12-01", minSampleSize: 1 };
  const stored = (id: string, repId: string, state: "done" | "open", recordId = "00Q0000000N0001") => ({
    key: taskKey({ kind: "call", id, action: "return_call", milestone: null }),
    repId, action: "return_call" as const, recordType: "Lead", recordId, dueAt: null,
    firstSeenAt: at("2026-12-17", "14:01").toISOString(), state, verification: "verified" as const, review: null,
    snoozeUntil: null, closedReason: null, evidenceKind: state === "done" ? "call" : null,
    completedAt: state === "done" ? at("2026-12-17", "14:20").toISOString() : null, closedAt: null,
  });
  const scoredItems = (c: MetricContext) => {
    c.rules = { ...c.rules, scorecard: { ...c.rules.scorecard, scoredMetrics: ["outbound_calls"] } };
    return c;
  };

  it("a queue call answered by Rep B, Stopped (or No Answer) for Reps A and C: B's figures are certain; A's and C's missed figures are 0 or 1; one 'check first' call-back, counted for nobody", () => {
    const k = { direction: "inbound" as const, occurredAt: at("2026-12-16", "09:00"), callKey: "S-Q" };
    const a = leg({ ...k, id: "00T0000000N0001", ownerId: REP_A, result: "missed" });
    const b = leg({ ...k, id: "00T0000000N0002", ownerId: REP_B, result: "connected", durationSeconds: 200, leadId: "00Q0000000N0001" });
    const cc = leg({ ...k, id: "00T0000000N0003", ownerId: REP_C, result: "missed" });
    const c = ctx({ activities: [a, b, cc] }, asOf, rules, ROSTER);
    expect(computeCalls(c, only(REP_B), WEEK)).toMatchObject({ inbound: 1, talkSeconds: 200, provisional: false });
    for (const r of [REP_A, REP_C]) {
      const calls = computeCalls(c, only(r), WEEK);
      expect(calls).toMatchObject({ inbound: 0, missedOrVoicemailInbound: 0, provisional: true });
      expect(calls.bounds).toMatchObject({ low: { inbound: 0, missedOrVoicemailInbound: 0 }, high: { inbound: 1, missedOrVoicemailInbound: 1 } });
    }
    expect(c.dataQuality.missedLegsByAssumption).toBe(2);
    // The customer reached Rep B on this call, but A's or C's leg may have been a separate missed call: one item for the
    // session (one call back clears it either way), for the leg the session rule would pick (most links, then id).
    expect(buildChecklist(c, { repIds: [REP_A, REP_B, REP_C], productLine: null }).filter((t) => t.action === "return_call").map((t) => [t.repId, t.status, t.title])).toEqual([
      [REP_A, "open", "Check this call, then return it if needed"],
    ]);
    // Inbound missed legs are no evidence for contact, follow-up or talk before quote: the lead isn't provisional for them.
    expect(c.touchedByUncertainCalls(["lead:00Q0000000N0001"], [])).toBe(false);
  });

  it("No Answer on Rep A's phone and a voicemail on Rep B's: B's call-back is certain and counted once; A's missed figure is 0 or 1 and adds no second call-back", () => {
    const k = { direction: "inbound" as const, occurredAt: at("2026-12-17", "14:00"), callKey: "S-NAVM", leadId: "00Q0000000N0001" };
    const a = leg({ ...k, id: "00T0000000N0011", ownerId: REP_A, result: "missed" });
    const vm = leg({ ...k, id: "00T0000000N0012", ownerId: REP_B, result: "voicemail", durationSeconds: 30 });
    const c = scoredItems(ctx({ activities: [a, vm] }, asOf, rules, ROSTER));
    const items = buildChecklist(c, { repIds: [REP_A, REP_B], productLine: null }).filter((t) => t.action === "return_call");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ repId: REP_B, title: "Return this missed call" });
    expect(computeCalls(c, only(REP_A), WEEK).bounds).toMatchObject({ low: { missedOrVoicemailInbound: 0 }, high: { missedOrVoicemailInbound: 1 } });
    c.checklist = [stored(vm.id, REP_B, "done")];
    expect(computeActionItems(c, only(REP_B), range("2026-12-17", "2026-12-17"))).toMatchObject({ done: 1, rate: { num: 1, den: 1 }, callLogsUnclear: false });
  });

  it("an outbound leg Stopped while another leg answered: the rep's outbound count is 0 or 1 (judged on the count shown at a target between), and a lead that leg names is provisional for first contact", () => {
    const L = lead({ id: "00Q0000000N0021", ownerId: REP_A, createdAt: at("2026-12-15", "08:30"), phones: [] });
    const other = lead({ id: "00Q0000000N0022", ownerId: REP_A, createdAt: at("2026-12-15", "08:30"), phones: [] });
    const out = leg({ id: "00T0000000N0021", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-15", "09:00"), callKey: "S-OUT", result: "missed", leadId: L.id, phoneNumber: "6105550100" });
    const office = leg({ id: "00T0000000N0022", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-15", "09:00"), callKey: "S-OUT", result: "connected", durationSeconds: 30, phoneNumber: "6105550100" });
    const clean = leg({ id: "00T0000000N0023", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-15", "10:00"), result: "connected", durationSeconds: 90, leadId: other.id, phoneNumber: null });
    const c = ctx({ leads: [L, other], activities: [out, office, clean] }, asOf, rules, ROSTER);
    const calls = computeCalls(c, only(REP_A), WEEK);
    expect(calls).toMatchObject({ outbound: 1, provisional: true, bounds: { low: { outbound: 1 }, high: { outbound: 2 } } });
    const m = measureScope(c, only(REP_A), WEEK);
    expect(m.outbound_calls.bounds).toMatchObject({ low: 1, high: 2 });
    expect(m.outbound_calls.value).toBeCloseTo(1);
    expect(judge(SCORE_METRIC_DEFS.outbound_calls, m.outbound_calls, approved(1.5), true)).toMatchObject({ point: 0, reason: null });
    expect(judge(SCORE_METRIC_DEFS.outbound_calls, m.outbound_calls, approved(1), true)).toMatchObject({ point: 1, reason: null });
    const speed = computeSpeedToContact(c, only(REP_A), WEEK);
    expect(speed.rows.find((r) => r.leadId === L.id)).toMatchObject({ callLogsUnclear: true });
    expect(speed.rows.find((r) => r.leadId === other.id)).toMatchObject({ callLogsUnclear: false });
    // First contact: the clean lead passes under every reading; the other could pass or fail: 50% to 100%. Its same-day
    // deadline has passed, so every reading judges it too (reached, or overdue): 2 leads under every reading.
    expect(m.first_contact.bounds).toEqual({ low: 50, high: 100, fewestItems: 2, uncertainItems: 1 });
    expect(judge(SCORE_METRIC_DEFS.first_contact, m.first_contact, approved(40), true)).toMatchObject({ point: 1, reason: null });
    expect(readingsDisagree(SCORE_METRIC_DEFS.first_contact, m.first_contact, 75)).toBe(true);
    // Judged on the 50% shown (the Stopped leg is left out, so that lead was not reached as shown): missed at 75.
    expect(judge(SCORE_METRIC_DEFS.first_contact, m.first_contact, approved(75), true)).toMatchObject({ value: 50, sample: 2, point: 0, reason: null });
  });

  it("nobody answered a call that rang Reps A, B and C: one call-back listed 'check first' for the tie-break's pick, counted for nobody; each rep's missed figure is 0 or 1; Rep C's call back counts once as C's outbound call", () => {
    const k = { direction: "inbound" as const, occurredAt: at("2026-12-17", "14:00"), callKey: "S-RINGALL", result: "missed" as const, leadId: "00Q0000000N0001" };
    const a = leg({ ...k, id: "00T0000000N0031", ownerId: REP_A });
    const b = leg({ ...k, id: "00T0000000N0032", ownerId: REP_B, leadId: null });
    const cc = leg({ ...k, id: "00T0000000N0033", ownerId: REP_C, leadId: null });
    const back = leg({ id: "00T0000000N0034", ownerId: REP_C, direction: "outbound", occurredAt: at("2026-12-17", "14:20"), result: "connected", durationSeconds: 90, leadId: "00Q0000000N0001" });
    // The lead's number is the caller's, so B's and C's unlinked legs match it by number like A's leg names it.
    const L = lead({ id: "00Q0000000N0001", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [CUSTOMER] });
    const c = scoredItems(ctx({ leads: [L], activities: [a, b, cc, back] }, asOf, rules, ROSTER));
    expect(c.dataQuality.unansweredCallsRingingSeveral).toBe(1);
    const items = buildChecklist(c, { repIds: [REP_A, REP_B, REP_C], productLine: null }).filter((t) => t.action === "return_call");
    expect(items).toEqual([]); // Rep C already called back, so nothing is open; the task itself:
    const task = returnCallTask(c, c.calls.find((x) => x.id === a.id)!)!;
    expect(task).toMatchObject({ repId: REP_A, status: "done", title: "Check this call, then return it if needed" });
    expect(task.detail).toContain("can't tell whose call to return");
    // Before anyone calls back: exactly one open check-first item, for the tie-break's pick (most links, then id);
    // it covers B's and C's legs, since any call back proving it (to the number or on the lead) proves theirs.
    const open = ctx({ leads: [L], activities: [a, b, cc] }, asOf, rules, ROSTER);
    const openItems = buildChecklist(open, { repIds: [REP_A, REP_B, REP_C], productLine: null }).filter((t) => t.action === "return_call");
    expect(openItems.map((t) => [t.repId, t.status, t.title])).toEqual([[REP_A, "open", "Check this call, then return it if needed"]]);
    // With no record for that number, a call back logged on the lead alone would prove A's item but not B's: B gets its own (C's is covered by B's).
    const noRecord = ctx({ activities: [a, b, cc] }, asOf, rules, ROSTER);
    expect(buildChecklist(noRecord, { repIds: [REP_A, REP_B, REP_C], productLine: null }).filter((t) => t.action === "return_call").map((t) => [t.repId, t.status])).toEqual([
      [REP_A, "open"],
      [REP_B, "open"],
    ]);
    expect(returnCallTask(noRecord, b)!.detail).toContain("another missed leg of this call (same session id) is listed");
    expect(buildActionItems(noRecord, { repIds: [REP_B], productLine: null }).map((i) => i.reasons[0].label)).toEqual([
      expect.stringContaining("(check first: another missed leg of this call is listed; may be a separate call)"),
    ]);
    // A stored done item for it counts for nobody (the tie-break may have picked the wrong rep), and the rate is marked unclear.
    c.checklist = [stored(a.id, REP_A, "done")];
    expect(computeActionItems(c, only(REP_A), range("2026-12-17", "2026-12-17"))).toMatchObject({ done: 0, rate: { num: 0, den: 0 }, callLogsUnclear: true });
    for (const r of [REP_A, REP_B, REP_C]) {
      expect(computeCalls(c, only(r), WEEK).bounds).toMatchObject({ low: { missedOrVoicemailInbound: 0 }, high: { missedOrVoicemailInbound: 1 } });
    }
    const team = computeCalls(c, { repIds: [REP_A, REP_B, REP_C], productLine: null }, WEEK);
    expect(team).toMatchObject({ missedOrVoicemailInbound: 1, bounds: { low: { missedOrVoicemailInbound: 0 }, high: { missedOrVoicemailInbound: 3 } } });
    expect(computeCalls(c, only(REP_C), WEEK)).toMatchObject({ outbound: 1, bounds: { low: { outbound: 1 }, high: { outbound: 1 } } });
  });

  it("a late sibling after a completed call-back: before, the done item counts 1 of 1; after another rep's answered leg arrives, it counts neither way and the period is unscored; the return call still counts once", () => {
    const ring = leg({ id: "00T0000000N0041", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-LATE2", result: "missed", leadId: "00Q0000000N0001" });
    const lateAnswer = leg({ id: "00T0000000N0042", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-LATE2", result: "connected", durationSeconds: 100 });
    const returned = leg({ id: "00T0000000N0043", ownerId: REP_B, direction: "outbound", occurredAt: at("2026-12-17", "14:20"), result: "connected", durationSeconds: 45, leadId: "00Q0000000N0001" });
    const before = scoredItems(ctx({ activities: [ring, returned] }, asOf, rules, ROSTER));
    before.checklist = [stored(ring.id, REP_B, "done")];
    expect(computeActionItems(before, only(REP_B), range("2026-12-17", "2026-12-17"))).toMatchObject({ done: 1, rate: { num: 1, den: 1 }, callLogsUnclear: false });
    const after = scoredItems(ctx({ activities: [ring, lateAnswer, returned] }, asOf, rules, ROSTER));
    after.checklist = [stored(ring.id, REP_B, "done")];
    expect(computeActionItems(after, only(REP_B), range("2026-12-17", "2026-12-17"))).toMatchObject({ done: 0, rate: { num: 0, den: 0 }, callLogsUnclear: true });
    expect(computeCalls(after, only(REP_B), WEEK)).toMatchObject({ outbound: 1, bounds: { low: { outbound: 1, missedOrVoicemailInbound: 0 }, high: { outbound: 1, missedOrVoicemailInbound: 1 } } });
  });

  it("a lone missed leg with no sibling in the data stays a missed call, not provisional (a limit: a sibling never logged can't be seen)", () => {
    const lone = leg({ id: "00T0000000N0051", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "15:00"), callKey: "S-LONE", result: "missed", leadId: "00Q0000000N0051" });
    const c = ctx({ activities: [lone] }, asOf, rules, ROSTER);
    expect(computeCalls(c, only(REP_A), WEEK)).toMatchObject({ missedOrVoicemailInbound: 1, provisional: false, bounds: null });
    expect(returnCallTask(c, c.calls[0])).toMatchObject({ title: "Return this missed call" });
  });
});

describe("every plausible reading, randomly: copies or separate legs, and each session-rule missed leg counted or not", () => {
  function rng(seed: number) {
    let t = seed >>> 0;
    return () => {
      t = (t + 0x6d2b79f5) >>> 0;
      let r = Math.imul(t ^ (t >>> 15), 1 | t);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }
  const people = [REP_A, REP_B, REP_C];
  const results = ["connected", "voicemail", "missed", "missed", "unknown"] as const;
  function makeCalls(seed: number): Activity[] {
    const r = rng(seed * 7919);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
    const out: Activity[] = [];
    let n = 0;
    for (let s = 0; s < 4; s++) {
      const direction = pick(["inbound", "outbound"] as const);
      const logs = 1 + Math.floor(r() * 4);
      for (let i = 0; i < logs; i++) {
        out.push(
          leg({
            id: `00T00000RND${String(seed).padStart(2, "0")}${String(++n).padStart(2, "0")}`,
            ownerId: pick(people),
            direction: r() < 0.85 ? direction : direction === "inbound" ? "outbound" : "inbound",
            occurredAt: at("2026-12-16", `1${s}:00`),
            callKey: `S-RND-${seed}-${s}`,
            result: pick(results),
            durationSeconds: Math.floor(r() * 300),
          }),
        );
      }
    }
    return out;
  }
  const tally = (kept: Activity[]) => {
    const t: Record<string, number> = {};
    for (const a of kept) {
      if (a.kind !== "call") continue;
      for (const k of [`${a.ownerId}|${a.direction}`, `${a.ownerId}|${a.direction}|${a.result}`]) t[k] = (t[k] ?? 0) + 1;
      if (a.result === "connected") t[`${a.ownerId}|talk`] = (t[`${a.ownerId}|talk`] ?? 0) + (a.durationSeconds ?? 0);
    }
    return t;
  };

  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]) {
    it(`seed ${seed}: every reading's counts and talk time lie between the dashboard's lowest and highest; logs outside every uncertain call never change`, () => {
      const acts = makeCalls(seed);
      const c = ctx({ activities: acts }, asOf, {}, ROSTER);
      const low = tally(c.callsLow);
      const high = tally(c.callsHigh);
      const routed = acts.filter((a) => a.ownerId && a.result === "missed" && c.uncertainCallIds.has(a.id));
      const groups = [...new Set(acts.map(copyGroupKey))].filter((k) => acts.filter((a) => copyGroupKey(a) === k).length > 1);
      const r = rng(seed);
      for (let trial = 0; trial < 64; trial++) {
        // A plausible reading: each group copies or separate legs; then each missed leg the session rule decides, counted or not.
        const sep = new Set(groups.filter(() => r() < 0.5));
        const mix = dedupeActivities(acts, { separate: (k) => sep.has(k), keepAllLegs: true }).kept.filter((a) => a.kind === "call");
        const reading = mix.filter((a) => !routed.some((x) => x.id === a.id) || r() < 0.5);
        const t = tally(reading);
        for (const k of new Set([...Object.keys(low), ...Object.keys(high), ...Object.keys(t)])) {
          expect(t[k] ?? 0, `${k} (trial ${trial})`).toBeGreaterThanOrEqual(low[k] ?? 0);
          expect(t[k] ?? 0, `${k} (trial ${trial})`).toBeLessThanOrEqual(high[k] ?? 0);
        }
      }
      // A log no uncertain call touches is counted in the lowest reading, the shown one and the highest alike.
      const ids = (xs: Activity[]) => new Set(xs.map((x) => x.id));
      const [lo, shown, hi] = [ids(c.callsLow), ids(c.calls), ids(c.callsHigh)];
      for (const a of acts) {
        if (c.uncertainCallIds.has(a.id)) continue;
        expect([lo.has(a.id), shown.has(a.id), hi.has(a.id)], a.id).toEqual([true, true, true]);
      }
      for (const id of lo) expect(shown.has(id)).toBe(true);
      for (const id of shown) expect(hi.has(id)).toBe(true);
    });
  }
});

describe("check-first call-backs for missed legs the session rule leaves out", () => {
  // A shared session id with an answered or voicemail leg doesn't prove another person's missed leg was the same call.
  // Such a leg gets a "check first" call-back unless a call-back item is already listed for that call (one call back
  // to the caller clears every leg of it); check-first items are never counted, and a period they touch isn't scored.
  const rules = { actionChecklistStart: "2026-12-01", minSampleSize: 1, scorecard: undefined as never };
  const scored = (c: MetricContext) => {
    c.rules = { ...c.rules, scorecard: { ...c.rules.scorecard, scoredMetrics: ["outbound_calls"] } };
    return c;
  };
  const make = (acts: Activity[], leads: ReturnType<typeof lead>[] = []) => scored(ctx({ leads, activities: acts }, asOf, { actionChecklistStart: "2026-12-01" }, ROSTER));
  const ALL = { repIds: [REP_A, REP_B, REP_C], productLine: null };
  const checklistCalls = (c: MetricContext) =>
    buildChecklist(c, ALL)
      .filter((t) => t.action === "return_call")
      .map((t) => [t.repId, t.status, t.title]);
  const olderList = (c: MetricContext) =>
    buildActionItems(c, ALL)
      .filter((i) => i.reasons.some((r) => r.code === "missed_inbound_call"))
      .map((i) => [i.repId, i.verified, i.reasons.find((r) => r.code === "missed_inbound_call")!.label]);
  const stored = (id: string, repId: string, state: "done" | "open") => ({
    key: taskKey({ kind: "call", id, action: "return_call", milestone: null }),
    repId, action: "return_call" as const, recordType: "Lead", recordId: "00Q0000000C0001", dueAt: null,
    firstSeenAt: at("2026-12-17", "14:01").toISOString(), state, verification: "verified" as const, review: null,
    snoozeUntil: null, closedReason: null, evidenceKind: state === "done" ? "call" : null,
    completedAt: state === "done" ? at("2026-12-17", "14:30").toISOString() : null, closedAt: null,
  });
  const DAY = range("2026-12-17", "2026-12-17");
  const CHECK = "Check this call, then return it if needed";
  const k = { direction: "inbound" as const, occurredAt: at("2026-12-17", "14:00"), leadId: "00Q0000000C0001" };
  void rules;

  it("connected + missed, different reps: one check-first item for the missed rep, open; the older list shows it unverified; a later call back marks it done, counted for nobody", () => {
    const miss = leg({ ...k, id: "00T0000000C0001", ownerId: REP_A, callKey: "S-C1", result: "missed" });
    const ans = leg({ ...k, id: "00T0000000C0002", ownerId: REP_B, callKey: "S-C1", result: "connected", durationSeconds: 120, leadId: null });
    const open = make([miss, ans]);
    expect(checklistCalls(open)).toEqual([[REP_A, "open", CHECK]]);
    expect(olderList(open)).toEqual([[REP_A, false, expect.stringContaining("(check first: another phone on this call answered or took a voicemail; may be a separate call)")]]);
    const back = leg({ id: "00T0000000C0003", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "14:30"), result: "connected", durationSeconds: 60, leadId: k.leadId });
    const done = make([miss, ans, back]);
    expect(checklistCalls(done)).toEqual([]); // done items aren't open
    expect(olderList(done)).toEqual([]);
    expect(returnCallTask(done, miss)).toMatchObject({ status: "done", title: CHECK, evidence: { activityId: back.id } });
    done.checklist = [stored(miss.id, REP_A, "done")];
    expect(computeActionItems(done, only(REP_A), DAY)).toMatchObject({ done: 0, rate: { num: 0, den: 0 }, callLogsUnclear: true });
    // The call back itself is counted once, as Rep A's outbound call.
    expect(computeCalls(done, only(REP_A), WEEK)).toMatchObject({ outbound: 1, bounds: { low: { outbound: 1 }, high: { outbound: 1 } } });
    expect(computeCalls(done, only(REP_B), WEEK)).toMatchObject({ inbound: 1, talkSeconds: 120, provisional: false });
  });

  it("connected + missed, same rep (one person's phones): one check-first item, open: the answered leg started at the same moment, so it isn't a later call back", () => {
    const miss = leg({ ...k, id: "00T0000000C0011", ownerId: REP_A, callKey: "S-C2", result: "missed" });
    const ans = leg({ ...k, id: "00T0000000C0012", ownerId: REP_A, callKey: "S-C2", result: "connected", durationSeconds: 90 });
    const c = make([miss, ans]);
    expect(checklistCalls(c)).toEqual([[REP_A, "open", CHECK]]);
    expect(computeCalls(c, only(REP_A), WEEK)).toMatchObject({ inbound: 1, talkSeconds: 90, missedOrVoicemailInbound: 0, bounds: { high: { missedOrVoicemailInbound: 1 } } });
  });

  it("voicemail + missed, same rep: only the voicemail's definite item (no second item for the same call); its call back is credited once; as separate calls A's list would have a second item, so the rate is a range", () => {
    const miss = leg({ ...k, id: "00T0000000C0021", ownerId: REP_A, callKey: "S-C3", result: "missed" });
    const vm = leg({ ...k, id: "00T0000000C0022", ownerId: REP_A, callKey: "S-C3", result: "voicemail", durationSeconds: 25 });
    const back = leg({ id: "00T0000000C0023", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "14:30"), result: "connected", durationSeconds: 60, leadId: k.leadId });
    const open = make([miss, vm]);
    expect(checklistCalls(open)).toEqual([[REP_A, "open", "Return this missed call"]]);
    expect(olderList(open)).toEqual([[REP_A, true, "Inbound voicemail not returned"]]);
    const done = make([miss, vm, back]);
    done.checklist = [stored(vm.id, REP_A, "done")];
    expect(computeActionItems(done, only(REP_A), DAY)).toMatchObject({
      done: 1,
      rate: { num: 1, den: 1 },
      callLogsUnclear: true,
      bounds: { low: 50, high: 100, fewestItems: 1, uncertainItems: 1 },
    });
  });

  it("voicemail on Rep B + missed on Rep A: only B's definite item (one call back clears the call); A's saved item from before is closed with the reason and A's period isn't scored; B's credit is certain, whoever called back", () => {
    const miss = leg({ ...k, id: "00T0000000C0031", ownerId: REP_A, callKey: "S-C4", result: "missed" });
    const vm = leg({ ...k, id: "00T0000000C0032", ownerId: REP_B, callKey: "S-C4", result: "voicemail", durationSeconds: 25 });
    const back = leg({ id: "00T0000000C0033", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "14:30"), result: "connected", durationSeconds: 60, leadId: k.leadId });
    const open = make([miss, vm]);
    expect(checklistCalls(open)).toEqual([[REP_B, "open", "Return this missed call"]]);
    expect(olderList(open)).toEqual([[REP_B, true, "Inbound voicemail not returned"]]);
    const done = make([miss, vm, back]);
    done.checklist = [stored(miss.id, REP_A, "done"), stored(vm.id, REP_B, "done")];
    const aKey = taskKey({ kind: "call", id: miss.id, action: "return_call", milestone: null });
    expect(removedCallReason(done, aKey)).toMatch(/answered or went to voicemail/);
    expect(computeActionItems(done, only(REP_A), DAY)).toMatchObject({ done: 0, rate: { num: 0, den: 0 }, callLogsUnclear: true });
    expect(computeActionItems(done, only(REP_B), DAY)).toMatchObject({ done: 1, rate: { num: 1, den: 1 }, callLogsUnclear: false });
    expect(computeCalls(done, only(REP_A), WEEK)).toMatchObject({ outbound: 1 });
  });

  it("voicemail taken by someone off the roster + missed on Rep A: no item is listed for the call, so A gets a check-first item", () => {
    const miss = leg({ ...k, id: "00T0000000C0041", ownerId: REP_A, callKey: "S-C5", result: "missed" });
    const vm = leg({ ...k, id: "00T0000000C0042", ownerId: "005Z00000000009AAA", callKey: "S-C5", result: "voicemail", durationSeconds: 25 });
    expect(checklistCalls(make([miss, vm]))).toEqual([[REP_A, "open", CHECK]]);
  });

  it("answered by Rep B, missed by Reps A and C: one check-first item for the call, for the leg with more links (then the lower id), in both lists; two when a call back on C's record alone wouldn't prove A's", () => {
    const a = leg({ ...k, id: "00T0000000C0051", ownerId: REP_A, callKey: "S-C6", result: "missed", leadId: null });
    const cc = leg({ ...k, id: "00T0000000C0053", ownerId: REP_C, callKey: "S-C6", result: "missed" });
    const b = leg({ ...k, id: "00T0000000C0052", ownerId: REP_B, callKey: "S-C6", result: "connected", durationSeconds: 60, leadId: null });
    const L = lead({ id: k.leadId, ownerId: REP_C, createdAt: at("2026-12-10", "09:00"), phones: [CUSTOMER] });
    const c = make([a, cc, b], [L]);
    expect(checklistCalls(c)).toEqual([[REP_C, "open", CHECK]]);
    expect(olderList(c)).toEqual([[REP_C, false, expect.stringContaining("check first")]]);
    expect(checklistCalls(make([a, cc, b]))).toEqual([
      [REP_C, "open", CHECK],
      [REP_A, "open", CHECK],
    ]);
    const noLinks = make([{ ...cc, leadId: null }, a, b]);
    expect(checklistCalls(noLinks)).toEqual([[REP_A, "open", CHECK]]);
  });

  it("late sibling: Rep A's lone missed call is a definite item and counts; when B's answered leg arrives it becomes check-first (not closed), counts for nobody, and the period isn't scored; the call back still counts once", () => {
    const miss = leg({ ...k, id: "00T0000000C0061", ownerId: REP_A, callKey: "S-C7", result: "missed" });
    const back = leg({ id: "00T0000000C0063", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "14:30"), result: "connected", durationSeconds: 60, leadId: k.leadId });
    const before = make([miss, back]);
    before.checklist = [stored(miss.id, REP_A, "done")];
    expect(returnCallTask(before, miss)).toMatchObject({ title: "Return this missed call", status: "done" });
    expect(computeActionItems(before, only(REP_A), DAY)).toMatchObject({ done: 1, rate: { num: 1, den: 1 }, callLogsUnclear: false });
    const late = leg({ ...k, id: "00T0000000C0062", ownerId: REP_B, callKey: "S-C7", result: "connected", durationSeconds: 60, leadId: null });
    const after = make([miss, late, back]);
    after.checklist = [stored(miss.id, REP_A, "done")];
    const key = taskKey({ kind: "call", id: miss.id, action: "return_call", milestone: null });
    expect(removedCallReason(after, key)).toBeNull();
    expect(returnCallTask(after, miss)).toMatchObject({ title: CHECK, status: "done", evidence: { activityId: back.id } });
    expect(computeActionItems(after, only(REP_A), DAY)).toMatchObject({ done: 0, rate: { num: 0, den: 0 }, callLogsUnclear: true });
    expect(computeCalls(after, only(REP_A), WEEK)).toMatchObject({ outbound: 1, bounds: { low: { outbound: 1 }, high: { outbound: 1 } } });
  });

  it("late voicemail sibling on another rep: A's definite item gives way to B's (closed with the reason, not duplicated); B's item is done by A's earlier call back", () => {
    const miss = leg({ ...k, id: "00T0000000C0071", ownerId: REP_A, callKey: "S-C8", result: "missed" });
    const back = leg({ id: "00T0000000C0073", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "14:30"), result: "connected", durationSeconds: 60, leadId: k.leadId });
    const lateVm = leg({ ...k, id: "00T0000000C0072", ownerId: REP_B, callKey: "S-C8", result: "voicemail", durationSeconds: 20 });
    const after = make([miss, lateVm, back]);
    expect(checklistCalls(after)).toEqual([]);
    expect(returnCallTask(after, after.calls.find((x) => x.id === lateVm.id)!)).toMatchObject({ repId: REP_B, status: "done", title: "Return this missed call" });
    expect(removedCallReason(after, taskKey({ kind: "call", id: miss.id, action: "return_call", milestone: null }))).toMatch(/answered or went to voicemail/);
    expect(after.checkFirstCalls).toEqual([]);
  });

  it("missing sibling: a lone missed leg stays a definite item (a sibling never logged can't be seen)", () => {
    const miss = leg({ ...k, id: "00T0000000C0081", ownerId: REP_A, callKey: "S-C9", result: "missed" });
    const c = make([miss]);
    expect(checklistCalls(c)).toEqual([[REP_A, "open", "Return this missed call"]]);
    expect(olderList(c)).toEqual([[REP_A, true, expect.not.stringContaining("check first")]]);
  });

  it("an outbound missed leg gets no call-back item (only incoming calls are returned)", () => {
    const out = leg({ id: "00T0000000C0091", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-C10", result: "missed" });
    const ans = leg({ id: "00T0000000C0092", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-C10", result: "connected", durationSeconds: 30 });
    const c = make([out, ans]);
    expect(checklistCalls(c)).toEqual([]);
    expect(c.checkFirstCalls).toEqual([]);
  });
});

describe("the older 'any call' engagement figure counts missed incoming legs, so they make its rows provisional", () => {
  it("a quote whose only call is Rep A's missed leg beside Rep B's answered leg: not engaged as shown, engaged if A's leg was a separate call; marked provisional (other evidence-based figures aren't)", () => {
    const o = opp({ id: "0060000000E0001", ownerId: REP_A, createdAt: et("2026-12-01") });
    const quotedAt = at("2026-12-02", "10:00");
    const miss = leg({ id: "00T0000000E0001", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-05", "10:00"), callKey: "S-E1", result: "missed", opportunityId: o.id, phoneNumber: null });
    const ans = leg({ id: "00T0000000E0002", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-05", "10:00"), callKey: "S-E1", result: "connected", durationSeconds: 60, phoneNumber: null });
    const c = ctx({ opportunities: [o], quotes: [quote(o.id, quotedAt)], activities: [miss, ans] }, asOf, {}, ROSTER);
    const row = computeEngagement(c, only(REP_A), range("2026-12-01", "2026-12-18")).rows.find((r) => r.opportunityId === o.id)!;
    expect(row).toMatchObject({ legacyAnyCall: false, callLogsUnclear: true });
    // The separate reading would count A's leg as a call on the quote.
    expect(dedupeActivities([miss, ans], { separateLegs: true, keepAllLegs: true }).kept.map((a) => a.id)).toContain(miss.id);
    // Missed incoming legs are no evidence for contact, follow-up or talk before quote.
    expect(oppTouchedByUncertainCalls(c, o.id)).toBe(false);
    // The same quote with no uncertain call isn't marked.
    const clean = ctx({ opportunities: [o], quotes: [quote(o.id, quotedAt)], activities: [{ ...miss, callKey: null }] }, asOf, {}, ROSTER);
    expect(computeEngagement(clean, only(REP_A), range("2026-12-01", "2026-12-18")).rows[0]).toMatchObject({ legacyAnyCall: true, callLogsUnclear: false });
  });
});

describe("Action items: a call that needs a call back under some reading, with nothing counted for it, isn't scored over", () => {
  const k = { direction: "inbound" as const, occurredAt: at("2026-12-17", "14:00"), leadId: "00Q0000000H0001" };
  const miss = leg({ ...k, id: "00T0000000H0001", ownerId: REP_A, callKey: "S-H1", result: "missed" });
  const vm = leg({ ...k, id: "00T0000000H0002", ownerId: REP_B, callKey: "S-H1", result: "voicemail", durationSeconds: 25 });
  const other = leg({ id: "00T0000000H0003", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "09:00"), result: "missed", phoneNumber: "2155550199" });
  const saved = (id: string, repId: string) => ({
    key: taskKey({ kind: "call", id, action: "return_call", milestone: null }),
    repId, action: "return_call" as const, recordType: "Task", recordId: id, dueAt: null,
    firstSeenAt: at("2026-12-17", "09:01").toISOString(), state: "open" as const, verification: "verified" as const, review: null,
    snoozeUntil: null, closedReason: null, evidenceKind: null, completedAt: null, closedAt: null,
  });
  const make = (scoredMetrics: string[]) => {
    const c = ctx({ activities: [miss, vm, other] }, asOf, { actionChecklistStart: "2026-12-01" }, ROSTER);
    c.rules = { ...c.rules, scorecard: { ...c.rules.scorecard, scoredMetrics } };
    c.checklist = [saved(other.id, REP_A)];
    return c;
  };

  it("Rep A's missed leg beside Rep B's voicemail has no item of A's (B's covers the call), but as a separate call it would add one to A's list: A's day isn't scored; B's is", () => {
    const c = make(["outbound_calls"]);
    expect(c.callbackReadingDiffs.get(REP_A)).toEqual([{ id: miss.id, at: miss.occurredAt.getTime() }]);
    expect(c.callbackReadingDiffs.has(REP_B)).toBe(false);
    expect(computeActionItems(c, only(REP_A), range("2026-12-17", "2026-12-17"))).toMatchObject({ rate: { num: 0, den: 1 }, callLogsUnclear: true });
    expect(computeActionItems(c, only(REP_B), range("2026-12-17", "2026-12-17"))).toMatchObject({ callLogsUnclear: false });
  });

  it("not over a period it can't reach (before the call), and not when call-backs aren't counted at all", () => {
    const c = make(["outbound_calls"]);
    expect(computeActionItems(c, only(REP_A), range("2026-12-16", "2026-12-16"))).toMatchObject({ callLogsUnclear: false });
    const off = make([]);
    expect(computeActionItems(off, only(REP_A), range("2026-12-17", "2026-12-17"))).toMatchObject({ callLogsUnclear: false });
  });

  it("but over a later period the open item could be carried into (within the missed-call lookback)", () => {
    const c = make(["outbound_calls"]);
    expect(computeActionItems(c, only(REP_A), range("2026-12-18", "2026-12-18"))).toMatchObject({ callLogsUnclear: true });
  });
});

describe("call-back proof: a log of the same call (same session id) never proves a return", () => {
  const CHECK = "Check this call, then return it if needed";
  const ALL = { repIds: [REP_A, REP_B, REP_C], productLine: null };
  const DAY = range("2026-12-17", "2026-12-17");
  const L = lead({ id: "00Q0000000P0001", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [CUSTOMER] });
  const miss = leg({ id: "00T0000000P0001", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-P1", result: "missed", leadId: L.id });
  const sibling = leg({ id: "00T0000000P0002", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "14:00", 5), callKey: "S-P1", result: "connected", durationSeconds: 300 });
  const callBack = leg({ id: "00T0000000P0003", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "14:30"), result: "connected", durationSeconds: 60, leadId: L.id });
  const make = (acts: Activity[], checklist?: MetricContext["checklist"]) => {
    const c = ctx({ leads: [L], activities: acts }, asOf, { actionChecklistStart: "2026-12-01" }, ROSTER);
    c.rules = { ...c.rules, scorecard: { ...c.rules.scorecard, scoredMetrics: ["outbound_calls"] } };
    if (checklist) c.checklist = checklist;
    return c;
  };
  const open = (c: MetricContext) =>
    buildChecklist(c, ALL)
      .filter((t) => t.action === "return_call")
      .map((t) => [t.repId, t.status, t.title]);
  const callTasks = (c: MetricContext) => buildChecklist(c, ALL).filter((t) => t.action === "return_call");

  it("Rep B's leg of the same call, answered five seconds later, doesn't close Rep A's check-first item; a separate call back does", () => {
    const c = make([miss, sibling]);
    expect(returnCallTask(c, miss)).toMatchObject({ status: "open", evidence: null, title: CHECK });
    expect(open(c)).toEqual([[REP_A, "open", CHECK]]);
    expect(buildActionItems(c, ALL).filter((i) => i.id === `call:${miss.id}`)).toHaveLength(1);
    // A later outbound log of the same call (a transfer, say) doesn't prove it either.
    const sameCallOut = leg({ id: "00T0000000P0004", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "14:01"), callKey: "S-P1", result: "connected", durationSeconds: 30, leadId: L.id });
    expect(returnCallTask(make([miss, sibling, sameCallOut]), miss)).toMatchObject({ status: "open" });
    const back = make([miss, sibling, callBack]);
    expect(returnCallTask(back, miss)).toMatchObject({ status: "done", evidence: { activityId: callBack.id } });
    expect(open(back)).toEqual([]);
    expect(buildActionItems(back, ALL).filter((i) => i.id === `call:${miss.id}`)).toEqual([]);
  });

  it("a definite item isn't closed by a later leg of its own call either (voicemail on B, the same call answered by C seconds later)", () => {
    const vm = leg({ id: "00T0000000P0011", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-P2", result: "voicemail", durationSeconds: 20, leadId: L.id });
    const answered = leg({ id: "00T0000000P0012", ownerId: REP_C, direction: "inbound", occurredAt: at("2026-12-17", "14:00", 9), callKey: "S-P2", result: "connected", durationSeconds: 90 });
    expect(returnCallTask(make([vm, answered]), vm)).toMatchObject({ status: "open", title: "Return this missed call" });
  });

  it("a call back to another customer (other number, other record) proves nothing", () => {
    const other = leg({ id: "00T0000000P0021", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "14:30"), result: "connected", durationSeconds: 60, phoneNumber: "2155550199", leadId: null });
    expect(returnCallTask(make([miss, sibling, other]), miss)).toMatchObject({ status: "open" });
  });

  it("saved items: an open check-first item stays open on the sibling alone; it is marked done when a separate call back arrives, and counts for nobody", async () => {
    const { newStored, planChecklist } = await import("@/lib/services/checklist");
    const first = make([miss, sibling]);
    const listed = callTasks(first);
    const saved = newStored(listed[0], at("2026-12-17", "14:05"));
    // Next sync, only the sibling: still open, no change.
    const again = make([miss, sibling]);
    const plan1 = planChecklist(again, callTasks(again), new Map([[saved.key, saved]]));
    expect(plan1.changes).toEqual([]);
    expect(plan1.fresh).toEqual([]);
    // Then the call back: marked done from the data, with the call back as evidence.
    const later = make([miss, sibling, callBack]);
    const plan2 = planChecklist(later, callTasks(later), new Map([[saved.key, saved]]));
    expect(plan2.changes).toHaveLength(1);
    expect(plan2.changes[0].next).toMatchObject({ state: "done", verification: "verified", autoDetected: true });
    expect(plan2.changes[0].event).toMatchObject({ type: "auto_verified" });
    expect(plan2.changes[0].next.evidence).toMatchObject({ activityId: callBack.id });
    // Saved done or open, a check-first item counts for nobody; the day's rate is a range, not a score.
    const next = plan2.changes[0].next;
    for (const state of ["done", "open"] as const) {
      const row = {
        key: next.key, repId: next.repId, action: next.action, recordType: next.recordType, recordId: next.recordId, dueAt: next.dueAt,
        firstSeenAt: next.firstSeenAt, state, verification: next.verification, review: next.review, snoozeUntil: next.snoozeUntil,
        closedReason: null, evidenceKind: state === "done" ? "call" : null, completedAt: state === "done" ? next.completedAt : null, closedAt: null,
      };
      const c = make([miss, sibling, callBack], [row]);
      const r = computeActionItems(c, only(REP_A), DAY);
      expect(r).toMatchObject({ done: 0, rate: { num: 0, den: 0 }, callLogsUnclear: true, bounds: { low: 0, high: 100, fewestItems: 0, uncertainItems: 1 } });
    }
  });

  it("saved items: a definite item that another rep's voicemail later covers is closed with the reason (nothing lost: the voicemail's item asks for the same call back)", async () => {
    const { newStored, planChecklist } = await import("@/lib/services/checklist");
    const alone = make([miss]);
    const saved = newStored(callTasks(alone)[0], at("2026-12-17", "14:05"));
    expect(saved.title).toBe("Return this missed call");
    const vm = leg({ id: "00T0000000P0031", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "14:00", 20), callKey: "S-P1", result: "voicemail", durationSeconds: 20, leadId: L.id });
    const later = make([miss, vm]);
    const plan = planChecklist(later, callTasks(later), new Map([[saved.key, saved]]));
    expect(plan.fresh.map((f) => [f.repId, f.title])).toEqual([[REP_B, "Return this missed call"]]);
    expect(plan.changes.map((ch) => [ch.next.state, ch.next.closedReason])).toEqual([["closed", expect.stringMatching(/answered or went to voicemail/)]]);
  });

  it("credit once: one call back after a definite miss and a check-first one counts once (the definite item's), and the check-first item is done but uncounted", () => {
    const lone = leg({ id: "00T0000000P0041", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "13:00"), result: "missed", leadId: L.id });
    const c = make([lone, miss, sibling, callBack]);
    expect(returnCallTask(c, lone)).toMatchObject({ status: "done", title: "Return this missed call" });
    expect(returnCallTask(c, miss)).toMatchObject({ status: "done", title: CHECK });
    const key = (id: string) => taskKey({ kind: "call", id, action: "return_call", milestone: null });
    const savedAs = (id: string) => ({
      key: key(id), repId: REP_A, action: "return_call" as const, recordType: "Lead", recordId: L.id, dueAt: null,
      firstSeenAt: at("2026-12-17", "13:05").toISOString(), state: "done" as const, verification: "verified" as const, review: null,
      snoozeUntil: null, closedReason: null, evidenceKind: "call", completedAt: at("2026-12-17", "14:30").toISOString(), closedAt: null,
    });
    c.checklist = [savedAs(lone.id), savedAs(miss.id)];
    const r = computeActionItems(c, only(REP_A), DAY);
    expect(r).toMatchObject({ done: 1, rate: { num: 1, den: 1 } });
    // The day is a range: the check-first item could be on A's list (done) or off it.
    expect(r.bounds).toMatchObject({ low: 50, high: 100, fewestItems: 1 });
    expect(computeCalls(c, only(REP_A), WEEK)).toMatchObject({ outbound: 1 });
  });

  it("a call back between two misses that may be separate calls proves only the earlier one: the later miss gets its own check-first item, still open", () => {
    const early = leg({ id: "00T0000000P0051", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-P5", result: "missed", leadId: L.id });
    const lateMiss = leg({ id: "00T0000000P0052", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "14:40"), callKey: "S-P5", result: "missed", leadId: L.id });
    const between = leg({ id: "00T0000000P0053", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "14:20"), result: "connected", durationSeconds: 60, leadId: L.id });
    const c = make([early, lateMiss, between]);
    // As shown: one unanswered call (the session rule keeps one missed leg), returned at 14:20.
    expect(c.calls.filter((x) => x.direction === "inbound").map((x) => x.id)).toEqual([early.id]);
    expect(returnCallTask(c, early)).toMatchObject({ status: "done", title: "Return this missed call" });
    // If the 14:40 log was a separate call, the 14:20 call back came before it: its own check-first item, open.
    expect(c.checkFirstCalls.map((x) => x.id)).toEqual([lateMiss.id]);
    const t = returnCallTask(c, lateMiss)!;
    expect(t).toMatchObject({ status: "open", title: CHECK });
    // One person's second log in the same session: a copy of the kept log, or a separate later call (the data can't tell).
    expect(c.removedCallLegs.get(lateMiss.id)).toBe("copy");
    expect(t.detail).toContain("may be a second log of a call already counted");
    expect(open(c)).toEqual([[REP_A, "open", CHECK]]);
    expect(buildActionItems(c, ALL).filter((i) => i.reasons.some((x) => x.code === "missed_inbound_call")).map((i) => [i.id, i.verified])).toEqual([[`call:${lateMiss.id}`, false]]);
    // Logged in the other order (the kept log the later one), nothing extra: the kept item's proof must come after both.
    const swapped = make([{ ...early, id: "00T0000000P0062" }, { ...lateMiss, id: "00T0000000P0061" }, between]);
    expect(swapped.calls.filter((x) => x.direction === "inbound").map((x) => x.occurredAt.getTime())).toEqual([lateMiss.occurredAt.getTime()]);
    expect(swapped.checkFirstCalls).toEqual([]);
    expect(open(swapped)).toEqual([[REP_A, "open", "Return this missed call"]]);
  });
});

describe("covering, and Action items scored from a proven range", () => {
  const ALL = { repIds: [REP_A, REP_B, REP_C], productLine: null };
  const DAY = range("2026-12-17", "2026-12-17");
  const make = (acts: Activity[], rules: Record<string, unknown> = {}) => {
    const c = ctx({ activities: acts }, asOf, { actionChecklistStart: "2026-12-01", minSampleSize: 1, ...rules }, ROSTER);
    c.rules = { ...c.rules, scorecard: { ...c.rules.scorecard, scoredMetrics: ["outbound_calls"] } };
    return c;
  };
  const calls = (c: MetricContext) =>
    buildChecklist(c, ALL)
      .filter((t) => t.action === "return_call")
      .map((t) => [t.repId, t.status, t.title]);

  it("a number written differently (+1, brackets, dashes) is the same number: the listed item covers the leg, and one call back to either form proves both", () => {
    // (The sync stores numbers as their 10 digits already; this holds for any log that reaches the figures otherwise.)
    const vm = leg({ id: "00T0000000V0001", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-V1", result: "voicemail", durationSeconds: 20, phoneNumber: "2155550101" });
    const miss = leg({ id: "00T0000000V0002", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-V1", result: "missed", phoneNumber: "+1 (215) 555-0101" });
    const c = make([vm, miss]);
    expect(calls(c)).toEqual([[REP_B, "open", "Return this missed call"]]);
    expect(c.checkFirstCalls).toEqual([]);
    for (const form of ["2155550101", "+1 215-555-0101", "1.215.555.0101"]) {
      const back = leg({ id: "00T0000000V0003", ownerId: REP_B, direction: "outbound", occurredAt: at("2026-12-17", "14:30"), result: "connected", durationSeconds: 60, phoneNumber: form });
      const after = make([vm, miss, back]);
      expect(returnCallTask(after, vm)).toMatchObject({ status: "done", evidence: { activityId: back.id } });
      expect(returnCallTask(after, miss)).toMatchObject({ status: "done", evidence: { activityId: back.id } });
    }
    // Control: a different number proves neither.
    const other = leg({ id: "00T0000000V0004", ownerId: REP_B, direction: "outbound", occurredAt: at("2026-12-17", "14:30"), result: "connected", durationSeconds: 60, phoneNumber: "2155550199" });
    expect(returnCallTask(make([vm, miss, other]), vm)).toMatchObject({ status: "open" });
    // A value that isn't a usable 10-digit number matches nothing, not even the identical value (see the invalid-number tests).
  });

  it("one person's identical second voicemail log gets no second item (the counted log's item covers it); a stored item for it is closed as a copy", () => {
    const one = leg({ id: "00T0000000V0011", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-V2", result: "voicemail", durationSeconds: 20 });
    const two = { ...one, id: "00T0000000V0012" };
    const c = make([one, two]);
    expect(c.dataQuality.ambiguousCallCopies).toBe(1);
    expect(calls(c)).toEqual([[REP_A, "open", "Return this missed call"]]);
    expect(c.checkFirstCalls).toEqual([]);
    expect(removedCallReason(c, taskKey({ kind: "call", id: two.id, action: "return_call", milestone: null }))).toMatch(/Another log of the same call/);
    // If they are separate calls, A's list has two: the rate is a range.
    expect(c.callbackReadingDiffs.get(REP_A)?.map((x) => x.id)).toEqual([two.id]);
  });

  const savedDone = (id: string, repId: string, recordType = "Task") => ({
    key: taskKey({ kind: "call", id, action: "return_call", milestone: null }),
    repId, action: "return_call" as const, recordType, recordId: id, dueAt: null,
    firstSeenAt: at("2026-12-17", "08:00").toISOString(), state: "done" as const, verification: "verified" as const, review: null,
    snoozeUntil: null, closedReason: null, evidenceKind: "call", completedAt: at("2026-12-17", "09:00").toISOString(), closedAt: null,
  });
  const nineDoneAndOneUnsure = () => {
    const miss = leg({ id: "00T0000000V0021", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-V3", result: "missed" });
    const sib = leg({ id: "00T0000000V0022", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "14:00", 4), callKey: "S-V3", result: "connected", durationSeconds: 60 });
    const c = make([miss, sib]);
    c.checklist = [...Array.from({ length: 9 }, (_, i) => savedDone(`00T00000000X${String(i).padStart(3, "0")}`, REP_A)), savedDone(miss.id, REP_A)];
    return c;
  };

  it("nine certain items done and one that counts only under some reading: 90% to 100%; met at 85% (every reading meets it), and at 95% judged on the 100% shown", () => {
    const c = nineDoneAndOneUnsure();
    const r = computeActionItems(c, only(REP_A), DAY);
    expect(r).toMatchObject({ done: 9, rate: { num: 9, den: 9 }, callLogsUnclear: true, bounds: { low: 90, high: 100, fewestItems: 9, uncertainItems: 1 } });
    const m = measureScope(c, only(REP_A), DAY).action_items;
    expect(m.facts.map((f) => f.text)).toContainEqual(expect.stringContaining("every reading gives between 90% and 100%"));
    expect(judge(SCORE_METRIC_DEFS.action_items, m, approved(85), true)).toMatchObject({ point: 1, reason: null });
    expect(readingsDisagree(SCORE_METRIC_DEFS.action_items, m, 95)).toBe(true);
    expect(m).toMatchObject({ value: 100, sample: 9 });
    expect(judge(SCORE_METRIC_DEFS.action_items, m, approved(95), true)).toMatchObject({ point: 1, reason: null });
  });

  it("readings disagree when some reading has too few items to judge, even if the rates agree (the circle is still judged on the figure shown)", () => {
    const c = nineDoneAndOneUnsure();
    const m = measureScope(c, only(REP_A), DAY).action_items;
    expect(readingsDisagree(SCORE_METRIC_DEFS.action_items, { ...m, minimum: 9 }, 85)).toBe(false);
    expect(readingsDisagree(SCORE_METRIC_DEFS.action_items, { ...m, minimum: 10 }, 85)).toBe(true);
  });

  it("a figure marked unclear with no proven range counts as readings disagreeing, and is judged on the figure shown (none does this now, each gives a range)", () => {
    const m = measureScope(nineDoneAndOneUnsure(), only(REP_A), DAY).action_items;
    const flagged = { ...m, callLogsUnclear: true, bounds: null };
    expect(readingsDisagree(SCORE_METRIC_DEFS.action_items, flagged, 85)).toBe(true);
    expect(judge(SCORE_METRIC_DEFS.action_items, flagged, approved(85), true)).toMatchObject({ point: 1, reason: null });
    // Control: with its range, the same figure is scored at 85.
    expect(readingsDisagree(SCORE_METRIC_DEFS.action_items, m, 85)).toBe(false);
  });
});

describe("rate categories scored from a proven range: every plausible reading lies inside it", () => {
  function rng(seed: number) {
    let t = seed >>> 0;
    return () => {
      t = (t + 0x6d2b79f5) >>> 0;
      let r = Math.imul(t ^ (t >>> 15), 1 | t);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }
  const R = range("2026-11-02", "2026-12-18");
  const rules = { minSampleSize: 1 };
  const POOL = ["2155550301", "2155550302", "2155550303", "2155550304"];
  const KEYS = ["first_contact", "follow_up", "talk_before_quote"] as const;

  /** A reading's own context: its kept calls, indexed by record and by number as buildContext indexes them. */
  function readingCtx(c: MetricContext, kept: Activity[]): MetricContext {
    const phone = matchCallsByPhone(kept, c.dataset.leads, c.dataset.opportunities);
    const index = new Map<string, Activity[]>();
    for (const a of kept) {
      for (const k of [...activityKeys(a), ...(phone.keysByActivity.get(a.id) ?? [])]) {
        const l = index.get(k);
        if (l) l.push(a);
        else index.set(k, [a]);
      }
    }
    const activitiesFor = (keys: string[]) =>
      [...new Map(keys.flatMap((k) => index.get(k) ?? []).map((a) => [a.id, a] as const)).values()].sort((x, y) => x.occurredAt.getTime() - y.occurredAt.getTime());
    return { ...c, calls: kept.filter((a) => a.kind === "call" && c.repById.has(a.ownerId)), activitiesFor, phoneLinks: (a: Activity) => phone.keysByActivity.get(a.id) ?? [] };
  }

  /** Every plausible reading of a small world, each as its own context: each copy group copies or separate legs, each missed leg the session rule leaves in doubt counted or not. */
  function everyReading(c: MetricContext, acts: Activity[]): MetricContext[] {
    const customerOf = customerOfKeys(c.dataset.leads, c.dataset.opportunities);
    const routed = acts.filter((a) => a.ownerId && a.result === "missed" && c.uncertainCallIds.has(a.id));
    const groups = [...new Set(acts.map(copyGroupKey))].filter((k) => acts.filter((a) => copyGroupKey(a) === k).length > 1);
    const out: MetricContext[] = [];
    for (let g = 0; g < 1 << groups.length; g++) {
      const sep = new Set(groups.filter((_, i) => g & (1 << i)));
      const all = dedupeActivities(acts, { separate: (k) => sep.has(k), keepAllLegs: true, customerOf }).kept;
      for (let m = 0; m < 1 << routed.length; m++) {
        out.push(readingCtx(c, all.filter((a) => { const i = routed.findIndex((x) => x.id === a.id); return i < 0 || (m & (1 << i)) !== 0; })));
      }
    }
    return out;
  }

  /** Rep A's outbound leg Stopped while Rep B's leg of the same session answered: Rep A's attempt may or may not be a call of its own. */
  function stoppedLeg(id: string, when: Date, link: { leadId?: string; opportunityId?: string }): Activity[] {
    const out = leg({ id: `00T00000${id}1`, ownerId: REP_A, direction: "outbound", occurredAt: when, callKey: `S-${id}`, result: "missed", phoneNumber: null, ...link });
    const office = leg({ id: `00T00000${id}2`, ownerId: REP_B, direction: "inbound", occurredAt: when, callKey: `S-${id}`, result: "connected", durationSeconds: 30, phoneNumber: null });
    return [out, office];
  }

  function world(seed: number) {
    const r = rng(seed * 104729);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
    const day = (from: number, span: number) => `2026-11-${String(from + Math.floor(r() * span)).padStart(2, "0")}`;
    const leads = Array.from({ length: 6 }, (_, i) =>
      lead({ id: `00Q00000RG${String(seed).padStart(2, "0")}${i}`, ownerId: pick([REP_A, REP_B]), createdAt: at(day(9, 10), "09:00"), phones: [pick(POOL)] }),
    );
    const opps = Array.from({ length: 4 }, (_, i) =>
      opp({ id: `006000000RG${String(seed).padStart(2, "0")}${i}`, ownerId: pick([REP_A, REP_B]), leadId: r() < 0.6 ? leads[i].id : null, phones: [pick(POOL)] }),
    );
    const quotes = opps.map((o) => quote(o.id, at(day(10, 10), "12:00")));
    const acts: Activity[] = [];
    let n = 0;
    for (let s = 0; s < 9; s++) {
      const direction = pick(["inbound", "outbound"] as const);
      const when = at(r() < 0.7 ? day(9, 12) : `2026-12-0${1 + Math.floor(r() * 8)}`, `${10 + Math.floor(r() * 6)}:${pick(["00", "30"])}`);
      const keyed = r() < 0.6;
      const number = pick(POOL);
      const owners = [...new Set(Array.from({ length: 1 + Math.floor(r() * 3) }, () => pick([REP_A, REP_B, REP_C])))];
      for (const owner of owners) {
        const logs = 1 + Math.floor(r() * 2);
        for (let i = 0; i < logs; i++) {
          const linkLead = r() < 0.3 ? pick(leads).id : null;
          const linkOpp = r() < 0.25 ? pick(opps).id : null;
          acts.push(
            leg({
              id: `00T00000RG${String(seed).padStart(2, "0")}${String(++n).padStart(3, "0")}`,
              ownerId: owner,
              direction: r() < 0.85 ? direction : direction === "inbound" ? "outbound" : "inbound",
              occurredAt: new Date(when.getTime() + (r() < 0.3 ? Math.floor(r() * 20) * 1000 : 0)),
              callKey: keyed ? `S-RG-${seed}-${s}` : null,
              result: pick(["connected", "voicemail", "missed", "missed", "unknown"] as const),
              durationSeconds: pick([0, 40, 40, 200]),
              phoneNumber: r() < 0.85 ? number : null,
              leadId: linkLead,
              opportunityId: linkOpp,
            }),
          );
        }
      }
    }
    return { leads, opps, quotes, acts };
  }

  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
    it(`seed ${seed}: first contact, follow-up and talk before quote, in every sampled reading, lie inside the range scored from (or equal the figure when no range is claimed)`, () => {
      const w = world(seed);
      const c = ctx({ leads: w.leads, opportunities: w.opps, quotes: w.quotes, activities: w.acts }, asOf, rules, ROSTER);
      const customerOf = customerOfKeys(w.leads, w.opps);
      const routed = w.acts.filter((a) => a.ownerId && a.result === "missed" && c.uncertainCallIds.has(a.id));
      const groups = [...new Set(w.acts.map(copyGroupKey))].filter((k) => w.acts.filter((a) => copyGroupKey(a) === k).length > 1);
      const base = { A: measureScope(c, only(REP_A), R), B: measureScope(c, only(REP_B), R) };
      let judged = 0;
      for (const k of KEYS) for (const m of [base.A[k], base.B[k]]) judged += m.sample;
      expect(judged, "the made-up data judges some records").toBeGreaterThan(0);
      const r = rng(seed);
      for (let trial = 0; trial < 40; trial++) {
        // A plausible reading: each group copies or separate legs, then each missed leg the session rule (or no session id) leaves in doubt counted or not.
        const sep = new Set(groups.filter(() => r() < 0.5));
        const all = dedupeActivities(w.acts, { separate: (k) => sep.has(k), keepAllLegs: true, customerOf }).kept;
        const kept = all.filter((a) => !routed.some((x) => x.id === a.id) || r() < 0.5);
        const rc = readingCtx(c, kept);
        for (const [who, scope] of [["A", only(REP_A)], ["B", only(REP_B)]] as const) {
          const got = measureScope(rc, scope, R);
          for (const k of KEYS) {
            const shown = base[who][k];
            const v = got[k].value;
            const label = `${k} rep ${who} trial ${trial}`;
            if (!shown.bounds) {
              // Nothing it judges is touched by an uncertain call: the same in every reading.
              expect([v, got[k].sample], label).toEqual([shown.value, shown.sample]);
              continue;
            }
            expect(got[k].sample, label).toBeGreaterThanOrEqual(shown.bounds.fewestItems ?? 0);
            if (v === null) continue;
            expect(v, label).toBeGreaterThanOrEqual((shown.bounds.low ?? 0) - 1e-9);
            expect(v, label).toBeLessThanOrEqual((shown.bounds.high ?? 100) + 1e-9);
          }
        }
      }
      // The figure shown is one of the readings, so it lies inside its own range too.
      for (const m of [base.A, base.B])
        for (const k of KEYS) {
          const b = m[k].bounds;
          if (!b || m[k].value === null) continue;
          expect(m[k].value!).toBeGreaterThanOrEqual(b.low! - 1e-9);
          expect(m[k].value!).toBeLessThanOrEqual(b.high! + 1e-9);
          expect(m[k].sample).toBeGreaterThanOrEqual(b.fewestItems ?? 0);
        }
    });
  }

  it("nine clean leads reached the same day and one an unclear call touches: 90% to 100%, met at 85%, and at 95% judged on the 100% shown; the fact line gives the range", () => {
    const clean = Array.from({ length: 9 }, (_, i) => lead({ id: `00Q00000RGC0${i}`, ownerId: REP_A, createdAt: at("2026-12-15", "09:00"), phones: [] }));
    const unsure = lead({ id: "00Q00000RGU01", ownerId: REP_A, createdAt: at("2026-12-15", "09:00"), phones: [] });
    const calls = clean.map((l, i) => leg({ id: `00T00000RGC0${i}`, ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-15", "10:00"), callKey: `S-RGC-${i}`, result: "connected", durationSeconds: 60, leadId: l.id, phoneNumber: null }));
    // Rep A's two logs of one call: one logged twice, or two legs (the data can't tell). Either way the lead was reached, but the rate still gets a range.
    const u1 = leg({ id: "00T00000RGU01", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-15", "11:00"), callKey: "S-RGU", result: "connected", durationSeconds: 60, leadId: unsure.id, phoneNumber: null });
    const u2 = { ...u1, id: "00T00000RGU02" };
    const c = ctx({ leads: [...clean, unsure], activities: [...calls, u1, u2] }, asOf, { minSampleSize: 5 }, ROSTER);
    const m = measureScope(c, only(REP_A), WEEK).first_contact;
    expect(m).toMatchObject({ value: 100, sample: 10, callLogsUnclear: false, bounds: { low: 90, high: 100, fewestItems: 10, uncertainItems: 1 } });
    expect(m.facts.map((f) => f.text)).toContainEqual("leads could count differently by how some call logs are read (the data can't tell): every reading gives between 90% and 100%");
    expect(judge(SCORE_METRIC_DEFS.first_contact, m, approved(85), true)).toMatchObject({ point: 1, reason: null });
    expect(readingsDisagree(SCORE_METRIC_DEFS.first_contact, m, 95)).toBe(true);
    expect(judge(SCORE_METRIC_DEFS.first_contact, m, approved(95), true)).toMatchObject({ point: 1, reason: null });
    // A clean lead not reached yet, its deadline still ahead: judged under no reading, so the range is the same.
    const fresh = lead({ id: "00Q00000RGP01", ownerId: REP_A, createdAt: at("2026-12-18", "15:55"), phones: [] });
    const withFresh = ctx({ leads: [...clean, unsure, fresh], activities: [...calls, u1, u2] }, asOf, { minSampleSize: 5 }, ROSTER);
    expect(computeSpeedToContact(withFresh, only(REP_A), WEEK).rows.find((r) => r.leadId === fresh.id)).toMatchObject({ status: "pending", callLogsUnclear: false });
    expect(measureScope(withFresh, only(REP_A), WEEK).first_contact).toMatchObject({ bounds: { low: 90, high: 100, fewestItems: 10, uncertainItems: 1 } });
    // The unclear lead's same-day deadline has passed, so every reading judges it (reached, or overdue): 10 leads under
    // every reading, enough for a minimum of 10.
    const strict = ctx({ leads: [...clean, unsure], activities: [...calls, u1, u2] }, asOf, { minSampleSize: 10 }, ROSTER);
    const ms = measureScope(strict, only(REP_A), WEEK).first_contact;
    expect(ms.bounds).toMatchObject({ fewestItems: 10 });
    expect(judge(SCORE_METRIC_DEFS.first_contact, ms, approved(50), true)).toMatchObject({ point: 1, reason: null });
    // An unclear lead whose deadline is still ahead may be not reached yet under some reading (pending, not judged):
    // 9 certain leads < 10: the readings disagree, and the circle is judged on the figure shown.
    const soon = lead({ id: "00Q00000RGU02", ownerId: REP_A, createdAt: at("2026-12-18", "15:50"), phones: [] });
    const v1 = leg({ id: "00T00000RGU03", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-18", "15:55"), callKey: "S-RGV", result: "connected", durationSeconds: 60, leadId: soon.id, phoneNumber: null });
    const v2 = { ...v1, id: "00T00000RGU04" };
    const ahead = ctx({ leads: [...clean, soon], activities: [...calls, v1, v2] }, asOf, { minSampleSize: 10 }, ROSTER);
    const soonRow = computeSpeedToContact(ahead, only(REP_A), WEEK).rows.find((r) => r.leadId === soon.id);
    expect(soonRow).toMatchObject({ status: "same_day", callLogsUnclear: true });
    expect(soonRow!.sameDayDeadline.getTime()).toBeGreaterThan(asOf.getTime());
    const ma = measureScope(ahead, only(REP_A), WEEK).first_contact;
    expect(ma.bounds).toEqual({ low: 90, high: 100, fewestItems: 9, uncertainItems: 1 });
    expect(readingsDisagree(SCORE_METRIC_DEFS.first_contact, ma, 50)).toBe(true);
    expect(ma).toMatchObject({ value: 100, sample: 10 });
    expect(judge(SCORE_METRIC_DEFS.first_contact, ma, approved(50), true)).toMatchObject({ point: 1, reason: null });
  });

  it("talk before quote: one clean quote with a conversation and one an unclear call touches gives 50% to 100%; follow-up likewise gets a range, not a blank", () => {
    const o1 = opp({ id: "006000000RGT01", ownerId: REP_A });
    const o2 = opp({ id: "006000000RGT02", ownerId: REP_A });
    const q1 = quote(o1.id, at("2026-12-16", "12:00"));
    const q2 = quote(o2.id, at("2026-12-16", "12:00"));
    const talk1 = leg({ id: "00T00000RGT01", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-15", "10:00"), callKey: "S-RGT1", result: "connected", durationSeconds: 300, opportunityId: o1.id, phoneNumber: null });
    const t2a = leg({ id: "00T00000RGT02", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-15", "11:00"), callKey: "S-RGT2", result: "connected", durationSeconds: 300, opportunityId: o2.id, phoneNumber: null });
    const t2b = { ...t2a, id: "00T00000RGT03" };
    const c = ctx({ opportunities: [o1, o2], quotes: [q1, q2], activities: [talk1, t2a, t2b] }, asOf, { minSampleSize: 1 }, ROSTER);
    const m = measureScope(c, only(REP_A), WEEK).talk_before_quote;
    // Every quote is judged under every reading (a conversation before it or not), so both count toward the minimum.
    expect(m.bounds).toEqual({ low: 50, high: 100, fewestItems: 2, uncertainItems: 1 });
    expect(m.callLogsUnclear).toBe(false);
    expect(judge(SCORE_METRIC_DEFS.talk_before_quote, m, approved(40), true)).toMatchObject({ point: 1, reason: null });
    expect(readingsDisagree(SCORE_METRIC_DEFS.talk_before_quote, m, 60)).toBe(true);
    expect(m).toMatchObject({ value: 100, sample: 2 });
    expect(judge(SCORE_METRIC_DEFS.talk_before_quote, m, approved(60), true)).toMatchObject({ point: 1, reason: null });
    const two = measureScope(ctx({ opportunities: [o1, o2], quotes: [q1, q2], activities: [talk1, t2a, t2b] }, asOf, { minSampleSize: 2 }, ROSTER), only(REP_A), WEEK).talk_before_quote;
    expect(judge(SCORE_METRIC_DEFS.talk_before_quote, two, approved(40), true)).toMatchObject({ point: 1, reason: null });
    // Every reading judges both quotes; its rate lies inside the range.
    const readings = everyReading(c, [talk1, t2a, t2b]);
    expect(readings.length).toBe(2);
    for (const rc of readings) {
      const got = measureScope(rc, only(REP_A), WEEK).talk_before_quote;
      expect(got.sample).toBe(2);
      expect(got.value!).toBeGreaterThanOrEqual(50 - 1e-9);
      expect(got.value!).toBeLessThanOrEqual(100 + 1e-9);
    }
  });
  it("same-day deadline: an unclear lead counts toward the fewest leads judged only when every reading judges it, as contactOutcome does (an unreached lead is pending just before and exactly at its deadline, overdue just after); a minimum at the fewest is met, one more is not", () => {
    const clean = Array.from({ length: 9 }, (_, i) => lead({ id: `00Q00000RDC0${i}`, ownerId: REP_A, createdAt: at("2026-12-15", "09:00"), phones: [] }));
    const cleanCalls = clean.map((l, i) => leg({ id: `00T00000RDC0${i}`, ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-15", "10:00"), callKey: `S-RDC-${i}`, result: "connected", durationSeconds: 60, leadId: l.id, phoneNumber: null }));
    const unsure = lead({ id: "00Q00000RDU01", ownerId: REP_A, createdAt: at("2026-12-17", "09:00"), phones: [] });
    const acts = [...cleanCalls, ...stoppedLeg("RDU0", at("2026-12-17", "09:30"), { leadId: unsure.id })];
    const make = (now: Date, min: number) => ctx({ leads: [...clean, unsure], activities: acts }, now, { minSampleSize: min }, ROSTER);
    const deadline = computeSpeedToContact(make(asOf, 1), only(REP_A), WEEK).rows.find((r) => r.leadId === unsure.id)!.sameDayDeadline;
    const def = SCORE_METRIC_DEFS.first_contact;
    for (const [when, offset] of [["just before", -1], ["exactly at", 0], ["just after", 1]] as const) {
      const now = new Date(deadline.getTime() + offset);
      const c = make(now, 1);
      // The contract, independently: the lead's status under each reading, from contactOutcome.
      const readings = everyReading(c, acts);
      const statuses = new Set(readings.map((rc) => computeSpeedToContact(rc, only(REP_A), WEEK).rows.find((r) => r.leadId === unsure.id)!.status));
      const unreached = offset > 0 ? "overdue" : "pending";
      expect(statuses, when).toEqual(new Set(["same_day", unreached]));
      const everyReadingJudges = !statuses.has("pending");
      const row = computeSpeedToContact(c, only(REP_A), WEEK).rows.find((r) => r.leadId === unsure.id)!;
      expect([row.callLogsUnclear, leadJudgedUnderEveryReading(c, row)], when).toEqual([true, everyReadingJudges]);
      const fewest = 9 + (everyReadingJudges ? 1 : 0);
      const m = measureScope(c, only(REP_A), WEEK).first_contact;
      expect(m.bounds, when).toEqual({ low: 90, high: 100, fewestItems: fewest, uncertainItems: 1 });
      // Conservative: every reading judges at least the fewest and gives a rate inside the range.
      for (const rc of readings) {
        const got = measureScope(rc, only(REP_A), WEEK).first_contact;
        expect(got.sample, when).toBeGreaterThanOrEqual(fewest);
        expect(got.value!, when).toBeGreaterThanOrEqual(90 - 1e-9);
        expect(got.value!, when).toBeLessThanOrEqual(100 + 1e-9);
      }
      // A minimum equal to the fewest is met under every reading (scored at 50%); one more is not (unscored).
      for (const [min, scored] of [[fewest, true], [fewest + 1, false]] as const) {
        const mm = measureScope(make(now, min), only(REP_A), WEEK).first_contact;
        expect(readingsDisagree(def, mm, 50), `${when}, minimum ${min}`).toBe(!scored);
        expect(judge(def, mm, approved(50), true).point, `${when}, minimum ${min}`).toBe(scored ? 1 : null);
      }
    }
  });

  it("follow-up: an unclear quote counts toward the fewest judged only when every reading judges it (windows closed, open or closed after a window ended); not when it is closed early, still has an open window, or closed exactly at a window's end; a minimum at the fewest is met, one more is not", () => {
    const R2 = range("2026-11-02", "2026-12-18");
    const sent = at("2026-11-02", "12:00");
    const base = { ownerId: REP_A, phones: [] as string[] };
    const clean = opp({ ...base, id: "006000000RFU00" });
    const certain = opp({ ...base, id: "006000000RFU01" }); // every window closed, still open: completed or missed either way
    const early = opp({ ...base, id: "006000000RFU02", isClosed: true, isWon: true, stage: "Closed Won", closedAt: at("2026-11-03", "12:00") }); // closed before the first window ended
    const openWin = opp({ ...base, id: "006000000RFU03" }); // sent recently: a window is still open
    const openClosed = opp({ ...base, id: "006000000RFU04", isClosed: true, isWon: true, stage: "Closed Won", closedAt: at("2026-12-16", "12:00") }); // closed while its last window was open
    const quotes = [quote(clean.id, sent), quote(certain.id, sent), quote(early.id, sent), quote(openWin.id, at("2026-12-17", "12:00")), quote(openClosed.id, at("2026-12-03", "12:00"))];
    const mail = email({ id: "02s00000RFU0E", ownerId: REP_A, occurredAt: at("2026-11-02", "15:00"), kind: "email_outbound", opportunityId: clean.id });
    const acts = [
      mail,
      ...stoppedLeg("RFU1", at("2026-11-02", "15:00"), { opportunityId: certain.id }),
      ...stoppedLeg("RFU2", at("2026-11-02", "15:00"), { opportunityId: early.id }),
      ...stoppedLeg("RFU3", at("2026-12-17", "15:00"), { opportunityId: openWin.id }),
      ...stoppedLeg("RFU4", at("2026-12-16", "10:00"), { opportunityId: openClosed.id }),
    ];
    // Closed exactly when its first window ended: not applicable without the call (evaluateMilestones), so not sure.
    const probe = computeFollowUp(ctx({ opportunities: [clean], quotes: [quote(clean.id, sent)], activities: [] }, asOf, { minSampleSize: 1 }, ROSTER), only(REP_A), R2).rows[0];
    const atEnd = opp({ ...base, id: "006000000RFU05", isClosed: true, isWon: true, stage: "Closed Won", closedAt: probe.milestones[0].windowEnd });
    quotes.push(quote(atEnd.id, sent));
    acts.push(...stoppedLeg("RFU5", at("2026-11-02", "15:00"), { opportunityId: atEnd.id }));
    const opps = [clean, certain, early, openWin, openClosed, atEnd];
    const make = (min: number) => ctx({ opportunities: opps, quotes, activities: acts }, asOf, { minSampleSize: min }, ROSTER);
    const c = make(1);
    const readings = everyReading(c, acts);
    expect(readings.length).toBe(32);
    // The contract, independently: which quotes each reading judges, from evaluateMilestones.
    const judgedIn = (rc: MetricContext) => new Map(computeFollowUp(rc, only(REP_A), R2).rows.map((r) => [r.opportunityId, r.passed !== null] as const));
    const seen = new Map(opps.map((o) => [o.id, new Set(readings.map((rc) => judgedIn(rc).get(o.id)))] as const));
    expect(Object.fromEntries([...seen].map(([id, v]) => [id, [...v].sort()]))).toEqual({
      [clean.id]: [true],
      [certain.id]: [true],
      [early.id]: [false, true],
      [openWin.id]: [false],
      [openClosed.id]: [false, true],
      [atEnd.id]: [false, true],
    });
    const rows = computeFollowUp(c, only(REP_A), R2).rows;
    for (const r of rows) {
      expect(r.callLogsUnclear, r.opportunityId).toBe(r.opportunityId !== clean.id);
      expect(quoteJudgedUnderEveryReading(c, r), r.opportunityId).toBe(!seen.get(r.opportunityId)!.has(false));
    }
    // Certain: the clean quote, passed. Unclear: five. Every reading judges the clean quote and the open, closed-window one.
    const m = measureScope(c, only(REP_A), R2).follow_up;
    expect(m.bounds).toEqual({ low: (1 / 6) * 100, high: 100, fewestItems: 2, uncertainItems: 5 });
    for (const rc of readings) {
      const got = measureScope(rc, only(REP_A), R2).follow_up;
      expect(got.sample).toBeGreaterThanOrEqual(2);
      expect(got.value!).toBeGreaterThanOrEqual(m.bounds!.low! - 1e-9);
      expect(got.value!).toBeLessThanOrEqual(m.bounds!.high! + 1e-9);
    }
    const def = SCORE_METRIC_DEFS.follow_up;
    for (const [min, scored] of [[2, true], [3, false]] as const) {
      const mm = measureScope(make(min), only(REP_A), R2).follow_up;
      expect(readingsDisagree(def, mm, 10), `minimum ${min}`).toBe(!scored);
    }
  });
  // Every boundary of the follow-up judgment, against evaluateMilestones under every reading: the figures' moment
  // (asOf) just before, at and just after each window's end; the quote open, or closed just before, at or just after
  // each window's start and end and the figures' moment; uncertain calls inside each window, at and just after its
  // end, before the quote, at and just after the close, after the moment, or two at once; with and without a
  // certain follow-up email; three, two, one or no milestones. Claimed: never sure unless every reading judges it;
  // sure whenever every reading judges it, except when a certain email does the judging or the quote, closed by
  // then, has a window open that started before the close (both left unclaimed, which is only cautious). The range
  // and minimum follow.
  describe("follow-up boundaries: judged under every reading, against evaluateMilestones", () => {
    const D = DEFAULT_BUSINESS_RULES.followUpMilestones;
    const SETS = { three: D, two: [D[0], D[2]], one: [D[0]], none: [] as typeof D };
    const SENT = at("2026-11-02", "12:00");
    const R3 = range("2026-10-15", "2026-12-31");
    const CLEAN = opp({ id: "006000000RFB00", ownerId: REP_A, phones: [] });
    const cleanQuote = quote(CLEAN.id, at("2026-10-15", "12:00"));
    const cleanMail = email({ id: "02s00000RFB00", ownerId: REP_A, occurredAt: at("2026-10-15", "15:00"), kind: "email_outbound", opportunityId: CLEAN.id });
    const def = SCORE_METRIC_DEFS.follow_up;
    const tally = { cases: 0, sure: 0, everyReading: 0, missCertain: 0, missOpenWindow: 0, measured: 0 };
    const ms = (d: Date, n: number) => new Date(d.getTime() + n);

    for (const [setName, milestones] of Object.entries(SETS)) {
      const cal = ctx({}, asOf, { followUpMilestones: milestones }, ROSTER);
      const wins = milestones.map((m) => milestoneWindow(m, SENT, cal));
      const nows = [...wins.flatMap((w) => [ms(w.end, -1), w.end, ms(w.end, 1)]), asOf];
      for (const now of nows) {
        it(`${setName} milestone(s), figures as of ${now.toISOString()}`, () => {
          const closes: (Date | null)[] = [null, ...wins.flatMap((w) => [ms(w.start, -1), w.start, ms(w.end, -1), w.end, ms(w.end, 1)]), ms(now, -1), now, ms(now, 1)];
          for (const closedAt of [...new Map(closes.map((d) => [d?.getTime() ?? -1, d] as const)).values()]) {
            const U = opp({ id: "006000000RFB01", ownerId: REP_A, phones: [], ...(closedAt ? { isClosed: true, isWon: true, stage: "Closed Won", closedAt } : {}) });
            const callTimes: [string, Date[]][] = [
              ...wins.flatMap((w, i): [string, Date[]][] => [
                [`in window ${i + 1}`, [new Date((w.start.getTime() + w.end.getTime()) / 2)]],
                [`at window ${i + 1}'s end`, [w.end]],
                [`just after window ${i + 1}'s end`, [ms(w.end, 1)]],
              ]),
              ["before the quote", [ms(SENT, -3600000)]],
              ["after the figures' moment", [ms(now, 1)]],
              ...(closedAt ? ([["at the close", [closedAt]], ["just after the close", [ms(closedAt, 1)]]] as [string, Date[]][]) : []),
              ...(wins.length > 1 ? ([["two, in the first and last windows", wins.filter((_, i) => i === 0 || i === wins.length - 1).map((w) => new Date((w.start.getTime() + w.end.getTime()) / 2))]] as [string, Date[]][]) : []),
            ];
            for (const [callWhere, times] of callTimes) {
              for (const certain of wins.length ? [false, true] : [false]) {
                const label = `${setName}; as of ${now.toISOString()}; ${closedAt ? `closed ${closedAt.toISOString()}` : "open"}; call ${callWhere}; ${certain ? "with" : "no"} certain email`;
                const unsure = times.flatMap((t, i) => stoppedLeg(`RFB${i}`, t, { opportunityId: U.id }));
                const acts = [cleanMail, ...unsure, ...(certain ? [email({ id: "02s00000RFB01", ownerId: REP_A, occurredAt: new Date((wins[0].start.getTime() + wins[0].end.getTime()) / 2), kind: "email_outbound", opportunityId: U.id })] : [])];
                const make = (min: number) => ctx({ opportunities: [CLEAN, U], quotes: [cleanQuote, quote(U.id, SENT)], activities: acts }, now, { minSampleSize: min, followUpMilestones: milestones }, ROSTER);
                const c = make(1);
                const rowOf = (rc: MetricContext) => computeFollowUp(rc, only(REP_A), R3).rows.find((r) => r.opportunityId === U.id)!;
                const row = rowOf(c);
                expect(row.callLogsUnclear, label).toBe(true);
                // The contract, independently: evaluateMilestones (through computeFollowUp) under every reading.
                const readings = everyReading(c, acts);
                expect(readings.length, label).toBe(1 << times.length);
                const everyJudges = readings.every((rc) => rowOf(rc).passed !== null);
                const sure = quoteJudgedUnderEveryReading(c, row);
                tally.cases++;
                if (sure) tally.sure++;
                if (everyJudges) tally.everyReading++;
                // Never claimed sure unless every reading judges it.
                if (sure) expect(everyJudges, label).toBe(true);
                if (everyJudges && !sure) {
                  // Unclaimed only for the two cautious reasons.
                  const openWindowOnClosedQuote = closedAt !== null && closedAt.getTime() <= now.getTime() && wins.some((w) => w.end.getTime() > now.getTime() && closedAt.getTime() >= w.start.getTime());
                  expect(certain || openWindowOnClosedQuote, label).toBe(true);
                  if (certain) tally.missCertain++;
                  else tally.missOpenWindow++;
                }
                // The range: the clean quote is certain; this one is uncertain and counts toward the fewest only when claimed sure.
                const cleanRow = computeFollowUp(c, only(REP_A), R3).rows.find((r) => r.opportunityId === CLEAN.id)!;
                const den = cleanRow.passed === null ? 0 : 1;
                const pass = cleanRow.passed ? 1 : 0;
                const fewest = den + (sure ? 1 : 0);
                const m = measureScope(c, only(REP_A), R3).follow_up;
                expect(m.bounds, label).toEqual({ low: (pass / (den + 1)) * 100, high: ((pass + 1) / (den + 1)) * 100, fewestItems: fewest, uncertainItems: 1 });
                // Conservative: every reading judges at least the fewest and gives a rate inside the range.
                for (const rc of readings) {
                  const got = measureScope(rc, only(REP_A), R3).follow_up;
                  expect(got.sample, label).toBeGreaterThanOrEqual(fewest);
                  if (got.value !== null) {
                    expect(got.value, label).toBeGreaterThanOrEqual(m.bounds!.low! - 1e-9);
                    expect(got.value, label).toBeLessThanOrEqual(m.bounds!.high! + 1e-9);
                  }
                }
                // The minimum: met at the fewest, not one above (a target of 0 that both ends meet).
                if (fewest > 0) expect(readingsDisagree(def, measureScope(make(fewest), only(REP_A), R3).follow_up, 0), `${label}; minimum ${fewest}`).toBe(false);
                expect(readingsDisagree(def, measureScope(make(fewest + 1), only(REP_A), R3).follow_up, 0), `${label}; minimum ${fewest + 1}`).toBe(true);
                tally.measured++;
              }
            }
          }
        });
      }
    }
    it("the table covered every kind of case", () => {
      expect(tally.cases).toBeGreaterThan(0);
      // 6,916 cases: 3,362 judged under every reading, 2,740 of them claimed; 524 left to a certain email and 98 to an open window on a closed quote.
      expect(tally).toEqual({ cases: 6916, sure: 2740, everyReading: 3362, missCertain: 524, missOpenWindow: 98, measured: 6916 });
    });
  });
});

describe("identity without a session id, numbers shared by customers, and different records under one session id: call-backs are neither hidden nor closed by a log that may be the same call", () => {
  // Source fields (Horizon's mapping): session id = Task.CallObject (stored as call_key, can be empty); start =
  // the mapped call start time; length = CallDurationInSeconds; number = rcsfl__from_number__c on inbound calls,
  // rcsfl__to_number__c on outbound; outcome = the mapped result field. Without a session id, "may be the same call"
  // is the fallback: starts in the same minute, or while an earlier log of the chain was still going (start plus
  // stored length). Legs of one call that start further apart than that would be read as separate calls.
  const CHECK = "Check this call, then return it if needed";
  const RETURN = "Return this missed call";
  const TEAM = { repIds: [REP_A, REP_B, REP_C], productLine: null };
  const DAY = range("2026-12-17", "2026-12-17");
  const NUM = "2155550202";
  const L = lead({ id: "00Q0000000Q0001", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [NUM] });
  const make = (acts: Activity[], opts: { checklist?: MetricContext["checklist"]; leads?: ReturnType<typeof lead>[]; opportunities?: ReturnType<typeof opp>[] } = {}) => {
    const c = ctx({ leads: opts.leads ?? [L], opportunities: opts.opportunities ?? [], activities: acts }, asOf, { actionChecklistStart: "2026-12-01", minSampleSize: 1 }, ROSTER);
    c.rules = { ...c.rules, scorecard: { ...c.rules.scorecard, scoredMetrics: ["outbound_calls"] } };
    if (opts.checklist) c.checklist = opts.checklist;
    return c;
  };
  const callTasks = (c: MetricContext) => buildChecklist(c, TEAM).filter((t) => t.action === "return_call");
  const listed = (c: MetricContext) => callTasks(c).map((t) => [t.repId, t.status, t.title]);
  const legacy = (c: MetricContext, a: Activity) => buildActionItems(c, TEAM).find((i) => i.id === `call:${a.id}`);
  const key = (a: Activity) => taskKey({ kind: "call", id: a.id, action: "return_call", milestone: null });
  const missA = leg({ id: "00T0000000Q0101", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: null, result: "missed", phoneNumber: NUM });
  const answeredB = leg({ id: "00T0000000Q0102", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "14:00", 5), callKey: null, result: "connected", durationSeconds: 300, phoneNumber: NUM });
  const outA = (id: string, hm: string, seconds = 0, p: Partial<Omit<Activity, "direction">> = {}) =>
    leg({ id, ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", hm, seconds), callKey: null, result: "connected", durationSeconds: 60, phoneNumber: NUM, ...p });

  it("A's missed log and B's answered log from the same number five seconds later, neither with a session id: A's call-back is listed 'check first', open, saying why; B's log doesn't close it; the counts and the day's Action items are ranges", () => {
    const c = make([missA, answeredB]);
    expect(c.answeredNearbyWithoutSession.get(missA.id)?.id).toBe(answeredB.id);
    expect(c.dataQuality.missedWithoutSessionBesideAnswered).toBe(1);
    // Identity by number only: the lead whose phone it is.
    const t = returnCallTask(c, missA)!;
    expect(t).toMatchObject({ status: "open", title: CHECK, evidence: null, recordType: "Lead", recordId: L.id });
    expect(t.detail).toMatch(/a phone answered from this caller at 2:00:05\sPM, which may be this same call \(no call session id to tell\)/);
    expect(t.detail).not.toMatch(/doesn't prove a call back/);
    expect(isProvisionalCallback(c, key(missA))).toBe(true);
    expect(listed(c)).toEqual([[REP_A, "open", CHECK]]);
    expect(legacy(c, missA)).toMatchObject({ verified: false });
    expect(legacy(c, missA)!.reasons[0].label).toMatch(/check first: another phone may have answered this same call/);
    expect(computeCalls(c, only(REP_A), WEEK)).toMatchObject({ missedOrVoicemailInbound: 1, provisional: true, bounds: { low: { missedOrVoicemailInbound: 0 }, high: { missedOrVoicemailInbound: 1 } } });
    expect(computeActionItems(make([missA, answeredB], { checklist: [] }), only(REP_A), DAY)).toMatchObject({ done: 0, rate: { den: 0 }, callLogsUnclear: true, bounds: { fewestItems: 0, uncertainItems: 1 } });
    // Control: with no answered log near it, the same missed log is a plain, counted item.
    const alone = make([missA]);
    expect(alone.answeredNearbyWithoutSession.size).toBe(0);
    expect(listed(alone)).toEqual([[REP_A, "open", RETURN]]);
    expect(legacy(alone, missA)).toMatchObject({ verified: true });
  });

  it("a later start time alone doesn't prove a separate call: a call in the same minute, or while an earlier log of the call was still going, leaves the item open; one after that closes it", () => {
    // During B's answered call (14:00:05 for 300 s): may be part of it (a transfer, say).
    const during = outA("00T0000000Q0111", "14:03");
    expect(returnCallTask(make([missA, answeredB, during]), missA)).toMatchObject({ status: "open", evidence: null, title: CHECK });
    // After it, in another minute: a separate call back.
    const after = outA("00T0000000Q0112", "14:30");
    expect(returnCallTask(make([missA, answeredB, during, after]), missA)).toMatchObject({ status: "done", evidence: { activityId: after.id } });
    // On its own: same minute is maybe the same call; a stored length the next call starts within is too.
    const sameMinute = outA("00T0000000Q0113", "14:00", 40);
    const t1 = returnCallTask(make([missA, sameMinute]), missA)!;
    expect(t1).toMatchObject({ status: "open", title: RETURN });
    expect(t1.detail).toMatch(/a call with this caller at 2:00:40\sPM may be part of this same call \(no call session id to tell\), so it doesn't prove a call back/);
    const ringing = { ...missA, occurredAt: at("2026-12-17", "14:00", 50), durationSeconds: 20 };
    expect(returnCallTask(make([ringing, outA("00T0000000Q0114", "14:01", 5)]), ringing)).toMatchObject({ status: "open" });
    // The assumption's edge: no stored length to cover it and another minute: read as a separate call back.
    const brief = { ...missA, occurredAt: at("2026-12-17", "14:00", 50), durationSeconds: 0 };
    const next = outA("00T0000000Q0115", "14:01", 5);
    expect(returnCallTask(make([brief, next]), brief)).toMatchObject({ status: "done", evidence: { activityId: next.id } });
  });

  it("an item whose only call back may be part of the same call is a range on its day, even when no other log is unclear; with no call back, or a separate one, it counts the same under every reading", () => {
    const stored = (a: Activity, done: Activity | null) => ({
      key: key(a), repId: REP_A, action: "return_call" as const, recordType: "Lead", recordId: L.id, dueAt: null,
      firstSeenAt: at("2026-12-17", "14:01").toISOString(), state: done ? ("done" as const) : ("open" as const),
      verification: done ? ("verified" as const) : null, review: null, snoozeUntil: null, closedReason: null,
      evidenceKind: done ? "call" : null, completedAt: done ? done.occurredAt.toISOString() : null, closedAt: null,
    });
    // A's own outbound call to the caller 40 seconds after the miss, no session ids: maybe a leg of the same call.
    const sameMinute = outA("00T0000000Q0116", "14:00", 40);
    const c = make([missA, sameMinute], { checklist: [stored(missA, null)] });
    // Nothing else is uncertain: no log is ambiguous, none is check-first.
    expect([c.uncertainCallIds.size, c.provisionalCallIds.size, c.answeredNearbyWithoutSession.size]).toEqual([0, 0, 0]);
    expect(returnCallTask(c, missA)).toMatchObject({ status: "open", title: RETURN, evidence: null });
    // Not done as shown, done if that call was a separate call back: 0% to 100%, not a certain 0 of 1.
    const r = computeActionItems(c, only(REP_A), DAY);
    expect(r).toMatchObject({ done: 0, overdue: 1, rate: { num: 0, den: 1 }, callLogsUnclear: true, bounds: { low: 0, high: 100, fewestItems: 0, uncertainItems: 1 } });
    const ai = measureScope(c, only(REP_A), DAY).action_items;
    expect(readingsDisagree(SCORE_METRIC_DEFS.action_items, ai, 85)).toBe(true);
    // Judged on the figure shown: 0 of 1 done, missed.
    expect(judge(SCORE_METRIC_DEFS.action_items, ai, approved(85), true)).toMatchObject({ value: 0, sample: 1, point: 0, reason: null });
    // Controls. No call back at all: certainly not done.
    expect(computeActionItems(make([missA], { checklist: [stored(missA, null)] }), only(REP_A), DAY)).toMatchObject({ rate: { num: 0, den: 1 }, callLogsUnclear: false, bounds: null });
    // A separate call back (another minute, after the miss's stored length): certainly done, credited once.
    const back = outA("00T0000000Q0117", "14:30");
    const sep = make([missA, back], { checklist: [stored(missA, back)] });
    expect(returnCallTask(sep, missA)).toMatchObject({ status: "done", evidence: { activityId: back.id } });
    expect(computeActionItems(sep, only(REP_A), DAY)).toMatchObject({ done: 1, rate: { num: 1, den: 1 }, callLogsUnclear: false, bounds: null });
  });

  it("one log with a session id and one without can't be told apart either; two different session ids are two calls", () => {
    for (const [miss, answered] of [
      [{ ...missA, callKey: "S-Q3" }, answeredB],
      [missA, { ...answeredB, callKey: "S-Q3" }],
    ] as const) {
      const c = make([miss, answered]);
      expect(returnCallTask(c, miss)).toMatchObject({ status: "open", title: CHECK });
      expect(listed(c)).toEqual([[REP_A, "open", CHECK]]);
    }
    // Different session ids: by the session-id assumption, separate calls; B's answered call is a later conversation with the caller.
    const c = make([{ ...missA, callKey: "S-Q3" }, { ...answeredB, callKey: "S-Q4" }]);
    expect(c.answeredNearbyWithoutSession.size).toBe(0);
    expect(returnCallTask(c, { ...missA, callKey: "S-Q3" })).toMatchObject({ status: "done", title: RETURN, evidence: { activityId: answeredB.id } });
  });

  it("saved items without session ids: open stays open on the nearby log; one separate call back closes both items, and is credited once (to the definite item)", async () => {
    const { newStored, planChecklist } = await import("@/lib/services/checklist");
    const vmB = { ...answeredB, result: "voicemail" as const, durationSeconds: 20 };
    const first = make([missA, vmB]);
    expect(listed(first)).toEqual([
      [REP_A, "open", CHECK],
      [REP_B, "open", RETURN],
    ]);
    expect(returnCallTask(first, missA)!.detail).toMatch(/a voicemail was taken from this caller at 2:00:05\sPM, which may be this same call/);
    const saved = new Map(callTasks(first).map((t) => [t.key, newStored(t, at("2026-12-17", "14:05"))]));
    // Next sync, nothing new: no change.
    expect(planChecklist(make([missA, vmB]), callTasks(make([missA, vmB])), new Map(saved)).changes).toEqual([]);
    // B calls the number back at 14:30: both items are done from the data, with that call as evidence.
    const back = leg({ id: "00T0000000Q0121", ownerId: REP_B, direction: "outbound", occurredAt: at("2026-12-17", "14:30"), callKey: null, result: "connected", durationSeconds: 60, phoneNumber: NUM });
    const later = make([missA, vmB, back]);
    const plan = planChecklist(later, callTasks(later), new Map(saved));
    expect(plan.changes.map((ch) => [ch.next.repId, ch.next.state, ch.event?.type, ch.next.evidence?.activityId])).toEqual(
      expect.arrayContaining([
        [REP_A, "done", "auto_verified", back.id],
        [REP_B, "done", "auto_verified", back.id],
      ]),
    );
    expect(plan.changes).toHaveLength(2);
    const rows = plan.changes.map(({ next }) => ({
      key: next.key, repId: next.repId, action: next.action, recordType: next.recordType, recordId: next.recordId, dueAt: next.dueAt,
      firstSeenAt: next.firstSeenAt, state: next.state, verification: next.verification, review: next.review, snoozeUntil: next.snoozeUntil,
      closedReason: null, evidenceKind: "call", completedAt: next.completedAt, closedAt: null,
    }));
    const done = make([missA, vmB, back], { checklist: rows });
    // B's definite item counts, done; A's check-first item counts neither way: the call back is credited once.
    expect(computeActionItems(done, only(REP_B), DAY)).toMatchObject({ done: 1, rate: { num: 1, den: 1 }, bounds: null });
    expect(computeActionItems(done, only(REP_A), DAY)).toMatchObject({ done: 0, rate: { den: 0 }, bounds: { low: 0, high: 100, fewestItems: 0, uncertainItems: 1 } });
    expect(computeActionItems(done, { repIds: [REP_A, REP_B], productLine: null }, DAY)).toMatchObject({ done: 1, rate: { num: 1, den: 1 }, bounds: { low: 50, high: 100, fewestItems: 1, uncertainItems: 1 } });
  });

  it("a number two customers share: the call-back is listed, a call to one customer's record doesn't close it, a call to the number does; a call attached to a record is closed only by a call to that record or number", () => {
    const SHARED = "2155550303";
    const L3 = lead({ id: "00Q0000000Q0003", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [SHARED] });
    const L4 = lead({ id: "00Q0000000Q0004", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [SHARED] });
    const leads = [L3, L4];
    const miss = { ...missA, phoneNumber: SHARED };
    const c = make([miss], { leads });
    // Matched to both by number; which customer called isn't known, so neither record alone proves a call back.
    expect(c.phoneLinks(miss).sort()).toEqual([`lead:${L3.id}`, `lead:${L4.id}`]);
    expect(c.returnKeys(miss)).toEqual([]);
    expect(listed(c)).toEqual([[REP_A, "open", RETURN]]);
    const toL4 = outA("00T0000000Q0131", "14:30", 0, { phoneNumber: null, leadId: L4.id });
    expect(returnCallTask(make([miss, toL4], { leads }), miss)).toMatchObject({ status: "open", evidence: null });
    expect(legacy(make([miss, toL4], { leads }), miss)).toBeDefined();
    const toNumber = outA("00T0000000Q0132", "14:30", 0, { phoneNumber: SHARED });
    expect(returnCallTask(make([miss, toNumber], { leads }), miss)).toMatchObject({ status: "done", evidence: { activityId: toNumber.id } });
    expect(legacy(make([miss, toNumber], { leads }), miss)).toBeUndefined();
    // Attached in Salesforce to L3: a call to L3 proves it, a call to L4 (no number) doesn't.
    const onL3 = { ...miss, leadId: L3.id };
    const toL3 = outA("00T0000000Q0133", "14:30", 0, { phoneNumber: null, leadId: L3.id });
    expect(returnCallTask(make([onL3, toL3], { leads }), onL3)).toMatchObject({ status: "done", evidence: { activityId: toL3.id } });
    expect(returnCallTask(make([onL3, toL4], { leads }), onL3)).toMatchObject({ status: "open" });
  });

  it("a call back found by the number alone but logged on another customer's record doesn't prove it: the item stays open, says why, and is a range; a call on the same customer's records, or on none, does", () => {
    // Two unrelated customers (no conversion or account link) share a number; distinct session ids throughout.
    const SHARED = "2155550303";
    const O3 = opp({ id: "006000000Q0003", ownerId: REP_A, accountId: "001000000Q0003" });
    const L3 = lead({ id: "00Q0000000Q0003", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [SHARED], isConverted: true, convertedOpportunityId: O3.id, convertedAccountId: O3.accountId });
    const L4 = lead({ id: "00Q0000000Q0004", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [SHARED] });
    const world = { leads: [L3, L4], opportunities: [O3] };
    const onL3 = { ...missA, callKey: "S-Q7", phoneNumber: SHARED, leadId: L3.id };
    const by = (id: string, p: Partial<Omit<Activity, "direction">>) => outA(id, "14:30", 0, { callKey: `S-${id.slice(-4)}`, phoneNumber: SHARED, ...p });
    const stored = (a: Activity) => ({
      key: key(a), repId: REP_A, action: "return_call" as const, recordType: "Lead", recordId: L3.id, dueAt: null,
      firstSeenAt: at("2026-12-17", "14:01").toISOString(), state: "open" as const, verification: null, review: null,
      snoozeUntil: null, closedReason: null, evidenceKind: null, completedAt: null, closedAt: null,
    });
    // Conflict: the call to the number is logged on L4, another customer. Not proof; reviewable instead.
    for (const form of [SHARED, "+1 (215) 555-0303", "215.555.0303"]) {
      const toL4 = by("00T0000000Q0151", { leadId: L4.id, phoneNumber: form });
      const c = make([onL3, toL4], { ...world, checklist: [stored(onL3)] });
      expect(returnProof(c, onL3)).toMatchObject({ back: null, unclear: { id: toL4.id }, unclearWhy: "other_customer" });
      const t = returnCallTask(c, onL3)!;
      expect(t).toMatchObject({ status: "open", title: RETURN, evidence: null, recordType: "Lead", recordId: L3.id });
      expect(t.detail).toMatch(/a call to this number at 2:30:00\sPM was logged on another customer's record, so it doesn't prove this call back/);
      expect(legacy(c, onL3)!.reasons[0].label).toMatch(/check: a later call to this number was logged on another customer's record/);
      // Not done as shown; done if it reached this caller: a range, not a certain 0 of 1.
      expect(computeActionItems(c, only(REP_A), DAY)).toMatchObject({ done: 0, rate: { num: 0, den: 1 }, callLogsUnclear: true, bounds: { low: 0, high: 100, uncertainItems: 1 } });
    }
    // The missed log's number written differently too: still the same number, still no proof.
    const formatted = { ...onL3, phoneNumber: "+1 215 555 0303" };
    expect(returnProof(make([formatted, by("00T0000000Q0152", { leadId: L4.id })], world), formatted)).toMatchObject({ back: null, unclearWhy: "other_customer" });
    // A record not in the data isn't evidence of the same customer either.
    const toUnknown = by("00T0000000Q0153", { leadId: "00Q0000000Q0999" });
    expect(returnProof(make([onL3, toUnknown], world), onL3)).toMatchObject({ back: null, unclearWhy: "other_customer" });
    // Same customer: on L3 itself, or on the opportunity L3 converted into (found by the number, linked by the conversion).
    for (const p of [{ leadId: L3.id }, { opportunityId: O3.id }, { accountId: O3.accountId! }, { opportunityId: O3.id, leadId: L4.id }]) {
      const back = by("00T0000000Q0154", { ...p, phoneNumber: "+1 (215) 555-0303" });
      const c = make([onL3, back], world);
      expect(returnCallTask(c, onL3)).toMatchObject({ status: "done", evidence: { activityId: back.id } });
      expect(legacy(c, onL3)).toBeUndefined();
    }
    // Unknown attachment. The call back is logged on nothing: the number is all it has, and it matches.
    const toNumber = by("00T0000000Q0155", {});
    expect(returnCallTask(make([onL3, toNumber], world), onL3)).toMatchObject({ status: "done", evidence: { activityId: toNumber.id } });
    // The missed log names no customer (the shared number can't say which): a call to the number on either record proves it.
    const unattached = { ...onL3, leadId: null };
    expect(make([unattached], world).returnKeys(unattached)).toEqual([]);
    const onL4 = by("00T0000000Q0156", { leadId: L4.id });
    expect(returnCallTask(make([unattached, onL4], world), unattached)).toMatchObject({ status: "done", evidence: { activityId: onL4.id } });
    // A separate same-customer call after the other customer's: that one proves it.
    const later = { ...by("00T0000000Q0157", { leadId: L3.id }), occurredAt: at("2026-12-17", "15:00") };
    const both = make([onL3, by("00T0000000Q0158", { leadId: L4.id }), later], world);
    expect(returnProof(both, onL3)).toMatchObject({ back: { id: later.id }, unclear: null, unclearWhy: null });
  });

  it("covering with a shared number: one call's voicemail log takes the missed log's record (same session, same number), so one item stands for both, and a call to the number logged on another customer closes neither", () => {
    const SHARED = "2155550303";
    const L3 = lead({ id: "00Q0000000Q0003", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [SHARED] });
    const L4 = lead({ id: "00Q0000000Q0004", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [SHARED] });
    const world = { leads: [L3, L4] };
    const vmB = leg({ id: "00T0000000Q0161", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-Q9", result: "voicemail", durationSeconds: 20, phoneNumber: SHARED });
    const missOnL3 = leg({ id: "00T0000000Q0162", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-Q9", result: "missed", phoneNumber: SHARED, leadId: L3.id });
    const c = make([vmB, missOnL3], world);
    expect(c.removedCallLegs.get(missOnL3.id)).toBe("answered_elsewhere");
    // The voicemail log names nothing itself; as a leg of the same call from the same number it takes L3.
    expect(c.calls.find((x) => x.id === vmB.id)).toMatchObject({ leadId: L3.id });
    expect(c.returnKeys(c.calls.find((x) => x.id === vmB.id)!)).toEqual([`lead:${L3.id}`]);
    expect(listed(c)).toEqual([[REP_B, "open", RETURN]]);
    expect(c.checkFirstCalls).toEqual([]);
    // A call to the number logged on L4: closes neither (both name L3).
    const toL4 = outA("00T0000000Q0163", "14:30", 0, { callKey: "S-QA", phoneNumber: SHARED, leadId: L4.id });
    const after = make([vmB, missOnL3, toL4], world);
    const vmKept = after.calls.find((x) => x.id === vmB.id)!;
    expect(returnCallTask(after, vmKept)).toMatchObject({ status: "open", title: RETURN, evidence: null });
    expect(returnCallTask(after, vmKept)!.detail).toMatch(/logged on another customer's record/);
    expect(returnCallTask(after, missOnL3)).toMatchObject({ status: "open", evidence: null });
    // A call on L3 closes both.
    const toL3 = outA("00T0000000Q0164", "14:30", 0, { callKey: "S-QB", phoneNumber: SHARED, leadId: L3.id });
    const closed = make([vmB, missOnL3, toL3], world);
    expect(returnCallTask(closed, closed.calls.find((x) => x.id === vmB.id)!)).toMatchObject({ status: "done", evidence: { activityId: toL3.id } });
    expect(returnCallTask(closed, missOnL3)).toMatchObject({ status: "done", evidence: { activityId: toL3.id } });
  });

  it("a long call's overlap across a minute boundary is maybe the same call (no session ids): check first; a call after it ends is separate", () => {
    // A's phone rang 30 s from 14:00:50; B answered the caller at 14:01:10, within those 30 s but in the next minute.
    const ring = { ...missA, occurredAt: at("2026-12-17", "14:00", 50), durationSeconds: 30 };
    const pickedUp = { ...answeredB, occurredAt: at("2026-12-17", "14:01", 10) };
    const c = make([ring, pickedUp]);
    expect(c.answeredNearbyWithoutSession.get(ring.id)?.id).toBe(pickedUp.id);
    expect(returnCallTask(c, ring)).toMatchObject({ status: "open", title: CHECK, evidence: null });
    // B's long call (300 s from 14:00:05); A's phone missed the caller at 14:03:30, during it.
    const during = { ...missA, occurredAt: at("2026-12-17", "14:03", 30) };
    const c2 = make([during, answeredB]);
    expect(c2.answeredNearbyWithoutSession.get(during.id)?.id).toBe(answeredB.id);
    expect(returnCallTask(c2, during)).toMatchObject({ status: "open", title: CHECK });
    // Controls, separate calls. After the ring's 30 s, in another minute: B's answer is a separate call that returned it.
    const afterRing = { ...answeredB, occurredAt: at("2026-12-17", "14:01", 30) };
    const c3 = make([ring, afterRing]);
    expect(c3.answeredNearbyWithoutSession.size).toBe(0);
    expect(returnCallTask(c3, ring)).toMatchObject({ status: "done", title: RETURN, evidence: { activityId: afterRing.id } });
    // A miss after B's call ended (14:05:05): a separate missed call, owed a call back (B's earlier call doesn't prove it).
    const afterCall = { ...missA, occurredAt: at("2026-12-17", "14:06") };
    const c4 = make([afterCall, answeredB]);
    expect(c4.answeredNearbyWithoutSession.size).toBe(0);
    expect(returnCallTask(c4, afterCall)).toMatchObject({ status: "open", title: RETURN, evidence: null });
  });

  it("an unusable number (empty, blank, short, foreign, a placeholder) proves nothing and grants no credit, even matched to the identical value, unlinked or on another customer; only a call on the caller's own records does", () => {
    // What the sync stores: a 10-digit number or empty (normalize.ts: phone_number = normalizePhone(the RingCentral number));
    // before Dec 15 every call's number was empty, and hand-logged calls have none. These values reach the figures only otherwise.
    const L3 = lead({ id: "00Q0000000Q0003", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [] });
    const L4 = lead({ id: "00Q0000000Q0004", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [] });
    const world = { leads: [L3, L4] };
    const stored = (a: Activity, recordType: string, recordId: string) => ({
      key: key(a), repId: REP_A, action: "return_call" as const, recordType, recordId, dueAt: null,
      firstSeenAt: at("2026-12-17", "14:01").toISOString(), state: "open" as const, verification: null, review: null,
      snoozeUntil: null, closedReason: null, evidenceKind: null, completedAt: null, closedAt: null,
    });
    const values = [null, "", "   ", "555-0303", "21555503", "+44 20 7946 0958", "Unknown", "Anonymous", "0000000000", "5555555555", "1234567890", "000"];
    for (const v of values) {
      const miss = { ...missA, callKey: "S-QX1", phoneNumber: v };
      // Unlinked: nothing to call back (as the sync would store it: no number), so no item and nothing to credit.
      expect(returnCallTask(make([miss], world), miss)).toBeNull();
      expect(listed(make([miss], world))).toEqual([]);
      expect(legacy(make([miss], world), miss)).toBeUndefined();
      // Likewise a leg the session rule leaves out beside such a voicemail: no check-first item either.
      const vmB = leg({ id: "00T0000000Q0170", ownerId: REP_B, direction: "inbound", occurredAt: miss.occurredAt, callKey: "S-QX1", result: "voicemail", durationSeconds: 20, phoneNumber: v });
      const pair = make([vmB, miss], world);
      expect([pair.removedCallLegs.get(miss.id), pair.checkFirstCalls.length, listed(pair).length]).toEqual(["answered_elsewhere", 0, 0]);
      // On L3: listed; a call to the identical value, unlinked or on L4, proves nothing; one on L3 does.
      const onL3 = { ...miss, leadId: L3.id };
      for (const p of [{}, { leadId: L4.id }]) {
        const same = outA("00T0000000Q0171", "14:30", 0, { callKey: "S-QX2", phoneNumber: v, ...p });
        const c = make([onL3, same], { ...world, checklist: [stored(onL3, "Lead", L3.id)] });
        expect(returnProof(c, onL3)).toMatchObject({ back: null, unclear: null, unclearWhy: null });
        expect(returnCallTask(c, onL3)).toMatchObject({ status: "open", title: RETURN, evidence: null });
        // Certainly not done: no reading in which it was returned.
        expect(computeActionItems(c, only(REP_A), DAY)).toMatchObject({ done: 0, rate: { num: 0, den: 1 }, callLogsUnclear: false, bounds: null });
      }
      const onRecord = outA("00T0000000Q0172", "14:30", 0, { callKey: "S-QX3", phoneNumber: v, leadId: L3.id });
      expect(returnCallTask(make([onL3, onRecord], world), onL3)).toMatchObject({ status: "done", evidence: { activityId: onRecord.id } });
    }
    // An extension on a usable number is the number (the sync drops it the same way).
    const ext = { ...missA, callKey: "S-QX4", phoneNumber: "215-555-0303 x12" };
    const toExt = outA("00T0000000Q0173", "14:30", 0, { callKey: "S-QX5", phoneNumber: "2155550303" });
    expect(returnCallTask(make([ext, toExt], world), ext)).toMatchObject({ status: "done", evidence: { activityId: toExt.id } });
    // Positive control, valid number written two ways, same customer (L3 converted into O3): proves it, credited once.
    const O3 = opp({ id: "006000000Q0003", ownerId: REP_A, accountId: "001000000Q0003" });
    const L3c = { ...L3, isConverted: true, convertedOpportunityId: O3.id, convertedAccountId: O3.accountId };
    const valid = { ...missA, callKey: "S-QX6", phoneNumber: "+1 (215) 555-0303", leadId: L3.id };
    const onO3 = outA("00T0000000Q0174", "14:30", 0, { callKey: "S-QX7", phoneNumber: "2155550303", opportunityId: O3.id });
    const ok = make([valid, onO3], { leads: [L3c, L4], opportunities: [O3] });
    expect(returnCallTask(ok, valid)).toMatchObject({ status: "done", evidence: { activityId: onO3.id } });
  });

  it("a usable number on more than 3 customers' records (a switchboard, a placeholder typed on test leads) tells no customer: a call to it alone doesn't prove a call back (open, says why, a range); a call on the caller's own record does; on 3 customers it still does, as phone matching allows", () => {
    const COMMON = "2155550404";
    const many = Array.from({ length: 4 }, (_, i) => lead({ id: `00Q0000000Q005${i}`, ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [COMMON] }));
    const stored = (a: Activity) => ({
      key: key(a), repId: REP_A, action: "return_call" as const, recordType: "Task", recordId: a.id, dueAt: null,
      firstSeenAt: at("2026-12-17", "14:01").toISOString(), state: "open" as const, verification: null, review: null,
      snoozeUntil: null, closedReason: null, evidenceKind: null, completedAt: null, closedAt: null,
    });
    const miss = { ...missA, callKey: "S-QC1", phoneNumber: COMMON };
    const c0 = make([miss], { leads: many });
    expect(c0.numberTooCommon(COMMON)).toBe(true);
    expect(c0.phoneLinks(miss)).toEqual([]);
    expect(listed(c0)).toEqual([[REP_A, "open", RETURN]]);
    for (const p of [{}, { leadId: many[0].id }]) {
      const back = outA("00T0000000Q0181", "14:30", 0, { callKey: "S-QC2", phoneNumber: "+1 215 555 0404", ...p });
      const c = make([miss, back], { leads: many, checklist: [stored(miss)] });
      expect(returnProof(c, miss)).toMatchObject({ back: null, unclear: { id: back.id }, unclearWhy: "common_number" });
      const t = returnCallTask(c, miss)!;
      expect(t).toMatchObject({ status: "open", evidence: null });
      expect(t.detail).toMatch(/the number is on more than 3 customers' records \(a switchboard or a placeholder\)/);
      expect(legacy(c, miss)!.reasons[0].label).toMatch(/on too many customers' records to tell who/);
      expect(computeActionItems(c, only(REP_A), DAY)).toMatchObject({ done: 0, callLogsUnclear: true, bounds: { low: 0, high: 100, uncertainItems: 1 } });
    }
    // Attached to one of them: a call on that record proves it; a call to the number alone still doesn't.
    const onMany0 = { ...miss, leadId: many[0].id };
    const onRecord = outA("00T0000000Q0182", "14:30", 0, { callKey: "S-QC3", phoneNumber: COMMON, leadId: many[0].id });
    expect(returnCallTask(make([onMany0, onRecord], { leads: many }), onMany0)).toMatchObject({ status: "done", evidence: { activityId: onRecord.id } });
    const toNumber = outA("00T0000000Q0183", "14:30", 0, { callKey: "S-QC4", phoneNumber: COMMON });
    expect(returnProof(make([onMany0, toNumber], { leads: many }), onMany0)).toMatchObject({ back: null, unclearWhy: "common_number" });
    // Control: on 3 customers' records, the number still proves a call back (phone matching's limit).
    const three = many.slice(0, 3);
    const c3 = make([miss, toNumber], { leads: three });
    expect(c3.numberTooCommon(COMMON)).toBe(false);
    expect(returnCallTask(c3, miss)).toMatchObject({ status: "done", evidence: { activityId: toNumber.id } });
  });

  it("different records under one session id: a voicemail log on one customer's opportunity doesn't cover a missed log on another customer's lead, nor lend it links; a call back to one record closes only its own item", () => {
    const L5 = lead({ id: "00Q0000000Q0005", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [] });
    const O1 = opp({ id: "006000000Q0001", ownerId: REP_B, accountId: "001000000Q0001" });
    const vm = leg({ id: "00T0000000Q0141", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-Q6", result: "voicemail", durationSeconds: 20, phoneNumber: NUM, opportunityId: O1.id });
    const miss = leg({ id: "00T0000000Q0142", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "14:00"), callKey: "S-Q6", result: "missed", phoneNumber: NUM, leadId: L5.id });
    const world = { leads: [L5], opportunities: [O1] };
    const c = make([vm, miss], world);
    // A's missed log is left out by the session rule (a voicemail on this call), so it gets a check-first item of its own:
    // the voicemail's item, on another record, doesn't cover it.
    expect(c.removedCallLegs.get(miss.id)).toBe("answered_elsewhere");
    expect(c.checkFirstCalls.map((x) => x.id)).toEqual([miss.id]);
    expect(listed(c)).toEqual([
      [REP_B, "open", RETURN],
      [REP_A, "open", CHECK],
    ]);
    // Unrelated records: the voicemail log keeps its own link only.
    expect(c.calls.find((x) => x.id === vm.id)).toMatchObject({ opportunityId: O1.id, leadId: null });
    expect(c.dataQuality.callsWithConflictingLinks).toBe(1);
    // A call back on the opportunity's record (no number) closes B's item, not A's.
    const toO1 = leg({ id: "00T0000000Q0143", ownerId: REP_B, direction: "outbound", occurredAt: at("2026-12-17", "14:30"), callKey: null, result: "connected", durationSeconds: 60, phoneNumber: null, opportunityId: O1.id });
    const c2 = make([vm, miss, toO1], world);
    expect(returnCallTask(c2, vm)).toMatchObject({ status: "done", evidence: { activityId: toO1.id } });
    expect(returnCallTask(c2, miss)).toMatchObject({ status: "open", title: CHECK, evidence: null });
    expect(listed(c2)).toEqual([[REP_A, "open", CHECK]]);
    const toL5 = leg({ id: "00T0000000Q0144", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-17", "14:30"), callKey: null, result: "connected", durationSeconds: 60, phoneNumber: null, leadId: L5.id });
    const c3 = make([vm, miss, toL5], world);
    expect(returnCallTask(c3, miss)).toMatchObject({ status: "done", evidence: { activityId: toL5.id } });
    expect(returnCallTask(c3, vm)).toMatchObject({ status: "open", evidence: null });
    expect(listed(c3)).toEqual([[REP_B, "open", RETURN]]);
    // Control: both logs on the same record. The voicemail's item covers the missed log (any call back proving one proves the other).
    const same = make([vm, { ...miss, leadId: null, opportunityId: O1.id }], world);
    expect(same.checkFirstCalls).toEqual([]);
    expect(listed(same)).toEqual([[REP_B, "open", RETURN]]);
  });

  // Each case below states what the rule requires; the comment says why, independently of how the code gets there.
  const L31 = lead({ id: "00Q0000000Q0311", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [] });
  const L32 = lead({ id: "00Q0000000Q0312", ownerId: REP_A, createdAt: at("2026-12-10", "09:00"), phones: [] });
  const byRep = (c: MetricContext) => Object.fromEntries(callTasks(c).map((t) => [t.repId, [t.status, t.title]]));
  const status = (c: MetricContext, a: Activity) => { const t = returnCallTask(c, a); return t && [t.status, t.title]; };
  const inbound = (id: string, ownerId: string, seconds: number, p: Partial<Omit<Activity, "direction">>) =>
    leg({ id, ownerId, direction: "inbound", occurredAt: at("2026-12-17", "14:00", seconds), result: "missed", ...p });

  it("legs of one session from two different numbers: the voicemail's item doesn't stand for the missed leg's caller; each is listed, and a call back to one number closes only its own", () => {
    // A call back to 0311 proves A's voicemail; it says nothing about whoever called from 0322. So B's leg needs its own item.
    const vmA = inbound("00T0000000Q0311", REP_A, 5, { callKey: "S-QP1", result: "voicemail", durationSeconds: 20, phoneNumber: "2155550311", leadId: L31.id });
    const missB = inbound("00T0000000Q0312", REP_B, 0, { callKey: "S-QP1", phoneNumber: "2155550322", leadId: L31.id });
    const c = make([vmA, missB], { leads: [L31] });
    expect(c.removedCallLegs.get(missB.id)).toBe("answered_elsewhere");
    expect(c.checkFirstCalls.map((x) => x.id)).toEqual([missB.id]);
    expect(byRep(c)).toEqual({ [REP_A]: ["open", RETURN], [REP_B]: ["open", CHECK] });
    const toFirst = outA("00T0000000Q0313", "14:30", 0, { callKey: "S-QP2", phoneNumber: "2155550311" });
    const after = make([vmA, missB, toFirst], { leads: [L31] });
    expect([status(after, vmA), status(after, missB)]).toEqual([["done", RETURN], ["open", CHECK]]);
    // Control: the same number on both legs: one item stands for both.
    const sameNumber = make([vmA, { ...missB, phoneNumber: "2155550311" }], { leads: [L31] });
    expect([sameNumber.checkFirstCalls.length, byRep(sameNumber)]).toEqual([0, { [REP_A]: ["open", RETURN] }]);
  });

  it("an unnamed voicemail leg whose missed siblings name two different customers takes no links, and doesn't stand for them: each named leg is listed, and a call to the number logged on one customer closes the voicemail's and that customer's, not the other's", () => {
    // The voicemail log names no one, so a call to its number proves it. It doesn't prove B's caller (lead 0311) if that call
    // was logged on lead 0312: by the rule, a number-only call logged on another customer proves nothing. So B is still owed.
    const N = "2155550333";
    const vmA = inbound("00T0000000Q0321", REP_A, 5, { callKey: "S-QU1", result: "voicemail", durationSeconds: 20, phoneNumber: N });
    const missB = inbound("00T0000000Q0322", REP_B, 0, { callKey: "S-QU1", phoneNumber: N, leadId: L31.id });
    const missC = inbound("00T0000000Q0323", REP_C, 0, { callKey: "S-QU1", phoneNumber: N, leadId: L32.id });
    const world = { leads: [L31, L32] };
    const c = make([vmA, missB, missC], world);
    expect(c.calls.find((x) => x.id === vmA.id)).toMatchObject({ leadId: null, opportunityId: null });
    expect(c.checkFirstCalls.map((x) => x.id).sort()).toEqual([missB.id, missC.id]);
    expect(byRep(c)).toEqual({ [REP_A]: ["open", RETURN], [REP_B]: ["open", CHECK], [REP_C]: ["open", CHECK] });
    const onL32 = outA("00T0000000Q0324", "14:30", 0, { callKey: "S-QU2", phoneNumber: N, leadId: L32.id });
    const after = make([vmA, missB, missC, onL32], world);
    expect([status(after, vmA), status(after, missB), status(after, missC)]).toEqual([["done", RETURN], ["open", CHECK], ["done", CHECK]]);
    expect(returnCallTask(after, missB)!.detail).toMatch(/logged on another customer's record/);
  });

  it("an unusable number shared by a session's legs neither separates nor joins them: the voicemail's item on the same record stands for the missed leg", () => {
    // The value can't prove anything (an unusable number proves nothing), so a call back to either leg can only be a call on
    // lead 0311, which proves both. One item is enough. (The sync never stores such a value; this pins the rule regardless.)
    for (const v of ["555-0303", "Unknown", "0000000000"]) {
      const vmA = inbound("00T0000000Q0331", REP_A, 5, { callKey: "S-QI1", result: "voicemail", durationSeconds: 20, phoneNumber: v, leadId: L31.id });
      const missB = inbound("00T0000000Q0332", REP_B, 0, { callKey: "S-QI1", phoneNumber: v, leadId: L31.id });
      const c = make([vmA, missB], { leads: [L31] });
      expect([c.removedCallLegs.get(missB.id), c.checkFirstCalls.length, byRep(c)]).toEqual(["answered_elsewhere", 0, { [REP_A]: ["open", RETURN] }]);
    }
  });

  it("a missed leg with no record and an unusable number beside an answered leg: nobody to call back, so no check-first item and no effect on Action items; with a usable number it is one", () => {
    for (const v of ["555-0303", "Unknown", "0000000000"]) {
      const ansA = inbound("00T0000000Q0341", REP_A, 5, { callKey: "S-QR1", result: "connected", durationSeconds: 120, phoneNumber: v });
      const missB = inbound("00T0000000Q0342", REP_B, 0, { callKey: "S-QR1", phoneNumber: v });
      const c = make([ansA, missB], { checklist: [] });
      expect([c.removedCallLegs.get(missB.id), c.checkFirstCalls.length, c.callbackReadingDiffs.size]).toEqual(["answered_elsewhere", 0, 0]);
      expect(computeActionItems(c, only(REP_B), DAY)).toMatchObject({ callLogsUnclear: false, bounds: null });
    }
    const ansA = inbound("00T0000000Q0341", REP_A, 5, { callKey: "S-QR1", result: "connected", durationSeconds: 120, phoneNumber: "2155550344" });
    const missB = inbound("00T0000000Q0342", REP_B, 0, { callKey: "S-QR1", phoneNumber: "2155550344" });
    const usable = make([ansA, missB], { checklist: [] });
    expect([usable.checkFirstCalls.map((x) => x.id), [...usable.callbackReadingDiffs.keys()]]).toEqual([[missB.id], [REP_B]]);
    expect(computeActionItems(usable, only(REP_B), DAY)).toMatchObject({ callLogsUnclear: true, bounds: { uncertainItems: 1 } });
  });

  it("a later log found both on the caller's record and by the number is one log: listed once among what happened since", () => {
    // The customer called again at 15:00 (not a call back). It is on lead 0311 and from the same number: one inbound call.
    const missA = inbound("00T0000000Q0351", REP_A, 0, { callKey: "S-QL1", phoneNumber: "2155550355", leadId: L31.id });
    const again = leg({ id: "00T0000000Q0352", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-17", "15:00"), callKey: "S-QL2", result: "missed", phoneNumber: "2155550355", leadId: L31.id });
    const c = make([missA, again], { leads: [L31] });
    expect(returnProof(c, missA).later.map((x) => x.id)).toEqual([again.id]);
    expect(returnCallTask(c, missA)!.whyNot).toMatch(/Recorded since then, but not counting: 1 inbound call\.$/);
  });
});
