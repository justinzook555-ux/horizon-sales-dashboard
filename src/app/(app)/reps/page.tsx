import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { NoAccess } from "@/components/shell/no-access";
import { PageHeader } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { SCORE_STYLE, ScoreLegend, ScoreMark, ScorePill } from "@/components/scorecard/score-style";
import { canCompareReps } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { SCORE_METRICS, SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import { scoreValue } from "@/lib/scorecard-format";
import type { SearchParams } from "@/lib/services/filters";
import { getTeamScorecard } from "@/lib/services/scorecard";
import { cn } from "@/lib/utils";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Sales Representatives" };

export default async function RepsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  if (!canCompareReps(viewer)) {
    if (viewer.repId) redirect(`/reps/${viewer.repId}`);
    return <NoAccess />;
  }
  const d = await getTeamScorecard(viewer, await searchParams);
  const q = frameQuery(d.frame, {}, false);
  const rows = [...d.rows].sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1) || a.name.localeCompare(b.name));

  return (
    <>
      <PageHeader
        title="Sales Representatives"
        description={`${rows.length} active representative${rows.length === 1 ? "" : "s"} · ${d.frame.filters.range.label}. Open a rep for their full scorecard.`}
        actions={<Toolbar frame={d.frame} />}
      >
        <Filters frame={d.frame} />
      </PageHeader>
      <div className="mb-3">
        <ScoreLegend yellowFrom={d.team.yellowFrom} />
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        {rows.map((r) => (
          <Link key={r.repId} href={`/reps/${r.repId}${q}`} className="group rounded-lg border border-line bg-surface p-4 transition-shadow hover:shadow-[0_2px_10px_rgba(21,32,51,0.08)]">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-[15px] font-semibold text-ink group-hover:underline">{r.name}</div>
                <div className="text-[12px] text-ink-3">{r.productLines.join(" · ")}</div>
              </div>
              <div className="shrink-0 text-right">
                {r.eligible ? (
                  <>
                    <div className={cn("text-[22px] leading-none font-semibold tabular", SCORE_STYLE[r.color].ink)}>
                      {r.points}
                      <span className="text-[13px] font-medium text-ink-3">/{r.eligible}</span>
                    </div>
                    <ScorePill color={r.color} className="mt-1">
                      {r.band}
                    </ScorePill>
                  </>
                ) : (
                  <span className="text-[13px] text-ink-3">Not scored</span>
                )}
              </div>
            </div>
            <dl className="mt-3 space-y-1 text-[13px]">
              {SCORE_METRICS.map((k) => {
                const c = r.cells[k];
                return (
                  <div key={k} className="flex items-center justify-between gap-2">
                    <dt className="text-ink-3">{SCORE_METRIC_DEFS[k].label}</dt>
                    <dd className="flex items-center gap-1.5 font-medium tabular">
                      <span className={c.color === "gray" ? "font-normal text-ink-3" : undefined}>{scoreValue(k, c.value)}</span>
                      <ScoreMark color={c.color} label={c.note ?? undefined} />
                    </dd>
                  </div>
                );
              })}
            </dl>
          </Link>
        ))}
      </div>
      {d.inactive.length > 0 && <p className="mt-4 text-[12px] text-ink-3">Inactive (not included in reporting): {d.inactive.join(", ")}.</p>}
    </>
  );
}
