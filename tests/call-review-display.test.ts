import { describe, expect, it, vi } from "vitest";
import type { Activity } from "@/lib/domain/types";
import { computeCalls } from "@/lib/metrics/calls";
import { buildChecklist, latestTouch, leadTask } from "@/lib/metrics/checklist";
import { CALL_LOG_READINGS } from "@/lib/metrics/common";
import { CALL_LOGS_UNCLEAR_NOTE, type MetricContext } from "@/lib/metrics/context";
import { computeLeaderboard, LEADERBOARDS, PROVISIONAL_BOARD_NOTE } from "@/lib/metrics/leaderboard";
import { measureScope, talkHoursRangeFact, UNSCORED_HELP, type Fact } from "@/lib/metrics/scorecard";
import { factLine, factShown, factText } from "@/lib/services/scorecard";
import { REP_A, REP_B, activity, call, ctx, email, et, lead, opp, quote, range, rep } from "./helpers";

vi.mock("server-only", () => ({}));

/**
 * Display follow-ups to the call-leg review: ranges whose low end is 0, the
 * board's provisional note, and which touch a line shows when several share
 * the latest moment. None of it changes what is scored.
 *
 * Every record here is made up.
 */

const ROSTER = [rep(REP_A, "Rep A"), rep(REP_B, "Rep B")];
const asOf = et("2026-12-18", "16:00");
const WEEK = range("2026-12-14", "2026-12-18");
const at = (day: string, hm: string, seconds = 0) => new Date(et(day, hm).getTime() + seconds * 1000);
const A = { repIds: [REP_A], productLine: null };
const TEAM = { repIds: [REP_A, REP_B], productLine: null };
const RULES = { minSampleSize: 1, actionChecklistStart: "2026-12-01" };
const world = (p: Parameters<typeof ctx>[0]) => ctx(p, asOf, RULES, ROSTER);
const shown = (facts: Fact[]) => facts.filter(factShown).map(factLine);

