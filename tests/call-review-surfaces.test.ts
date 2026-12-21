import { describe, expect, it, vi } from "vitest";
import type { Viewer } from "@/lib/auth/permissions";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import { SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import { agedOutReason, type ChecklistOutcome } from "@/lib/data/checklist-types";
import type { Activity } from "@/lib/domain/types";
import { talkMinutesSpan } from "@/lib/metrics/calls";
import { CALL_LOG_READINGS } from "@/lib/metrics/common";
import { CALL_LOGS_UNCLEAR_NOTE, type MetricContext } from "@/lib/metrics/context";
import { talkHoursRangeFact } from "@/lib/metrics/scorecard";
import type { TargetRecord } from "@/lib/metrics/targets";
import { factLine } from "@/lib/services/scorecard";
import { REP_A, REP_B, call, ctx, et, lead, opp, rep } from "./helpers";

/**
 * What the scorecard surfaces and the exports actually print for call-log
 * ranges: the scorecard row, the biggest gaps, the metric page, the rep
 * report and the metric detail report, read through the services.
 *
 * Every record, rule and target here is made up, and the loader only ever
 * returns the made-up world: it, the database store and the shared copy fail
 * if anything reaches for them.
 */

const state = vi.hoisted(() => {
  const deny = (name: string) => (..._a: unknown[]) => {
    throw new Error(`test: ${name} reached for real data`);
  };
  const denyAll = (name: string) => new Proxy({}, { get: (_t, k) => (k === "then" ? undefined : deny(`${name}.${String(k)}`)()) });
  return { w: null as unknown, deny, denyAll };
});
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: state.deny("next/server after") }));
vi.mock("@/lib/services/world", () => ({
  loadWorld: async () => state.w ?? state.deny("loadWorld")(),
  clearDatasetCache: state.deny("clearDatasetCache"),
  forgetChecklistOutcomes: state.deny("forgetChecklistOutcomes"),
  noteChecklistReconciled: state.deny("noteChecklistReconciled"),
  warmDatasetCache: state.deny("warmDatasetCache"),
}));
vi.mock("@/lib/data", () => ({ getRepository: state.deny("getRepository"), ConfigurationError: class extends Error {} }));
vi.mock("@/lib/data/supabase/snapshot-store", () => ({
  SNAPSHOT: state.denyAll("SNAPSHOT"),
  readSharedMeta: state.deny("readSharedMeta"),
  readSharedCopy: state.deny("readSharedCopy"),
  writeSharedCopy: state.deny("writeSharedCopy"),
}));
vi.mock("@/lib/data/supabase/supabase-repository", () => ({
  ACTIVITY: state.denyAll("ACTIVITY"),
  SupabaseRepository: class {
    constructor() {
      state.deny("SupabaseRepository")();
    }
  },
}));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: state.deny("supabaseAdmin") }));

const { getRepScorecard, getMetricScores } = await import("@/lib/services/scorecard");
const { getRepDashboard } = await import("@/lib/services/dashboard");
const { getMetricDetail } = await import("@/lib/services/metric-detail");
const { buildReport, reportToCsv } = await import("@/lib/services/reports");

const admin: Viewer = { userId: "u1", email: null, name: "Admin", role: "admin", repId: null };
const ROSTER = [rep(REP_A, "Rep A"), rep(REP_B, "Rep B")];
const NAME = new Map(ROSTER.map((r) => [r.id, r.name]));
const asOf = et("2026-12-18", "16:00");
const SP = { range: "this_week" };
const at = (day: string, hm: string, s = 0) => new Date(et(day, hm).getTime() + s * 1000);
/** These categories count, so cells are judged and can be among the biggest gaps. */
const RULES = {
  minSampleSize: 1,
  actionChecklistStart: "2026-12-01",
  scorecard: { ...DEFAULT_BUSINESS_RULES.scorecard, scoredMetrics: ["talk_time", "outbound_calls", "action_items", "follow_up"] },
};
const target = (measure: TargetRecord["measure"], value: number): TargetRecord => ({
  id: `t-${measure}`, measure, scope: "company", scopeId: null, kind: "target", status: "approved", value,
  effectiveFrom: "2026-01-01", effectiveTo: null, source: "test", notes: null, createdAt: "2026-01-01T00:00:00.000Z", createdBy: null,
});
const TARGETS = [target("talk_minutes_per_week", 117), target("outbound_calls_per_week", 19), target("action_items_done_pct", 83)];
/** Any use of the store fails: everything must come from the world below. */
const repo = new Proxy({ mode: "demo" } as Record<string, unknown>, {
  get: (t, k) => (k in t ? t[k as string] : k === "then" ? undefined : state.deny(`repo.${String(k)}`)),
});

