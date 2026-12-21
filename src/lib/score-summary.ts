// What a score panel says, worked out once so the team page, the rep page and
// the tests all agree. Plain data in, plain text out (no React, no database).

import { pointsToGoal } from "@/lib/metrics/scorecard";
import { percentWhole } from "@/lib/scorecard-format";

/** The one sentence that explains the whole scorecard. */
export const ONE_POINT_RULE = "Each sales rep earns 1 point for every category where they meet their target.";

export interface ScoreSummaryInput {
  /** "team" or "rep": only changes the wording. */
  subject: "team" | "rep";
  points: number;
  /** Points that could be counted (scored categories × reps). */
  eligible: number;
  /** Points that would exist if every category were counted for everyone. */
  possible: number;
  /** Score goal, percent of counted points. */
  goal: number;
  /** Categories whose data management has verified. */
  verifiedCount: number;
  categoriesTotal: number;
  /** Categories where nobody was scored, with the reason ("Not verified"). */
  leftOut: { label: string; note: string }[];
  /** Missed categories, worst first: points lost and a short description. */
  gaps: { key: string; label: string; lost: number; detail: string }[];
  /** The viewer can verify data and approve targets (managers); changes only the next step. */
  canSetUp: boolean;
}

export type ScoreSummary =
  | {
      state: "setup";
      headline: string;
      reason: string;
      coverage: string;
      nextStep: string;
    }
  | {
      state: "scored";
      percent: number;
      percentText: string;
      pointsText: string;
      goalText: string;
      /** Whole points still needed to reach the goal (0 once reached). */
      needed: number;
      neededText: string;
      rule: string;
      coverage: string;
      biggestGap: { key: string; label: string; text: string } | null;
    };

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export function summarizeScore(i: ScoreSummaryInput): ScoreSummary {
  if (i.eligible <= 0) {
    const noneVerified = i.verifiedCount === 0;
    return {
      state: "setup",
      headline: "Not scored yet",
      reason: noneVerified
        ? "No category has been verified yet, so no points are counted and nobody is marked down while the data is checked."
        : `${plural(i.verifiedCount, "category is", "categories are")} verified, but ${i.subject === "team" ? "no rep has" : "this rep doesn't have"} an approved target and enough records in ${i.verifiedCount === 1 ? "it" : "them"} for this period.`,
      coverage: `Coverage: 0 of ${plural(i.possible, "possible point")} counted · ${i.verifiedCount} of ${i.categoriesTotal} categories verified.`,
      nextStep: !i.canSetUp
        ? "Nothing to do here yet: scores appear once management has checked the data and approved targets."
        : noneVerified
          ? "Next step: check a category under Settings → Data checks, then mark it verified and approve its targets under Scorecard & targets."
          : "Next step: approve targets for the verified categories under Settings → Scorecard & targets, or choose a longer period.",
    };
  }

  const percent = (i.points / i.eligible) * 100;
  const goalPoints = Math.ceil((i.goal / 100) * i.eligible - 1e-9);
  const needed = pointsToGoal(i.points, i.eligible, i.goal);
  const gap = i.gaps.find((g) => g.lost > 0) ?? null;
  // Each reason after the categories it applies to: "A, B (not verified); C (call logs unclear)".
  const byNote = new Map<string, string[]>();
  for (const c of i.leftOut) byNote.set(c.note.toLowerCase(), [...(byNote.get(c.note.toLowerCase()) ?? []), c.label]);
  const leftOutText = byNote.size
    ? ` Not counted: ${[...byNote].map(([note, labels]) => `${labels.join(", ")} (${note})`).join("; ")}.`
    : "";
  return {
    state: "scored",
    percent,
    // Same rounding as the leaderboard and reports.
    percentText: percentWhole(percent),
    pointsText: `${plural(i.points, "point")} earned of ${i.eligible.toLocaleString("en-US")} counted`,
    goalText: `Goal: ${i.goal}% = ${plural(goalPoints, "point")} of ${i.eligible.toLocaleString("en-US")}`,
    needed,
    neededText: needed > 0 ? `${plural(needed, "more whole point")} needed to reach the goal` : "Goal reached",
    rule: ONE_POINT_RULE,
    coverage:
      i.eligible < i.possible
        ? `Coverage: ${i.eligible.toLocaleString("en-US")} of ${plural(i.possible, "possible point")} counted · ${i.verifiedCount} of ${i.categoriesTotal} categories verified.${leftOutText}`
        : `Coverage: all ${plural(i.possible, "possible point")} counted.`,
    biggestGap: gap ? { key: gap.key, label: gap.label, text: gap.detail } : null,
  };
}
