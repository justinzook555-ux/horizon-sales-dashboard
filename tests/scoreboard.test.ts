import { describe, expect, it } from "vitest";
import { SCORE_METRIC_DEFS, type ScoreMetricKey } from "@/lib/config/scorecard";
import { adviseCircle } from "@/lib/metrics/score-advice";
import { attainmentOf, judge, type MeasureDetail, type Measured } from "@/lib/metrics/scorecard";
import {
  BOARD_ORDER,
  circleNumber,
  displayNames,
  exclusionGroup,
  exclusionText,
  formulaText,
  inBoardOrder,
  percentText,
  remainingText,
  tally,
  targetText,
} from "@/lib/scoreboard";

describe("team arithmetic", () => {
  it("8 salespeople × 6 targets, nothing excluded: 31 of 48 is 65%, 13 more points for 90%", () => {
    const t = tally(31, 48, 48, 90);
    expect(t.percent).toBeCloseTo(64.583, 3);
    expect(percentText(t.percent)).toBe("65%");
    expect(t.required).toBe(44);
    expect(t.remaining).toBe(13);
    expect(t.excluded).toBe(0);
    expect(t.achieved).toBe(false);
    expect(remainingText(t)).toBe("13 more points needed");
    expect(formulaText(8, 6)).toBe("8 salespeople × 6 targets = 48 possible points");
  });

  it("two results excluded: 14 of 46 is 30%, 42 required, 28 more", () => {
    const t = tally(14, 46, 48, 90);
    expect(t.percent).toBeCloseTo(30.435, 3);
    expect(percentText(t.percent)).toBe("30%");
    expect(t.excluded).toBe(2);
    expect(t.required).toBe(42);
    expect(t.remaining).toBe(28);
    expect(exclusionText({ data: 2 }, t.eligible)).toBe("2 excluded due to insufficient data • 46 counted");
  });

  it("judges the goal on whole points, never on the rounded percentage", () => {
    // 43 of 48 = 89.6%, shown as 90%, but 44 points are needed.
    const t = tally(43, 48, 48, 90);
    expect(percentText(t.percent)).toBe("90%");
    expect(t.achieved).toBe(false);
    expect(t.remaining).toBe(1);
    const reached = tally(44, 48, 48, 90);
    expect(reached.achieved).toBe(true);
    expect(reached.remaining).toBe(0);
    expect(remainingText(reached)).toBe("Team goal achieved");
    // Above the goal: never a negative number of points needed.
    expect(tally(48, 48, 48, 90).remaining).toBe(0);
  });

  it("shows a neutral state when nothing is eligible", () => {
    const t = tally(0, 0, 48, 90);
    expect(t.percent).toBeNull();
    expect(percentText(t.percent)).toBe("—");
    expect(t.achieved).toBe(false);
    expect(t.excluded).toBe(48);
    expect(remainingText(t)).toBe("Not scored yet");
  });

  it("names mixed exclusion reasons in one line", () => {
    expect(exclusionText({}, 48)).toBeNull();
    expect(exclusionText({ data: 2, target: 1 }, 45)).toBe("3 excluded (2 insufficient data, 1 no approved target) • 45 counted");
    expect(exclusionText({ target: 8 }, 40)).toBe("8 excluded due to no approved target • 40 counted");
    // Cells left out because the call logs can be read more than one way say so, not "insufficient data".
    expect(exclusionGroup("call_logs_unclear")).toBe("calls");
    expect(exclusionGroup("too_few")).toBe("data");
    expect(exclusionText({ calls: 2 }, 46)).toBe("2 excluded due to unclear call logs • 46 counted");
    expect(exclusionText({ data: 1, calls: 2 }, 45)).toBe("3 excluded (1 insufficient data, 2 unclear call logs) • 45 counted");
  });

  it("orders columns the same way every time, and adds categories that start counting", () => {
    expect(inBoardOrder(["win_rate", "outbound_calls", "follow_up", "talk_time", "first_contact", "talk_before_quote"])).toEqual([
      "outbound_calls",
      "first_contact",
      "talk_time",
      "follow_up",
      "talk_before_quote",
      "win_rate",
    ]);
    expect(inBoardOrder(["action_items", "outbound_calls", "quotes_created"])).toEqual(["outbound_calls", "quotes_created", "action_items"]);
    expect(BOARD_ORDER).toHaveLength(Object.keys(SCORE_METRIC_DEFS).length);
  });
});

