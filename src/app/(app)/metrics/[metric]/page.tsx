import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { BarTrendChart, TrendChart } from "@/components/charts/charts";
import { KpiCard, chartUnitFor } from "@/components/dashboard/kpi-card";
import { SimpleTableView } from "@/components/dashboard/simple-table";
import { SortableTableView } from "@/components/dashboard/sortable-table";
import { Notice, PageHeader, Section } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { Card, CardContent } from "@/components/ui/card";
import { canExport } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { MetricScoresPanel } from "@/components/scorecard/metric-scores";
import { ScoreLegend } from "@/components/scorecard/score-style";
import { KPI_LABELS, type KpiKey } from "@/lib/config/metrics";
import { SCORE_METRIC_DEFS, isScoreMetricKey, type ScoreMetricKey } from "@/lib/config/scorecard";
import type { SearchParams } from "@/lib/services/filters";
import { getMetricDetail, isKpiKey } from "@/lib/services/metric-detail";
import { getMetricScores } from "@/lib/services/scorecard";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

/** Older links (before the scorecard) open the matching scorecard category. */
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

const LEGACY: Partial<Record<KpiKey, ScoreMetricKey>> = { speed_to_contact: "first_contact", calls: "outbound_calls" };

/**
 * What a /metrics/<x> address shows: a scorecard category (with every rep
 * against target), or a reporting figure that is not scored (dollars sold).
 */
function resolve(requested: string): { key: ScoreMetricKey | null; metric: KpiKey } | null {
  if (isScoreMetricKey(requested)) {
    const detail = SCORE_METRIC_DEFS[requested].detail;
    return detail ? { key: requested, metric: detail } : null;
  }
  if (!isKpiKey(requested)) return null;
  const key = LEGACY[requested] ?? null;
  const detail = key ? SCORE_METRIC_DEFS[key].detail : null;
  return key && detail ? { key, metric: detail } : { key: null, metric: requested };
}

/** "Action items done" has no metric page: its items are in the Action Center (for the same rep and product line). */
function actionCenterFor(sp: SearchParams): string {
  const q = new URLSearchParams();
  for (const k of ["rep", "pl"] as const) {
    const v = sp[k];
    if (typeof v === "string" && v) q.set(k, v);
  }
  const s = q.toString();
  return `/action-center${s ? `?${s}` : ""}`;
}

export async function generateMetadata({ params }: { params: Promise<{ metric: string }> }): Promise<Metadata> {
  const { metric } = await params;
  const r = resolve(metric);
  return { title: !r ? "Metric" : r.key ? SCORE_METRIC_DEFS[r.key].label : KPI_LABELS[r.metric] };
}

