import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import Link from "next/link";
import { ONE_POINT_RULE, type ScoreSummary } from "@/lib/score-summary";
import type { CategoryView, TeamScoreView } from "@/lib/services/scorecard";
import { cn } from "@/lib/utils";
import { SCORE_STYLE, ScorePill } from "./score-style";

/** The one sentence that explains the whole scorecard. Shown wherever a score is. */
export const HOW_WE_SCORE = ONE_POINT_RULE;

/** "+6 pct. pts" / "−3 pct. pts" against the previous period, with an arrow. */
export function ChangeBadge({ now, before, unit = "pct. pts", className }: { now: number | null; before: number | null; unit?: string; className?: string }) {
  if (now === null || before === null) return <span className={cn("text-[12px] text-ink-3", className)}>No earlier score</span>;
  const d = Math.round((now - before) * 10) / 10;
  const Icon = d > 0 ? ArrowUpRight : d < 0 ? ArrowDownRight : Minus;
  const cls = d > 0 ? "text-good-ink" : d < 0 ? "text-bad-ink" : "text-ink-3";
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-[12px] font-medium whitespace-nowrap", cls, className)} title="Change in percentage points from the previous period">
      <Icon className="size-3.5" aria-hidden />
      {d > 0 ? "+" : d < 0 ? "−" : "±"}
      {Math.abs(d)} {unit}
    </span>
  );
}

/** Progress to the goal: filled to the score, with a tick at the goal. */
export function GoalBar({ percent, goal, color }: { percent: number; goal: number; color: keyof typeof SCORE_STYLE }) {
  return (
    <div className="relative mt-3 h-2.5 w-full rounded-full bg-[#eceef2]" aria-hidden>
      <div className={cn("h-full rounded-full", SCORE_STYLE[color].bar)} style={{ width: `${Math.max(1, Math.min(100, percent))}%` }} />
      <div className="absolute -top-1 -bottom-1 w-0.5 rounded bg-ink" style={{ left: `${Math.min(100, goal)}%` }} />
    </div>
  );
}

/** The team's score in three seconds, or one setup message when nothing is counted yet (lib/score-summary.ts). */
export function TeamScoreHero({
  team,
  summary,
  setupLinks,
  gapHref,
}: {
  team: TeamScoreView;
  summary: ScoreSummary;
  /** Managers: where to check data and approve targets. */
  setupLinks: { data: string; scorecard: string } | null;
  gapHref: (key: string) => string;
}) {
  if (summary.state === "setup") return <ScoreSetup title="Horizon Structures · Team score" summary={summary} setupLinks={setupLinks} />;
  const s = SCORE_STYLE[team.color];
  return (
    <div className="flex h-full flex-col rounded-lg border border-line bg-surface p-5">
      <div className="text-[11px] font-semibold tracking-[0.08em] text-ink-3 uppercase">Horizon Structures · Team score</div>
      <div className="mt-2 flex flex-wrap items-end gap-x-4 gap-y-2">
        <span className={cn("text-[64px] leading-[0.9] font-semibold tracking-tight tabular", s.ink)}>{summary.percentText}</span>
        <div className="mb-1 flex flex-col items-start gap-1">
          <ScorePill color={team.color}>{team.band}</ScorePill>
          <ChangeBadge now={team.percent} before={team.previousPercent} />
        </div>
      </div>
      <p className="mt-3 text-[15px] font-medium text-ink tabular">{summary.pointsText}</p>
      <GoalBar percent={summary.percent} goal={team.target} color={team.color} />
      <p className="mt-2 text-[13px] text-ink-2 tabular">
        {summary.goalText}
        {" · "}
        <span className={cn("font-semibold", summary.needed > 0 ? "text-bad-ink" : "text-good-ink")}>{summary.neededText}</span>
      </p>
      {summary.biggestGap && (
        <Link href={gapHref(summary.biggestGap.key)} className="group mt-3 block rounded-md border border-bad/30 bg-bad-wash/50 px-3 py-2 text-[13px] leading-snug">
          <span className="font-semibold text-ink">Biggest gap: </span>
          <span className="font-semibold text-bad-ink group-hover:underline">{summary.biggestGap.label}</span>
          <span className="block text-ink-2">{summary.biggestGap.text} →</span>
        </Link>
      )}
      <div className="mt-3 rounded-md bg-brand-wash/60 px-3 py-2 text-[13px] leading-snug text-ink">
        <span className="font-semibold">How we score: </span>
        {summary.rule}
      </div>
      <div className="mt-2 space-y-0.5 text-[12px] leading-snug text-ink-3">
        <p>{summary.coverage}</p>
        {team.partialPointsLeftOut > 0 && (
          <p>
            {team.partialPointsLeftOut} {team.partialPointsLeftOut === 1 ? "point" : "points"} left out where a rep has no approved target or too few records.
          </p>
        )}
      </div>
    </div>
  );
}

