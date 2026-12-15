"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { SCORE_METRICS, SCORE_METRIC_DEFS, type ScoreMetricKey } from "@/lib/config/scorecard";
import type { ScoreColor } from "@/lib/metrics/scorecard";
import { percentWhole, scoreGap, scoreValue } from "@/lib/scorecard-format";
import type { CellData, ScoreRow } from "@/lib/services/scorecard";
import { cn } from "@/lib/utils";
import { SCORE_STYLE, ScoreMark } from "./score-style";

type SortKey = "name" | "score" | ScoreMetricKey;

function withParams(base: string, path: string, extra: Record<string, string>): string {
  const p = new URLSearchParams(base.startsWith("?") ? base.slice(1) : base);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  const s = p.toString();
  return `${path}${s ? `?${s}` : ""}`;
}

function sortValue(r: ScoreRow, k: SortKey): number | string | null {
  if (k === "name") return r.name;
  if (k === "score") return r.percent === null ? null : r.percent * 1000 + r.points;
  return r.cells[k].value;
}

function cellTitle(k: ScoreMetricKey, c: CellData): string {
  const parts = [SCORE_METRIC_DEFS[k].label, `Actual ${scoreValue(k, c.value)}`];
  if (c.target !== null) parts.push(`Target ${scoreValue(k, c.target)}`, `Gap ${scoreGap(k, c.value, c.target)}`);
  if (c.note) parts.push(c.note);
  else parts.push(c.point === 1 ? "1 point" : "0 points");
  return parts.join(" · ");
}

// Sticky column widths (px): name, then score.
const NAME_W = 168;
const SCORE_W = 92;