describe("ranges by how call logs are read: shown even from 0, and never cut to keep a line short", () => {
  it("outbound: Rep A's missed leg beside Rep B's answered one gives 0 to 1 outbound calls; that range is shown (it was dropped as a count of 0), the plain 0 isn't", () => {
    const c = world({
      activities: [
        call({ id: "00T0000000Y0001", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "10:00"), callKey: "S-Y1", result: "missed", durationSeconds: 0, phoneNumber: "2155550505" }),
        call({ id: "00T0000000Y0002", ownerId: REP_B, direction: "outbound", occurredAt: at("2026-12-16", "10:00", 3), callKey: "S-Y1", result: "connected", durationSeconds: 200, phoneNumber: "2155550505" }),
      ],
    });
    const calls = computeCalls(c, A, WEEK);
    expect(calls.outbound).toBe(0);
    expect(calls.bounds && [calls.bounds.low.outbound, calls.bounds.high.outbound]).toEqual([0, 1]);
    const facts = measureScope(c, A, WEEK).outbound_calls.facts;
    expect(shown(facts)).toEqual(["0 to 1 outbound calls by how some call logs are read (the data can't tell)"]);
    expect(factText(facts)).toBe("0 to 1 outbound calls by how some call logs are read (the data can't tell)");
  });

  /** Rep A: one answered call logged twice (or two answered legs) of `seconds` each. */
  const pairWorld = (seconds: number) => {
    const one = call({ id: "00T0000000Y0011", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "12:00"), callKey: "S-Y2", result: "connected", durationSeconds: seconds, phoneNumber: "2155550506" });
    return world({ activities: [one, { ...one, id: "00T0000000Y0012" }] });
  };

  it("talk: 2.5 or 5 minutes reads 0 to 0.1 hours; 1 or 2 minutes (0.0 hours under both readings) reads 1 to 2 talk minutes, the Calls note's figures", () => {
    expect(factText(measureScope(pairWorld(150), A, WEEK).talk_time.facts)).toBe("0 to 0.1 hours by how some call logs are read (the data can't tell)");
    const small = pairWorld(60);
    expect(factText(measureScope(small, A, WEEK).talk_time.facts)).toBe("1 to 2 talk minutes by how some call logs are read (the data can't tell)");
    expect(computeCalls(small, A, WEEK).coverage.note).toContain("Any reading gives 1 to 2 outbound, 1 to 2 talk minutes;");
    // The helper itself: a range from 0 hours is kept; both ends 0.0 hours give whole minutes, rounded as in the Calls note.
    expect(talkHoursRangeFact(150, 300)).toEqual({ count: 0, text: "to 0.1 hours by how some call logs are read (the data can't tell)", range: true });
    expect(talkHoursRangeFact(60, 120)).toEqual({ count: 1, text: "to 2 talk minutes by how some call logs are read (the data can't tell)", range: true });
    expect(factLine(talkHoursRangeFact(40, 80))).toBe("1 talk minute either way by how some call logs are read (under a minute apart; the data can't tell)");
    expect(factLine(talkHoursRangeFact(10, 20))).toBe("0 talk minutes either way by how some call logs are read (both readings under half a minute; the data can't tell)");
    // Edges: 179 s is still 0.0 hours (3 minutes), 180 s is 0.1 hours; 29 s is 0 minutes, 30 s is 1.
    expect(factLine(talkHoursRangeFact(100, 179))).toBe("2 to 3 talk minutes by how some call logs are read (the data can't tell)");
    expect(factLine(talkHoursRangeFact(100, 180))).toBe("0 to 0.1 hours by how some call logs are read (the data can't tell)");
    expect(factLine(talkHoursRangeFact(20, 29))).toBe("0 talk minutes either way by how some call logs are read (both readings under half a minute; the data can't tell)");
    expect(factLine(talkHoursRangeFact(20, 30))).toBe("0 to 1 talk minutes by how some call logs are read (the data can't tell)");
    expect(factShown(talkHoursRangeFact(5600, 5900))).toBe(true);
  });

  it("the facts line: up to 3 facts with a count, then the range, which used to be cut when 3 others came first; without a range the line is as before", () => {
    const ordinary: Fact[] = [
      { count: 2, text: "action items past their deadline, not done" },
      { count: 0, text: "action items not done yet, deadline still ahead" },
      { count: 3, text: "explained action items waiting for approval" },
      { count: 4, text: "action items taken off the list as too old" },
      { count: 5, text: "made-up fourth fact with a count" },
    ];
    const rangeFact: Fact = { count: 2, text: "action items could count differently by how some call logs are read (the data can't tell): every reading gives between 40% and 60%", range: true };
    expect(factText([...ordinary, rangeFact])).toBe([ordinary[0], ordinary[2], ordinary[3], rangeFact].map(factLine).join("; "));
    expect(factText(ordinary)).toBe([ordinary[0], ordinary[2], ordinary[3]].map(factLine).join("; "));
    // Exports list every fact with a count, and the range even from 0.
    expect([...ordinary, { ...rangeFact, count: 0 }].filter(factShown).map((f) => f.text)).toEqual([ordinary[0].text, ordinary[2].text, ordinary[3].text, ordinary[4].text, rangeFact.text]);
  });
});

