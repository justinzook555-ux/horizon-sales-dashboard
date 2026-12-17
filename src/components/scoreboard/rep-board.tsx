import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { perfectText, type BoardColumn, type BoardRow } from "@/lib/metrics/board";
import type { RepScorecardData } from "@/lib/services/scorecard";
import { cn } from "@/lib/utils";
import { Circle, CircleLegend, SCORE_INK } from "./circle";
import { CircleCell } from "./scoreboard";

/**
 * One salesperson's header: name, points, percent and what a perfect score
 * still needs, then their circles with each target and number.
 */
export function RepHeader({ name, row, columns }: { name: string; row: BoardRow | null; columns: BoardColumn[] }) {
  const scored = row !== null && row.percent !== null;
  return (
    <section aria-label="Score" className="rounded-2xl border border-line bg-surface px-5 py-5 sm:px-8 sm:py-6">
      <h1 className="text-[15px] font-bold tracking-[0.14em] text-ink-2 uppercase">{name}</h1>
      <div className="mt-2 flex flex-wrap items-end gap-x-8 gap-y-2">
        <div className="leading-none font-bold text-ink tabular-nums">
          {scored ? (
            <>
              <span className="text-[64px] tracking-[-0.03em] sm:text-[80px]">{row.points}</span>
              <span className="text-[44px] text-ink-3">/{row.eligible}</span>
              <span className="ml-3 text-[22px] font-bold tracking-wide text-ink-2 uppercase">points</span>
            </>
          ) : (
            <span className="text-[56px] text-ink-3">—</span>
          )}
        </div>
        {scored && <div className={cn("pb-2 text-[44px] leading-none font-bold tabular-nums", SCORE_INK[row.color])}>{Math.round(row.percent!)}%</div>}
      </div>
      <p className={cn("mt-2 text-[16px] font-semibold", row?.perfect ? "text-good-ink" : "text-ink-2")}>{row ? perfectText(row) : "Not scored yet"}</p>

      {row && columns.length > 0 && (
        <ul className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6" aria-label="Targets">
          {columns.map((c) => {
            const cell = row.cells[c.key];
            if (!cell) return null;
            return (
              <li key={c.key} className="flex flex-col items-center rounded-xl border border-line px-2 pt-3 pb-2 text-center">
                <Link href={c.href} prefetch={false} className="text-[13px] leading-tight font-bold text-ink hover:underline">
                  {c.label}
                </Link>
                <span className="mt-0.5 text-[11px] font-semibold tracking-wide text-ink-3 uppercase">
                  Target <span className="text-ink-2 normal-case">{cell.target ?? c.target}</span>
                </span>
                <div className="mt-2">
                  <CircleCell cell={{ ...cell, target: null }} size="lg" />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <CircleLegend className="mt-4" />
    </section>
  );
}

/** "How to earn your next points": the closest red circles first, then the ones already settled. */
export function NextPoints({ next, settled }: { next: RepScorecardData["nextPoints"]; settled: RepScorecardData["settled"] }) {
  return (
    <section aria-label="How to earn your next points" className="rounded-2xl border border-line bg-surface px-6 py-5">
      <h2 className="text-[17px] font-bold text-ink">How to earn your next points</h2>
      {next.length ? (
        <ol className="mt-3 divide-y divide-line">
          {next.map((n, i) => (
            <li key={n.key} className="flex gap-4 py-3">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-navy text-[13px] font-bold text-white">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="text-[12px] font-bold tracking-wide text-ink-3 uppercase">{n.label} · +1 point</span>
                  {n.when && <span className="rounded-full bg-hover px-2 py-0.5 text-[11px] font-semibold text-ink-2">{n.when}</span>}
                </div>
                <p className="mt-1 text-[15px] leading-snug font-semibold text-ink">
                  <span className="sr-only">Raises your score now: </span>
                  {n.action}
                </p>
                {n.more && (
                  <p className="mt-1.5 text-[13px] text-ink-2">
                    <span className="mr-1.5 rounded bg-hover px-1.5 py-0.5 text-[11px] font-semibold text-ink-3">Rest of the period</span>
                    {n.more}
                  </p>
                )}
                {n.note && <p className="mt-0.5 text-[12px] text-ink-3">{n.note}</p>}
              </div>
              <Link href={n.href} prefetch={false} className="self-center text-[13px] font-semibold whitespace-nowrap text-navy hover:underline">
                Records <ArrowRight className="inline size-3.5" aria-hidden />
              </Link>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-2 text-[14px] text-ink-2">{settled.length ? "No point can still be earned this period." : "Nothing to catch up on: every target that counts is met."}</p>
      )}
      {settled.length > 0 && (
        <div className="mt-3 border-t border-line pt-3">
          <h3 className="text-[12px] font-bold tracking-wide text-ink-3 uppercase">Already missed this period</h3>
          <p className="mt-0.5 text-[12px] text-ink-3">These can't be made up this period.</p>
          <ul className="mt-1.5 space-y-1.5">
            {settled.map((s) => (
              <li key={s.key} className="flex items-start gap-2 text-[13px]">
                <Circle color="red" size="sm" className="mt-px" />
                <span className="min-w-0">
                  <Link href={s.href} prefetch={false} className="font-semibold text-ink hover:underline">
                    {s.label}
                  </Link>{" "}
                  <span className="text-ink-2 tabular-nums">{s.number}</span>
                  {s.why && <span className="block text-[12px] text-ink-3">{s.why}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