describe("names on the board", () => {
  it("uses first names where they are unique (Ashley and Nate Zook are different people)", () => {
    const m = displayNames([
      { id: "1", name: "Ashley Zook" },
      { id: "2", name: "Nate Zook" },
      { id: "3", name: "Denise Chesnet" },
    ]);
    expect([...m.values()]).toEqual(["Ashley", "Nate", "Denise"]);
  });

  it("adds a last initial, then the full name, when first names repeat", () => {
    const m = displayNames([
      { id: "1", name: "Chris Quattrocchi" },
      { id: "2", name: "Chris Miller" },
      { id: "3", name: "Dan Smith" },
      { id: "4", name: "Dan Stone" },
    ]);
    expect(m.get("1")).toBe("Chris Q.");
    expect(m.get("2")).toBe("Chris M.");
    expect(m.get("3")).toBe("Dan Smith");
    expect(m.get("4")).toBe("Dan Stone");
  });
});

describe("the number under a circle", () => {
  it("shows whole percents unless the decimal decides the color", () => {
    expect(circleNumber("first_contact", 78.3, 60)).toBe("78%");
    expect(circleNumber("first_contact", 57.6, 60)).toBe("58%");
    expect(circleNumber("first_contact", 58.2, 60)).toBe("58.2%");
    expect(circleNumber("first_contact", 60, 60)).toBe("60%");
    expect(circleNumber("first_contact", 59.94, 60)).toBe("59.9%");
    expect(circleNumber("follow_up", 89, 90)).toBe("89%");
    expect(circleNumber("follow_up", 89.04, 90)).toBe("89%");
    expect(circleNumber("follow_up", 91.26, 90)).toBe("91.3%");
    expect(circleNumber("first_contact", 0, 60)).toBe("0%");
    expect(circleNumber("first_contact", null, 60)).toBe("—");
  });

  it("shows weekly figures and hours without padding, and above target without capping", () => {
    expect(circleNumber("outbound_calls", 24, 20)).toBe("24");
    expect(circleNumber("outbound_calls", 19, 20)).toBe("19");
    expect(circleNumber("outbound_calls", 15.42, 20)).toBe("15.4");
    expect(circleNumber("outbound_calls", 1, 20)).toBe("1");
    expect(circleNumber("talk_time", 192, 120)).toBe("3.2h");
    expect(circleNumber("talk_time", 120, 120)).toBe("2h");
    expect(circleNumber("talk_time", 30, 120)).toBe("0.5h");
    expect(circleNumber("quotes_created", 18, 23)).toBe("18");
  });

  it("always agrees with the circle's color (never rounds a red result up to the target)", () => {
    const parse = (s: string) => Number(s.replace(/[%h,]/g, ""));
    const cases: [ScoreMetricKey, number, number[]][] = [
      ["first_contact", 60, Array.from({ length: 400 }, (_, i) => 58 + i * 0.01)],
      ["follow_up", 90, Array.from({ length: 300 }, (_, i) => 88.5 + i * 0.013)],
      ["outbound_calls", 20, Array.from({ length: 300 }, (_, i) => 19 + i * 0.007)],
      ["talk_time", 120, Array.from({ length: 300 }, (_, i) => 110 + i * 0.07)],
    ];
    for (const [key, target, values] of cases) {
      const def = SCORE_METRIC_DEFS[key];
      const shownTarget = parse(targetText(key, target).split(/[ /]/)[0]);
      for (const v of values) {
        const green = (attainmentOf(def, v, target) ?? 0) >= 1;
        const shown = parse(circleNumber(key, v, target));
        expect(shown >= shownTarget, `${key} ${v}`).toBe(green);
      }
    }
  });

  it("puts the approved target under each heading", () => {
    expect(targetText("outbound_calls", 20)).toBe("20/week");
    expect(targetText("outbound_calls", 20, { average: true })).toBe("20/week avg.");
    expect(targetText("first_contact", 60)).toBe("60%");
    expect(targetText("talk_time", 120)).toBe("2 hrs/week");
    expect(targetText("talk_time", 60)).toBe("1 hr/week");
    expect(targetText("win_rate", 15)).toBe("15%");
  });
});

