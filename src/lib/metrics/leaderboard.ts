import type { DateRange } from "@/lib/time/ranges";
import { computeCalls } from "./calls";
import type { Scope } from "./common";
import type { MetricContext } from "./context";
import { computeEngagement } from "./engagement";
import { computeFollowUp } from "./follow-up";
import { computeSales } from "./sales";
import { computeSpeedToContact } from "./speed-to-contact";
import { computeTalkBeforeQuote } from "./talk-before-quote";
import { cohortRange } from "./cohort";
import { computeWinRate, winRateCohortRange } from "./win-rate";

/**
 * Leaderboards rank one measure at a time. There is deliberately no
 * combined "overall score": that needs a weighting management has approved.
 *
 * Percentage and average rankings require a minimum sample so a rep with
 * one quote and one sale can't top the board; reps below it are listed
 * separately, unranked.
 */

export type LeaderboardKey =
  | "dollars_sold"
  | "win_rate"
  | "fastest_response"
  | "follow_up"
  | "engagement"
  | "talk_before_quote"
  | "avg_deal_size"
  | "outbound_calls"
  | "connected_calls"
  | "talk_time";

export type LeaderboardUnit = "currency" | "percent" | "hours" | "count" | "minutes";

export interface LeaderboardDef {
  key: LeaderboardKey;
  label: string;
  unit: LeaderboardUnit;
  lowerIsBetter: boolean;
  /** "pct" uses minSampleSize, "deals" uses minDealsForAverage, null = no minimum. */
  sample: "pct" | "deals" | null;
  sampleLabel: string;
}

export const LEADERBOARDS: LeaderboardDef[] = [
  { key: "dollars_sold", label: "Total dollars sold", unit: "currency", lowerIsBetter: false, sample: null, sampleLabel: "deals" },
  { key: "win_rate", label: "Quote win rate", unit: "percent", lowerIsBetter: false, sample: "pct", sampleLabel: "mature quotes" },
  { key: "fastest_response", label: "Fastest lead response (median)", unit: "hours", lowerIsBetter: true, sample: "pct", sampleLabel: "contacted leads" },
  { key: "follow_up", label: "Follow-up compliance", unit: "percent", lowerIsBetter: false, sample: "pct", sampleLabel: "quotes" },
  { key: "engagement", label: "Customer engagement", unit: "percent", lowerIsBetter: false, sample: "pct", sampleLabel: "quotes" },
  { key: "talk_before_quote", label: "Talk before quote", unit: "percent", lowerIsBetter: false, sample: "pct", sampleLabel: "quotes" },
  { key: "avg_deal_size", label: "Average deal size", unit: "currency", lowerIsBetter: false, sample: "deals", sampleLabel: "deals" },
  { key: "outbound_calls", label: "Outbound calls", unit: "count", lowerIsBetter: false, sample: null, sampleLabel: "calls" },
  { key: "connected_calls", label: "Connected calls (over 60s)", unit: "count", lowerIsBetter: false, sample: null, sampleLabel: "calls" },
  { key: "talk_time", label: "Talk time", unit: "minutes", lowerIsBetter: false, sample: null, sampleLabel: "calls" },
];

export function isLeaderboardKey(v: unknown): v is LeaderboardKey {
  return typeof v === "string" && LEADERBOARDS.some((l) => l.key === v);
}

interface Measured {
  value: number | null;
  sample: number;
}

/**
 * The only boards outside the scorecard that the Leaderboard page shows, and so
 * the only ones the "Leaderboards sales reps can see" rule switches on or off.
 * The overall score and the eight category boards are always shown (a rep sees
 * only their own line); dollar boards stay in Reports, for management.
 */
export const PAGE_EXTRA_BOARDS: LeaderboardKey[] = ["fastest_response", "connected_calls"];

