import type { Metadata } from "next";
import Link from "next/link";
import { ActionList, GroupedActionList } from "@/components/dashboard/action-list";
import { Notice, PageHeader } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { canCompareReps, canExport } from "@/lib/auth/permissions";
import { money } from "@/lib/format";
import { requireViewer } from "@/lib/auth/session";
import { ACTION_REASON_LABELS, TIMING_LABELS, type ActionReasonCode, type Timing } from "@/lib/metrics/action-center";
import { getActionCenter } from "@/lib/services/dashboard";
import type { SearchParams } from "@/lib/services/filters";
import { cn } from "@/lib/utils";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Action Center" };

const TIMING_NOTE: Record<Timing, string> = {
  overdue: "Past the deadline but still worth doing now.",
  today: "Due by close of business today.",
  upcoming: "Can be done now; the deadline is a later day.",
  expired: "The window that counts has closed, so these stay on record. Contacting the customer is still worthwhile but won't change the score.",
};

export default async function ActionCenterPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  const d = await getActionCenter(viewer, await searchParams);
  const { frame, counts } = d;
  const manager = canCompareReps(viewer);
  const link = (extra: Record<string, string | null>) =>
    `/action-center${frameQuery(frame, { priority: d.priority, reason: d.reason, when: d.when, show: d.showUnverified ? "unverified" : null, ...extra })}`;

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

      {manager && counts.unverified > 0 && (
        <div className="mb-3">
          <Notice tone={counts.total === 0 ? "warning" : "info"}>
            {counts.unverified.toLocaleString()} item{counts.unverified === 1 ? "" : "s"} rest on data that hasn&apos;t been verified yet (for example
            emails not imported or calls not linked to the lead), so a rep may already have done the work. They are kept apart and never
            counted as high priority until the matching scorecard category is marked verified in Settings → Scorecard &amp; targets. Reps
            don&apos;t see them.
            {d.showUnverified ? (
              <>
                {" "}
                <Link href={link({ show: null, reason: null })} className="font-medium underline">
                  Back to verified items
                </Link>
              </>
            ) : (
              <>
                {" "}
                <Link href={link({ show: "unverified", priority: null, reason: null, when: null })} className="font-medium underline">
                  Review the unverified items
                </Link>
              </>
            )}
          </Notice>
        </div>
      )}

      {!d.showUnverified && (
        <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          {(Object.keys(TIMING_LABELS) as Timing[]).map((t) => ({ k: t, label: TIMING_LABELS[t], n: counts.byTiming[t] })).map((x) => (
            <Link
              key={x.label}
              href={link({ when: d.when === x.k ? null : x.k, priority: null })}
              className={cn(
                "rounded-lg border bg-surface px-4 py-3 hover:shadow-sm",
                d.when === x.k ? "border-navy ring-1 ring-navy" : "border-line",
              )}
            >
              <div className="text-[12px] text-ink-3">{x.label}</div>
              <div className="text-[22px] font-semibold tabular">{x.n.toLocaleString()}</div>
            </Link>
          ))}
        </div>
      )}
      {d.showUnverified && <h2 className="mb-2 text-[15px] font-semibold text-ink">Unverified items ({counts.unverified.toLocaleString()})</h2>}

      <nav className="no-print mb-4 flex flex-wrap gap-1.5" aria-label="Filter by reason">
        <Link href={link({ reason: null })} className={chip(!d.reason)}>
          Every reason
        </Link>
        {(Object.keys(ACTION_REASON_LABELS) as ActionReasonCode[])
          .filter((code) => counts.byReason[code] > 0 || d.reason === code)
          .map((code) => (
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
      {d.showUnverified ? (
        <ActionList items={d.items} timezone={frame.timezone} showRep={manager} empty="No unverified items for these filters." />
      ) : (
        <GroupedActionList
          timezone={frame.timezone}
          showRep={manager}
          limit={200}
          empty={
            manager && counts.unverified > 0 && counts.total === 0
              ? "No verified items yet: every flagged item rests on data that hasn't been verified (see above)."
              : "Nothing needs attention for these filters."
          }
          groups={(Object.keys(TIMING_LABELS) as Timing[]).map((t) => ({
            key: t,
            title: TIMING_LABELS[t],
            note: TIMING_NOTE[t],
            items: d.items.filter((i) => i.timing === t),
          }))}
        />
      )}
      {d.truncated && <p className="mt-2 text-[12px] text-ink-3">Showing the first 500 items. Narrow the filters or export for the full list.</p>}
      <p className="mt-3 text-[11px] text-ink-3">
        Checks leads created in the last {d.rules.leadDays} days and quotes first sent in the last {d.rules.quoteDays} days. &ldquo;High value&rdquo; means{" "}
        {money(d.rules.highValue)} or more with no activity for {d.rules.staleDays}+ days. These are set in Settings → Business rules.
      </p>
    </>
  );
}