// --- Advice -------------------------------------------------------------------

const CTX = { todayKey: "2026-12-16", engagementWindowDays: 7 };

function measured(detail: MeasureDetail, value: number | null, extra: Partial<Measured> = {}): Measured {
  return { value, sample: 50, minimum: 10, available: true, cohortLabel: null, judgedLabel: null, facts: [], detail, ...extra };
}

function scored(key: ScoreMetricKey, detail: MeasureDetail, value: number | null, target: number, extra: Partial<Measured> = {}, periodTarget: number | null = null) {
  return judge(SCORE_METRIC_DEFS[key], measured(detail, value, extra), { value: target, scope: "company", approved: true }, true, periodTarget);
}

const week = (total: number, over: Partial<Extract<MeasureDetail, { kind: "weekly" }>> = {}): Extract<MeasureDetail, { kind: "weekly" }> => ({
  kind: "weekly",
  total,
  workDays: 5,
  periodWorkDays: 5,
  open: true,
  periodEndKey: "2026-12-18",
  todayIsWorkDay: true,
  nextWorkDayKey: null,
  ...over,
});

describe("what earns a point: outbound calls and talk time", () => {
  it("19 of 20 calls in a full week: 1 more call", () => {
    const m = scored("outbound_calls", week(19), 19, 20);
    expect(m.point).toBe(0);
    const a = adviseCircle(m, CTX);
    expect(a.state).toBe("missed");
    expect(a.lines).toEqual([
      { label: "Actual", value: "19 calls", sub: "In 5 working days" },
      { label: "Target", value: "20 calls" },
      { label: "Remaining", value: "1 call" },
      { label: "Points earned", value: "0/1" },
    ]);
    expect(a.action).toBe("Make 1 more outbound call today to earn this point.");
    expect(a.needed).toBe(1);
  });

  it("1 of 20 calls: 19 more", () => {
    const a = adviseCircle(scored("outbound_calls", week(1), 1, 20), CTX);
    expect(a.action).toBe("Make 19 more outbound calls today to earn this point.");
  });

  it("an average over several weeks says so, and gives both today's pace and the whole period", () => {
    // 30 calls in 10 working days = 15 a week; the month has 22 working days.
    const d = week(30, { workDays: 10, periodWorkDays: 22, periodEndKey: "2026-12-31" });
    const m = scored("outbound_calls", d, 15, 20);
    const a = adviseCircle(m, CTX);
    expect(a.lines[0]).toEqual({ label: "Actual", value: "15 calls a week on average", sub: "30 outbound calls in 10 working days" });
    expect(a.lines[2]).toEqual({ label: "Gap", value: "5 calls a week" });
    // 40 calls in 10 days = 20 a week.
    expect(a.action).toBe("Make 10 more outbound calls today to earn this point.");
    // 20 a week over 22 days = 88 calls: 58 more, over the 13 working days left (today included) = 4.5, so 5 a day.
    expect(a.more).toBe(
      "To finish the period on target: average 5 outbound calls per remaining working day (58 more calls by Thu, Dec 31, 13 working days left counting today).",
    );
  });

  it("talk time gets the same plan, in minutes per remaining working day", () => {
    // 300 minutes in 12 working days; target 2 h a week over a 22-day period = 528 minutes, so 228 more over 11 days.
    const d = week(300, { workDays: 12, periodWorkDays: 22, periodEndKey: "2026-12-31" });
    const a = adviseCircle(scored("talk_time", d, 125, 150), CTX);
    expect(a.more).toMatch(/^To finish the period on target: average \d+ min of talk time on connected calls per remaining working day \(.+ more by Thu, Dec 31, 11 working days left counting today\)\.$/);
  });

  it("on a day off the plan counts only the working days still to come", () => {
    const d = week(30, { workDays: 10, periodWorkDays: 22, periodEndKey: "2026-12-31", todayIsWorkDay: false, nextWorkDayKey: "2026-12-21" });
    const a = adviseCircle(scored("outbound_calls", d, 15, 20), CTX);
    expect(a.more).toContain("12 working days left).");
  });

  it("the promised amount really turns the circle green, and one less doesn't", () => {
    const def = SCORE_METRIC_DEFS.talk_time;
    // 228 minutes in 10 days = 114 a week (1.9 h); target 2 h. Judged to one decimal of an hour.
    const d = week(228, { workDays: 10, periodWorkDays: 10 });
    const a = adviseCircle(scored("talk_time", d, 114, 120), CTX);
    expect(a.needed).toBe(6);
    expect(a.action).toBe("Add 6 min of talk time on connected calls today to earn this point.");
    expect(attainmentOf(def, (228 + 6) / 2, 120)).toBeGreaterThanOrEqual(1);
    expect(attainmentOf(def, (228 + 5) / 2, 120)).toBeLessThan(1);
  });

  it("a period that has ended can't change", () => {
    const a = adviseCircle(scored("outbound_calls", week(19, { open: false }), 19, 20), CTX);
    expect(a.action).toBeNull();
    expect(a.final).toBe("This period has ended, so this result can't change.");
  });

  it("on a day off, counts to the end of the next working day", () => {
    const d = week(16, { workDays: 4, periodWorkDays: 5, todayIsWorkDay: false, nextWorkDayKey: "2026-12-21" });
    const a = adviseCircle(scored("outbound_calls", d, 20, 20), CTX);
    expect(a.state).toBe("met");
    const short = week(14, { workDays: 4, periodWorkDays: 10, todayIsWorkDay: false, nextWorkDayKey: "2026-12-21", periodEndKey: "2026-12-25" });
    const b = adviseCircle(scored("outbound_calls", short, 17.5, 20), CTX);
    // 5 working days with Monday: 20 calls needed, 14 made.
    expect(b.action).toBe("Make 6 more outbound calls by the end of Mon, Dec 21 to earn this point.");
  });

  it("above target: met, with the actual number uncapped", () => {
    const a = adviseCircle(scored("outbound_calls", week(24), 24, 20), CTX);
    expect(a.state).toBe("met");
    expect(a.lines[0].value).toBe("24 calls");
    expect(a.action).toBeNull();
  });
});

