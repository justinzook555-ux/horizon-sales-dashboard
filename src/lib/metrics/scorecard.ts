import { SCORE_METRICS, SCORE_METRIC_DEFS, isScoreMetricKey, scoreBand, type ScoreBand, type ScoreMetricDef, type ScoreMetricKey } from "@/lib/config/scorecard";
import { businessDaysInKeys, dateKeyInTz, firstOfMonthKey, isBusinessDay, lastOfMonthKey, nextBusinessDayKey } from "@/lib/time/calendar";
import { maxKey, minKey, monthsBetween, type DateRange } from "@/lib/time/ranges";
import { computeActionItems, periodWords } from "./action-items";
import { computeCalls } from "./calls";
import { cohortRange, judgedSpan } from "./cohort";
import { CALL_LOG_READINGS, type Scope } from "./common";
import type { MetricContext } from "./context";
import { clipToCallCoverage } from "./coverage";
import { computeFollowUp, quoteJudgedUnderEveryReading } from "./follow-up";
import { computeSpeedToContact, leadJudgedUnderEveryReading } from "./speed-to-contact";
import { computeTalkBeforeQuote } from "./talk-before-quote";
import { resolveTarget, type TargetRecord, type TargetScope } from "./targets";
import { computeWinRate } from "./win-rate";

/**
 * THE scorecard. Every page, report and export that shows a score gets it
 * from here, so they always agree.
 *
 * - Eight categories, one point each per rep. Meeting or beating the rep's
 *   own target earns the point (✓); anything less earns nothing (✗).
 *   Beating one target never makes up for missing another.
 * - A category is only scored when management has marked its data verified,
 *   an approved target applies, there is data, and the sample is big enough.
 *   Otherwise it is gray, with the reason, and left out of the possible
 *   points; it is never counted as a failure.
 * - A rep's score is points earned ÷ categories scored. The team score is all
 *   points earned ÷ all points possible across the scored categories.
 * - Monthly volume targets (quotes, dollars) are prorated by the working days
 *   elapsed in the period. Weekly targets are compared with the rep's average
 *   week. Rates and averages are compared as they are.
 * - Quote measures keep their maturity windows: if the selected dates are too
 *   recent, the most recent mature quotes are judged instead (as before).
 */

/**
 * Category results are pass/fail: green (met) or red (missed); gray when not
 * scored. Yellow is only used for an overall score in the middle band.
 */
export type ScoreColor = "green" | "yellow" | "red" | "gray";

/** Why a category is not scored. Never a failure, never in the possible points. */
export type UnscoredReason = "not_verified" | "no_target" | "target_not_approved" | "no_data" | "too_few" | "call_logs_unclear";

/** Short label, for cells and pills. */
export const UNSCORED_LABEL: Record<UnscoredReason, string> = {
  not_verified: "Not verified",
  no_target: "No target",
  target_not_approved: "Target not approved",
  no_data: "Missing data",
  too_few: "Too few records",
  call_logs_unclear: "Call logs unclear",
};

/** One sentence, for tooltips and notes. */
export const UNSCORED_HELP: Record<UnscoredReason, string> = {
  not_verified: "Not counted yet: management hasn't verified the data behind this category.",
  no_target: "Not counted: no target is set.",
  target_not_approved: "Not counted: the target is proposed but not approved yet.",
  no_data: "Not counted: no records for this period.",
  too_few: "Not counted: too few records to judge fairly.",
  call_logs_unclear: `Not counted: some call logs can be read more than one way (${CALL_LOG_READINGS}), and the result depends on which.`,
};

/** A supporting count from the underlying records, e.g. 12 "quotes missed the day-7 follow-up". */
export interface Fact {
  count: number;
  text: string;
  /** A range by how call logs are read (count is its low end): shown even when the low end is 0, and never left out to keep a line short. */
  range?: true;
}

export interface Measured {
  /** In the metric's stored unit (talk time in minutes per week). */
  value: number | null;
  /** Records behind the value. */
  sample: number;
  /** Records needed before it can be judged (0 = no minimum). */
  minimum: number;
  /** False when no source data exists for the period (e.g. before call logs began). */
  available: boolean;
  /** Set when quote measures were judged on an earlier, mature cohort. */
  cohortLabel: string | null;
  /**
   * Quote categories only: the first-sent dates of the quotes actually judged
   * ("Quotes sent Nov 14 – Nov 28, 2026"), which can differ from the selected
   * dates because recent quotes are still open.
   */
  judgedLabel: string | null;
  facts: Fact[];
  /** The counts behind the value, for explaining it and what would change it (lib/metrics/score-advice.ts). */
  detail: MeasureDetail | null;
  /**
   * The lowest and highest value any plausible reading of this period's call
   * logs could give (one call logged twice or separate calls; a missed leg
   * answered elsewhere or not), when they differ. Call counts: each call adds
   * between its lowest and highest amount independently, so every mix of
   * readings lies between them. Rates (first contact, follow-up, action
   * items, talk before quote): see rateBounds; fewestItems is the fewest rows
   * any reading judges. The circle is judged on the value shown either way
   * (see judge); its hover says when the ends disagree.
   * Undefined or null otherwise.
   */
  bounds?: { low: number | null; high: number | null; fewestItems?: number } | null;
  /**
   * A record this value judges could gain or lose call evidence depending on
   * how uncertain call logs are read, and no bound is claimed. Judged on the
   * value shown; its hover says another reading could differ.
   */
  callLogsUnclear?: boolean;
}

