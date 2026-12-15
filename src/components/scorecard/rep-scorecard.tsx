import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import type { ScoreColor } from "@/lib/metrics/scorecard";
import { scoreGap, scoreTarget, scoreValue } from "@/lib/scorecard-format";
import type { NextAction } from "@/lib/metrics/next-actions";
import type { RepScorecardData } from "@/lib/services/scorecard";
import { cn } from "@/lib/utils";
import { SCORE_STYLE, ScoreMark, ScorePill } from "./score-style";
import { ChangeBadge, GoalBar, ScoreSetup } from "./team-overview";

const SCOPE_LABEL: Record<string, string> = { company: "Company", product_line: "Product line", rep: "Rep goal" };

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export function RepScoreHero({
  d,
  setupLinks,
  gapHref,
}: {
  d: RepScorecardData;
  setupLinks: { data: string; scorecard: string } | null;
  gapHref: (key: string) => string;
}) {
  const summary = d.summary;
  if (summary.state === "setup" || !d.score) {
    return summary.state === "setup" ? <ScoreSetup title="Score" summary={summary} setupLinks={setupLinks} /> : null;
  }
  const s = d.score;
  const color: ScoreColor = s.color;
  return (
    <div className="flex h-full flex-col rounded-lg border border-line bg-surface p-5">
      <div className="text-[11px] font-semibold tracking-[0.08em] text-ink-3 uppercase">Score</div>
      <div className="mt-2 flex flex-wrap items-end gap-x-3 gap-y-1">
        <span className={cn("text-[56px] leading-[0.9] font-semibold tracking-tight tabular", SCORE_STYLE[color].ink)}>{summary.percentText}</span>
        <div className="mb-1 ml-1 flex flex-col items-start gap-1">
          <ScorePill color={color}>{s.band}</ScorePill>
          <ChangeBadge now={s.percent} before={d.previous?.percent ?? null} />
        </div>
      </div>
      <p className="mt-3 text-[15px] font-medium text-ink tabular">{summary.pointsText}</p>
      <GoalBar percent={summary.percent} goal={d.teamTarget} color={color} />
      <p className="mt-2 text-[13px] text-ink-2 tabular">
        {summary.goalText}
        {" · "}
        <span className={cn("font-semibold", summary.needed > 0 ? "text-bad-ink" : "text-good-ink")}>{summary.neededText}</span>
      </p>
      <p className="mt-1 text-[12px] text-ink-3">
        Last period ({d.previousLabel}): {d.previous && d.previous.eligible > 0 ? `${d.previous.points} of ${d.previous.eligible} points` : "not scored"}
      </p>
      {summary.biggestGap && (
        <Link href={gapHref(summary.biggestGap.key)} className="group mt-3 block rounded-md border border-bad/30 bg-bad-wash/50 px-3 py-2 text-[13px] leading-snug">
          <span className="font-semibold text-ink">Biggest gap: </span>
          <span className="font-semibold text-bad-ink group-hover:underline">{summary.biggestGap.label}</span>
          <span className="block text-ink-2">{summary.biggestGap.text} →</span>
        </Link>
      )}
      <div className="mt-3 rounded-md bg-brand-wash/60 px-3 py-2 text-[12px] leading-snug text-ink">
        <span className="font-semibold">How we score: </span>
        {summary.rule}
      </div>
      <p className="mt-2 text-[12px] leading-snug text-ink-3">{summary.coverage}</p>
    </div>
  );
}

const TIMING_CHIP: Record<NextAction["timing"], string> = {
  overdue: "bg-bad-wash text-bad-ink",
  today: "bg-warn-wash text-warn-ink",
  upcoming: "bg-brand-wash text-brand-ink",
};

/**
 * Up to three things the rep can still do, each with a number, a deadline and
 * a link to those records. Misses that can no longer change are listed apart.
 */