describe("the board note names every reading that can mark a board", () => {
  const L = "00Q0000000Y0001";
  const theLead = () => lead({ id: L, ownerId: REP_A, createdAt: at("2026-12-16", "09:00"), phones: ["2155550404"] });

  it("Rep A's missed outbound leg beside Rep A's answered leg of the same call, no copies: Fastest response and Outbound calls mark Rep A, and the note gives that reason, not 'logged twice' alone", () => {
    const c = world({
      leads: [theLead()],
      activities: [
        call({ id: "00T0000000Y0031", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "10:00"), callKey: "S-Y3", result: "missed", durationSeconds: 0, leadId: L, phoneNumber: "2155550404" }),
        call({ id: "00T0000000Y0032", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "10:00", 2), callKey: "S-Y3", result: "connected", durationSeconds: 200, leadId: L, phoneNumber: "2155550404" }),
      ],
    });
    expect(c.dataQuality.ambiguousCallCopies).toBe(0);
    expect(c.dataQuality.missedLegsByAssumption).toBe(1);
    const marked = LEADERBOARDS.map((d) => computeLeaderboard(d.key, c, TEAM, WEEK))
      .flatMap((b, i) => [...b.ranked, ...b.unranked].filter((e) => e.provisional).map((e) => [LEADERBOARDS[i].key, e.repId, b.provisionalNote]));
    expect(marked).toEqual([
      ["fastest_response", REP_A, PROVISIONAL_BOARD_NOTE],
      ["outbound_calls", REP_A, PROVISIONAL_BOARD_NOTE],
    ]);
    expect(PROVISIONAL_BOARD_NOTE).toBe(
      "* Provisional: some call logs can be read more than one way (one call logged twice or separate calls; a missed leg answered on another phone or not; whose missed call it was, when a call rang several people and nobody answered), so this figure, and its place in the ranking, could differ.",
    );
  });

  it("controls: a call that rang Rep A and Rep B and Rep B answered marks no board, nor does a plain call; neither shows the note", () => {
    const ring = world({
      leads: [theLead()],
      activities: [
        call({ id: "00T0000000Y0041", ownerId: REP_A, direction: "inbound", occurredAt: at("2026-12-16", "10:00"), callKey: "S-Y4", result: "missed", durationSeconds: 0, leadId: L, phoneNumber: "2155550404" }),
        call({ id: "00T0000000Y0042", ownerId: REP_B, direction: "inbound", occurredAt: at("2026-12-16", "10:00"), callKey: "S-Y4", result: "connected", durationSeconds: 120, phoneNumber: "2155550404" }),
      ],
    });
    const plain = world({ leads: [theLead()], activities: [call({ id: "00T0000000Y0051", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "10:00"), callKey: "S-Y5", leadId: L, phoneNumber: "2155550404" })] });
    for (const c of [ring, plain]) {
      for (const d of LEADERBOARDS) {
        const b = computeLeaderboard(d.key, c, TEAM, WEEK);
        expect([...b.ranked, ...b.unranked].some((e) => e.provisional)).toBe(false);
        expect(b.provisionalNote).toBeNull();
      }
    }
    expect(ring.dataQuality.missedLegsByAssumption).toBe(1);
  });

  it("every note on a marked or unscored figure names the same readings; none says only 'can't be told apart'", () => {
    const c = world({
      activities: [
        call({ id: "00T0000000Y0061", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "10:00"), callKey: "S-Y6", result: "connected", durationSeconds: 75, phoneNumber: "2155550409" }),
        call({ id: "00T0000000Y0062", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "10:00"), callKey: "S-Y6", result: "connected", durationSeconds: 75, phoneNumber: "2155550409" }),
      ],
    });
    const notes = [PROVISIONAL_BOARD_NOTE, CALL_LOGS_UNCLEAR_NOTE, UNSCORED_HELP.call_logs_unclear, computeCalls(c, A, WEEK).coverage.note ?? ""];
    for (const n of notes) {
      expect(n).toContain(`(${CALL_LOG_READINGS})`);
      expect(n).not.toContain("can't be told apart");
    }
  });
});

