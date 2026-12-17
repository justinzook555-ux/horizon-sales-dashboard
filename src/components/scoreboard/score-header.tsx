import Link from "next/link";
import type { BoardTeam } from "@/lib/metrics/board";
import { GREEN_CIRCLE_RULE } from "@/lib/scoreboard";
import { cn } from "@/lib/utils";
import { SCORE_INK } from "./circle";

/**
 * The team header, kept short so the scoreboard's team row fits on the
 * screen: the score in big type, the points it is made of, the goal and
 * how far there is to go, and the one rule. Everything comes from the
 * board's tally.
 *
 *   78%        36 of 46 points earned
 *   TEAM SCORE GOAL 90% • 6 MORE POINTS NEEDED
 *              Every green circle earns one point.
 */
export function ScoreHeader({ team, subtitle, scoringHref }: { team: BoardTeam; /** "Dec 1 – Dec 16, 2026 · Whole sales team". */ subtitle: string; scoringHref?: string }) {
  const scored = team.eligible > 0;
  return (
    <section aria-label="Team score" className="rounded-2xl border border-line bg-surface px-5 py-4 shadow-[0_1px_2px_rgba(21,32,51,0.04)] sm:px-7">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
        <div className="shrink-0 text-center">
          <div
            className={cn("text-[56px] leading-[0.95] font-bold tracking-[-0.04em] tabular-nums sm:text-[68px]", scored ? SCORE_INK[team.color] : "text-ink-3")}
            aria-label={scored ? `Team score ${team.percentText}` : "Team score not available yet"}
          >
            {team.percentText}
          </div>
          <div className="mt-1 text-[11px] font-bold tracking-[0.16em] text-ink-2 uppercase">Team score</div>
        </div>

        <div className="min-w-[240px] flex-1">
          <div className="text-[22px] leading-tight font-semibold text-ink tabular-nums sm:text-[26px]">
            {scored ? (
              <>
                <span className="font-bold">{team.earned}</span> of {team.eligible} points earned
              </>
            ) : (
              "No points can be counted yet"
            )}
          </div>
          <div className={cn("mt-1 text-[13px] font-bold tracking-wide uppercase", team.achieved ? "text-good-ink" : "text-ink-2")}>
            Goal {team.goal}%{scored && <> • {team.achieved ? "Team goal achieved ✓" : team.remainingText}</>}
          </div>
          <div className="mt-1 text-[13px] text-ink-2">
            {GREEN_CIRCLE_RULE}
            {team.exclusion && <span className="ml-2 text-ink-3">({team.exclusion})</span>}
          </div>
        </div>

        <div className="flex flex-col items-end gap-1 self-start text-right text-[12.5px] text-ink-3">
          <span>{subtitle}</span>
          {scoringHref && (
            <Link href={scoringHref} prefetch={false} className="no-print font-medium underline-offset-4 hover:text-ink hover:underline">
              How scoring works
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}
