import { SCORE_METRICS, SCORE_METRIC_DEFS, scoreBand, type ScoreBand, type ScoreMetricDef, type ScoreMetricKey } from "@/lib/config/scorecard";
import { businessDaysInKeys, dateKeyInTz, firstOfMonthKey, lastOfMonthKey } from "@/lib/time/calendar";
import { maxKey, minKey, monthsBetween, type DateRange } from "@/lib/time/ranges";
import { computeCalls } from "./calls";
import { cohortRange } from "./cohort";
import type { Scope } from "./common";
import type { MetricContext } from "./context";
import { computeEngagement } from "./engagement";
import { computeFollowUp } from "./follow-up";
import { computeSales } from "./sales";
import { computeSpeedToContact } from "./speed-to-contact";
import { computeTalkBeforeQuote } from "./talk-before-quote";
import { resolveTarget, type TargetRecord, type TargetScope } from "./targets";
import { computeWinRate } from "./win-rate";

/**
 * THE scorecard. Every page, report and export that shows a score gets it
 * from here, so they always agree.
 *
 * - Ten metrics, one point each per rep. Meeting or beating the rep's own
 *   target earns the point; anything less (yellow or red) earns nothing.
 *   Beating one target never makes up for missing another.
 * - A metric is only scored when management has switched it on (its data has
 *   been checked), a target applies, there is data, and the sample is big
 *   enough. Otherwise it is gray ("unscored") and left out of the possible
 *   points; it is never counted as a failure.
 * - A rep's score is points earned ÷ metrics scored. The team score is all
 *   points earned ÷ all points possible across the scored metrics.
 * - Monthly volume targets (quotes, dollars) are prorated by the working days
 *   elapsed in the period. Weekly targets are compared with the rep's average
 *   week. Rates and averages are compared as they are.
 * - Quote measures keep their maturity windows: if the selected dates are too
 *   recent, the most recent mature quotes are judged instead (as before).
 */

export type ScoreColor = "green" | "yellow" | "red" | "gray";

export type UnscoredReason = "no_data" | "too_few" | "no_target" | "not_enabled";

export const UNSCORED_LABEL: Record<UnscoredReason, string> = {
  no_data: "No data for this period",
  too_few: "Too few records to judge",
  no_target: "No target set",
  not_enabled: "Not switched on for scoring yet",
};

/** A supporting count from the underlying records, e.g. 12 "quotes missed the day-7 follow-up". */
export interface Fact {
  count: number;
  text: string;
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
  facts: Fact[];
}

export interface MetricScore extends Measured {
  key: ScoreMetricKey;
  /** Target for this period (prorated where it applies). */
  target: number | null;
  /** Where the target came from. */
  targetScope: TargetScope | null;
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
  repsMet: number;
  repsScored: number;
  /** Reps meeting goal ÷ reps scored × 100. */
  metPercent: number | null;
  enabled: boolean;
}

