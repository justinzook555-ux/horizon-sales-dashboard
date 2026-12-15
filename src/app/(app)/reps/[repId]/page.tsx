import type { Metadata } from "next";
import Link from "next/link";
import { BarTrendChart, EmptyChart, PairedBarChart, TrendChart } from "@/components/charts/charts";
import { GroupedActionList } from "@/components/dashboard/action-list";
import { NextActions, RepMetricTable, RepScoreHero } from "@/components/scorecard/rep-scorecard";
import { ScoreLegend } from "@/components/scorecard/score-style";
import { NoAccess } from "@/components/shell/no-access";
import { PageHeader, Section } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { ForbiddenError, canCompareReps, canExport, canViewRep, isManager } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { NA, formatDelta, formatMeasure } from "@/lib/format";
import { getRepDashboard, type Comparison } from "@/lib/services/dashboard";
import { getRepScorecard, type RepScorecardData } from "@/lib/services/scorecard";
import type { SearchParams } from "@/lib/services/filters";
import { getRepository } from "@/lib/data";
import { cn } from "@/lib/utils";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

/** Categories whose drill-down can list just the misses. */
const MISS_LIST = new Set(["first_contact", "follow_up", "engagement", "talk_before_quote"]);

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
  const { frame } = d;
  const q = frameQuery(frame);
  const manager = canCompareReps(viewer);
  const metricHref = (key: string, extra: Record<string, string> = {}) => `/metrics/${key}${frameQuery(frame, { rep: d.rep.id, ...extra })}`;
  const workHref = (when: string) => `/action-center${frameQuery(frame, { rep: d.rep.id, when })}`;
  const setupLinks = isManager(viewer) ? { data: "/settings?tab=data", scorecard: "/settings?tab=scorecard" } : null;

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

      <section aria-label="Score and next actions" className="grid gap-3 lg:grid-cols-[minmax(300px,400px)_1fr]">
        <RepScoreHero d={sc} setupLinks={setupLinks} gapHref={(k) => `${metricHref(k, MISS_LIST.has(k) ? { missed: "1" } : {})}#records`} />
        <NextActions d={sc} canSetUp={isManager(viewer)} />
      </section>

      <section aria-label="Actual versus target" className="mt-5">
        <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-ink">{sc.summary.state === "scored" ? "Actual vs target" : "Figures this period"}</h2>
          {sc.summary.state === "scored" ? <ScoreLegend /> : <span className="text-[11px] text-ink-3">Figures only: not scored until categories are verified</span>}
        </div>
        <RepMetricTable d={sc} hrefFor={metricHref} />
      </section>

      <h2 className="mt-8 text-[15px] font-semibold text-ink">Work list</h2>
      <p className="mb-3 text-[12px] text-ink-3">Open leads, calls and quotes from verified data, by when they are due. Read-only: names open the record in Salesforce.</p>
      <GroupedActionList
        timezone={frame.timezone}
        empty={sc.verifiedCount === 0 ? "The work list fills in once management has verified the data behind it." : "Nothing needs attention right now."}
        groups={[
          { key: "overdue", title: "Overdue", note: "Past the deadline but still worth doing now.", items: sc.work.overdue, moreHref: workHref("overdue") },
          { key: "today", title: "Due today", items: sc.work.today, moreHref: workHref("today") },
          { key: "upcoming", title: "Open, due later", note: "Can be done now; the deadline is a later day.", items: sc.work.upcoming, moreHref: workHref("upcoming") },
          {
            key: "expired",
            title: "Already missed",
            note: "The window that counts has closed. These stay on record; contacting the customer is still worthwhile but won't change the score.",
            items: sc.work.expired,
            moreHref: workHref("expired"),
          },
        ]}
      />
      {sc.work.unverified.length > 0 && (
        <details className="mt-4 rounded-lg border border-dashed border-line-strong bg-surface px-4 py-3">
          <summary className="cursor-pointer text-[13px] font-semibold text-ink">
            Management only: {sc.work.unverified.length} {sc.work.unverified.length === 1 ? "item rests" : "items rest"} on unverified data
          </summary>
          <p className="mt-1 mb-2 text-[12px] text-ink-3">
            Not shown to the rep. The work may already have been done without reaching Salesforce (for example an email that wasn&apos;t imported or a call not linked to the record). Check before acting.
          </p>
          <GroupedActionList timezone={frame.timezone} groups={[{ key: "unverified", title: "Unverified", items: sc.work.unverified, moreHref: `/action-center${frameQuery(frame, { rep: d.rep.id, show: "unverified" })}` }]} />
        </details>
      )}

      <details className="mt-8 rounded-lg border border-line bg-surface px-4 py-3">
        <summary className="cursor-pointer text-[14px] font-semibold text-ink">More detail: score by month, trends and baseline comparison</summary>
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
            <CardTitle>Talk after quote by month quoted</CardTitle>
          </CardHeader>
          <CardContent>
            <TrendChart
              data={d.charts.engageTrend}
              unit="percent"
              target={d.cards.find((c) => c.key === "engagement")?.target?.value ?? null}
              name="Talk after quote"
              ariaLabel="Talk after quote rate by month quoted"
            />
          </CardContent>
        </Card>
      </div>

      </details>
    </>
  );
}