describe("what earns a point: rates", () => {
  const rate = (num: number, den: number, open = true, pending = { won: 0, lost: 0, open: 0 }): MeasureDetail => ({ kind: "rate", num, den, pending, open });

  it("just below a percentage threshold: says how many in a row", () => {
    // 32 of 55 = 58.2%; 35 of 58 = 60.3%.
    const m = scored("first_contact", rate(32, 55), (32 / 55) * 100, 60);
    const a = adviseCircle(m, CTX);
    expect(a.lines[0]).toEqual({ label: "Actual", value: "58.2%", sub: "32 of 55 leads contacted on time" });
    expect(a.lines[2]).toEqual({ label: "Gap", value: "1.8 percentage points" });
    expect(a.action).toBe("Contact each of the next 3 new leads on time to earn this point.");
    expect(a.needed).toBe(3);
  });

  it("uses records still open first, with the changing denominator", () => {
    // 32 of 55, 3 leads still within the deadline: they join the 55, so all 3 are needed (35 of 58).
    const a = adviseCircle(scored("first_contact", rate(32, 55, true, { won: 0, lost: 0, open: 3 }), (32 / 55) * 100, 60), CTX);
    expect(a.action).toBe("Contact 3 of the 3 new leads still within their deadline to earn this point.");
    // With 6 open, 4 of them are enough (36 of 61 = 59.0% is not; 37 of 61 = 60.7%).
    const b = adviseCircle(scored("first_contact", rate(32, 55, true, { won: 0, lost: 0, open: 6 }), (32 / 55) * 100, 60), CTX);
    expect(b.action).toBe("Contact 5 of the 6 new leads still within their deadline to earn this point.");
  });

  it("follow-up: quotes already followed up count once their windows close", () => {
    // 85 of 100 judged; 10 more already followed up and waiting: 95 of 110 = 86.4%, still short; 5 open.
    const d = rate(85, 100, true, { won: 10, lost: 0, open: 5 });
    const a = adviseCircle(scored("follow_up", d, 85, 90), CTX);
    // (95 + 5) / 115 = 87%: all 5 aren't enough, so new quotes are needed too.
    expect(a.action).toMatch(/^Follow up on all 5 quotes with an open window, then on time on each of the next \d+ new quotes\.$/);
  });

  it("a closed period or judged quotes can't change", () => {
    expect(adviseCircle(scored("first_contact", rate(20, 40, false), 50, 60), CTX).final).toBe("This period has ended, so this result can't change.");
    const lagged = adviseCircle(scored("follow_up", rate(80, 100, false), 80, 90, { judgedLabel: "Quotes sent Nov 14 – Nov 28, 2026" }), CTX);
    expect(lagged.final).toBe("This judges quotes sent Nov 14 – Nov 28, 2026, whose windows have closed, so it can't change now. Work on newer quotes counts as they are judged.");
  });

  it("never promises 100% after a miss", () => {
    const a = adviseCircle(scored("follow_up", rate(9, 10), 90, 100), CTX);
    expect(a.action).toBeNull();
    expect(a.final).toBe("After a miss in this period, 100% can't be reached.");
  });

  it("talk before quote: the next customers need a conversation first", () => {
    // 4 of 10 = 40% vs 45%: 1 more gives 5 of 11 = 45.5%.
    const a = adviseCircle(scored("talk_before_quote", rate(4, 10), 40, 45), CTX);
    expect(a.action).toBe("Talk with the next customer before sending their quote to earn this point.");
  });

  it("win rate: wins needed among mature quotes still open", () => {
    const d: MeasureDetail = { kind: "wins", won: 6, den: 50, stillOpen: 4 };
    const a = adviseCircle(scored("win_rate", d, 12, 15), CTX);
    // 8 of 50 = 16%.
    expect(a.action).toBe("Win 2 of the 4 mature quotes still open to earn this point.");
    const none = adviseCircle(scored("win_rate", { kind: "wins", won: 6, den: 50, stillOpen: 1 }, 12, 15), CTX);
    expect(none.action).toBeNull();
    expect(none.final).toBe("Even winning all 1 open quote would make it 14%, so the target can't be reached with these quotes.");
  });

  it("explains a gray circle without counting it as a miss", () => {
    const m = scored("first_contact", rate(3, 6), 50, 60, { sample: 6, minimum: 10 });
    expect(m.point).toBeNull();
    expect(m.color).toBe("gray");
    const a = adviseCircle(m, CTX);
    expect(a.state).toBe("excluded");
    expect(a.note).toBe("Not counted: too few records to judge fairly (6 of the 10 leads needed).");
    expect(a.lines.find((l) => l.label === "Points earned")?.value).toBe("Not counted");
    expect(a.lines.find((l) => l.label === "Actual")?.value).toBe("50%");
  });
});

describe("what earns a point: quotes created", () => {
  it("counts against the goal prorated to today, and the whole period", () => {
    const d: MeasureDetail = { kind: "volume", total: 18, open: true, periodEndKey: "2026-12-31" };
    const a = adviseCircle(scored("quotes_created", d, 18, 22.6, {}, 30), CTX);
    expect(a.lines[1]).toEqual({ label: "Target", value: "22.6 by today (30 for the period)" });
    expect(a.action).toBe("Create 5 more quotes today to earn this point.");
    expect(a.more).toBe("12 more quotes by Thu, Dec 31 reaches the goal for the whole period.");
  });
});
