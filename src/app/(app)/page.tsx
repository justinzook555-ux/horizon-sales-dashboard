import type { Metadata } from "next";
import { KpiCard } from "@/components/dashboard/kpi-card";
import { TeamTable } from "@/components/dashboard/team-table";
import { Notice, PageHeader, Section } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { canExport } from "@/lib/auth/permissions";
import { dateOnly } from "@/lib/format";
import { requireViewer } from "@/lib/auth/session";
import { getTeamDashboard } from "@/lib/services/dashboard";
import type { SearchParams } from "@/lib/services/filters";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Team Dashboard" };

export default async function TeamDashboardPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  const d = await getTeamDashboard(viewer, await searchParams);
  const { frame } = d;
  const q = frameQuery(frame);
  const selectedRep = frame.filters.repId ? frame.reps.find((r) => r.id === frame.filters.repId) : null;
  const subject = selectedRep ? selectedRep.name : frame.filters.productLine ? `${frame.filters.productLine} team` : "Whole sales team";

  return (
    <>
      <PageHeader
        title="Team Dashboard"
        description={
          <>
            {subject} · {frame.filters.range.label}. Percentages combine everyone&apos;s records (they are not averages of individual
            percentages).
          </>
        }
        actions={<Toolbar frame={frame} exportReport={canExport(viewer) ? "team_summary" : null} printReport={canExport(viewer) ? "team_summary" : null} />}
      >
        <Filters frame={frame} showRep={d.table.canCompare} />
      </PageHeader>

      <div className="space-y-3">
        {frame.salesSource === "salesforce_provisional" && (
          <Notice tone="warning">
            Dollars sold are provisional: they come from Salesforce closed-won opportunities until QuickBooks is connected and verified.
          </Notice>
        )}
      </div>

      <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {d.cards.map((c) => (
          <KpiCard key={c.key} card={c} href={`/metrics/${c.key}${q}`} />
        ))}
      </div>

      <Section
        className="mt-8"
        title={d.table.canCompare ? "Team comparison" : "Your figures and the team"}
        description={d.table.cohortNote ?? "Quote measures use quotes whose windows have closed; newer quotes are left out until they can be judged."}
      >
        <TeamTable rows={d.table.rows} total={d.table.total} query={q} linkReps={d.table.canCompare} />
      </Section>

      {d.table.canCompare && (
        <details className="mt-6 rounded-lg border border-line bg-surface px-4 py-3 text-[13px] text-ink-2">
          <summary className="cursor-pointer font-medium text-ink">About this data</summary>
          <ul className="mt-2 grid gap-1 sm:grid-cols-2">
            <li>Duplicate call logs removed: {d.dataQuality.duplicateCallsRemoved.toLocaleString()}</li>
            <li>Quote revisions grouped into one quote: {d.dataQuality.quoteRevisionsGrouped.toLocaleString()}</li>
            <li>Payments grouped into single deals: {d.dataQuality.transactionsGroupedIntoDeals.toLocaleString()}</li>
            <li>Records owned by people outside the roster (excluded): {d.dataQuality.recordsOwnedByNonRoster.toLocaleString()}</li>
            <li>Leads without a product line: {d.dataQuality.leadsWithoutProductLine.toLocaleString()}</li>
            <li>Quoted opportunities without an amount: {d.dataQuality.quotedOppsWithoutAmount.toLocaleString()}</li>
            <li>Calls with an unknown result: {d.dataQuality.callsWithUnknownResult.toLocaleString()}</li>
            <li>Call data available from: {dateOnly(`${frame.callDataFrom}T12:00:00Z`, frame.timezone)} (earlier periods show N/A, not zero)</li>
          </ul>
        </details>
      )}
    </>
  );
}
