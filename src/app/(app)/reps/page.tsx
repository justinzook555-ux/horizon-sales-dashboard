import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { NoAccess } from "@/components/shell/no-access";
import { PageHeader } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { StatusIcon } from "@/components/ui/status";
import { canCompareReps } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { NA, hours, money, num1, pct } from "@/lib/format";
import type { TeamColumnKey, TeamRow } from "@/lib/metrics/team-table";
import { getRepsOverview } from "@/lib/services/dashboard";
import type { SearchParams } from "@/lib/services/filters";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Sales Representatives" };

const FIGURES: { key: TeamColumnKey; label: string; value: (r: TeamRow) => string }[] = [
  { key: "dollarsSold", label: "Dollars sold", value: (r) => money(r.dollarsSold) },
  { key: "winRate", label: "Win rate", value: (r) => pct(r.winRate) },
  { key: "firstContactHours", label: "First contact (median)", value: (r) => hours(r.firstContactHours) },
  { key: "followUp", label: "Follow-up", value: (r) => pct(r.followUp) },
  { key: "engagement", label: "Engagement", value: (r) => pct(r.engagement) },
  { key: "talkBeforeQuote", label: "Talk before quote", value: (r) => pct(r.talkBeforeQuote) },
  { key: "outboundCalls", label: "Outbound / week", value: (r) => (r.outboundPerWeek === null ? NA : num1(r.outboundPerWeek)) },
];

export default async function RepsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  if (!canCompareReps(viewer)) {
    if (viewer.repId) redirect(`/reps/${viewer.repId}`);
    return <NoAccess />;
  }
  const d = await getRepsOverview(viewer, await searchParams);
  const q = frameQuery(d.frame, {}, false);

  return (
    <>
      <PageHeader
        title="Sales Representatives"
        description={`${d.rows.length} active representative${d.rows.length === 1 ? "" : "s"} · ${d.frame.filters.range.label}. Open a rep for their full dashboard.`}
        actions={<Toolbar frame={d.frame} />}
      >
        <Filters frame={d.frame} />
      </PageHeader>
      {d.cohortNote && <p className="-mt-2 mb-4 text-[12px] text-ink-3">{d.cohortNote}</p>}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {d.rows.map((r) => {
          const statuses = Object.values(r.status);
          const good = statuses.filter((s) => s === "good").length;
          const bad = statuses.filter((s) => s === "critical").length;
          const warn = statuses.filter((s) => s === "warning").length;
          return (
            <Link
              key={r.repId}
              href={`/reps/${r.repId}${q}`}
              className="group rounded-lg border border-line bg-surface p-4 transition-shadow hover:shadow-[0_2px_10px_rgba(21,32,51,0.08)]"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[15px] font-semibold text-ink group-hover:text-series-1">{r.name}</div>
                  <div className="text-[12px] text-ink-3">{r.productLines.join(" · ")}</div>
                </div>
                <div className="flex shrink-0 gap-2 text-[11px] text-ink-2">
                  {good > 0 && <span className="inline-flex items-center gap-0.5"><StatusIcon status="good" /> {good}</span>}
                  {warn > 0 && <span className="inline-flex items-center gap-0.5"><StatusIcon status="warning" /> {warn}</span>}
                  {bad > 0 && <span className="inline-flex items-center gap-0.5"><StatusIcon status="critical" /> {bad}</span>}
                </div>
              </div>
              <dl className="mt-3 space-y-1.5 text-[13px]">
                {FIGURES.map((f) => (
                  <div key={f.key} className="flex items-center justify-between gap-2">
                    <dt className="text-ink-3">{f.label}</dt>
                    <dd className="flex items-center gap-1.5 font-medium tabular">
                      {r.status[f.key] && <StatusIcon status={r.status[f.key]!} />}
                      <span className={f.value(r) === NA ? "font-normal text-ink-3" : undefined}>{f.value(r)}</span>
                    </dd>
                  </div>
                ))}
              </dl>
            </Link>
          );
        })}
      </div>
      {d.inactive.length > 0 && <p className="mt-4 text-[12px] text-ink-3">Inactive (not included in reporting): {d.inactive.join(", ")}.</p>}
    </>
  );
}
