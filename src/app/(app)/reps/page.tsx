import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { NoAccess } from "@/components/shell/no-access";
import { PageHeader } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { SCORE_STYLE, ScoreMark } from "@/components/scorecard/score-style";
import { HOW_WE_SCORE } from "@/components/scorecard/team-overview";
import { canCompareReps } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { SCORE_METRICS, SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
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
  const scored = d.summary.state === "scored";
  const rows = [...d.rows].sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1) || a.name.localeCompare(b.name));

  return (
    <>
      <PageHeader
        title="Sales Representatives"
        description={`${rows.length} active representative${rows.length === 1 ? "" : "s"} · ${d.frame.filters.range.label}. Open a rep for their full scorecard and action items.`}
        actions={<Toolbar frame={d.frame} />}
      >
        <Filters frame={d.frame} />
      </PageHeader>
      {d.summary.state === "scored" ? (
        <p className="mb-3 text-[13px] text-ink-2">{HOW_WE_SCORE} Each card shows the rep&apos;s score and their three biggest gaps to target.</p>
      ) : (
        <div className="mb-3 rounded-lg border border-line bg-surface px-4 py-3 text-[13px] leading-snug">
          <span className="font-semibold text-none-ink">{d.summary.headline}. </span>
          <span className="text-ink">{d.summary.reason}</span>
          <span className="mt-1 block text-[12px] text-ink-3">
            {d.summary.coverage} {d.summary.nextStep}
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        {rows.map((r) => (
          <Link key={r.repId} href={`/reps/${r.repId}${q}`} className="group flex flex-col rounded-lg border border-line bg-surface p-4 transition-shadow hover:shadow-[0_2px_10px_rgba(21,32,51,0.08)]">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-[15px] font-semibold text-ink group-hover:underline">{r.name}</div>
                <div className="text-[12px] text-ink-3">{r.productLines.join(" · ")}</div>
              </div>
              {scored && (
              <div className="shrink-0 text-right">
                {r.eligible ? (
                  <>
                    <div className={cn("text-[24px] leading-none font-semibold tabular", SCORE_STYLE[r.color].ink)}>
                      {r.points}
                      <span className="text-[13px] font-medium text-ink-3">/{r.eligible}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-ink-3">{r.band}</div>
                  </>
                ) : (
                  <span className="text-[13px] text-ink-3">Not scored</span>
                )}
              </div>
              )}
            </div>
            {scored && (
            <>
            <div className="mt-2 flex gap-1" aria-label="Result in each category">
              {SCORE_METRICS.map((k) => (
                <ScoreMark key={k} color={r.cells[k].color} label={`${SCORE_METRIC_DEFS[k].label}: ${r.cells[k].note ?? (r.cells[k].point === 1 ? "met" : "missed")}`} />
              ))}
            </div>
            <div className="mt-3 border-t border-line pt-2.5">
              <div className="text-[11px] font-semibold tracking-wide text-ink-3 uppercase">Biggest opportunities</div>
              {r.opportunities.length ? (
                <ol className="mt-1.5 space-y-1.5">
                  {r.opportunities.map((o, i) => (
                    <li key={o.key} className="flex gap-2 text-[13px] leading-snug">
                      <span className="mt-px flex size-4 shrink-0 items-center justify-center rounded-full bg-bad-wash text-[10px] font-semibold text-bad-ink">{i + 1}</span>
                      <span className="min-w-0">
                        <span className="font-medium text-ink">{o.label}</span> <span className="text-ink-2 tabular">{o.text}</span>
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="mt-1.5 text-[13px] text-ink-2">
                  {r.eligible === 0 ? "None yet: no category is being counted." : `Met every target that counts (${r.points} of ${r.eligible}).`}
                </p>
              )}
            </div>
            </>
            )}
            {!scored && <div className="mt-3 text-[12px] font-medium text-brand-ink group-hover:underline">Open figures and work list →</div>}
          </Link>
        ))}
      </div>
      {d.inactive.length > 0 && <p className="mt-4 text-[12px] text-ink-3">Inactive (not included in reporting): {d.inactive.join(", ")}.</p>}
    </>
  );
}