/** Nothing counted yet: one message, the coverage and the next step. Shared by the team and rep pages. */
export function ScoreSetup({
  title,
  summary,
  setupLinks,
}: {
  title: string;
  summary: Extract<ScoreSummary, { state: "setup" }>;
  setupLinks: { data: string; scorecard: string } | null;
}) {
  return (
    <div className="flex h-full flex-col rounded-lg border border-line bg-surface p-5">
      <div className="text-[11px] font-semibold tracking-[0.08em] text-ink-3 uppercase">{title}</div>
      <div className="mt-2 text-[30px] leading-none font-semibold text-none-ink">{summary.headline}</div>
      <p className="mt-3 max-w-[70ch] text-[14px] leading-snug text-ink">{summary.reason}</p>
      <p className="mt-2 text-[12px] text-ink-3 tabular">{summary.coverage}</p>
      <p className="mt-3 max-w-[70ch] text-[13px] leading-snug text-ink-2">{summary.nextStep}</p>
      {setupLinks && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[13px] font-medium">
          <Link href={setupLinks.data} className="text-brand-ink hover:underline">
            Open Data checks →
          </Link>
          <Link href={setupLinks.scorecard} className="text-brand-ink hover:underline">
            Scorecard &amp; targets →
          </Link>
        </div>
      )}
    </div>
  );
}

/** One mark per rep: green for a point earned, red for a point lost, hollow when not scored. */
function RepMarks({ results }: { results: CategoryView["results"] }) {
  return (
    <span className="inline-flex gap-[3px]" aria-hidden>
      {results.map((r, i) => (
        <span key={i} className={cn("size-2.5 rounded-full", r === "met" ? "bg-good" : r === "missed" ? "bg-bad" : "border border-line-strong")} />
      ))}
    </span>
  );
}

/**
 * Every category, worst first: its target, and how many reps met it (= points
 * earned) out of how many were scored (= points possible).
 */
export function LosingPointsList({ categories, hrefFor }: { categories: CategoryView[]; hrefFor: (key: string) => string }) {
  return (
    <div className="h-full overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="w-full border-collapse text-[13px]">
        <thead className="border-b border-line bg-[#fafbfc] text-[11px] font-semibold text-ink-3">
          <tr>
            <th className="px-4 py-2 text-left">Category</th>
            <th className="px-3 py-2 text-left">Target</th>
            <th className="px-3 py-2 text-left">Reps meeting target</th>
            <th className="px-4 py-2 text-right">Points</th>
          </tr>
        </thead>
        <tbody>
          {categories.map((c) => {
            const scored = c.repsScored > 0;
            const all = scored && c.repsMet === c.repsScored;
            const none = scored && c.repsMet === 0;
            const notScored = c.repsTotal - c.repsScored;
            return (
              <tr key={c.key} className="group border-b border-line last:border-0 hover:bg-hover/50">
                <td className="px-4 py-[7px] whitespace-nowrap">
                  <Link href={hrefFor(c.key)} className="font-medium text-ink group-hover:underline">
                    {c.label}
                  </Link>
                </td>
                <td className="px-3 py-[7px] whitespace-nowrap text-ink-2 tabular">{c.targetText}</td>
                <td className="px-3 py-[7px] whitespace-nowrap">
                  {scored ? (
                    <span className="inline-flex items-center gap-2">
                      <RepMarks results={c.results} />
                      <span className="text-[12px] text-ink-3">
                        {c.repsMet} of {c.repsScored}
                        {notScored > 0 && ` · ${notScored} not scored`}
                      </span>
                    </span>
                  ) : (
                    <span title={c.help ?? undefined}>
                      <ScorePill color="gray">{c.note ?? "Not scored"}</ScorePill>
                    </span>
                  )}
                </td>
                <td className="px-4 py-[7px] text-right whitespace-nowrap">
                  {scored ? (
                    <span className={cn("text-[15px] font-semibold tabular", all ? "text-good-ink" : none ? "text-bad-ink" : "text-ink")}>
                      {c.repsMet}
                      <span className="text-[12px] font-medium text-ink-3">/{c.repsScored}</span>
                    </span>
                  ) : (
                    <span className="text-ink-3">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