export function ScorecardTable({
  rows,
  targets,
  totals,
  team,
  query,
  linkReps,
}: {
  rows: ScoreRow[];
  targets: Record<ScoreMetricKey, string>;
  totals: Record<ScoreMetricKey, { value: number | null; target: number | null; color: ScoreColor }>;
  team: { percent: number | null; points: number; eligible: number; color: ScoreColor };
  query: string;
  linkReps: boolean;
}) {
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "score", dir: "desc" });

  const sorted = useMemo(() => {
    const out = [...rows];
    out.sort((a, b) => {
      const va = sortValue(a, sort.key);
      const vb = sortValue(b, sort.key);
      // Unscored / missing always sink to the bottom.
      if (va === null && vb === null) return a.name.localeCompare(b.name);
      if (va === null) return 1;
      if (vb === null) return -1;
      const c = typeof va === "string" ? va.localeCompare(vb as string) : va - (vb as number);
      return sort.dir === "asc" ? c : -c;
    });
    return out;
  }, [rows, sort]);

  const toggle = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "name" ? "asc" : "desc" }));

  const Header = ({ k, label, className, style }: { k: SortKey; label: string; className?: string; style?: React.CSSProperties }) => {
    const active = sort.key === k;
    const Icon = sort.dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <th
        className={cn("h-9 px-2 py-1.5 text-[11px] leading-tight font-semibold text-ink-3", className)}
        style={style}
        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      >
        <button type="button" onClick={() => toggle(k)} className={cn("inline-flex items-center gap-0.5 hover:text-ink", active && "text-ink")}>
          {label}
          {active && <Icon className="size-3" aria-hidden />}
        </button>
      </th>
    );
  };

  const sticky1 = "sticky left-0 z-10";
  const sticky2 = "sticky z-10 shadow-[inset_-1px_0_0_var(--color-line)]";

  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="w-full border-collapse text-[13px]">
        <thead className="border-b border-line bg-[#fafbfc]">
          <tr>
            <Header k="name" label="Rep" className={cn(sticky1, "bg-[#fafbfc] text-left")} style={{ minWidth: NAME_W, width: NAME_W }} />
            <Header k="score" label="Score" className={cn(sticky2, "bg-[#fafbfc] text-left")} style={{ left: NAME_W, minWidth: SCORE_W, width: SCORE_W }} />
            {SCORE_METRICS.map((k) => (
              <Header key={k} k={k} label={SCORE_METRIC_DEFS[k].short} className="min-w-[84px] text-right" />
            ))}
          </tr>
          <tr className="border-t border-line text-[11px] text-ink-3">
            <th className={cn(sticky1, "bg-[#fafbfc] px-2 py-1 text-left font-medium")}>Target</th>
            <th className={cn(sticky2, "bg-[#fafbfc] px-2 py-1 text-left font-medium")} style={{ left: NAME_W }} />
            {SCORE_METRICS.map((k) => (
              <th key={k} className="px-2 py-1 text-right font-medium tabular whitespace-nowrap">
                {targets[k]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => {
            const score = SCORE_STYLE[r.color];
            const change = r.percent !== null && r.previous?.percent != null ? Math.round(r.percent) - Math.round(r.previous.percent) : null;
            return (
              <tr key={r.repId} className="group border-b border-line last:border-0">
                <td className={cn(sticky1, "bg-surface px-2 py-1.5 group-hover:bg-hover")}>
                  {linkReps ? (
                    <Link href={withParams(query, `/reps/${r.repId}`, {})} className="font-medium text-ink hover:underline">
                      {r.name}
                    </Link>
                  ) : (
                    <span className="font-medium">{r.name}</span>
                  )}
                  <div className="truncate text-[11px] text-ink-3">{r.productLines.join(", ")}</div>
                </td>
                <td className={cn(sticky2, "bg-surface px-2 py-1.5 group-hover:bg-hover")} style={{ left: NAME_W }}>
                  {r.eligible ? (
                    <div className="flex items-center gap-1" title={`${r.band} · ${percentWhole(r.percent)} · ${r.eligible} of 10 metrics scored`}>
                      <span className={cn("text-[16px] font-semibold tabular", score.ink)}>
                        {r.points}
                        <span className="text-[12px] font-medium text-ink-3">/{r.eligible}</span>
                      </span>
                      <ScoreMark color={r.color} label={r.band ?? undefined} />
                      {change !== null && change !== 0 && (
                        <span className={cn("text-[10px] font-medium tabular", change > 0 ? "text-good-ink" : "text-bad-ink")}>
                          {change > 0 ? "▲" : "▼"}
                          {Math.abs(change)}
                        </span>
                      )}
                    </div>
                  ) : (
                    <span className="text-ink-3" title="No metric could be scored">
                      —
                    </span>
                  )}
                </td>
                {SCORE_METRICS.map((k) => {
                  const c = r.cells[k];
                  const st = SCORE_STYLE[c.color];
                  return (
                    <td key={k} className={cn("p-0 text-right", st.cell)}>
                      <Link
                        href={withParams(query, `/metrics/${k}`, { rep: r.repId })}
                        title={cellTitle(k, c)}
                        className="flex h-full items-center justify-end gap-1 px-2 py-2 tabular hover:underline"
                      >
                        <span className={cn(c.color === "gray" && "text-ink-3")}>{scoreValue(k, c.value, true)}</span>
                        <ScoreMark color={c.color} label={c.note ?? undefined} />
                      </Link>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
        <tfoot className="border-t-2 border-line-strong bg-[#fafbfc] font-semibold">
          <tr>
            <td className={cn(sticky1, "bg-[#fafbfc] px-2 py-2")}>Team</td>
            <td className={cn(sticky2, "bg-[#fafbfc] px-2 py-2")} style={{ left: NAME_W }}>
              {team.eligible ? (
                <span className={cn("inline-flex items-center gap-1 tabular", SCORE_STYLE[team.color].ink)} title={`${team.points} of ${team.eligible} points`}>
                  {percentWhole(team.percent)}
                  <ScoreMark color={team.color} />
                </span>
              ) : (
                <span className="text-ink-3">—</span>
              )}
            </td>
            {SCORE_METRICS.map((k) => {
              const t = totals[k];
              return (
                <td key={k} className={cn("px-2 py-2 text-right tabular", SCORE_STYLE[t.color].cell)}>
                  <Link href={withParams(query, `/metrics/${k}`, {})} className="inline-flex items-center justify-end gap-1 hover:underline">
                    <span className={cn(t.color === "gray" && "text-ink-3")}>{scoreValue(k, t.value, true)}</span>
                    <ScoreMark color={t.color} />
                  </Link>
                </td>
              );
            })}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