export default async function MetricPage({ params, searchParams }: { params: Promise<{ metric: string }>; searchParams: Promise<SearchParams> }) {
  const { metric: requested } = await params;
  if (isScoreMetricKey(requested) && !SCORE_METRIC_DEFS[requested].detail) redirect(actionCenterFor(await searchParams));
  const r = resolve(requested);
  if (!r) notFound();
  const { key, metric } = r;
  const viewer = await requireViewer();
  const sp = await searchParams;
  const onlyMissed = sp.missed === "1";
  const judged = sp.judged === "1";
  const [d, scores] = await Promise.all([
    getMetricDetail(viewer, metric, sp, { uncohorted: key === "quotes_created", onlyMissed, judged }),
    key ? getMetricScores(viewer, key, sp) : Promise.resolve(null),
  ]);
  const { frame, card } = d;
  const qNoRep = frameQuery(frame, {}, false);
  const unit = key === "quotes_created" ? "count" : chartUnitFor(card.unit);
  const slug = key ?? metric;
  const title = key ? SCORE_METRIC_DEFS[key].label : KPI_LABELS[metric];
  const here = (extra: Record<string, string | null>, withRep = true) =>
    `/metrics/${slug}${frameQuery(frame, { missed: onlyMissed ? "1" : null, judged: d.judgedToggle.on ? "1" : null, ...extra }, withRep)}`;
  const pill = (on: boolean) =>
    on
      ? "rounded-md bg-navy px-3 py-1.5 text-[12px] font-medium text-white hover:bg-navy-2"
      : "rounded-md border border-line-strong bg-surface px-3 py-1.5 text-[12px] font-medium text-ink hover:bg-hover";
  const selectedRep = frame.filters.repId ? frame.reps.find((r) => r.id === frame.filters.repId) : null;

  return (
    <>
      <div className="no-print mb-2 text-[13px]">
        <Link href={`/${qNoRep}`} className="text-ink-3 hover:text-ink">
          ← Team Scorecard
        </Link>
      </div>
      <PageHeader
        title={title}
        description={
          <>
            {frame.filters.range.label}
            {selectedRep && (
              <>
                {" "}
                · records for {selectedRep.name} ·{" "}
                <Link href={here({}, false)} className="underline hover:text-ink">
                  show everyone
                </Link>
              </>
            )}
          </>
        }
        actions={<Toolbar frame={frame} exportReport={canExport(viewer) ? `metric_${slug}` : null} />}
      >
        <Filters frame={frame} showRep={d.canCompare} />
      </PageHeader>

      {key && scores ? (
        <section aria-label="Reps against target">
          <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
            <h2 className="text-[14px] font-semibold text-ink">{d.canCompare ? "Who met the target and who missed" : "You against target"}</h2>
            <ScoreLegend />
          </div>
          <MetricScoresPanel
            metric={key}
            category={scores.category}
            reps={scores.reps}
            selectedRepId={frame.filters.repId}
            repHref={d.canCompare ? (id) => `/reps/${id}${qNoRep}` : null}
            recordsHref={(id) => `${here({ rep: id })}#records`}
          />
          {(scores.judgedLabel ?? scores.cohortLabel) && (
            <p className="mt-1.5 text-[11px] text-ink-3">
              Judged on {lowerFirst((scores.judgedLabel ?? scores.cohortLabel)!)}
              {scores.cohortLabel ? ": quotes from the selected dates are too recent to judge." : " (only quotes whose window has closed are counted)."}
            </p>
          )}
        </section>
      ) : (
        <div className="space-y-2">
          <Notice>Reporting only: {title.toLowerCase()} is not part of the scorecard.</Notice>
          {metric === "sales" && frame.salesSource === "salesforce_provisional" && (
            <Notice tone="warning">Dollars sold are provisional (Salesforce closed-won) until QuickBooks is connected and verified.</Notice>
          )}
        </div>
      )}

      <div className={key === "quotes_created" ? "mt-8" : "mt-8 grid gap-4 lg:grid-cols-[320px_1fr]"}>
        {key !== "quotes_created" && <KpiCard card={card} href={`#records`} />}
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
            {metric === "sales" || key === "quotes_created" ? (
              <BarTrendChart data={d.trend} unit={unit} name={key === "quotes_created" ? "Quotes created" : "Dollars sold"} ariaLabel={d.trendTitle} />
            ) : (
              <TrendChart data={d.trend} unit={unit} target={card.target?.value ?? null} ariaLabel={d.trendTitle} />
            )}
          </CardContent>
        </Card>
      </Section>

      <Section className="mt-8" title={d.canCompare ? "Full breakdown by representative" : "You and the team"} description={d.breakdownNote ?? undefined}>
        <Card>
          <SimpleTableView table={d.breakdown} nameColumn="Rep" rowHref={(id) => (d.canCompare ? `/reps/${id}${qNoRep}` : null)} />
        </Card>
      </Section>

      {d.records && (
        <Section
          className="mt-8"
          title={d.recordsTitle}
          description={
            <>
              {d.recordCount.toLocaleString()} record{d.recordCount === 1 ? "" : "s"}
              {d.recordsTruncated ? " (showing the most recent 300; export for the full list)" : ""}.{d.recordsNote ? ` ${d.recordsNote}` : ""} Click a column heading to sort.
              {frame.isDemo ? " Demo records do not link to Salesforce." : ""}
            </>
          }
          actions={
            d.missFilter.available || d.judgedToggle.available ? (
              <div className="flex flex-wrap justify-end gap-2">
                {d.judgedToggle.available && (
                  <Link href={`${here({ judged: d.judgedToggle.on ? null : "1" })}#records`} className={pill(d.judgedToggle.on)}>
                    {d.judgedToggle.on ? "Showing what the score judged · back to the selected dates" : `Show ${d.judgedToggle.label}`}
                  </Link>
                )}
                {d.missFilter.available && (
                  <Link href={`${here({ missed: onlyMissed ? null : "1" })}#records`} className={pill(onlyMissed)}>
                    {onlyMissed ? `${d.missFilter.label} · show all` : d.missFilter.label}
                  </Link>
                )}
              </div>
            ) : undefined
          }
        >
          <div id="records">
            <Card>
              <SortableTableView table={d.records} empty={onlyMissed ? "Nobody needs attention here for these dates." : undefined} />
            </Card>
          </div>
        </Section>
      )}
      {d.secondary && (
        <Section className="mt-8" title={d.secondary.title}>
          <Card>
            <SortableTableView table={d.secondary.table} />
          </Card>
        </Section>
      )}
    </>
  );
}
