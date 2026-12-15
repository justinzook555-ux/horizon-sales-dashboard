import type { Metadata } from "next";
import Link from "next/link";
import { BarTrendChart, EmptyChart, PairedBarChart, TrendChart } from "@/components/charts/charts";
import { ActionList } from "@/components/dashboard/action-list";
import { Opportunities, RepMetricTable, RepScoreHero } from "@/components/scorecard/rep-scorecard";
import { ScoreLegend } from "@/components/scorecard/score-style";
import { NoAccess } from "@/components/shell/no-access";
import { Notice, PageHeader, Section } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { ForbiddenError, canCompareReps, canExport, canViewRep } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { NA, dateOnly, formatDelta, formatMeasure, money, num } from "@/lib/format";
import { getRepDashboard, type Comparison } from "@/lib/services/dashboard";
import { getRepScorecard, type RepScorecardData } from "@/lib/services/scorecard";
import type { SearchParams } from "@/lib/services/filters";
import { getRepository } from "@/lib/data";
import { cn } from "@/lib/utils";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export async function generateMetadata({ params }: { params: Promise<{ repId: string }> }): Promise<Metadata> {
  const { repId } = await params;
  const rep = (await getRepository().getReps()).find((r) => r.id === repId);
  return { title: rep?.name ?? "Sales Representative" };
}

function CompareCell({ c, value, self }: { c: Comparison; value: number | null; self: number | null }) {
  if (value === null) return <span className="text-ink-3">{NA}</span>;
  const diff = self !== null ? self - value : null;
  const better = diff === null || diff === 0 || c.direction === "informational" ? null : c.direction === "higher_is_better" ? diff > 0 : diff < 0;
  return (
    <div className="text-right">
      <div className="tabular">{formatMeasure(value, c.unit)}</div>
      {diff !== null && (
        <div className={cn("text-[11px] tabular", better === true && "text-good-ink", better === false && "text-bad-ink", better === null && "text-ink-3")}>
          {c.direction === "informational" ? "" : `you ${formatDelta(diff, c.unit)}`}
        </div>
      )}
    </div>
  );
}