export interface Scorecard {
  range: DateRange;
  reps: RepScore[];
  categories: Record<ScoreMetricKey, CategoryScore>;
  team: {
    points: number;
    eligible: number;
    /** Reps × 10: every point that could exist if everything were scored. */
    possible: number;
    percent: number | null;
    band: ScoreBand | null;
    target: number;
    color: ScoreColor;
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

/** Measure all ten metrics for a group of reps (one rep, or the team combined). */
export function measureScope(ctx: MetricContext, scope: Scope, range: DateRange): Record<ScoreMetricKey, Measured> {
  const minSample = ctx.rules.minSampleSize;
  const winCohortRange = cohortRange(ctx, range, "win_rate");
  const fuRange = cohortRange(ctx, range, "follow_up");
  const engRange = cohortRange(ctx, range, "engagement");
  const created = computeWinRate(ctx, scope, range);
  const win = winCohortRange.lagged ? computeWinRate(ctx, scope, winCohortRange.range) : created;
  const speed = computeSpeedToContact(ctx, scope, range);
  const fu = computeFollowUp(ctx, scope, fuRange.range);
  const eng = computeEngagement(ctx, scope, engRange.range);
  const talk = computeTalkBeforeQuote(ctx, scope, range);
  const sales = computeSales(ctx, scope, range);
  const calls = computeCalls(ctx, scope, range);
  const lag = (c: { lagged: boolean; range: DateRange }) => (c.lagged ? c.range.label : null);
  const callsOk = !calls.coverage.unavailable && calls.businessDays > 0;
  const talkOk = callsOk && !calls.resultMappingMissing;

  const missedFacts: Fact[] = fu.milestones
    .filter((m) => m.missed > 0)
    .map((m) => ({ count: m.missed, text: `missed "${m.label.toLowerCase()}"` }));

  return {
    quotes_created: {
      value: created.all.quoted,
      sample: created.all.quoted,
      minimum: 0,
      available: true,
      cohortLabel: null,
      facts: [{ count: created.all.quoted, text: "quotes created" }],
    },
    win_rate: {
      value: win.countRate.value,
      sample: win.countRate.den,
      minimum: minSample,
      available: true,
      cohortLabel: lag(winCohortRange),
      facts: [
        { count: win.mature.lost, text: "quotes lost" },
        { count: win.mature.open, text: "mature quotes still open" },
      ].filter((f) => f.count > 0),
    },
    first_contact: {
      value: speed.sameDayRate.value,
      sample: speed.sameDayRate.den,
      minimum: minSample,
      available: !speed.coverage.unavailable,
      cohortLabel: null,
      facts: [
        { count: speed.overdue, text: "leads never contacted" },
        { count: speed.nextDay + speed.late, text: "leads contacted later than the same business day" },
      ].filter((f) => f.count > 0),
    },
    follow_up: {
      value: fu.allMilestones.value,
      sample: fu.allMilestones.den,
      minimum: minSample,
      available: !fu.coverage.unavailable,
      cohortLabel: lag(fuRange),
      facts: missedFacts,
    },
    engagement: {
      value: eng.rate.value,
      sample: eng.rate.den,
      minimum: minSample,
      available: !eng.coverage.unavailable,
      cohortLabel: lag(engRange),
      facts: eng.unengaged > 0 ? [{ count: eng.unengaged, text: `quotes with no connected call or reply within ${ctx.rules.engagementWindowDays} days` }] : [],
    },
    talk_before_quote: {
      value: talk.rate.value,
      sample: talk.rate.den,
      minimum: minSample,
      available: !talk.coverage.unavailable,
      cohortLabel: null,
      facts: talk.withoutConversation > 0 ? [{ count: talk.withoutConversation, text: "quotes sent without a conversation first" }] : [],
    },
    dollars_sold: {
      value: sales.dollars,
      sample: sales.deals,
      minimum: 0,
      available: true,
      cohortLabel: null,
      facts: [{ count: sales.deals, text: "deals sold" }],
    },
    avg_deal_size: {
      value: sales.avgDealSize,
      sample: sales.deals,
      minimum: ctx.rules.minDealsForAverage,
      available: true,
      cohortLabel: null,
      facts: [{ count: sales.deals, text: "deals sold" }],
    },
    outbound_calls: {
      value: callsOk ? calls.perWeek.outbound : null,
      sample: callsOk ? calls.outbound : 0,
      minimum: 0,
      available: callsOk,
      cohortLabel: null,
      facts: callsOk ? [{ count: calls.outbound, text: `outbound calls in ${calls.businessDays} working days` }] : [],
    },
    talk_time: {
      value: talkOk ? calls.perWeek.talkMinutes : null,
      sample: talkOk ? calls.connected : 0,
      minimum: 0,
      available: talkOk,
      cohortLabel: null,
      facts: talkOk ? [{ count: Math.round(calls.talkSeconds / 3600), text: `hours on connected calls in ${calls.businessDays} working days` }] : [],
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
export function targetForPeriod(
  ctx: MetricContext,
  targets: TargetRecord[],
  def: ScoreMetricDef,
  subject: Subject,
  range: DateRange,
): { value: number | null; scope: TargetScope | null } {
  const todayKey = dateKeyInTz(ctx.asOf, ctx.cal.timezone);
  const endKey = minKey(range.endKey, todayKey);
  if (endKey < range.startKey) return { value: null, scope: null };

  if (def.basis !== "monthly_volume") {
    const t = resolveTarget(targets, def.measure, subject, endKey);
    return t ? { value: t.value, scope: t.scope } : { value: null, scope: null };
  }

  let total = 0;
  let scope: TargetScope | null = null;
  for (const m of monthsBetween(range.startKey, endKey)) {
    const mStart = firstOfMonthKey(m);
    const mEnd = lastOfMonthKey(m);
    const t = resolveTarget(targets, def.measure, subject, minKey(mEnd, endKey));
    if (!t) return { value: null, scope: null };
    scope ??= t.scope;
    const days = businessDaysInKeys(mStart, mEnd, ctx.cal);
    if (days === 0) continue;
    total += t.value * (businessDaysInKeys(maxKey(mStart, range.startKey), minKey(mEnd, endKey), ctx.cal) / days);
  }
  return { value: total, scope };
}

// ---------------------------------------------------------------------------
// Judging
// ---------------------------------------------------------------------------

/** Round to the precision the value is shown at, so the color always matches the number on screen. */
export function shownValue(def: ScoreMetricDef, v: number): number {
  switch (def.unit) {
    case "count":
    case "currency":
      return Math.round(v);
    case "percent":
    case "per_week":
      return Math.round(v * 10) / 10;
    case "hours_per_week":
      // Shown in hours to one decimal; stored in minutes.
      return (Math.round((v / 60) * 10) / 10) * 60;
  }
}

/** Green at or above target, yellow from `yellowFrom`% of target, red below. */
export function colorFor(attainment: number | null, yellowFromPercent: number): ScoreColor {
  if (attainment === null) return "gray";
  if (attainment >= 1) return "green";
  return attainment * 100 >= yellowFromPercent ? "yellow" : "red";
}

/** Color of an overall score (rep or team) against the team score target. */
export function scoreColor(percent: number | null, teamScoreTarget: number, yellowFromPercent: number): ScoreColor {
  if (percent === null) return "gray";
  return colorFor(teamScoreTarget > 0 ? Math.round(percent) / teamScoreTarget : 1, yellowFromPercent);
}

export function attainmentOf(def: ScoreMetricDef, actual: number | null, target: number | null): number | null {
  if (actual === null || target === null) return null;
  const a = shownValue(def, actual);
  const t = shownValue(def, target);
  if (t <= 0) return a >= t ? 1 : 0;
  return a / t;
}

export function judge(
  def: ScoreMetricDef,
  m: Measured,
  target: { value: number | null; scope: TargetScope | null },
  enabled: boolean,
  yellowFromPercent: number,
): MetricScore {
  const attainment = attainmentOf(def, m.value, target.value);
  let reason: UnscoredReason | null = null;
  if (!m.available || m.value === null) reason = "no_data";
  else if (m.sample < m.minimum) reason = "too_few";
  else if (target.value === null) reason = "no_target";
  else if (!enabled) reason = "not_enabled";
  const point = reason ? null : (attainment ?? 0) >= 1 ? 1 : 0;
  return {
    ...m,
    key: def.key,
    target: target.value,
    targetScope: target.scope,
    attainment,
    color: reason ? "gray" : colorFor(attainment, yellowFromPercent),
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
  const enabled = new Set(sc.scoredMetrics);
  const yellow = sc.yellowFromPercent;
  const reps = ctx.reps.filter((r) => opts.repIds.includes(r.id) && (!productLine || r.productLines.includes(productLine)));

  const repScores: RepScore[] = reps.map((rep) => {
    const measured = measureScope(ctx, { repIds: [rep.id], productLine }, range);
    const subject: Subject = { repId: rep.id, productLine, repProductLines: rep.productLines };
    const metrics = Object.fromEntries(
      SCORE_METRICS.map((k) => {
        const def = SCORE_METRIC_DEFS[k];
        return [k, judge(def, measured[k], targetForPeriod(ctx, targets, def, subject, range), enabled.has(k), yellow)];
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
      color: scoreColor(percent, sc.teamScoreTarget, yellow),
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
      const usable = on && team.available && team.value !== null && team.sample >= team.minimum;
      const category: CategoryScore = {
        key: k,
        team,
        teamTarget,
        teamAttainment,
        teamColor: usable ? colorFor(teamAttainment, yellow) : "gray",
        repsMet: met,
        repsScored: scored.length,
        metPercent: percentOf(met, scored.length),
        enabled: on,
      };
      return [k, category];
    }),
  ) as Record<ScoreMetricKey, CategoryScore>;

  const points = repScores.reduce((a, r) => a + r.points, 0);
  const eligible = repScores.reduce((a, r) => a + r.eligible, 0);
  const percent = percentOf(points, eligible);
  return {
    range,
    reps: repScores,
    categories,
    team: {
      points,
      eligible,
      possible: repScores.length * SCORE_METRICS.length,
      percent,
      band: scoreBand(percent),
      target: sc.teamScoreTarget,
      color: scoreColor(percent, sc.teamScoreTarget, yellow),
    },
  };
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

/** The three weakest categories: fewest reps meeting goal, then furthest from the team target. */
export function weakestCategories(card: Scorecard, count = 3): ScoreMetricKey[] {
  return SCORE_METRICS.map((k) => card.categories[k])
    .filter((c) => c.repsScored > 0 && (c.repsMet < c.repsScored || c.teamColor === "yellow" || c.teamColor === "red"))
    .sort((a, b) => (a.metPercent ?? 100) - (b.metPercent ?? 100) || (a.teamAttainment ?? 1) - (b.teamAttainment ?? 1))
    .slice(0, count)
    .map((c) => c.key);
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
