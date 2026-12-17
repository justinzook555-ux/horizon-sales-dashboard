import type { Metadata } from "next";
import { Download, Printer } from "lucide-react";
import { NoAccess } from "@/components/shell/no-access";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/input";
import { canExport, canViewRep } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { PRODUCT_LINES } from "@/lib/config/roster";
import { SCORE_METRICS } from "@/lib/config/scorecard";
import { reportCatalog } from "@/lib/services/reports";
import { loadWorld } from "@/lib/services/world";
import { RANGE_PRESETS } from "@/lib/time/ranges";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Reports" };

/** Reports that include dollars sold or deal size (the financial figures kept out of the scorecard). */
const WITH_DOLLARS = new Set(["weekly_team", "monthly_team", "individual_rep", "product_line", "sales_activity"]);

export default async function ReportsPage() {
  const viewer = await requireViewer();
  if (!canExport(viewer)) return <NoAccess message="Reports and exports are available to management and administrators." />;
  const w = await loadWorld();
  const reps = w.ctx.reps.filter((r) => canViewRep(viewer, r.id));
  const provisional = !w.isDemo && w.ctx.dataset.salesSource === "salesforce_provisional";

  return (
    <>
      <PageHeader
        title="Reports"
        description="Download a spreadsheet (CSV) or open a printable version (use your browser's Print → Save as PDF). Every report states its date range, filters, data source and last sync at the top."
      />
      {w.isDemo && <p className="-mt-2 mb-4 text-[13px] text-brand-ink">Demo mode: reports are stamped as demonstration data.</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        {reportCatalog(SCORE_METRICS.filter((k) => (w.rules.scorecard.scoredMetrics as readonly string[]).includes(k)).length).map((r) => (
          <Card key={r.key}>
            <CardContent className="pt-4">
              <h2 className="text-[15px] font-semibold">{r.title}</h2>
              <p className="mt-0.5 text-[13px] text-ink-2">{r.description}</p>
              {provisional && WITH_DOLLARS.has(r.key) && (
                <p className="mt-1.5 rounded-md bg-warn-wash px-2.5 py-1.5 text-[12px] text-warn-ink">
                  Dollars sold are provisional (Salesforce closed-won) until QuickBooks is connected and verified.
                </p>
              )}
              <form method="get" action="/api/export" className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <input type="hidden" name="report" value={r.key} />
                <label className="col-span-2 flex flex-col gap-1 sm:col-span-1">
                  <span className="text-[11px] font-medium text-ink-3">Date range</span>
                  <NativeSelect name="range" defaultValue={r.defaultRange}>
                    {RANGE_PRESETS.map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.label}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-ink-3">From (custom)</span>
                  <input type="date" name="from" className="h-9 rounded-md border border-line-strong bg-surface px-2 text-sm" />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-ink-3">To (custom)</span>
                  <input type="date" name="to" className="h-9 rounded-md border border-line-strong bg-surface px-2 text-sm" />
                </label>
                <label className="col-span-2 flex flex-col gap-1 sm:col-span-1">
                  <span className="text-[11px] font-medium text-ink-3">Product line</span>
                  <NativeSelect name="pl" defaultValue="">
                    <option value="">All</option>
                    {PRODUCT_LINES.map((pl) => (
                      <option key={pl} value={pl}>
                        {pl}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                {(r.needsRep || r.key === "sales_activity" || r.key === "follow_up_compliance") && (
                  <label className="col-span-2 flex flex-col gap-1">
                    <span className="text-[11px] font-medium text-ink-3">Sales rep{r.needsRep ? " (required)" : ""}</span>
                    <NativeSelect name="rep" defaultValue={r.needsRep ? reps[0]?.id : ""} required={r.needsRep}>
                      {!r.needsRep && <option value="">All reps</option>}
                      {reps.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                )}
                <div className="col-span-2 flex items-end gap-2 sm:col-span-4">
                  <button type="submit" className="inline-flex h-9 items-center gap-1.5 rounded-md bg-navy px-3 text-[13px] font-medium text-white hover:bg-navy-2">
                    <Download className="size-4" aria-hidden /> Download CSV
                  </button>
                  <button
                    type="submit"
                    formAction="/print"
                    formTarget="_blank"
                    className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-[13px] font-medium text-ink hover:bg-hover"
                  >
                    <Printer className="size-4" aria-hidden /> Printable version
                  </button>
                </div>
              </form>
            </CardContent>
          </Card>
        ))}
      </div>
    </>
  );
}
