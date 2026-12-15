import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import type { ScoreColor } from "@/lib/metrics/scorecard";
import { percentWhole, scoreGap, scoreValue } from "@/lib/scorecard-format";
import type { RepScorecardData } from "@/lib/services/scorecard";
import { cn } from "@/lib/utils";
import { SCORE_STYLE, ScoreMark, ScorePill } from "./score-style";
import { ChangeBadge } from "./team-overview";

const SCOPE_LABEL: Record<string, string> = { company: "Company", product_line: "Product line", rep: "Rep goal" };

export function RepScoreHero({ d }: { d: RepScorecardData }) {
  const s = d.score;
  const color: ScoreColor = s?.color ?? "gray";
  return (
    <div className="flex h-full flex-col rounded-lg border border-line bg-surface p-4">
      <div className="text-[12px] font-medium text-ink-3">Score</div>
      {s && s.eligible > 0 ? (
        <>
          <div className="mt-1 flex items-end gap-1.5">
            <span className={cn("text-[48px] leading-none font-semibold tracking-tight tabular", SCORE_STYLE[color].ink)}>{s.points}</span>
            <span className="mb-1 text-[20px] font-medium text-ink-3 tabular">/ {s.eligible}</span>
            <ScoreMark color={color} className="mb-2 ml-1" />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <ScorePill color={color}>{s.band}</ScorePill>
            <ChangeBadge now={s.percent} before={d.previous?.percent ?? null} />
          </div>
          <dl className="mt-auto grid grid-cols-2 gap-x-3 gap-y-0.5 pt-3 text-[12px]">
            <dt className="text-ink-3">As a percent</dt>
            <dd className="text-right font-medium tabular">{percentWhole(s.percent)}</dd>
            <dt className="text-ink-3">Previous</dt>
            <dd className="text-right font-medium tabular" title={d.previousLabel}>
              {d.previous && d.previous.eligible > 0 ? `${d.previous.points} / ${d.previous.eligible}` : "—"}
            </dd>
            <dt className="text-ink-3">Metrics scored</dt>
            <dd className="text-right font-medium tabular">{s.eligible} of 10</dd>
          </dl>
        </>
      ) : (
        <>
          <div className="mt-1 text-[40px] leading-none font-semibold text-none-ink">—</div>
          <p className="mt-2 text-[12px] leading-snug text-ink-2">Not scored yet: no metric has a target, enough records and scoring switched on.</p>
        </>
      )}
    </div>
  );
}

export function Opportunities({ d, hrefFor }: { d: RepScorecardData; hrefFor: (key: string) => string }) {
  return (
    <div className="flex h-full flex-col rounded-lg border border-line bg-surface p-4">
      <div className="text-[12px] font-medium text-ink-3">Top improvement opportunities</div>
      {d.opportunities.length ? (
        <ol className="mt-2 space-y-2.5">
          {d.opportunities.map((o, i) => (
            <li key={o.key} className="flex gap-2">
              <span className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-bad-wash text-[11px] font-semibold text-bad-ink">{i + 1}</span>
              <div className="min-w-0 text-[13px] leading-snug">
                <Link href={hrefFor(o.key)} className="font-medium text-ink hover:underline">
                  {o.text}
                </Link>
                {o.facts && <div className="text-[12px] text-ink-2">{o.facts}</div>}
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-2 text-[13px] text-ink-2">Every scored metric is on target.</p>
      )}
    </div>
  );
}

export function RepMetricTable({ d, hrefFor }: { d: RepScorecardData; hrefFor: (key: string) => string }) {
  const peers = d.canCompare && d.peers.length > 0;
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="w-full border-collapse text-[13px]">
        <thead className="border-b border-line bg-[#fafbfc] text-[11px] font-semibold text-ink-3">
          <tr>
            <th className="px-3 py-2 text-left">Metric</th>
            <th className="px-3 py-2 text-right">Actual</th>
            <th className="px-3 py-2 text-right">Target</th>
            <th className="px-3 py-2 text-right">Gap</th>
            <th className="px-3 py-2 text-right">Previous</th>
            {peers && <th className="px-3 py-2 text-right" title={`Reps whose main line is ${d.primary}: ${d.peers.join(", ")}`}>Peers ({d.peers.length})</th>}
            {peers && <th className="px-3 py-2 text-right">Peers met</th>}
            {d.canCompare && <th className="px-3 py-2 text-right">Team per rep</th>}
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
                  {m.cohortLabel && <div className="text-[11px] text-ink-3">{m.cohortLabel}</div>}
                </td>
                <td className={cn("px-3 py-2 text-right font-semibold whitespace-nowrap tabular", st.cell)}>
                  <span className="inline-flex items-center gap-1">
                    {scoreValue(m.key, c?.value ?? null)}
                    <ScoreMark color={color} label={c?.note ?? undefined} />
                  </span>
                </td>
                <td className="px-3 py-2 text-right whitespace-nowrap tabular">
                  {scoreValue(m.key, c?.target ?? null)}
                  {m.targetScope && <div className="text-[10px] text-ink-3">{SCOPE_LABEL[m.targetScope]}</div>}
                </td>
                <td className={cn("px-3 py-2 text-right whitespace-nowrap tabular", color !== "gray" && st.ink)}>{c?.target != null ? scoreGap(m.key, c.value, c.target) : "—"}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap text-ink-2 tabular">{scoreValue(m.key, m.previous)}</td>
                {peers && <td className="px-3 py-2 text-right whitespace-nowrap text-ink-2 tabular">{scoreValue(m.key, m.peers)}</td>}
                {peers && <td className="px-3 py-2 text-right whitespace-nowrap text-ink-2 tabular">{m.peersMet ?? "—"}</td>}
                {d.canCompare && <td className="px-3 py-2 text-right whitespace-nowrap text-ink-2 tabular">{scoreValue(m.key, m.team)}</td>}
                <td className="max-w-[320px] px-3 py-2 text-[12px] text-ink-2">{c?.note ?? m.facts ?? ""}</td>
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