export function NextActions({ d, canSetUp }: { d: RepScorecardData; canSetUp: boolean }) {
  const n = d.next;
  const nothingVerified = d.verifiedCount === 0;
  return (
    <div className="flex h-full flex-col rounded-lg border border-line bg-surface p-5">
      <div className="text-[11px] font-semibold tracking-[0.08em] text-ink-3 uppercase">Next actions</div>
      {n.actions.length ? (
        <ol className="mt-3 space-y-3">
          {n.actions.map((a, i) => (
            <li key={a.key} className="flex gap-2.5">
              <span className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-navy text-[11px] font-semibold text-white">{i + 1}</span>
              <div className="min-w-0 text-[13px] leading-snug">
                <div className="font-semibold text-ink">{a.text}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className={cn("rounded-full px-1.5 py-px text-[11px] font-semibold", TIMING_CHIP[a.timing])}>{a.dueText}</span>
                  {a.href && (
                    <Link href={a.href} className="text-[12px] font-medium text-brand-ink hover:underline">
                      See {a.count === 1 ? "it" : "them"} →
                    </Link>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-3 text-[13px] text-ink-2">
          {nothingVerified
            ? "Next actions appear here once management has verified the data behind them."
            : "Nothing due right now from verified work."}
        </p>
      )}
      {n.more > 0 && <p className="mt-2 text-[12px] text-ink-3">{n.more} more in the work list below.</p>}
      {n.expired.length > 0 && (
        <div className="mt-4 border-t border-line pt-3 text-[12px] leading-snug text-ink-2">
          <div className="font-semibold text-ink">Already missed (on record, can&apos;t be changed now)</div>
          <ul className="mt-1 space-y-0.5">
            {n.expired.map((e) => (
              <li key={e.code}>
                {e.text}
                {e.href && (
                  <>
                    {" "}
                    <Link href={e.href} className="font-medium text-brand-ink hover:underline">
                      Review →
                    </Link>
                  </>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-1 text-ink-3">Still worth contacting these customers, but it won&apos;t change the score.</p>
        </div>
      )}
      {canSetUp && n.unverified > 0 && (
        <p className="mt-3 rounded-md bg-[#f6f7f9] px-2.5 py-1.5 text-[12px] text-ink-2">
          Management only: {n.unverified} more {n.unverified === 1 ? "item rests" : "items rest"} on data that isn&apos;t verified yet, so {n.unverified === 1 ? "it is" : "they are"} not shown to the rep.
        </p>
      )}
    </div>
  );
}

export function RepMetricTable({ d, hrefFor }: { d: RepScorecardData; hrefFor: (key: string) => string }) {
  const peers = d.canCompare && d.peers.length > 0;
  // Nothing counted yet: show the figures only, without eight identical "not counted" labels.
  const scored = d.summary.state === "scored";
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="w-full border-collapse text-[13px]">
        <thead className="border-b border-line bg-[#fafbfc] text-[11px] font-semibold text-ink-3">
          <tr>
            <th className="px-3 py-2 text-left">Category</th>
            <th className="px-3 py-2 text-right">Actual</th>
            <th className="px-3 py-2 text-right">Target</th>
            <th className="px-3 py-2 text-right">Gap</th>
            {scored && <th className="px-3 py-2 text-left">Result</th>}
            {peers && (
              <th className="px-3 py-2 text-right" title={`Reps whose main line is ${d.primary}: ${d.peers.join(", ")}`}>
                {d.primary} peers ({d.peers.length})
              </th>
            )}
            <th className="px-3 py-2 text-left">Behind the number</th>
            <th className="w-6" />
          </tr>
        </thead>
        <tbody>
          {d.metrics.map((m) => {
            const c = m.cell;
            const color: ScoreColor = c?.color ?? "gray";
            const st = SCORE_STYLE[color];
            return (
              <tr key={m.key} className="group border-b border-line last:border-0 hover:bg-hover/50">
                <td className="px-3 py-2">
                  <Link href={hrefFor(m.key)} className="font-medium text-ink hover:underline">
                    {m.label}
                  </Link>
                  {(m.judgedLabel ?? m.cohortLabel) && <div className="text-[11px] text-ink-3">Judged: {lowerFirst(m.judgedLabel ?? m.cohortLabel!)}</div>}
                </td>
                <td className={cn("px-3 py-2 text-right font-semibold whitespace-nowrap tabular", scored && st.cell)}>
                  <span className="inline-flex items-center gap-1">
                    {scoreValue(m.key, c?.value ?? null)}
                    {scored && <ScoreMark color={color} label={c?.help ?? undefined} />}
                  </span>
                </td>
                <td className="px-3 py-2 text-right whitespace-nowrap tabular">
                  {scoreTarget(m.key, c?.target ?? null)}
                  {m.targetScope && <div className="text-[10px] text-ink-3">{SCOPE_LABEL[m.targetScope]}</div>}
                </td>
                <td className={cn("px-3 py-2 text-right whitespace-nowrap tabular", scored && color !== "gray" && st.ink)}>{c?.target != null ? scoreGap(m.key, c.value, c.target) : "—"}</td>
                {scored && (
                <td className="px-3 py-2 whitespace-nowrap" title={c?.help ?? undefined}>
                  {c?.point === 1 ? (
                    <span className="text-[12px] font-semibold text-good-ink">Met · 1 point</span>
                  ) : c?.point === 0 ? (
                    <span className="text-[12px] font-semibold text-bad-ink">Missed · 0 points</span>
                  ) : (
                    <span className="text-[12px] font-medium text-none-ink">{c?.note ?? "Not scored"}</span>
                  )}
                </td>
                )}
                {peers && (
                  <td className="px-3 py-2 text-right whitespace-nowrap text-ink-2 tabular">
                    {scoreValue(m.key, m.peers)}
                    {m.peersMet && <div className="text-[10px] text-ink-3">{m.peersMet} met</div>}
                  </td>
                )}
                <td className="max-w-[340px] px-3 py-2 text-[12px] text-ink-2">{m.facts || "—"}</td>
                <td className="pr-2 text-ink-3">
                  <Link href={hrefFor(m.key)} aria-label={`${SCORE_METRIC_DEFS[m.key].label} detail`}>
                    <ChevronRight className="size-4" />
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