export default async function RepPage({ params, searchParams }: { params: Promise<{ repId: string }>; searchParams: Promise<SearchParams> }) {
  const { repId } = await params;
  const viewer = await requireViewer();
  if (!canViewRep(viewer, repId)) return <NoAccess message="Sales representatives can only open their own dashboard." />;

  let d: Awaited<ReturnType<typeof getRepDashboard>>;
  let sc: RepScorecardData;
  try {
    const sp = await searchParams;
    [d, sc] = await Promise.all([getRepDashboard(viewer, repId, sp), getRepScorecard(viewer, repId, sp)]);
  } catch (e) {
    if (e instanceof ForbiddenError) return <NoAccess message={e.message} />;
    throw e;
  }
  const { frame, header } = d;
  const q = frameQuery(frame);
  const manager = canCompareReps(viewer);
  const goalPct = header.pctOfGoal;
  const metricHref = (key: string, extra: Record<string, string> = {}) => `/metrics/${key}${frameQuery(frame, { rep: d.rep.id, ...extra })}`;

  return (
    <>
      {manager && (
        <div className="no-print mb-2 text-[13px]">
          <Link href={`/reps${frameQuery(frame, {}, false)}`} className="text-ink-3 hover:text-ink">
            ← Sales Representatives
          </Link>
        </div>
      )}
      <PageHeader
        title={d.rep.name}
        description={
          <span className="flex flex-wrap items-center gap-1.5">
            {d.rep.productLines.map((pl) => (
              <Badge key={pl} variant="outline">
                {pl}
              </Badge>
            ))}
            <span className="ml-1">{frame.filters.range.label}</span>
          </span>
        }
        actions={<Toolbar frame={frame} exportReport={canExport(viewer) ? "rep_summary" : null} printReport={canExport(viewer) ? "individual_rep" : null} />}
      >
        <Filters frame={frame} />
      </PageHeader>

      <section aria-label="Score and biggest opportunities" className="grid gap-3 lg:grid-cols-[minmax(300px,380px)_1fr]">
        <RepScoreHero d={sc} />
        <Opportunities d={sc} hrefFor={metricHref} />
      </section>

      <section aria-label="Actual versus target" className="mt-5">
        <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-ink">Actual vs target</h2>
          <ScoreLegend />
        </div>
        <RepMetricTable d={sc} hrefFor={metricHref} />
      </section>

      <h2 className="mt-8 text-[15px] font-semibold text-ink">Action items</h2>
      <div className="mt-2 grid gap-4 xl:grid-cols-2">
        <Section title="Quotes needing attention" description="Open quotes with a missed follow-up, no engagement, or a high value and no recent activity.">
          <ActionList items={d.quotesNeedingAttention} timezone={frame.timezone} showRep={false} empty="No quotes need attention right now." />
        </Section>
        <Section title="Leads awaiting first contact" description="New leads not yet contacted, or past the response-time target.">
          <ActionList items={d.leadsAwaiting} timezone={frame.timezone} showRep={false} empty="Every new lead has been contacted." />
        </Section>
      </div>

      <details className="mt-8 rounded-lg border border-line bg-surface px-4 py-3">
        <summary className="cursor-pointer text-[14px] font-semibold text-ink">More detail: score by month, sales, trends and baseline comparison</summary>
      <Section className="mt-4" title="Score by month" description="Points earned as a percent of points counted, using the targets in effect each month.">
        <Card>
          <CardContent className="pt-4">
            {sc.trend.some((t) => t.percent !== null) ? (
              <BarTrendChart
                data={sc.trend.map((t) => ({ label: t.label, value: t.percent }))}
                unit="percent"
                target={sc.teamTarget}
                height={190}
                name="Score"
                ariaLabel="Score by month, as a percent of points counted"
              />
            ) : (
              <EmptyChart height={190} message="No scored months yet" />
            )}
          </CardContent>
        </Card>
      </Section>

      <h3 className="mt-6 text-[14px] font-semibold text-ink">Sales (not part of the score)</h3>
      <div className="mt-6">
        <Card>
          <CardContent className="pt-4">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <div className="text-[12px] font-medium text-ink-3">Sold this month</div>
                <div className="text-[30px] leading-tight font-semibold tabular">{money(header.monthSales)}</div>
                <div className="text-[12px] text-ink-2">
                  {header.monthTarget !== null ? (
                    <>
                      of {money(header.monthTarget)} monthly goal ({goalPct !== null ? `${Math.round(goalPct)}%` : NA})
                      {header.monthTargetStatus && <span className="ml-1 text-[10px] font-medium uppercase tracking-wide text-ink-3">{header.monthTargetStatus}</span>}
                    </>
                  ) : (
                    "No monthly sales goal set for this rep"
                  )}
                </div>
              </div>
              <dl className="grid grid-cols-3 gap-6 text-[13px]">
                <div>
                  <dt className="text-[12px] text-ink-3">Projected month-end</dt>
                  <dd className="font-medium tabular">{money(header.projectedMonth)}</dd>
                </div>
                <div>
                  <dt className="text-[12px] text-ink-3">Last month</dt>
                  <dd className="font-medium tabular">{money(header.previousMonth)}</dd>
                </div>
                <div>
                  <dt className="text-[12px] text-ink-3">Year to date</dt>
                  <dd className="font-medium tabular">{money(header.ytd)}</dd>
                </div>
              </dl>
            </div>
            {header.monthTarget !== null && goalPct !== null && (
              <div className="mt-3">
                <div
                  className="h-2 overflow-hidden rounded-full bg-hover"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(Math.min(goalPct, 100))}
                  aria-label="Progress to monthly goal"
                >
                  <div className="h-full rounded-full bg-series-1" style={{ width: `${Math.min(goalPct, 100)}%` }} />
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Section className="mt-8" title="Recently sold" description={`Deals sold in ${frame.filters.range.label.toLowerCase()} (most recent first).`}>
        <Card>
          <Table>
            <THead>
              <tr>
                <TH>Date</TH>
                <TH>Customer</TH>
                <TH>Product line</TH>
                <TH className="text-right">Payments</TH>
                <TH className="text-right">Amount</TH>
              </tr>
            </THead>
            <TBody>
              {d.sold.map((s) => (
                <TR key={s.key}>
                  <TD className="tabular">{dateOnly(s.date, frame.timezone)}</TD>
                  <TD>
                    {s.url ? (
                      <a href={s.url} target="_blank" rel="noopener noreferrer" className="hover:text-series-1 hover:underline">
                        {s.customerName ?? "Customer"}
                      </a>
                    ) : (
                      (s.customerName ?? "—")
                    )}
                  </TD>
                  <TD>{s.productLine ?? "—"}</TD>
                  <TD className="text-right tabular">{num(s.transactionCount)}</TD>
                  <TD className="text-right font-medium tabular">{money(s.amount)}</TD>
                </TR>
              ))}
              {d.sold.length === 0 && (
                <TR>
                  <TD colSpan={5} className="py-6 text-center text-ink-3">
                    No deals sold in this range.
                  </TD>
                </TR>
              )}
            </TBody>
          </Table>
        </Card>
        {frame.salesSource === "salesforce_provisional" && (
          <div className="mt-2">
            <Notice tone="warning">Provisional: from Salesforce closed-won opportunities until QuickBooks is connected.</Notice>
          </div>
        )}
      </Section>

      <Section
        className="mt-4"
        title="Baseline comparison"
        description={
          manager
            ? `Peers share ${d.rep.name.split(" ")[0]}'s main product line (${d.rep.productLines[0]}): ${d.peers.join(", ") || "none"}. Dollar figures are per rep.`
            : "Compared with your own 90-day baseline, the previous period and the team."
        }
      >
        <Card>
          <Table>
            <THead>
              <tr>
                <TH>Measure</TH>
                <TH className="text-right">This period</TH>
                <TH className="text-right">Own 90-day baseline</TH>
                <TH className="text-right">Previous period</TH>
                {manager && <TH className="text-right">Peers ({d.comparisons[0]?.peerCount ?? 0})</TH>}
                <TH className="text-right">Team per rep</TH>
                {manager && <TH className="text-right">Top peer</TH>}
                <TH className="text-right">Suggested target</TH>
              </tr>
            </THead>
            <TBody>
              {d.comparisons.map((c) => (
                <TR key={c.key}>
                  <TD className="font-medium">{c.label}</TD>
                  <TD className="text-right font-medium tabular">{formatMeasure(c.self, c.unit)}</TD>
                  <TD>
                    <CompareCell c={c} value={c.baseline.sufficient ? c.baseline.value : null} self={c.self} />
                  </TD>
                  <TD>
                    <CompareCell c={c} value={c.previous} self={c.self} />
                  </TD>
                  {manager && (
                    <TD>
                      <CompareCell c={c} value={c.peers} self={c.self} />
                    </TD>
                  )}
                  <TD>
                    <CompareCell c={c} value={c.team} self={c.self} />
                  </TD>
                  {manager && (
                    <TD className="text-right">
                      {c.top ? (
                        <>
                          <div className="tabular">{formatMeasure(c.top.value, c.unit)}</div>
                          <div className="text-[11px] text-ink-3">{c.top.name}</div>
                        </>
                      ) : (
                        <span className="text-ink-3">{NA}</span>
                      )}
                    </TD>
                  )}
                  <TD className="text-right tabular" title={c.baseline.note ?? "A suggestion based on this rep's own baseline. Never applied automatically."}>
                    {c.baseline.suggestedTarget !== null ? formatMeasure(c.baseline.suggestedTarget, c.unit) : <span className="text-ink-3">{NA}</span>}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
        <p className="mt-2 text-[11px] text-ink-3">
          Suggested targets are 10% better than the rep&apos;s own 90-day baseline. They are suggestions only and never change a target automatically.
        </p>
      </Section>

      <div className="mt-8 grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Calls by day</CardTitle>
          </CardHeader>
          <CardContent>
            {d.charts.callsCoverageNote && <p className="mb-2 text-[12px] text-ink-3">{d.charts.callsCoverageNote}</p>}
            {d.charts.dailyCalls.length ? (
              <PairedBarChart
                data={d.charts.dailyCalls.map((x) => ({ label: x.label, outbound: x.outbound, inbound: x.inbound }))}
                series={[
                  { key: "outbound", name: "Outbound" },
                  { key: "inbound", name: "Inbound" },
                ]}
                unit="count"
                ariaLabel="Outbound and inbound calls by day"
              />
            ) : (
              <EmptyChart message="No call data for this range" />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Talk time by week</CardTitle>
          </CardHeader>
          <CardContent>
            <BarTrendChart data={d.charts.weeklyTalk} unit="minutes" name="Talk time" ariaLabel="Talk time by week, in minutes" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Dollars sold by month</CardTitle>
          </CardHeader>
          <CardContent>
            <BarTrendChart data={d.charts.monthlySales} unit="currency" target={d.charts.monthlyTarget} name="Dollars sold" ariaLabel="Dollars sold by month" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Quote win rate by month quoted</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="mb-2 text-[12px] text-ink-3">Recent months are left blank until their quotes are old enough to judge.</p>
            <TrendChart
              data={d.charts.conversionTrend}
              unit="percent"
              target={d.cards.find((c) => c.key === "win_rate")?.target?.value ?? null}
              name="Win rate"
              ariaLabel="Quote win rate by month quoted"
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Follow-up compliance by month quoted</CardTitle>
          </CardHeader>
          <CardContent>
            <TrendChart
              data={d.charts.followTrend}
              unit="percent"
              target={d.cards.find((c) => c.key === "follow_up")?.target?.value ?? null}
              name="Follow-up"
              ariaLabel="Follow-up compliance by month quoted"
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Engagement by month quoted</CardTitle>
          </CardHeader>
          <CardContent>
            <TrendChart
              data={d.charts.engageTrend}
              unit="percent"
              target={d.cards.find((c) => c.key === "engagement")?.target?.value ?? null}
              name="Engagement"
              ariaLabel="Engagement rate by month quoted"
            />
          </CardContent>
        </Card>
      </div>

      </details>
    </>
  );
}
