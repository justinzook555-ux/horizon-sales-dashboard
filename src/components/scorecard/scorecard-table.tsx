"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { SCORE_METRICS, SCORE_METRIC_DEFS, type ScoreMetricKey } from "@/lib/config/scorecard";
import type { ScoreColor } from "@/lib/metrics/scorecard";
import { scoreGap, scorePercent, scoreTarget, scoreValue } from "@/lib/scorecard-format";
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
  if (c.target !== null) parts.push(`Target ${scoreTarget(k, c.target)}`, `Gap ${scoreGap(k, c.value, c.target)}`);
  parts.push(c.help ?? (c.point === 1 ? "Met: 1 point" : "Missed: 0 points"));
  return parts.join(" · ");
}

// Sticky column widths (px): name, then score.
const NAME_W = 168;
const SCORE_W = 92;

export function ScorecardTable({
  rows,
  targets,
  columnNotes,
  totals,
  team,
  categoriesTotal,
  query,
  linkReps,
  scored = true,
}: {
  rows: ScoreRow[];
  targets: Record<ScoreMetricKey, string>;
  /** A category's reason when nobody is scored on it ("Not verified"), shown once under its target. */
  columnNotes: Record<ScoreMetricKey, string | null>;
  totals: Record<ScoreMetricKey, { value: number | null }>;
  team: { percent: number | null; points: number; eligible: number; color: ScoreColor };
  categoriesTotal: number;
  query: string;
  linkReps: boolean;
  /**
   * False when nothing is counted for anyone yet: the table then shows the
   * figures only, without the Score column, the gray "not counted" marks or the
   * repeated "Not verified" notes (the page says it once instead).
   */
  scored?: boolean;
}) {
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: scored ? "score" : "name", dir: scored ? "desc" : "asc" });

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
            {scored && <Header k="score" label="Score" className={cn(sticky2, "bg-[#fafbfc] text-left")} style={{ left: NAME_W, minWidth: SCORE_W, width: SCORE_W }} />}
            {SCORE_METRICS.map((k) => (
              <Header key={k} k={k} label={SCORE_METRIC_DEFS[k].short} className="min-w-[84px] text-right" />
            ))}
          </tr>
          <tr className="border-t border-line text-[11px] text-ink-3">
            <th className={cn(sticky1, "bg-[#fafbfc] px-2 py-1 text-left font-medium")}>Target</th>
            {scored && <th className={cn(sticky2, "bg-[#fafbfc] px-2 py-1 text-left font-medium")} style={{ left: NAME_W }} />}
            {SCORE_METRICS.map((k) => (
              <th key={k} className="px-2 py-1 text-right align-top font-medium tabular whitespace-nowrap">
                {targets[k]}
                {scored && columnNotes[k] && <div className="text-[10px] font-semibold text-none-ink">{columnNotes[k]}</div>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => {
            const score = SCORE_STYLE[r.color];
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
                {scored && (
                <td className={cn(sticky2, "bg-surface px-2 py-1.5 group-hover:bg-hover")} style={{ left: NAME_W }}>
                  {r.eligible ? (
                    <div title={`${r.points} of ${r.eligible} points · ${scorePercent(r.percent)} · ${r.band}${r.eligible < categoriesTotal ? ` · ${categoriesTotal - r.eligible} of ${categoriesTotal} categories not counted` : ""}`}>
                      <span className={cn("text-[17px] font-semibold tabular", score.ink)}>
                        {r.points}
                        <span className="text-[12px] font-medium text-ink-3">/{r.eligible}</span>
                      </span>
                      <div className="text-[10px] leading-tight text-ink-3">{r.band}</div>
                    </div>
                  ) : (
                    <span className="text-[12px] text-ink-3" title="No category could be counted">
                      Not scored
                    </span>
                  )}
                </td>
                )}
                {SCORE_METRICS.map((k) => {
                  const c = r.cells[k];
                  const st = SCORE_STYLE[c.color];
                  // Only say why a cell is gray when it differs from the whole column's reason.
                  const own = scored && c.note && c.note !== columnNotes[k] ? c.note : null;
                  return (
                    <td key={k} className={cn("p-0 text-right", scored && st.cell)}>
                      <Link
                        href={withParams(query, `/metrics/${k}`, { rep: r.repId })}
                        title={scored ? cellTitle(k, c) : `${SCORE_METRIC_DEFS[k].label} · ${scoreValue(k, c.value)}`}
                        className="flex h-full flex-col items-end justify-center px-2 py-1.5 tabular hover:underline"
                      >
                        <span className="inline-flex items-center gap-1">
                          <span className={cn(scored && c.color === "gray" && "text-ink-3")}>{scoreValue(k, c.value, true)}</span>
                          {scored && <ScoreMark color={c.color} label={c.help ?? undefined} />}
                        </span>
                        {own && <span className="text-[10px] leading-tight text-none-ink">{own}</span>}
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
            <td className={cn(sticky1, "bg-[#fafbfc] px-2 py-2")}>
              Team overall
              <div className="text-[10px] font-normal text-ink-3">All records combined</div>
            </td>
            {scored && (
            <td className={cn(sticky2, "bg-[#fafbfc] px-2 py-2")} style={{ left: NAME_W }}>
              {team.eligible ? (
                <span className={cn("tabular", SCORE_STYLE[team.color].ink)} title={`${team.points} of ${team.eligible} points`}>
                  {team.points}
                  <span className="text-[12px] font-medium text-ink-3">/{team.eligible}</span>
                </span>
              ) : (
                <span className="text-ink-3">—</span>
              )}
            </td>
            )}
            {SCORE_METRICS.map((k) => (
              <td key={k} className="px-2 py-2 text-right font-medium text-ink-2 tabular">
                <Link href={withParams(query, `/metrics/${k}`, {})} className="hover:underline">
                  {scoreValue(k, totals[k].value, true)}
                </Link>
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
