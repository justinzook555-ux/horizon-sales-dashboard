import Link from "next/link";
import type { BoardTeam } from "@/lib/metrics/board";
import { GREEN_CIRCLE_RULE } from "@/lib/scoreboard";
import { cn } from "@/lib/utils";
import { SCORE_FILL, SCORE_INK } from "./circle";

/** Progress to the goal: the bar is points earned out of points counted; the marker is the goal. */
export function GoalProgress({ team, tv = false }: { team: BoardTeam; tv?: boolean }) {
  const pct = team.percent === null ? 0 : Math.min(100, Math.max(0, team.percent));
  return (
    <div className={cn("relative", tv ? "pt-8" : "pt-7")}>
      <div
        className={cn("relative w-full overflow-hidden rounded-full bg-[#e9ecf1]", tv ? "h-4" : "h-3.5")}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        aria-label={`Team score ${team.percentText}, goal ${team.goal}%`}
      >
        <div className={cn("h-full rounded-full", SCORE_FILL[team.color])} style={{ width: `${pct}%` }} />
      </div>
      {/* Goal marker with its label above. */}
      <div className="pointer-events-none absolute inset-y-0" style={{ left: `${team.goal}%` }} aria-hidden>
        <div className={cn("absolute top-0 -translate-x-1/2 font-bold tracking-wide whitespace-nowrap text-ink uppercase", tv ? "text-[17px]" : "text-[11px]")}>
          Goal {team.goal}%
        </div>
        <div className={cn("absolute bottom-[-4px] w-[3px] -translate-x-1/2 rounded-full bg-ink", tv ? "top-6" : "top-5")} />
      </div>
    </div>
  );
}

/**
 * The full-width team header: the score in big type, what it is made of
 * and how far it is from the goal. Everything comes from the board's tally.
 */
export function ScoreHeader({
  team,
  subtitle,
  scoringHref,
  tv = false,
  right,
}: {
  team: BoardTeam;
  /** "Dec 1 – Dec 16, 2026 · Whole sales team". */
  subtitle: string;
  scoringHref?: string;
  tv?: boolean;
  right?: React.ReactNode;
}) {
  const scored = team.eligible > 0;
  const goalLine = scored ? (team.achieved ? `Team goal ${team.goal}% • Team goal achieved` : `Team goal ${team.goal}% • ${team.remainingText}`) : `Team goal ${team.goal}%`;
  const big = (
    <div
      className={cn("shrink-0 leading-[0.9] font-bold tracking-[-0.04em] tabular-nums", scored ? SCORE_INK[team.color] : "text-ink-3", tv ? "text-[136px]" : "text-[80px] sm:text-[112px]")}
      aria-label={scored ? `Team score ${team.percentText}` : "Team score not available yet"}
    >
      {team.percentText}
    </div>
  );
  const points = (
    <div className={cn("font-semibold text-ink tabular-nums", tv ? "text-[40px] leading-tight" : "text-[24px] leading-tight sm:text-[32px]")}>
      {scored ? (
        <>
          <span className="font-bold">{team.earned}</span> of {team.eligible} points earned
        </>
      ) : (
        "No points can be counted yet"
      )}
    </div>
  );
  const goal = <div className={cn("mt-1 font-bold tracking-wide uppercase", tv ? "text-[22px]" : "text-[15px]", team.achieved ? "text-good-ink" : "text-ink-2")}>{goalLine}</div>;
  const footer = (
    <div className={cn("flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5 text-ink-2", tv ? "mt-3 text-[17px]" : "mt-4 text-[13px]")}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium text-ink">{team.formula}</span>
        <span aria-hidden className="text-line-strong">•</span>
        <span>{GREEN_CIRCLE_RULE}</span>
        {team.exclusion && (
          <>
            <span aria-hidden className="text-line-strong">•</span>
            <span className="text-ink-3">{team.exclusion}</span>
          </>
        )}
      </div>
      {scoringHref && (
        <Link href={scoringHref} className="no-print text-[13px] font-medium text-ink-3 underline-offset-4 hover:text-ink hover:underline">
          How scoring works
        </Link>
      )}
    </div>
  );
  return (
    <section aria-label="Team score" className={cn("rounded-2xl border border-line bg-surface shadow-[0_1px_2px_rgba(21,32,51,0.04)]", tv ? "px-10 py-4" : "px-5 py-5 sm:px-8 sm:py-6")}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h1 className={cn("font-semibold tracking-[0.14em] text-ink-2 uppercase", tv ? "text-[20px]" : "text-[13px]")}>
          Horizon Structures <span className="mx-1.5 text-line-strong">|</span> Team Performance
        </h1>
        <div className={cn("flex items-center gap-3 text-ink-3", tv ? "text-[18px]" : "text-[13px]")}>
          <span>{subtitle}</span>
          {right}
        </div>
      </div>

      {tv ? (
        // TV: the score beside its explanation, so everything fits one screen.
        <div className="mt-2 flex items-center gap-12">
          {big}
          <div className="min-w-0 flex-1">
            {points}
            {goal}
            {scored && <GoalProgress team={team} tv />}
            {footer}
          </div>
        </div>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap items-end gap-x-10 gap-y-3">
            {big}
            <div className="min-w-[240px] flex-1 pb-3">
              {points}
              {goal}
            </div>
          </div>
          {scored && <GoalProgress team={team} />}
          {footer}
        </>
      )}
    </section>
  );
}
