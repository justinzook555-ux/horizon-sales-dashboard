import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import Link from "next/link";
import { scorePercent } from "@/lib/scorecard-format";
import type { CategoryView, TeamScoreView } from "@/lib/services/scorecard";
import { cn } from "@/lib/utils";
import { SCORE_STYLE, ScorePill } from "./score-style";

/** The one sentence that explains the whole scorecard. Shown wherever a score is. */
export const HOW_WE_SCORE = "Each sales rep earns 1 point for every category where they meet their target.";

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
function GoalBar({ percent, goal, color }: { percent: number; goal: number; color: keyof typeof SCORE_STYLE }) {
  return (
    <div className="relative mt-3 h-2.5 w-full rounded-full bg-[#eceef2]" aria-hidden>
      <div className={cn("h-full rounded-full", SCORE_STYLE[color].bar)} style={{ width: `${Math.max(1, Math.min(100, percent))}%` }} />
      <div className="absolute -top-1 -bottom-1 w-0.5 rounded bg-ink" style={{ left: `${Math.min(100, goal)}%` }} />
    </div>
  );
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

/** What the possible points are and what is left out, in a line or two. */
function Coverage({ team }: { team: TeamScoreView }) {
  const lines: string[] = [];
  if (team.leftOut.length) {
    const groups = new Map<string, string[]>();
    for (const c of team.leftOut) groups.set(c.note, [...(groups.get(c.note) ?? []), c.label]);
    const entries = [...groups.entries()];
    lines.push(
      entries.length === 1 && team.leftOut.length === team.categoriesTotal
        ? `Not counted: all ${team.categoriesTotal} categories (${entries[0][0].toLowerCase()}).`
        : `Not counted: ${entries.map(([note, labels]) => `${labels.join(", ")} (${note.toLowerCase()})`).join("; ")}.`,
    );
  }
  if (team.partialPointsLeftOut > 0) lines.push(`${plural(team.partialPointsLeftOut, "point")} left out where a rep has no approved target or too few records.`);
  return (
    <div className="space-y-0.5 text-[12px] leading-snug text-ink-3">
      <p>
        Possible: {team.reps} reps × {team.categoriesTotal} categories = {team.possible} points
        {team.eligible < team.possible && team.eligible > 0 && <> · {team.eligible} counted</>}
      </p>
      {lines.map((l) => (
        <p key={l}>{l}</p>
      ))}
    </div>
  );
}

export function TeamScoreHero({ team, settingsHref }: { team: TeamScoreView; settingsHref: string | null }) {
  const scored = team.eligible > 0;
  const s = SCORE_STYLE[team.color];
  return (
    <div className="flex h-full flex-col rounded-lg border border-line bg-surface p-5">
      <div className="text-[11px] font-semibold tracking-[0.08em] text-ink-3 uppercase">Horizon Structures · Team score</div>
      {scored ? (
        <>
          <div className="mt-2 flex flex-wrap items-end gap-x-4 gap-y-2">
            <span className={cn("text-[64px] leading-[0.9] font-semibold tracking-tight tabular", s.ink)}>{scorePercent(team.percent)}</span>
            <div className="mb-1 flex flex-col items-start gap-1">
              <ScorePill color={team.color}>{team.band}</ScorePill>
              <ChangeBadge now={team.percent} before={team.previousPercent} />
            </div>
          </div>
          <p className="mt-3 text-[15px] text-ink">
            <strong className="tabular">{team.points}</strong> of <strong className="tabular">{team.eligible}</strong> points earned
          </p>
          <GoalBar percent={team.percent ?? 0} goal={team.target} color={team.color} />
          <p className="mt-2 text-[13px] text-ink-2">
            Team goal: <strong className="text-ink">{team.target}%</strong>
            {" · "}
            {team.needed > 0 ? (
              <span>
                <strong className="text-bad-ink tabular">{team.needed}</strong> more {team.needed === 1 ? "point" : "points"} needed
              </span>
            ) : (
              <span className="font-medium text-good-ink">Goal reached</span>
            )}
          </p>
        </>
      ) : (
        <>
          <div className="mt-2 text-[36px] leading-none font-semibold text-none-ink">Not scored yet</div>
          <p className="mt-3 text-[13px] leading-snug text-ink-2">
            {team.verifiedCount === 0
              ? "No category has been verified yet, so no points are counted. Nobody is marked down while the data is being checked."
              : "No rep has an approved target and enough records in a verified category for this period."}
          </p>
          {settingsHref && (
            <Link href={settingsHref} className="mt-2 text-[13px] font-medium text-brand-ink hover:underline">
              Check the data and set targets →
            </Link>
          )}
        </>
      )}
      <div className="mt-4 rounded-md bg-brand-wash/60 px-3 py-2 text-[13px] leading-snug text-ink">
        <span className="font-semibold">How we score: </span>
        {HOW_WE_SCORE}
      </div>
      <div className="mt-2">
        <Coverage team={team} />
      </div>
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
