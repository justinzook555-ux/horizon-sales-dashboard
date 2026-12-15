import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import Link from "next/link";
import { SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import { percentWhole, scoreGap, scoreValue } from "@/lib/scorecard-format";
import type { AttentionView, CategoryView, TeamScoreView } from "@/lib/services/scorecard";
import { cn } from "@/lib/utils";
import { SCORE_STYLE, ScoreMark, ScorePill, TargetBar } from "./score-style";

/** "+6 pct. pts" / "−3 pct. pts" against the previous period, with an arrow. */
export function ChangeBadge({ now, before, unit = "pct. pts", className }: { now: number | null; before: number | null; unit?: string; className?: string }) {
  if (now === null || before === null) return <span className={cn("text-[12px] text-ink-3", className)}>No earlier score</span>;
  const d = Math.round(now) - Math.round(before);
  const Icon = d > 0 ? ArrowUpRight : d < 0 ? ArrowDownRight : Minus;
  const cls = d > 0 ? "text-good-ink" : d < 0 ? "text-bad-ink" : "text-ink-3";
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-[12px] font-medium", cls, className)} title="Change in percentage points from the previous period">
      <Icon className="size-3.5" aria-hidden />
      {d > 0 ? "+" : d < 0 ? "−" : "±"}
      {Math.abs(d)} {unit}
    </span>
  );
}

export function TeamScoreHero({ team, settingsHref }: { team: TeamScoreView; settingsHref: string | null }) {
  const s = SCORE_STYLE[team.color];
  const scored = team.eligible > 0;
  return (
    <div className="flex flex-1 flex-col rounded-lg border border-line bg-surface p-4">
      <div className="text-[12px] font-medium text-ink-3">Team score</div>
      {scored ? (
        <>
          <div className="mt-1 flex items-end gap-2">
            <span className={cn("text-[48px] leading-none font-semibold tracking-tight tabular", s.ink)}>{percentWhole(team.percent)}</span>
            <ScoreMark color={team.color} className="mb-2" />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <ScorePill color={team.color}>{team.band}</ScorePill>
            <ChangeBadge now={team.percent} before={team.previousPercent} />
          </div>
          <dl className="mt-auto grid grid-cols-2 gap-x-3 gap-y-0.5 pt-3 text-[12px]">
            <dt className="text-ink-3">Points</dt>
            <dd className="text-right font-medium tabular">
              {team.points} of {team.eligible}
            </dd>
            <dt className="text-ink-3">Target</dt>
            <dd className="text-right font-medium tabular">{team.target}%</dd>
            <dt className="text-ink-3">Previous</dt>
            <dd className="text-right font-medium tabular">{percentWhole(team.previousPercent)}</dd>
            <dt className="text-ink-3">Scored</dt>
            <dd className="text-right font-medium tabular">
              {team.eligible} of {team.possible}
            </dd>
          </dl>
        </>
      ) : (
        <>
          <div className="mt-1 text-[40px] leading-none font-semibold text-none-ink">—</div>
          <p className="mt-2 text-[12px] leading-snug text-ink-2">
            Not scored yet.{" "}
            {team.enabledCount === 0
              ? "No metric is switched on for scoring."
              : "No rep has a metric with enough data and a target in this period."}
          </p>
          {settingsHref && (
            <Link href={settingsHref} className="mt-auto pt-3 text-[12px] font-medium text-brand-ink hover:underline">
              Set targets and switch on scoring →
            </Link>
          )}
        </>
      )}
    </div>
  );
}