export function measureFor(key: LeaderboardKey, ctx: MetricContext, scope: Scope, range: DateRange): Measured {
  switch (key) {
    case "dollars_sold": {
      const r = computeSales(ctx, scope, range);
      return { value: r.dollars, sample: r.deals };
    }
    case "avg_deal_size": {
      const r = computeSales(ctx, scope, range);
      return { value: r.avgDealSize, sample: r.deals };
    }
    case "win_rate": {
      const r = computeWinRate(ctx, scope, winRateCohortRange(ctx, range).range).countRate;
      return { value: r.value, sample: r.den };
    }
    case "fastest_response": {
      const r = computeSpeedToContact(ctx, scope, range);
      return { value: r.coverage.unavailable ? null : r.medianHours, sample: r.contacted };
    }
    case "follow_up": {
      const r = computeFollowUp(ctx, scope, cohortRange(ctx, range, "follow_up").range).allMilestones;
      return { value: r.value, sample: r.den };
    }
    case "engagement": {
      const r = computeEngagement(ctx, scope, cohortRange(ctx, range, "engagement").range).rate;
      return { value: r.value, sample: r.den };
    }
    case "talk_before_quote": {
      const r = computeTalkBeforeQuote(ctx, scope, range).rate;
      return { value: r.value, sample: r.den };
    }
    case "outbound_calls":
    case "connected_calls":
    case "talk_time": {
      const r = computeCalls(ctx, scope, range);
      if (r.coverage.unavailable) return { value: null, sample: 0 };
      if (key === "outbound_calls") return { value: r.outbound, sample: r.outbound };
      if (r.resultMappingMissing) return { value: null, sample: r.total };
      if (key === "connected_calls") return { value: r.meaningfulOutbound, sample: r.total };
      return { value: r.talkSeconds / 60, sample: r.total };
    }
  }
}

export interface LeaderboardEntry {
  rank: number | null;
  repId: string;
  name: string;
  productLines: string[];
  value: number | null;
  sample: number;
  eligible: boolean;
  reason: string | null;
}

export interface LeaderboardResult {
  def: LeaderboardDef;
  minimumSample: number | null;
  ranked: LeaderboardEntry[];
  unranked: LeaderboardEntry[];
  top: LeaderboardEntry | null;
  /** Team figure from combined records (not an average of the reps' figures). */
  teamValue: number | null;
  /** For volume boards, the team figure is per rep so it can be compared with individuals. */
  teamValueLabel: string;
}

export function computeLeaderboard(key: LeaderboardKey, ctx: MetricContext, scope: Scope, range: DateRange): LeaderboardResult {
  const def = LEADERBOARDS.find((l) => l.key === key) as LeaderboardDef;
  const minimum = def.sample === "pct" ? ctx.rules.minSampleSize : def.sample === "deals" ? ctx.rules.minDealsForAverage : null;
  // With a product-line filter, only reps assigned to that product line compete.
  const reps = ctx.reps.filter(
    (r) => scope.repIds.includes(r.id) && (!scope.productLine || r.productLines.includes(scope.productLine)),
  );

  const entries: LeaderboardEntry[] = reps.map((r) => {
    const m = measureFor(key, ctx, { repIds: [r.id], productLine: scope.productLine }, range);
    let reason: string | null = null;
    if (m.value === null) reason = "No data";
    else if (minimum !== null && m.sample < minimum) reason = `Needs at least ${minimum} ${def.sampleLabel} (has ${m.sample})`;
    return { rank: null, repId: r.id, name: r.name, productLines: r.productLines, value: m.value, sample: m.sample, eligible: reason === null, reason };
  });

  const ranked = entries
    .filter((e) => e.eligible)
    .sort((a, b) => (def.lowerIsBetter ? (a.value as number) - (b.value as number) : (b.value as number) - (a.value as number)));
  // Standard competition ranking: ties share a rank.
  ranked.forEach((e, i) => {
    e.rank = i > 0 && ranked[i - 1].value === e.value ? ranked[i - 1].rank : i + 1;
  });

  const teamScope: Scope = { repIds: reps.map((r) => r.id), productLine: scope.productLine };
  const team = reps.length ? measureFor(key, ctx, teamScope, range) : { value: null, sample: 0 };
  // Volume boards (totals) compare reps with the team's per-rep average;
  // rate boards compare with the combined team rate.
  const perRep = def.sample === null;
  const teamValue = team.value !== null && perRep && reps.length ? team.value / reps.length : team.value;

  return {
    def,
    minimumSample: minimum,
    ranked,
    unranked: entries.filter((e) => !e.eligible),
    top: ranked[0] ?? null,
    teamValue,
    teamValueLabel: perRep ? "Team average per rep" : "Team (combined)",
  };
}