/**
 * The result could differ by how uncertain call logs are read (see Measured).
 * It no longer keeps a circle from being judged (see judge): it decides
 * whether the circle's hover says another reading could give a different result.
 */
export function readingsDisagree(def: ScoreMetricDef, m: Measured, target: number | null): boolean {
  if (m.callLogsUnclear) return true;
  if (!m.bounds) return false;
  // Too few to judge under some reading.
  if (m.bounds.fewestItems !== undefined && m.bounds.fewestItems < m.minimum) return true;
  // Higher is better for every count scored this way, so attainment only rises from low to high.
  const met = (v: number | null) => (attainmentOf(def, v, target) ?? 0) >= 1;
  return met(m.bounds.low) !== met(m.bounds.high);
}

/**
 * The lowest and highest rate (0-100) any reading of uncertain call logs
 * could give, from the rows a rate judges, or null when no row is uncertain.
 *
 * A row touched by uncertain call logs (a lead, quote or customer whose call
 * evidence could differ by reading) could, under some reading, be judged and
 * pass, be judged and fail, or not be judged yet (a lead not reached whose
 * deadline is still ahead; a quote whose windows are still open). Every other
 * row is judged the same under every reading, and which rows a rate looks at
 * (created or quoted in the period, the rep, the product line) never depends
 * on calls. Adding a failing row never raises a rate and adding a passing row
 * never lowers it, so no reading goes below every uncertain row judged and
 * failed, or above every uncertain row judged and passed. The fewest rows
 * judged is the certain ones plus the uncertain ones every reading judges
 * (judgedAnyway: every quote, for talk before quote; see
 * leadJudgedUnderEveryReading and quoteJudgedUnderEveryReading).
 */
export function rateBounds<T>(
  rows: readonly T[],
  judged: (r: T) => boolean,
  passed: (r: T) => boolean,
  uncertain: (r: T) => boolean,
  judgedAnyway: (r: T) => boolean = () => false,
): { low: number | null; high: number | null; fewestItems: number; uncertainItems: number } | null {
  let pass = 0;
  let den = 0;
  let u = 0;
  let sure = 0;
  for (const r of rows) {
    if (uncertain(r)) {
      u++;
      if (judgedAnyway(r)) sure++;
    } else if (judged(r)) {
      den++;
      if (passed(r)) pass++;
    }
  }
  if (!u) return null;
  const most = den + u;
  return { low: (pass / most) * 100, high: ((pass + u) / most) * 100, fewestItems: den + sure, uncertainItems: u };
}

/**
 * The talk-time range as a fact, in hours to a tenth. Two figures that round to the same tenth are under
 * 6 minutes apart: said so, rather than "1.6 to 1.6 hours". Both under 3 minutes (0.0 hours either way):
 * in whole minutes instead ("1 to 2 talk minutes"), the same figures as the Calls note.
 */
export function talkHoursRangeFact(lowSeconds: number, highSeconds: number): Fact {
  const low = Math.round(lowSeconds / 360) / 10;
  const high = Math.round(highSeconds / 360) / 10;
  // Both under 3 minutes: no range at a tenth of an hour ("0 hours either way" would mislead), so the range
  // is given in whole minutes, rounded as the Calls note rounds them (talkMinutesSpan in calls.ts).
  if (low === high && low === 0) {
    const lowMin = Math.round(lowSeconds / 60);
    const highMin = Math.round(highSeconds / 60);
    if (lowMin !== highMin) return { count: lowMin, text: `to ${highMin} talk minutes by how some call logs are read (the data can't tell)`, range: true };
    return lowMin === 0
      ? { count: 0, text: "talk minutes either way by how some call logs are read (both readings under half a minute; the data can't tell)", range: true }
      : { count: lowMin, text: "talk minutes either way by how some call logs are read (under a minute apart; the data can't tell)", range: true };
  }
  return low !== high
    ? { count: low, text: `to ${high} hours by how some call logs are read (the data can't tell)`, range: true }
    : { count: low, text: "hours either way by how some call logs are read (under 6 minutes apart; the data can't tell)", range: true };
}