export function CategoryTile({ c, href }: { c: CategoryView; href: string }) {
  const s = SCORE_STYLE[c.color];
  const def = SCORE_METRIC_DEFS[c.key];
  return (
    <Link
      href={href}
      className={cn(
        "group flex min-w-0 flex-col rounded-lg border bg-surface px-3 py-2.5 transition-colors hover:border-line-strong hover:bg-hover/40",
        c.weak ? "border-bad/50 ring-1 ring-bad/30" : "border-line",
      )}
    >
      <span className="truncate text-[12px] font-medium text-ink-2 group-hover:text-ink" title={def.label}>
        {def.label}
      </span>
      <div className="mt-1 flex items-center gap-1.5">
        <span className={cn("text-[22px] leading-tight font-semibold tabular", c.color === "gray" ? "text-ink-2" : s.ink)}>{scoreValue(c.key, c.value, true)}</span>
        <ScoreMark color={c.color} label={c.note ?? undefined} />
      </div>
      <div className="mt-0.5 truncate text-[11px] text-ink-3 tabular">
        {c.target !== null ? (
          <>
            Target {scoreValue(c.key, c.target, true)} · <span className="font-medium text-ink-2">{scoreGap(c.key, c.value, c.target)}</span>
          </>
        ) : (
          "No target set"
        )}
      </div>
      <TargetBar attainment={c.attainment} color={c.color} className="mt-1.5" />
      <div className="mt-1.5 flex items-center justify-between gap-1 text-[11px] text-ink-3">
        <span className="truncate">{c.note ? c.note : `${c.repsMet} of ${c.repsScored} reps met`}</span>
        {c.weak && <span className="shrink-0 rounded bg-bad-wash px-1.5 py-px text-[10px] font-semibold text-bad-ink">Bottom 3</span>}
      </div>
    </Link>
  );
}

export function CategoryGrid({ categories, hrefFor }: { categories: CategoryView[]; hrefFor: (key: string) => string }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      {categories.map((c) => (
        <CategoryTile key={c.key} c={c} href={hrefFor(c.key)} />
      ))}
    </div>
  );
}

function Item({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-surface px-3.5 py-3">
      <div className="text-[12px] font-semibold text-ink-3">{title}</div>
      <div className="mt-1 text-[13px] leading-snug text-ink">{children}</div>
    </div>
  );
}

export function AttentionPanel({
  a,
  metricHref,
  repHref,
}: {
  a: AttentionView;
  metricHref: (key: string, repId?: string) => string;
  repHref: ((repId: string) => string) | null;
}) {
  if (!a.scored) {
    return (
      <p className="rounded-lg border border-dashed border-line-strong bg-surface px-4 py-3 text-[13px] text-ink-2">
        The summary of where to focus appears here once metrics are scored.
      </p>
    );
  }
  return (
    <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
      <Item title="Weakest metric">
        {a.weakest ? (
          <Link href={metricHref(a.weakest.key)} className="hover:underline">
            {a.weakest.text}
          </Link>
        ) : (
          "—"
        )}
        {a.repsBelow && <p className="mt-1.5 text-ink-2">{a.repsBelow}</p>}
      </Item>
      <Item title="Largest gaps">
        {a.gaps.length ? (
          <ul className="space-y-1">
            {a.gaps.map((g) => (
              <li key={`${g.repId}-${g.key}`}>
                <Link href={metricHref(g.key, g.repId)} className="hover:underline">
                  {g.text}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          "No rep is below target on a scored metric."
        )}
      </Item>
      <Item title="Most improved">
        {a.improved ? (
          <Link href={metricHref(a.improved.key)} className="hover:underline">
            {a.improved.text}
          </Link>
        ) : (
          "No metric improved on the previous period."
        )}
      </Item>
      <Item title="Coaching priorities">
        {a.coaching.length ? (
          <ol className="list-decimal space-y-1 pl-4">
            {a.coaching.map((c) => (
              <li key={`${c.repId}-${c.key}`}>
                {repHref ? (
                  <Link href={repHref(c.repId)} className="hover:underline">
                    {c.text}
                  </Link>
                ) : (
                  c.text
                )}
              </li>
            ))}
          </ol>
        ) : (
          "Everyone scored is meeting target."
        )}
      </Item>
    </div>
  );
}
