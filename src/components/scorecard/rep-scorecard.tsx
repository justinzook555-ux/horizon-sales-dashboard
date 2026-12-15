import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import type { ScoreColor } from "@/lib/metrics/scorecard";
import { scoreGap, scorePercent, scoreTarget, scoreValue } from "@/lib/scorecard-format";
import type { RepScorecardData } from "@/lib/services/scorecard";
import { cn } from "@/lib/utils";
import { SCORE_STYLE, ScoreMark, ScorePill } from "./score-style";
import { ChangeBadge, HOW_WE_SCORE } from "./team-overview";

const SCOPE_LABEL: Record<string, string> = { company: "Company", product_line: "Product line", rep: "Rep goal" };

export function RepScoreHero({ d }: { d: RepScorecardData }) {
  const s = d.score;
  const color: ScoreColor = s?.color ?? "gray";
  const scored = !!s && s.eligible > 0;
  return (
    <div className="flex h-full flex-col rounded-lg border border-line bg-surface p-5">
      <div className="text-[11px] font-semibold tracking-[0.08em] text-ink-3 uppercase">Score</div>
      {scored ? (
        <>
          <div className="mt-2 flex flex-wrap items-end gap-x-3 gap-y-1">
            <span className={cn("text-[56px] leading-[0.9] font-semibold tracking-tight tabular", SCORE_STYLE[color].ink)}>{s.points}</span>
            <span className="mb-1 text-[22px] font-medium text-ink-3 tabular">/ {s.eligible}</span>
            <div className="mb-1 ml-1 flex flex-col items-start gap-1">
              <ScorePill color={color}>{s.band}</ScorePill>
              <ChangeBadge now={s.percent} before={d.previous?.percent ?? null} />
            </div>
          </div>
          <p className="mt-3 text-[13px] text-ink-2">
            {s.points} of {s.eligible} points ({scorePercent(s.percent)}) · last period{" "}
            <span title={d.previousLabel}>{d.previous && d.previous.eligible > 0 ? `${d.previous.points} of ${d.previous.eligible}` : "not scored"}</span>
          </p>
          {s.eligible < d.categoriesTotal && (
            <p className="mt-1 text-[12px] text-ink-3">
              {d.categoriesTotal - s.eligible} of {d.categoriesTotal} categories not counted (the table below says why).
            </p>
          )}
        </>
      ) : (
        <>
          <div className="mt-2 text-[32px] leading-none font-semibold text-none-ink">Not scored yet</div>
          <p className="mt-2 text-[13px] leading-snug text-ink-2">No category can be counted yet: each needs verified data, an approved target and enough records.</p>
        </>
      )}
      <div className="mt-auto pt-3">
        <div className="rounded-md bg-brand-wash/60 px-3 py-2 text-[12px] leading-snug text-ink">
          <span className="font-semibold">How we score: </span>
          {HOW_WE_SCORE}
        </div>
      </div>
    </div>
  );
}

/** Categories whose drill-down can list just the misses. */
const HAS_MISS_LIST = new Set(["first_contact", "follow_up", "engagement", "talk_before_quote"]);

export function Opportunities({ d, hrefFor }: { d: RepScorecardData; hrefFor: (key: string, extra?: Record<string, string>) => string }) {
  const scored = !!d.score && d.score.eligible > 0;
  return (
    <div className="flex h-full flex-col rounded-lg border border-line bg-surface p-5">
      <div className="text-[11px] font-semibold tracking-[0.08em] text-ink-3 uppercase">Three biggest opportunities</div>
      {d.opportunities.length ? (
        <ol className="mt-3 space-y-3">
          {d.opportunities.map((o, i) => (
            <li key={o.key} className="flex gap-2.5">
              <span className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-bad-wash text-[11px] font-semibold text-bad-ink">{i + 1}</span>
              <div className="min-w-0 text-[13px] leading-snug">
                <div>
                  <Link href={hrefFor(o.key)} className="font-semibold text-ink hover:underline">
                    {o.label}
                  </Link>{" "}
                  <span className="text-ink-2 tabular">{o.text}</span>
                </div>
                {o.facts && <div className="text-[12px] text-ink-2">{o.facts}</div>}
                <Link
                  href={`${hrefFor(o.key, HAS_MISS_LIST.has(o.key) ? { missed: "1" } : {})}#records`}
                  className="text-[12px] font-medium text-brand-ink hover:underline"
                >
                  {HAS_MISS_LIST.has(o.key) ? "See the records to act on →" : "See the records →"}
                </Link>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-3 text-[13px] text-ink-2">
          {scored ? `Met every target that counts (${d.score!.points} of ${d.score!.eligible}).` : "None yet: no category is being counted."}
        </p>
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
            <th className="px-3 py-2 text-left">Category</th>
            <th className="px-3 py-2 text-right">Actual</th>
            <th className="px-3 py-2 text-right">Target</th>
            <th className="px-3 py-2 text-right">Gap</th>
            <th className="px-3 py-2 text-left">Result</th>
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
                  {m.cohortLabel && <div className="text-[11px] text-ink-3">{m.cohortLabel}</div>}
                </td>
                <td className={cn("px-3 py-2 text-right font-semibold whitespace-nowrap tabular", st.cell)}>
                  <span className="inline-flex items-center gap-1">
                    {scoreValue(m.key, c?.value ?? null)}
                    <ScoreMark color={color} label={c?.help ?? undefined} />
                  </span>
                </td>
                <td className="px-3 py-2 text-right whitespace-nowrap tabular">
                  {scoreTarget(m.key, c?.target ?? null)}
                  {m.targetScope && <div className="text-[10px] text-ink-3">{SCOPE_LABEL[m.targetScope]}</div>}
                </td>
                <td className={cn("px-3 py-2 text-right whitespace-nowrap tabular", color !== "gray" && st.ink)}>{c?.target != null ? scoreGap(m.key, c.value, c.target) : "—"}</td>
                <td className="px-3 py-2 whitespace-nowrap" title={c?.help ?? undefined}>
                  {c?.point === 1 ? (
                    <span className="text-[12px] font-semibold text-good-ink">Met · 1 point</span>
                  ) : c?.point === 0 ? (
                    <span className="text-[12px] font-semibold text-bad-ink">Missed · 0 points</span>
                  ) : (
                    <span className="text-[12px] font-medium text-none-ink">{c?.note ?? "Not scored"}</span>
                  )}
                </td>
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
