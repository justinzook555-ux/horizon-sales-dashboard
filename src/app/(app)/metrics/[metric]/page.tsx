import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BarTrendChart, TrendChart } from "@/components/charts/charts";
import { KpiCard, chartUnitFor } from "@/components/dashboard/kpi-card";
import { SimpleTableView } from "@/components/dashboard/simple-table";
import { Notice, PageHeader, Section } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { Card, CardContent } from "@/components/ui/card";
import { canExport } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { KPI_LABELS } from "@/lib/config/metrics";
import type { SearchParams } from "@/lib/services/filters";
import { getMetricDetail, isKpiKey } from "@/lib/services/metric-detail";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export async function generateMetadata({ params }: { params: Promise<{ metric: string }> }): Promise<Metadata> {
  const { metric } = await params;
  return { title: isKpiKey(metric) ? KPI_LABELS[metric] : "Metric" };
}

export default async function MetricPage({ params, searchParams }: { params: Promise<{ metric: string }>; searchParams: Promise<SearchParams> }) {
  const { metric } = await params;
  if (!isKpiKey(metric)) notFound();
  const viewer = await requireViewer();
  const d = await getMetricDetail(viewer, metric, await searchParams);
  const { frame, card } = d;
  const q = frameQuery(frame);
  const unit = chartUnitFor(card.unit);

  return (
    <>
      <div className="no-print mb-2 text-[13px]">
        <Link href={`/${q}`} className="text-ink-3 hover:text-ink">
          ← Team Dashboard
        </Link>
      </div>
      <PageHeader
        title={card.label}
        description={frame.filters.range.label}
        actions={<Toolbar frame={frame} exportReport={canExport(viewer) ? `metric_${metric}` : null} />}
      >
        <Filters frame={frame} showRep={d.canCompare} />
      </PageHeader>

      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <KpiCard card={card} href={`#records`} />
        <Card>
          <CardContent className="pt-4">
            <h2 className="text-[14px] font-semibold">How this is measured</h2>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px] text-ink-2">
              {d.definition.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
            {card.notes.length > 0 && (
              <div className="mt-3 space-y-1.5">
                {card.notes.map((n) => (
                  <Notice key={n}>{n}</Notice>
                ))}
              </div>
            )}
            {card.secondary.length > 0 && (
              <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line pt-3 text-[13px] sm:grid-cols-4">
                {card.secondary.map((s) => (
                  <div key={s.label}>
                    <dt className="text-[12px] text-ink-3">{s.label}</dt>
                    <dd className="font-medium tabular">{s.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {card.references.length > 0 && (
              <div className="mt-4 border-t border-line pt-3">
                <h3 className="text-[12px] font-semibold text-ink-2">Benchmarks for comparison</h3>
                <ul className="mt-1.5 space-y-1 text-[13px]">
                  {card.references.map((r) => (
                    <li key={r.label + r.value} className="flex justify-between gap-3">
                      <span className="text-ink-2">{r.label}</span>
                      <span className="tabular">
                        <span className="font-medium">{r.value}</span>{" "}
                        <span className="text-[11px] uppercase tracking-wide text-ink-3">{r.status}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Section className="mt-8" title={d.trendTitle}>
        <Card>
          <CardContent className="pt-4">
            {metric === "sales" ? (
              <BarTrendChart data={d.trend} unit={unit} name="Dollars sold" ariaLabel={d.trendTitle} />
            ) : (
              <TrendChart data={d.trend} unit={unit} target={card.target?.value ?? null} ariaLabel={d.trendTitle} />
            )}
          </CardContent>
        </Card>
      </Section>

      <Section className="mt-8" title={d.canCompare ? "By representative" : "You and the team"} description={d.breakdownNote ?? undefined}>
        <Card>
          <SimpleTableView table={d.breakdown} nameColumn="Rep" rowHref={(id) => (d.canCompare ? `/reps/${id}${q}` : null)} />
        </Card>
      </Section>

      {d.records && (
        <Section
          className="mt-8"
          title={d.recordsTitle}
          description={
            <>
              {d.recordCount.toLocaleString()} record{d.recordCount === 1 ? "" : "s"}
              {d.recordsTruncated ? " (showing the most recent 300; export for the full list)" : ""}.{d.recordsNote ? ` ${d.recordsNote}` : ""}
              {frame.isDemo ? " Demo records do not link to Salesforce." : ""}
            </>
          }
        >
          <div id="records">
            <Card>
              <SimpleTableView table={d.records} />
            </Card>
          </div>
        </Section>
      )}
    </>
  );
}