describe("last touch: of several at the same latest moment, the same one whatever order the records were read in", () => {
  const L = "00Q0000000Y0071";
  const theLead = lead({ id: L, ownerId: REP_A, createdAt: at("2026-12-16", "09:00") });
  const mail = (when: Date) => email({ id: "02s0000000Y0079", ownerId: REP_A, occurredAt: when, kind: "email_outbound", leadId: L, subject: "Your barn" });
  const dial = (when: Date) => call({ id: "00T0000000Y0071", ownerId: REP_A, direction: "outbound", occurredAt: when, callKey: "S-Y7", leadId: L, phoneNumber: "2155550407" });
  const both = (acts: Activity[]) => [acts, [...acts].reverse()];

  it("a lead's email and call at 10:00: the email (higher id) both ways, at the same time; first contact is done either way", () => {
    const ten = at("2026-12-16", "10:00");
    for (const order of both([mail(ten), dial(ten)])) {
      const t = leadTask(world({ leads: [theLead], activities: order }), theLead)!;
      expect([t.lastTouch?.id, t.lastActivityAt?.toISOString(), t.status]).toEqual(["02s0000000Y0079", ten.toISOString(), "done"]);
      // Reported, not changed here: which of the two is named as first-contact evidence still follows read order.
      expect(["02s0000000Y0079", "00T0000000Y0071"]).toContain(t.evidence?.activityId);
    }
  });

  it("control: a minute apart, the later one is shown whatever its id or the order", () => {
    for (const order of both([mail(at("2026-12-16", "10:00")), dial(at("2026-12-16", "10:01"))])) {
      expect(leadTask(world({ leads: [theLead], activities: order }), theLead)!.lastTouch?.id).toBe("00T0000000Y0071");
    }
  });

  it("a quote's open follow-up item, with an email and a call at the same moment before it went out: the same touch both ways", () => {
    const O = "006000000000Y001";
    const o = opp({ id: O, ownerId: REP_A, createdAt: at("2026-12-01", "09:00") });
    const q = quote(O, at("2026-12-17", "10:00"), 10000, { sentAt: at("2026-12-17", "10:00") });
    const e = email({ id: "02s0000000Y0089", ownerId: REP_A, occurredAt: at("2026-12-16", "11:00"), kind: "email_outbound", opportunityId: O, subject: "Following up" });
    const k = call({ id: "00T0000000Y0081", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "11:00"), callKey: "S-Y8", opportunityId: O, phoneNumber: "2155550408" });
    const seen = both([e, k]).map((order) =>
      buildChecklist(world({ opportunities: [o], quotes: [q], activities: order }), A).filter((t) => t.recordId === O).map((t) => [t.action, t.status, t.lastTouch?.id]),
    );
    expect(seen[0]).toEqual([["follow_up", "open", "02s0000000Y0089"]]);
    expect(seen[1]).toEqual(seen[0]);
  });

  it("latestTouch skips automated and administrative logs, and gives none for none", () => {
    const ten = at("2026-12-16", "10:00");
    const auto = activity({ id: "00T0000000Y0099", ownerId: REP_A, occurredAt: ten, kind: "email_outbound", isAutomated: true });
    const admin = activity({ id: "00T0000000Y0098", ownerId: REP_A, occurredAt: ten, kind: "other", isAdministrative: true });
    expect(latestTouch([dial(ten), auto, admin])?.id).toBe("00T0000000Y0071");
    expect(latestTouch([auto, admin])).toBeUndefined();
    expect(latestTouch([])).toBeUndefined();
  });

  it("scores, boards and open items are the same in both orders (the pick only changes what a line shows)", () => {
    const ten = at("2026-12-16", "10:00");
    const run = (order: Activity[]) => {
      const c: MetricContext = world({ leads: [theLead], activities: order });
      return {
        scores: measureScope(c, TEAM, WEEK),
        boards: LEADERBOARDS.map((d) => computeLeaderboard(d.key, c, TEAM, WEEK)),
        items: buildChecklist(c, TEAM).map((t) => [t.key, t.status, t.due?.toISOString() ?? null]),
      };
    };
    const [x, y] = both([mail(ten), dial(ten)]).map(run);
    expect(y).toEqual(x);
  });
});