function use(c: MetricContext): MetricContext {
  state.w = { repo, asOf, rules: c.rules, allReps: ROSTER, targets: TARGETS, sync: { sources: [], lastSuccessfulSync: null, anyStale: false }, ctx: c, isDemo: true, figuresAt: null, figuresBehind: false };
  return c;
}
const world = (activities: Activity[], more: { checklist?: ChecklistOutcome[]; opportunities?: ReturnType<typeof opp>[]; leads?: ReturnType<typeof lead>[] } = {}) =>
  use({ ...ctx({ activities, opportunities: more.opportunities ?? [], leads: more.leads ?? [] }, asOf, RULES, ROSTER), checklist: more.checklist ?? [] });

/** Anything else a test call needs (a quote it is logged on). */
type Extra = Partial<Omit<Activity, "direction">>;
/** One answered call of `seconds`, logged twice (copies, or two legs: the data can't tell). */
const pairOf = (owner: string, id: string, key: string, phone: string, seconds: number, extra: Extra = {}): Activity[] => {
  const one = call({ id: `${id}1`, ownerId: owner, direction: "outbound", occurredAt: at("2026-12-16", "12:00"), callKey: key, result: "connected", durationSeconds: seconds, phoneNumber: phone, ...extra });
  return [one, { ...one, id: `${id}2` }];
};
const pair = (seconds: number, extra: Extra = {}) => pairOf(REP_A, "00T0000000V001", "S-V1", "2155550701", seconds, extra);
const plain = (id: string, seconds: number, extra: Extra = {}): Activity =>
  call({ id, ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-15", "10:00"), callKey: `S-${id}`, result: "connected", durationSeconds: seconds, phoneNumber: "2155550702", ...extra });

type Key = "talk_time" | "outbound_calls" | "action_items";
/** The line behind one category for one rep, on each surface that prints it. */
async function lines(repId: string, key: Key) {
  const label = SCORE_METRIC_DEFS[key].label;
  const rs = await getRepScorecard(admin, repId, SP);
  const ms = await getMetricScores(admin, key, SP);
  const repReport = await buildReport(admin, "individual_rep", { ...SP, rep: repId });
  const metricReport = await buildReport(admin, `metric_${key}`, SP);
  return {
    scorecard: rs.metrics.find((m) => m.key === key)!.facts,
    biggestGap: rs.opportunities.find((o) => o.key === key)?.facts ?? null,
    metricPage: ms.reps.find((r) => r.repId === repId)!.facts,
    repExport: repReport.sections.find((s) => s.title.startsWith("Scorecard"))!.rows.find((r) => r[0] === label)![6],
    metricExport: metricReport.sections[0].rows.find((r) => r[0] === NAME.get(repId))![5],
  };
}
const everywhere = (line: string, gap: string | null = line) => ({ scorecard: line, biggestGap: gap, metricPage: line, repExport: line, metricExport: line });
const callsNote = async (repId: string) => (await getRepDashboard(admin, repId, SP)).charts.callsCoverageNote ?? "";

describe("talk under 3 minutes under both readings (0.0 hours either way): whole minutes, on every surface", () => {
  it.each([
    [60, "1 to 2 talk minutes by how some call logs are read (the data can't tell)", "1 to 2 talk minutes"],
    [40, "1 talk minute either way by how some call logs are read (under a minute apart; the data can't tell)", "about 1 talk minute either way (under a minute apart)"],
    [10, "0 talk minutes either way by how some call logs are read (both readings under half a minute; the data can't tell)", "under a minute of talk either way"],
  ])("a %i s call logged twice: '%s', and the Calls note says '%s'", async (seconds, line, noteWords) => {
    world(pair(seconds));
    expect(await lines(REP_A, "talk_time")).toEqual(everywhere(line));
    expect(await callsNote(REP_A)).toContain(`Any reading gives 1 to 2 outbound, ${noteWords};`);
  });

  it("the minutes always agree with the Calls note's, from 0 s to just under 3 minutes", () => {
    for (let low = 0; low < 180; low += 7) {
      for (let high = low + 1; high < 180; high += 11) {
        const line = factLine(talkHoursRangeFact(low, high));
        const note = talkMinutesSpan(low, high);
        const range = note.match(/^(\d+) to (\d+) talk minutes$/);
        const about = note.match(/^about (\d+) talk minutes? either way/);
        if (range) expect(line).toBe(`${range[1]} to ${range[2]} talk minutes by how some call logs are read (the data can't tell)`);
        else if (about) expect(line.startsWith(`${about[1]} talk ${about[1] === "1" ? "minute" : "minutes"} either way`)).toBe(true);
        else expect([note, line.startsWith("0 talk minutes either way")]).toEqual(["under a minute of talk either way", true]);
      }
    }
  });
});

describe("ranges that were already shown, and the controls: unchanged", () => {
  it.each([
    ["2.5 or 5 minutes (from 0 hours)", pair(150), "0 to 0.1 hours by how some call logs are read (the data can't tell)"],
    [
      "60.5 or 61 minutes (the same tenth of an hour)",
      [plain("00T0000000V011", 3600), ...pair(30)],
      "1 hour on connected calls in 5 working days, which averages 1.0 hours a week; 1 hour either way by how some call logs are read (under 6 minutes apart; the data can't tell)",
    ],
    [
      "6.7 or 13.3 minutes",
      pair(400),
      "0.1 hours on connected calls in 5 working days, which averages 0.1 hours a week; 0.1 to 0.2 hours by how some call logs are read (the data can't tell)",
    ],
  ])("%s", async (_name, activities, line) => {
    world(activities);
    expect(await lines(REP_A, "talk_time")).toEqual(everywhere(line));
  });

  it("controls: no calls, and one plain 60 s call, show no talk line and no reading anywhere", async () => {
    for (const activities of [[], [plain("00T0000000V012", 60)]]) {
      world(activities);
      expect(await lines(REP_A, "talk_time")).toEqual(everywhere(""));
      expect(await callsNote(REP_A)).not.toContain("Any reading");
    }
  });

  it("control: target met (3 hours, with 2.5 or 5 minutes more) is not among the biggest gaps; its line is the same elsewhere", async () => {
    world([plain("00T0000000V013", 10800), ...pair(150)]);
    expect(await lines(REP_A, "talk_time")).toEqual(
      everywhere("3 hours on connected calls in 5 working days, which averages 3.0 hours a week; 3 to 3.1 hours by how some call logs are read (the data can't tell)", null),
    );
  });
});

describe("each rep's line is their own, not the team's", () => {
  it("Rep A 1 or 2 minutes, Rep B 6.7 or 13.3: each line gives that rep's range; the Talk time page's team note gives the team's", async () => {
    world([...pair(60), ...pairOf(REP_B, "00T0000000V002", "S-V2", "2155550703", 400)]);
    expect(await lines(REP_A, "talk_time")).toEqual(everywhere("1 to 2 talk minutes by how some call logs are read (the data can't tell)"));
    expect(await lines(REP_B, "talk_time")).toEqual(
      everywhere("0.1 hours on connected calls in 5 working days, which averages 0.1 hours a week; 0.1 to 0.2 hours by how some call logs are read (the data can't tell)"),
    );
    expect((await getMetricDetail(admin, "calls", SP)).card.notes.join(" ")).toContain("Any reading gives 2 to 4 outbound, 8 to 15 talk minutes;");
    expect((await getMetricDetail(admin, "calls", { ...SP, rep: REP_A })).card.notes.join(" ")).toContain("Any reading gives 1 to 2 outbound, 1 to 2 talk minutes;");
  });
});

describe("a detail export says what a rep's '*' means", () => {
  const CALLS_STAR = `* Provisional for this rep: some call logs can be read more than one way (${CALL_LOG_READINGS}), and the data can't tell which, so this rep's call figures could differ.`;
  const byRep = async (key: string) => {
    const r = await buildReport(admin, key, SP);
    const s = r.sections.find((x) => x.title === "By representative")!;
    return { starred: s.rows.filter((x) => String(x[0]).endsWith(" *")).map((x) => x[0]), note: s.note ?? null, csv: reportToCsv(r) };
  };

  it("calls (Talk time and Outbound calls detail): Rep A marked, the section explains it, in the file too", async () => {
    world(pair(60));
    for (const key of ["metric_talk_time", "metric_outbound_calls"]) {
      const s = await byRep(key);
      expect(s).toMatchObject({ starred: ["Rep A *"], note: CALLS_STAR });
      expect(s.csv).toContain("Provisional for this rep: some call logs can be read more than one way");
    }
  });

  it("First contact detail: Rep A's missed leg beside Rep A's answered leg marks Rep A, explained with the records note", async () => {
    const L = "00Q0000000V0001";
    world(
      [
        call({ id: "00T0000000V0031", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "10:00"), callKey: "S-V3", result: "missed", durationSeconds: 0, leadId: L, phoneNumber: "2155550704" }),
        call({ id: "00T0000000V0032", ownerId: REP_A, direction: "outbound", occurredAt: at("2026-12-16", "10:00", 2), callKey: "S-V3", result: "connected", durationSeconds: 200, leadId: L, phoneNumber: "2155550704" }),
      ],
      { leads: [lead({ id: L, ownerId: REP_A, createdAt: at("2026-12-16", "09:00"), phones: ["2155550704"] })] },
    );
    expect(await byRep("metric_first_contact")).toMatchObject({ starred: ["Rep A *"], note: `* ${CALL_LOGS_UNCLEAR_NOTE}` });
  });

  it("controls: no '*', no note (a plain call; no calls)", async () => {
    for (const activities of [[plain("00T0000000V014", 60)], []]) {
      world(activities);
      for (const key of ["metric_talk_time", "metric_outbound_calls", "metric_first_contact"]) {
        const s = await byRep(key);
        expect([s.starred, s.note]).toEqual([[], null]);
        expect(s.csv).not.toContain("* Provisional");
      }
    }
  });
});

describe("Action items done: screens show three facts with a count, exports every fact, and the range always; one item reads as one", () => {
  const O = "006000000000V001";
  let n = 0;
  const item = (p: Partial<ChecklistOutcome> & { due: string }): ChecklistOutcome => {
    const { due, ...rest } = p;
    const key = `v-item-${++n}`;
    return {
      key, repId: REP_A, action: "follow_up", recordType: "Task", recordId: key,
      dueAt: et(due, "17:00").toISOString(), firstSeenAt: et(due, "08:00").toISOString(),
      state: "open", verification: null, review: null, snoozeUntil: null, closedReason: null, evidenceKind: null, completedAt: null, closedAt: null,
      ...rest,
    };
  };
  /** Past its deadline, deadline ahead, explained and waiting, taken off as too old. */
  const four = () => [
    item({ due: "2026-12-15" }),
    item({ due: "2026-12-18" }),
    item({ due: "2026-12-16", state: "done", verification: "manual", review: "pending", completedAt: at("2026-12-16", "12:00").toISOString() }),
    item({ due: "2026-12-16", state: "closed", closedReason: agedOutReason(30), closedAt: at("2026-12-17", "06:00").toISOString() }),
  ];
  const onQuote = () => item({ due: "2026-12-17", recordType: "Opportunity", recordId: O });
  const quote = () => [opp({ id: O, ownerId: REP_A, createdAt: at("2026-12-01", "09:00") })];
  const FIRST3 = "2 action items past their deadline, not done; 1 action item not done yet, deadline still ahead; 1 explained action item waiting for approval";
  const AGED = "1 action item taken off the list as too old";
  const RANGE = "1 action item could count differently by how some call logs are read (the data can't tell): every reading gives between 0% and 20%";

  it("with a range (the quote's call logged twice): screens keep the range after three facts; exports list all four, then the range", async () => {
    world(pair(150, { opportunityId: O }), { opportunities: quote(), checklist: [...four(), onQuote()] });
    expect(await lines(REP_A, "action_items")).toEqual({
      scorecard: `${FIRST3}; ${RANGE}`,
      biggestGap: `${FIRST3}; ${RANGE}`,
      metricPage: `${FIRST3}; ${RANGE}`,
      repExport: `${FIRST3}; ${AGED}; ${RANGE}`,
      metricExport: `${FIRST3}; ${AGED}; ${RANGE}`,
    });
  });

  it("control, no range (the quote's call is one plain log): screens three facts, exports four", async () => {
    world([plain("00T0000000V015", 150, { opportunityId: O })], { opportunities: quote(), checklist: [...four(), onQuote()] });
    expect(await lines(REP_A, "action_items")).toEqual({ scorecard: FIRST3, biggestGap: FIRST3, metricPage: FIRST3, repExport: `${FIRST3}; ${AGED}`, metricExport: `${FIRST3}; ${AGED}` });
  });

  it("one item past its deadline reads in the singular", async () => {
    world([], { checklist: [item({ due: "2026-12-15" }), item({ due: "2026-12-18" })] });
    expect(await lines(REP_A, "action_items")).toEqual(everywhere("1 action item past its deadline, not done; 1 action item not done yet, deadline still ahead"));
  });
});
