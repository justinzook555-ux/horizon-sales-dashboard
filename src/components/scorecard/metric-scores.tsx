import Link from "next/link";
import { SCORE_METRIC_DEFS, type ScoreMetricKey } from "@/lib/config/scorecard";
import { scoreGap, scoreTarget, scoreValue } from "@/lib/scorecard-format";
import type { CategoryView, CellData } from "@/lib/services/scorecard";
import { cn } from "@/lib/utils";
import { SCORE_STYLE, ScoreMark, ScorePill } from "./score-style";

interface RepLine {
  repId: string;
  name: string;
  cell: CellData;
  facts: string;
}

function status(c: CellData): string {
  if (c.note) return c.note;
  return c.point === 1 ? "Met · 1 point" : "Missed · 0 points";
}

/** Top of a metric's drill-down: the team against target, then every rep, misses first. */
export function MetricScoresPanel({
  metric,
  category,
  reps,
  selectedRepId,
  repHref,
  recordsHref,
}: {
  metric: ScoreMetricKey;
  category: CategoryView;
  reps: RepLine[];
  selectedRepId: string | null;
  repHref: ((repId: string) => string) | null;
  recordsHref: (repId: string) => string;
}) {
  const def = SCORE_METRIC_DEFS[metric];
  const scored = category.repsScored > 0;
  const missed = category.repsScored - category.repsMet;
  return (
    <div className="grid gap-3 xl:grid-cols-[240px_1fr]">
      <div className="flex flex-col rounded-lg border border-line bg-surface p-4">
        <div className="text-[12px] font-medium text-ink-3">Points earned</div>
        {scored ? (
          <>
            <div className="mt-1 flex items-end gap-1">
              <span className={cn("text-[40px] leading-none font-semibold tabular", missed === 0 ? "text-good-ink" : category.repsMet === 0 ? "text-bad-ink" : "text-ink")}>
                {category.repsMet}
              </span>
              <span className="mb-0.5 text-[18px] font-medium text-ink-3 tabular">/ {category.repsScored}</span>
            </div>
            <p className="mt-1 text-[12px] text-ink-2">
              {category.repsMet} {category.repsMet === 1 ? "rep" : "reps"} met the target; {missed} missed
              {category.repsTotal > category.repsScored && `; ${category.repsTotal - category.repsScored} not counted`}.
            </p>
          </>
        ) : (
          <>
            <div className="mt-1 text-[22px] leading-tight font-semibold text-none-ink">{category.note ?? "Not scored"}</div>
            {category.help && <p className="mt-1 text-[12px] text-ink-2">{category.help}</p>}
          </>
        )}
        <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-0.5 border-t border-line pt-3 text-[12px]">
          <dt className="text-ink-3">Target</dt>
          <dd className="text-right font-medium tabular">{category.targetText}</dd>
          <dt className="text-ink-3" title="All the team's records combined">
            Team overall
          </dt>
          <dd className="text-right font-medium tabular">{scoreValue(metric, category.value)}</dd>
        </dl>
      </div>

      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="w-full border-collapse text-[13px]">
          <thead className="border-b border-line bg-[#fafbfc] text-[11px] font-semibold text-ink-3">
            <tr>
              <th className="px-3 py-2 text-left">Rep</th>
              <th className="px-3 py-2 text-right">Actual</th>
              <th className="px-3 py-2 text-right">Target</th>
              <th className="px-3 py-2 text-right">Gap</th>
              <th className="px-3 py-2 text-left">Result</th>
              <th className="px-3 py-2 text-right">Records</th>
              <th className="px-3 py-2 text-left">Behind the number</th>
            </tr>
          </thead>
          <tbody>
            {reps.map((r) => {
              const s = SCORE_STYLE[r.cell.color];
              return (
                <tr key={r.repId} className={cn("border-b border-line last:border-0 hover:bg-hover/50", r.repId === selectedRepId && "bg-brand-wash/60")}>
                  <td className="px-3 py-2 font-medium">
                    {repHref ? (
                      <Link href={repHref(r.repId)} className="hover:underline">
                        {r.name}
                      </Link>
                    ) : (
                      r.name
                    )}
                  </td>
                  <td className={cn("px-3 py-2 text-right font-semibold whitespace-nowrap tabular", s.cell)}>
                    <span className="inline-flex items-center gap-1">
                      {scoreValue(metric, r.cell.value)}
                      <ScoreMark color={r.cell.color} label={r.cell.help ?? undefined} />
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap tabular">{scoreTarget(metric, r.cell.target)}</td>
                  <td className={cn("px-3 py-2 text-right whitespace-nowrap tabular", r.cell.color !== "gray" && s.ink)}>{scoreGap(metric, r.cell.value, r.cell.target)}</td>
                  <td className="px-3 py-2" title={r.cell.help ?? undefined}>
                    <ScorePill color={r.cell.color}>{status(r.cell)}</ScorePill>
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap tabular">
                    <Link href={recordsHref(r.repId)} className="text-ink-2 hover:text-ink hover:underline" title="Show this rep's records below">
                      {r.cell.sample.toLocaleString("en-US")} {def.sampleNoun}
                    </Link>
                  </td>
                  <td className="max-w-[340px] px-3 py-2 text-[12px] text-ink-2">{r.facts || "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