/** A fact for a rate scored from a range: how many rows could count differently, and the range (widened to whole percents). */
function rangeFact(b: { low: number | null; high: number | null; uncertainItems: number } | null, rows: string): Fact[] {
  if (!b || b.low === null || b.high === null) return [];
  return [
    {
      count: b.uncertainItems,
      text: `${rows} could count differently by how some call logs are read (the data can't tell): every reading gives between ${Math.floor(b.low + 1e-9)}% and ${Math.ceil(b.high - 1e-9)}%`,
      range: true,
    },
  ];
}

/** The period's Action Center list, for "Action items done" (see lib/metrics/action-items.ts). */
export interface ActionItemList {
  /** Not done: past the deadline. */
  overdue: number;
  /** Not done: deadline still ahead. */
  dueLater: number;
  /** Explained, waiting for approval. */
  awaitingReview: number;
  /** Taken off the list as too old. */
  agedOut: number;
  /** Items due before the period, still on the list when it began. */
  carriedIn: number;
  /** The period after "due": "today", "this week", "from Dec 1 – Dec 31, 2026". */
  period: string;
}

/**
 * The counts behind a measured value.
 * - weekly: total (calls, or talk minutes) over working days elapsed; the
 *   weekly figure is total ÷ (workDays ÷ 5).
 * - rate: num of den judged. Pending records are in the period but not
 *   judged yet: some are already sure to pass (won) or fail (lost), the rest
 *   (open) can still go either way. `open` is whether new records can still
 *   join the judged set (the period, or the judged quotes, reach today).
 * - wins: quotes won of the mature quotes judged; stillOpen can still be won.
 * - volume: a count against a goal prorated to today.
 */
export type MeasureDetail =
  | {
      kind: "weekly";
      total: number;
      workDays: number;
      /** Working days in the whole selected period (with call data). */
      periodWorkDays: number;
      open: boolean;
      periodEndKey: string;
      todayIsWorkDay: boolean;
      /** The next working day inside the period, when today isn't one. */
      nextWorkDayKey: string | null;
    }
  | {
      kind: "rate";
      num: number;
      den: number;
      pending: { won: number; lost: number; open: number };
      open: boolean;
      /** Action items done only: what is on the period's list besides the done items. */
      list?: ActionItemList;
    }
  | { kind: "wins"; won: number; den: number; stillOpen: number }
  | { kind: "volume"; total: number; open: boolean; periodEndKey: string };

export interface MetricScore extends Measured {
  key: ScoreMetricKey;
  /** Target for this period (prorated where it applies). */
  target: number | null;
  /** Where the target came from. */
  targetScope: TargetScope | null;
  /** Monthly volumes: the goal for the whole selected period (not prorated to today). */
  periodTarget: number | null;
  /** actual ÷ target. */
  attainment: number | null;
  color: ScoreColor;
  /** 1 met, 0 missed, null unscored. */
  point: 0 | 1 | null;
  reason: UnscoredReason | null;
}

export interface RepScore {
  repId: string;
  name: string;
  productLines: string[];
  metrics: Record<ScoreMetricKey, MetricScore>;
  points: number;
  /** Metrics scored (the possible points). */
  eligible: number;
  /** points ÷ eligible × 100, or null when nothing is scored. */
  percent: number | null;
  band: ScoreBand | null;
  color: ScoreColor;
}

export interface CategoryScore {
  key: ScoreMetricKey;
  /** All records combined (team conversion rate / total), not an average of reps. */
  team: Measured;
  teamTarget: number | null;
  teamAttainment: number | null;
  teamColor: ScoreColor;
  /** Reps meeting target = points earned in this category. */
  repsMet: number;
  /** Reps scored = points possible in this category. */
  repsScored: number;
  /** Reps meeting goal ÷ reps scored × 100. */
  metPercent: number | null;
  /** Management has marked this category's data verified. */
  enabled: boolean;
  /** Why no rep could be scored (the most common reason), or null when someone was. */
  reason: UnscoredReason | null;
}

export interface Scorecard {
  range: DateRange;
  /** Categories counting toward the score (verified, and at least one salesperson scored), in scorecard order. */
  active: ScoreMetricKey[];
  reps: RepScore[];
  categories: Record<ScoreMetricKey, CategoryScore>;
  team: {
    points: number;
    eligible: number;
    /** Reps × active categories: every point that could be counted. */
    possible: number;
    percent: number | null;
    band: ScoreBand | null;
    target: number;
    color: ScoreColor;
    /** Points still needed to reach the team goal. */
    needed: number;
  };
}

export interface ScorecardOptions {
  repIds: string[];
  productLine: string | null;
  range: DateRange;
}

// ---------------------------------------------------------------------------
// Measuring
// ---------------------------------------------------------------------------

/**
 * The step from a total to the weekly figure that is scored, so the two
 * numbers on the page visibly agree: ", which averages 5.0 a week".
 */
function weeklyAverage(perWeek: number | null, repCount: number, unit = ""): string {
  if (perWeek === null) return "";
  return `, which averages ${perWeek.toFixed(1)}${unit} a week${repCount > 1 ? " per rep" : ""}`;
}

