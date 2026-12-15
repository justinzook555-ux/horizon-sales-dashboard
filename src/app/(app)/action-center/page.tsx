import type { Metadata } from "next";
import Link from "next/link";
import { ActionList } from "@/components/dashboard/action-list";
import { Notice, PageHeader } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { canCompareReps, canExport } from "@/lib/auth/permissions";
import { money } from "@/lib/format";
import { requireViewer } from "@/lib/auth/session";
import { ACTION_REASON_LABELS, type ActionReasonCode } from "@/lib/metrics/action-center";
import { getActionCenter } from "@/lib/services/dashboard";
import type { SearchParams } from "@/lib/services/filters";
import { cn } from "@/lib/utils";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Action Center" };

export default async function ActionCenterPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  const d = await getActionCenter(viewer, await searchParams);
  const { frame, counts } = d;
  const manager = canCompareReps(viewer);
  const link = (extra: Record<string, string | null>) =>
    `/action-center${frameQuery(frame, { priority: d.priority, reason: d.reason, ...extra })}`;

  const chip = (active: boolean) =>
    cn("rounded-full border px-3 py-1 text-[13px]", active ? "border-navy bg-navy text-white" : "border-line-strong bg-surface text-ink-2 hover:bg-hover");

  return (
    <>
      <PageHeader
        title="Action Center"
        description={
          manager
            ? "Open leads and quotes that need attention now, across the team. Read-only: links open the record in Salesforce."
            : "Your open leads and quotes that need attention now. Read-only: links open the record in Salesforce."
        }
        actions={<Toolbar frame={frame} exportReport={canExport(viewer) ? "action_center" : null} />}
      >
        <Filters frame={frame} showRep={manager} showRange={false} />
      </PageHeader>

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { k: null, label: "All items", n: counts.total },
          { k: "high", label: "High priority", n: counts.high },
          { k: "medium", label: "Medium", n: counts.medium },
          { k: "low", label: "Low", n: counts.low },
        ].map((x) => (
          <Link
            key={x.label}
            href={link({ priority: x.k })}
            className={cn(
              "rounded-lg border bg-surface px-4 py-3 hover:shadow-sm",
              (d.priority ?? null) === x.k ? "border-navy ring-1 ring-navy" : "border-line",
            )}
          >
            <div className="text-[12px] text-ink-3">{x.label}</div>
            <div className="text-[22px] font-semibold tabular">{x.n.toLocaleString()}</div>
          </Link>
        ))}
      </div>

      <nav className="no-print mb-4 flex flex-wrap gap-1.5" aria-label="Filter by reason">
        <Link href={link({ reason: null })} className={chip(!d.reason)}>
          Every reason
        </Link>
        {(Object.keys(ACTION_REASON_LABELS) as ActionReasonCode[]).map((code) => (
          <Link key={code} href={link({ reason: code })} className={chip(d.reason === code)}>
            {ACTION_REASON_LABELS[code]} <span className="tabular opacity-70">({counts.byReason[code]})</span>
          </Link>
        ))}
      </nav>

      {frame.isDemo && (
        <div className="mb-3">
          <Notice>Demo records don&apos;t link to Salesforce. In live mode each customer name opens the Salesforce record in a new tab.</Notice>
        </div>
      )}
      <ActionList items={d.items} timezone={frame.timezone} showRep={manager} empty="Nothing needs attention for these filters." />
      {d.truncated && <p className="mt-2 text-[12px] text-ink-3">Showing the first 500 items. Narrow the filters or export for the full list.</p>}
      <p className="mt-3 text-[11px] text-ink-3">
        Checks leads created in the last {d.rules.leadDays} days and quotes first sent in the last {d.rules.quoteDays} days. &ldquo;High value&rdquo; means{" "}
        {money(d.rules.highValue)} or more with no activity for {d.rules.staleDays}+ days. These are set in Settings → Business rules.
      </p>
    </>
  );
}
