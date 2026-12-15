import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import { BarTrendChart, EmptyChart, PairedBarChart, TrendChart } from "@/components/charts/charts";
import { ActionList } from "@/components/dashboard/action-list";
import { KpiCard } from "@/components/dashboard/kpi-card";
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
  try {
    d = await getRepDashboard(viewer, repId, await searchParams);
  } catch (e) {
    if (e instanceof ForbiddenError) return <NoAccess message={e.message} />;
    throw e;
  }
  const { frame, header } = d;
  const q = frameQuery(frame);
  const manager = canCompareReps(viewer);
  const goalPct = header.pctOfGoal;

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

      {/* Sales snapshot */}
      <div className="grid gap-4 lg:grid-cols-[1.3fr_1fr]">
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

        {/* 30-second summary */}
        <Card>
          <CardContent className="pt-4">
            <div className="text-[12px] font-medium text-ink-3">At a glance ({frame.filters.range.label.toLowerCase()})</div>
            <div className="mt-2 grid grid-cols-2 gap-4 text-[13px]">
              <div>
                <div className="mb-1 flex items-center gap-1 font-medium text-good-ink">
                  <CheckCircle2 className="size-4 text-good" aria-hidden /> Strengths
                </div>
                {d.summary.strengths.length ? (
                  <ul className="space-y-0.5">
                    {d.summary.strengths.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-ink-3">None on target yet</p>
                )}
              </div>
              <div>
                <div className="mb-1 flex items-center gap-1 font-medium text-bad-ink">
                  <AlertTriangle className="size-4 text-[#c98a00]" aria-hidden /> Needs attention
                </div>
                {d.summary.concerns.length ? (
                  <ul className="space-y-0.5">
                    {d.summary.concerns.map((s) => (
                      <li key={s.label} className="flex items-center gap-1">
                        {s.status === "critical" ? <XCircle className="size-3.5 text-bad" aria-label="Below target" /> : <AlertTriangle className="size-3.5 text-[#c98a00]" aria-label="Near target" />}
                        {s.label}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-ink-3">Nothing below target</p>
                )}
              </div>
            </div>
            <p className="mt-3 text-[11px] text-ink-3">Only measures with a target and enough records are judged.</p>
          </CardContent>
        </Card>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {d.cards.map((c) => (
          <KpiCard key={c.key} card={c} href={`/metrics/${c.key}${frameQuery(frame, { rep: d.rep.id })}`} />
        ))}
      </div>

      <Section
        className="mt-8"
        title="How this compares"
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

      <div className="mt-8 grid gap-4 xl:grid-cols-2">
        <Section title="Quotes needing attention" description="Open quotes with a missed follow-up, no engagement, or a high value and no recent activity.">
          <ActionList items={d.quotesNeedingAttention} timezone={frame.timezone} showRep={false} empty="No quotes need attention right now." />
        </Section>
        <Section title="Leads awaiting first contact" description="New leads not yet contacted, or past the response-time target.">
          <ActionList items={d.leadsAwaiting} timezone={frame.timezone} showRep={false} empty="Every new lead has been contacted." />
        </Section>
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
    </>
  );
}
