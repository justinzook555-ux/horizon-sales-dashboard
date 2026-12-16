import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import type { ScoreColor } from "@/lib/metrics/scorecard";
import { scoreGap, scoreTarget, scoreValue } from "@/lib/scorecard-format";
import type { RepScorecardData } from "@/lib/services/scorecard";
import { cn } from "@/lib/utils";
import { SCORE_STYLE, ScoreMark } from "./score-style";

const SCOPE_LABEL: Record<string, string> = { company: "Company", product_line: "Product line", rep: "Rep goal" };

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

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