/** Measure all eight categories for a group of reps (one rep, or the team combined). */
export function measureScope(ctx: MetricContext, scope: Scope, range: DateRange): Record<ScoreMetricKey, Measured> {
  const minSample = ctx.rules.minSampleSize;
  const winCohortRange = cohortRange(ctx, range, "win_rate");
  const fuRange = cohortRange(ctx, range, "follow_up");
  const created = computeWinRate(ctx, scope, range);
  const win = winCohortRange.lagged ? computeWinRate(ctx, scope, winCohortRange.range) : created;
  const speed = computeSpeedToContact(ctx, scope, range);
  const fu = computeFollowUp(ctx, scope, fuRange.range);
  const items = computeActionItems(ctx, scope, range);
  const talk = computeTalkBeforeQuote(ctx, scope, range);
  const calls = computeCalls(ctx, scope, range);
  // The fewest and the most calls any plausible reading counts (see CallsResult.bounds).
  const cb = calls.bounds;
  const between = (low: number | null, high: number | null) => (low === high ? null : { low, high });
  // Rate categories: when a record they judge could gain or lose call evidence by how uncertain
  // call logs are read, scored only if the lowest and highest rate any reading gives agree (see rateBounds).
  const unclearRow = (r: { callLogsUnclear: boolean }) => r.callLogsUnclear;
  // Uncertain rows every reading still judges count toward the fewest judged; every quote is judged for talk before quote.
  const speedBounds = rateBounds(speed.rows, (r) => r.status !== "pending", (r) => r.status === "same_day", unclearRow, (r) => leadJudgedUnderEveryReading(ctx, r));
  const fuBounds = rateBounds(fu.rows, (r) => r.passed !== null, (r) => r.passed === true, unclearRow, (r) => quoteJudgedUnderEveryReading(ctx, r));
  const talkBounds = rateBounds(talk.rows, () => true, (r) => r.talked, unclearRow, () => true);
  const lag = (c: { lagged: boolean; range: DateRange }) => (c.lagged ? c.range.label : null);
  const judged = (rows: { firstQuoteAt: Date }[]) => judgedSpan(rows, ctx.rules.timezone);
  const callsOk = !calls.coverage.unavailable && calls.businessDays > 0;
  const talkOk = callsOk && !calls.resultMappingMissing;
  const tz = ctx.cal.timezone;
  const todayKey = dateKeyInTz(ctx.asOf, tz);
  const reaches = (r: DateRange) => r.endKey >= todayKey;

  // Weekly figures: the working days behind them, and the whole period's.
  const { effective } = clipToCallCoverage(ctx, range);
  const callStartKey = effective ? dateKeyInTz(effective.start, tz) : range.startKey;
  const periodWorkDays = effective && callStartKey <= range.endKey ? businessDaysInKeys(callStartKey, range.endKey, ctx.cal) : 0;
  const todayIsWorkDay = isBusinessDay(todayKey, ctx.cal);
  const next = nextBusinessDayKey(todayKey, ctx.cal);
  const weekly = (total: number): MeasureDetail => ({
    kind: "weekly",
    total,
    workDays: calls.businessDays,
    periodWorkDays,
    open: reaches(range),
    periodEndKey: range.endKey,
    todayIsWorkDay,
    nextWorkDayKey: !todayIsWorkDay && next <= range.endKey ? next : null,
  });

  // Follow-up quotes not judged yet: sure to pass, sure to fail, or still open.
  const fuPending = { won: 0, lost: 0, open: 0 };
  for (const r of fu.rows) {
    // Judged already, or every window closed without applying: not pending.
    if (r.passed !== null || r.milestones.every((m) => m.final)) continue;
    if (ctx.rules.followUpAnyWindowPasses) {
      if (r.milestones.some((m) => m.status === "completed")) fuPending.won++;
      else fuPending.open++;
    } else if (r.milestones.some((m) => m.status === "missed")) fuPending.lost++;
    else fuPending.open++;
  }

  // What lost the follow-up points: with "one window is enough", the quotes
  // that had no follow-up in any window; otherwise each window missed.
  const missedFacts: Fact[] = ctx.rules.followUpAnyWindowPasses
    ? [{ count: fu.passed.den - fu.passed.num, text: "quotes with no follow-up in any window" }].filter((f) => f.count > 0)
    : fu.milestones.filter((m) => m.missed > 0).map((m) => ({ count: m.missed, text: `missed "${m.label.toLowerCase()}"` }));

  return {
    quotes_created: {
      value: created.all.quoted,
      sample: created.all.quoted,
      minimum: 0,
      available: true,
      cohortLabel: null,
      judgedLabel: null,
      facts: [{ count: created.all.quoted, text: "quotes created" }],
      detail: { kind: "volume", total: created.all.quoted, open: reaches(range), periodEndKey: range.endKey },
    },
    win_rate: {
      value: win.countRate.value,
      sample: win.countRate.den,
      minimum: minSample,
      available: true,
      cohortLabel: lag(winCohortRange),
      judgedLabel: judged(win.rows.filter((r) => r.mature)),
      facts: [
        { count: win.mature.lost, text: "quotes lost" },
        { count: win.mature.open, text: "mature quotes still open" },
      ].filter((f) => f.count > 0),
      detail: { kind: "wins", won: win.mature.won, den: win.countRate.den, stillOpen: win.mature.open },
    },
    first_contact: {
      value: speed.sameDayRate.value,
      sample: speed.sameDayRate.den,
      minimum: minSample,
      available: !speed.coverage.unavailable,
      cohortLabel: null,
      judgedLabel: null,
      facts: [
        { count: speed.overdue, text: "leads with no recorded contact" },
        { count: speed.nextDay + speed.late, text: "leads contacted after their deadline" },
        ...rangeFact(speedBounds, "leads"),
      ].filter((f) => f.count > 0),
      detail: { kind: "rate", num: speed.sameDayRate.num, den: speed.sameDayRate.den, pending: { won: 0, lost: 0, open: speed.pending }, open: reaches(range) },
      callLogsUnclear: speed.callLogsUnclear && !speedBounds,
      bounds: speedBounds,
    },
    follow_up: {
      value: fu.passed.value,
      sample: fu.passed.den,
      minimum: minSample,
      available: !fu.coverage.unavailable,
      cohortLabel: lag(fuRange),
      judgedLabel: judged(fu.rows.filter((r) => r.passed !== null)),
      facts: [...missedFacts, ...rangeFact(fuBounds, "quotes")],
      detail: { kind: "rate", num: fu.passed.num, den: fu.passed.den, pending: fuPending, open: reaches(fuRange.range) },
      callLogsUnclear: fu.callLogsUnclear && !fuBounds,
      bounds: fuBounds,
    },
    action_items: {
      value: items.rate.value,
      sample: items.rate.den,
      minimum: minSample,
      available: items.available,
      cohortLabel: null,
      judgedLabel: null,
      facts: [
        { count: items.overdue, text: "action items past their deadline, not done" },
        { count: items.dueLater, text: "action items not done yet, deadline still ahead" },
        { count: items.awaitingReview, text: "explained action items waiting for approval" },
        { count: items.agedOut, text: "action items taken off the list as too old" },
        ...rangeFact(items.bounds, "action items"),
      ].filter((f) => f.count > 0),
      // Every item on the period's list is in the figure already: nothing is waiting to be judged.
      detail: {
        kind: "rate",
        num: items.rate.num,
        den: items.rate.den,
        pending: { won: 0, lost: 0, open: 0 },
        open: reaches(range),
        list: {
          overdue: items.overdue,
          dueLater: items.dueLater,
          awaitingReview: items.awaitingReview,
          agedOut: items.agedOut,
          carriedIn: items.carriedIn,
          period: periodWords(range),
        },
      },
      // Uncertain items: scored when the lowest and highest rate any reading gives agree (see ActionItemsResult.bounds).
      callLogsUnclear: items.callLogsUnclear && !items.bounds,
      bounds: items.bounds,
    },
    talk_before_quote: {
      value: talk.rate.value,
      sample: talk.rate.den,
      minimum: minSample,
      available: !talk.coverage.unavailable,
      cohortLabel: null,
      judgedLabel: null,
      facts: [
        ...(talk.withoutConversation > 0 ? [{ count: talk.withoutConversation, text: ctx.rules.talkBeforeQuoteOncePerCustomer ? "customers quoted without a conversation first" : "quotes sent without a conversation first" }] : []),
        ...rangeFact(talkBounds, ctx.rules.talkBeforeQuoteOncePerCustomer ? "customers" : "quotes"),
      ],
      detail: { kind: "rate", num: talk.rate.num, den: talk.rate.den, pending: { won: 0, lost: 0, open: 0 }, open: reaches(range) },
      callLogsUnclear: talk.callLogsUnclear && !talkBounds,
      bounds: talkBounds,
    },
    outbound_calls: {
      value: callsOk ? calls.perWeek.outbound : null,
      sample: callsOk ? calls.outbound : 0,
      minimum: 0,
      available: callsOk,
      cohortLabel: null,
      judgedLabel: null,
      facts: callsOk
        ? [
            { count: calls.outbound, text: `outbound calls in ${calls.businessDays} working days${weeklyAverage(calls.perWeek.outbound, calls.repCount)}` },
            ...(cb && cb.low.outbound !== cb.high.outbound
              ? [{ count: cb.low.outbound, text: `to ${cb.high.outbound} outbound calls by how some call logs are read (the data can't tell)`, range: true as const }]
              : []),
          ]
        : [],
      detail: callsOk && calls.repCount === 1 ? weekly(calls.outbound) : null,
      bounds: callsOk && cb ? between(cb.low.perWeek.outbound, cb.high.perWeek.outbound) : null,
    },
    talk_time: {
      value: talkOk ? calls.perWeek.talkMinutes : null,
      sample: talkOk ? calls.connected : 0,
      minimum: 0,
      available: talkOk,
      cohortLabel: null,
      judgedLabel: null,
      facts: talkOk
        ? [
            {
              count: Math.round(calls.talkSeconds / 360) / 10,
              text: `hours on connected calls in ${calls.businessDays} working days${weeklyAverage(calls.perWeek.talkMinutes === null ? null : calls.perWeek.talkMinutes / 60, calls.repCount, " hours")}`,
            },
            ...(cb && cb.low.talkSeconds !== cb.high.talkSeconds ? [talkHoursRangeFact(cb.low.talkSeconds, cb.high.talkSeconds)] : []),
          ]
        : [],
      detail: talkOk && calls.repCount === 1 ? weekly(calls.talkSeconds / 60) : null,
      bounds: talkOk && cb ? between(cb.low.perWeek.talkMinutes, cb.high.perWeek.talkMinutes) : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------

interface Subject {
  repId: string | null;
  productLine: string | null;
  repProductLines: string[];
}

/**
 * The target for one rep (or the team's own target) over the period.
 * Monthly volumes are prorated month by month by working days elapsed, using
 * the target in effect in each month; if any month has no target the period
 * has none.
 */
export interface PeriodTarget {
  value: number | null;
  scope: TargetScope | null;
  /** Every target record used is approved. Only approved targets score. */
  approved: boolean;
}

const NO_TARGET: PeriodTarget = { value: null, scope: null, approved: false };

export function targetForPeriod(
  ctx: MetricContext,
  targets: TargetRecord[],
  def: ScoreMetricDef,
  subject: Subject,
  range: DateRange,
  /** Last day counted (default: today). The period's end gives the goal for the whole period. */
  throughKey: string = dateKeyInTz(ctx.asOf, ctx.cal.timezone),
): PeriodTarget {
  const endKey = minKey(range.endKey, throughKey);
  if (endKey < range.startKey) return NO_TARGET;

  if (def.basis !== "monthly_volume") {
    const t = resolveTarget(targets, def.measure, subject, endKey);
    return t ? { value: t.value, scope: t.scope, approved: t.status === "approved" } : NO_TARGET;
  }

  let total = 0;
  let scope: TargetScope | null = null;
  let approved = true;
  for (const m of monthsBetween(range.startKey, endKey)) {
    const mStart = firstOfMonthKey(m);
    const mEnd = lastOfMonthKey(m);
    const t = resolveTarget(targets, def.measure, subject, minKey(mEnd, endKey));
    if (!t) return NO_TARGET;
    scope ??= t.scope;
    approved &&= t.status === "approved";
    const days = businessDaysInKeys(mStart, mEnd, ctx.cal);
    if (days === 0) continue;
    total += t.value * (businessDaysInKeys(maxKey(mStart, range.startKey), minKey(mEnd, endKey), ctx.cal) / days);
  }
  return { value: total, scope, approved };
}

// ---------------------------------------------------------------------------
// Judging
// ---------------------------------------------------------------------------

/** Round to the precision the value is shown at, so the color always matches the number on screen. */
export function shownValue(def: ScoreMetricDef, v: number): number {
  switch (def.unit) {
    case "count":
      return Math.round(v);
    case "percent":
    case "per_week":
      return Math.round(v * 10) / 10;
    case "hours_per_week":
      // Shown in hours to one decimal; stored in minutes.
      return (Math.round((v / 60) * 10) / 10) * 60;
  }
}

/** Pass or fail: green at or above target, red below. */
export function colorFor(attainment: number | null): ScoreColor {
  if (attainment === null) return "gray";
  return attainment >= 1 ? "green" : "red";
}

/**
 * Color of an overall score (rep or team), from the score scale:
 * Excellent and Good green, Needs improvement yellow, below that red.
 */
export function scoreColor(percent: number | null): ScoreColor {
  const band = scoreBand(percent);
  if (band === null) return "gray";
  if (band === "Excellent" || band === "Good") return "green";
  return band === "Needs improvement" ? "yellow" : "red";
}

/** Points still needed to reach the score goal (0 once reached). */
export function pointsToGoal(points: number, eligible: number, goalPercent: number): number {
  if (eligible <= 0) return 0;
  // Small tolerance so 90% of 10 is 9, not 9.000000001 → 10.
  return Math.max(0, Math.ceil((goalPercent / 100) * eligible - 1e-9) - points);
}

export function attainmentOf(def: ScoreMetricDef, actual: number | null, target: number | null): number | null {
  if (actual === null || target === null) return null;
  const a = shownValue(def, actual);
  const t = shownValue(def, target);
  if (t <= 0) return a >= t ? 1 : 0;
  return a / t;
}

/** Why a category can't be scored for this rep, or null when it can. Checked in this order. */
export function unscoredReason(m: Measured, target: PeriodTarget, verified: boolean): UnscoredReason | null {
  if (!verified) return "not_verified";
  if (target.value === null) return "no_target";
  if (!target.approved) return "target_not_approved";
  if (!m.available || m.value === null) return "no_data";
  if (m.sample < m.minimum) return "too_few";
  return null;
}

export function judge(def: ScoreMetricDef, m: Measured, target: PeriodTarget, verified: boolean, periodTarget: number | null = null): MetricScore {
  const attainment = attainmentOf(def, m.value, target.value);
  const reason = unscoredReason(m, target, verified);
  // Judged on the value shown, also when some call logs can be read more than
  // one way and another reading would give a different result: a circle is
  // never gray because of call logs (management decision, 23 Dec 2026). The
  // hover says so (score-advice.ts).
  const point: 0 | 1 | null = reason ? null : (attainment ?? 0) >= 1 ? 1 : 0;
  return {
    ...m,
    key: def.key,
    target: target.value,
    targetScope: target.scope,
    periodTarget: def.basis === "monthly_volume" ? periodTarget : null,
    attainment,
    color: reason ? "gray" : colorFor(attainment),
    point,
    reason,
  };
}

function percentOf(points: number, eligible: number): number | null {
  return eligible > 0 ? (points / eligible) * 100 : null;
}

// ---------------------------------------------------------------------------
// The scorecard
// ---------------------------------------------------------------------------

export function computeScorecard(ctx: MetricContext, targets: TargetRecord[], opts: ScorecardOptions): Scorecard {
  const { range, productLine } = opts;
  const sc = ctx.rules.scorecard;
  const enabled = new Set(sc.scoredMetrics.filter(isScoreMetricKey));
  const reps = ctx.reps.filter((r) => opts.repIds.includes(r.id) && (!productLine || r.productLines.includes(productLine)));

  const repScores: RepScore[] = reps.map((rep) => {
    const measured = measureScope(ctx, { repIds: [rep.id], productLine }, range);
    const subject: Subject = { repId: rep.id, productLine, repProductLines: rep.productLines };
    const metrics = Object.fromEntries(
      SCORE_METRICS.map((k) => {
        const def = SCORE_METRIC_DEFS[k];
        const whole = def.basis === "monthly_volume" ? targetForPeriod(ctx, targets, def, subject, range, range.endKey).value : null;
        return [k, judge(def, measured[k], targetForPeriod(ctx, targets, def, subject, range), enabled.has(k), whole)];
      }),
    ) as Record<ScoreMetricKey, MetricScore>;
    const scored = SCORE_METRICS.map((k) => metrics[k]).filter((m) => m.point !== null);
    const points = scored.reduce((a, m) => a + (m.point ?? 0), 0);
    const percent = percentOf(points, scored.length);
    return {
      repId: rep.id,
      name: rep.name,
      productLines: rep.productLines,
      metrics,
      points,
      eligible: scored.length,
      percent,
      band: scoreBand(percent),
      color: scoreColor(percent),
    };
  });

  const teamMeasured = measureScope(ctx, { repIds: reps.map((r) => r.id), productLine }, range);
  const categories = Object.fromEntries(
    SCORE_METRICS.map((k) => {
      const def = SCORE_METRIC_DEFS[k];
      const team = teamMeasured[k];
      const teamTarget = teamTargetFor(ctx, targets, def, repScores, productLine, range);
      const teamAttainment = attainmentOf(def, team.value, teamTarget);
      const scored = repScores.filter((r) => r.metrics[k].point !== null);
      const met = scored.filter((r) => r.metrics[k].point === 1).length;
      const on = enabled.has(k);
      const usable = scored.length > 0 && team.available && team.value !== null && team.sample >= team.minimum;
      const category: CategoryScore = {
        key: k,
        team,
        teamTarget,
        teamAttainment,
        teamColor: usable ? colorFor(teamAttainment) : "gray",
        repsMet: met,
        repsScored: scored.length,
        metPercent: percentOf(met, scored.length),
        enabled: on,
        reason: scored.length ? null : on ? commonReason(repScores.map((r) => r.metrics[k].reason)) : "not_verified",
      };
      return [k, category];
    }),
  ) as Record<ScoreMetricKey, CategoryScore>;

  const points = repScores.reduce((a, r) => a + r.points, 0);
  const eligible = repScores.reduce((a, r) => a + r.eligible, 0);
  const percent = percentOf(points, eligible);
  // Counting toward the score: verified, and at least one salesperson could
  // be scored (an approved target and enough results). The rest sit in
  // "Other metrics" until they can count. Leaving them out changes no score:
  // a category nobody could be scored in adds no points earned or counted.
  const active = SCORE_METRICS.filter((k) => enabled.has(k) && categories[k].repsScored > 0);
  return {
    range,
    active,
    reps: repScores,
    categories,
    team: {
      points,
      eligible,
      possible: repScores.length * active.length,
      percent,
      band: scoreBand(percent),
      target: sc.teamScoreTarget,
      color: scoreColor(percent),
      needed: pointsToGoal(points, eligible, sc.teamScoreTarget),
    },
  };
}

/** The most frequent reason in a list (ties: the order the reasons are checked in). */
function commonReason(reasons: (UnscoredReason | null)[]): UnscoredReason | null {
  const order: UnscoredReason[] = ["not_verified", "no_target", "target_not_approved", "no_data", "too_few"];
  let best: UnscoredReason | null = null;
  let bestN = 0;
  for (const r of order) {
    const n = reasons.filter((x) => x === r).length;
    if (n > bestN) [best, bestN] = [r, n];
  }
  return best;
}

/**
 * What the team as a whole is aiming for on one metric:
 * - monthly volumes: the sum of every rep's prorated goal (unknown if any rep has none),
 * - weekly rates: the average rep's weekly target,
 * - rates and averages: each rep's target weighted by their records, so it
 *   equals the common target when everyone shares one.
 * With no rep-level answer it falls back to the company / product line target.
 */
function teamTargetFor(
  ctx: MetricContext,
  targets: TargetRecord[],
  def: ScoreMetricDef,
  reps: RepScore[],
  productLine: string | null,
  range: DateRange,
): number | null {
  const withTarget = reps.filter((r) => r.metrics[def.key].target !== null);
  const fallback = () => targetForPeriod(ctx, targets, def, { repId: null, productLine, repProductLines: [] }, range).value;
  if (def.basis === "monthly_volume") {
    if (!reps.length || withTarget.length < reps.length) return null;
    return withTarget.reduce((a, r) => a + (r.metrics[def.key].target ?? 0), 0);
  }
  if (!withTarget.length) return fallback();
  if (def.basis === "weekly_rate") return withTarget.reduce((a, r) => a + (r.metrics[def.key].target ?? 0), 0) / withTarget.length;
  const weight = withTarget.reduce((a, r) => a + r.metrics[def.key].sample, 0);
  if (weight === 0) return withTarget.reduce((a, r) => a + (r.metrics[def.key].target ?? 0), 0) / withTarget.length;
  return withTarget.reduce((a, r) => a + (r.metrics[def.key].target ?? 0) * r.metrics[def.key].sample, 0) / weight;
}

// ---------------------------------------------------------------------------
// Comparisons and summaries
// ---------------------------------------------------------------------------

/**
 * Categories from worst to best: the lowest share of reps meeting target
 * first (ties: furthest below the team target, then most points lost).
 * Categories nobody could be scored on come last, in their usual order.
 */
export function categoriesWorstFirst(card: Scorecard): ScoreMetricKey[] {
  const all = SCORE_METRICS.map((k) => card.categories[k]);
  const scored = all
    .filter((c) => c.repsScored > 0)
    .sort(
      (a, b) =>
        (a.metPercent ?? 100) - (b.metPercent ?? 100) ||
        (a.teamAttainment ?? 1) - (b.teamAttainment ?? 1) ||
        b.repsScored - b.repsMet - (a.repsScored - a.repsMet),
    );
  return [...scored, ...all.filter((c) => c.repsScored === 0)].map((c) => c.key);
}

/** The weakest scored categories (some rep missed), worst first. */
export function weakestCategories(card: Scorecard, count = 3): ScoreMetricKey[] {
  return categoriesWorstFirst(card)
    .filter((k) => card.categories[k].repsScored > 0 && card.categories[k].repsMet < card.categories[k].repsScored)
    .slice(0, count);
}

/** The scored-and-missed metrics furthest below target, worst first. */
export function biggestGaps(rep: RepScore): MetricScore[] {
  return SCORE_METRICS.map((k) => rep.metrics[k])
    .filter((m) => m.point === 0)
    .sort((a, b) => (a.attainment ?? 0) - (b.attainment ?? 0));
}

/** The category whose share of reps meeting goal rose most since the previous period. */
export function mostImproved(current: Scorecard, previous: Scorecard): { key: ScoreMetricKey; from: number; to: number } | null {
  let best: { key: ScoreMetricKey; from: number; to: number; gain: number } | null = null;
  for (const k of SCORE_METRICS) {
    const now = current.categories[k].metPercent;
    const before = previous.categories[k].metPercent;
    if (now === null || before === null) continue;
    const gain = now - before;
    if (gain > 0 && (!best || gain > best.gain)) best = { key: k, from: before, to: now, gain };
  }
  return best ? { key: best.key, from: best.from, to: best.to } : null;
}
