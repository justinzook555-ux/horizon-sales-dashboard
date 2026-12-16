import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Circle, CircleLegend, SCORE_INK } from "@/components/scoreboard/circle";
import { NoAccess } from "@/components/shell/no-access";
import { PageHeader } from "@/components/shell/page-header";
import { Filters, Toolbar } from "@/components/shell/toolbar";
import { canCompareReps } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { perfectText } from "@/lib/metrics/board";
import type { SearchParams } from "@/lib/services/filters";
import { getTeamScorecard } from "@/lib/services/scorecard";
import { cn } from "@/lib/utils";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Sales Representatives" };

/** One card per salesperson, in scoreboard order, with the same circles and numbers. */
export default async function RepsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  if (!canCompareReps(viewer)) {
    if (viewer.repId) redirect(`/reps/${viewer.repId}`);
    return <NoAccess />;
  }
  const d = await getTeamScorecard(viewer, await searchParams);
  const { board } = d;

  return (
    <>
      <PageHeader title="Sales Representatives" description={`${d.period} · ${d.subject}`} actions={<Toolbar frame={d.frame} />}>
        <Filters frame={d.frame} />
      </PageHeader>
      <CircleLegend className="mb-3" />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
        {board.rows.map((r) => (
          <Link key={r.repId} href={r.href} className="group flex flex-col rounded-2xl border border-line bg-surface p-5 transition-shadow hover:shadow-[0_2px_12px_rgba(21,32,51,0.08)]">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="truncate text-[18px] font-semibold text-ink group-hover:underline">{r.fullName}</div>
                <div className={cn("mt-0.5 text-[13px]", r.perfect ? "font-semibold text-good-ink" : "text-ink-3")}>{perfectText(r)}</div>
              </div>
              <div className="shrink-0 text-right leading-none">
                {r.percent === null ? (
                  <span className="text-[24px] font-semibold text-ink-3">—</span>
                ) : (
                  <>
                    <div className="font-bold text-ink tabular-nums">
                      <span className="text-[32px]">{r.points}</span>
                      <span className="text-[20px] text-ink-3">/{r.eligible}</span>
                    </div>
                    <div className={cn("mt-1 text-[13px] font-semibold tabular-nums", SCORE_INK[r.color])}>{Math.round(r.percent)}%</div>
                  </>
                )}
              </div>
            </div>
            <ul className="mt-4 grid grid-cols-3 gap-x-2 gap-y-3 sm:grid-cols-6">
              {board.columns.map((c) => {
                const cell = r.cells[c.key];
                if (!cell) return null;
                return (
                  <li key={c.key} className="flex flex-col items-center gap-1 text-center" aria-label={cell.label}>
                    <Circle color={cell.color} size="md" />
                    <span className="text-[14px] leading-none font-semibold text-ink tabular-nums">{cell.number}</span>
                    <span className="text-[10.5px] leading-tight text-ink-3">{c.label}</span>
                  </li>
                );
              })}
            </ul>
          </Link>
        ))}
      </div>
    </>
  );
}
