import type { Metadata } from "next";
import Link from "next/link";
import { BarTrendChart, EmptyChart, PairedBarChart, TrendChart } from "@/components/charts/charts";
import { RepMetricTable } from "@/components/scorecard/rep-scorecard";
import { NextPoints, RepHeader } from "@/components/scoreboard/rep-board";
import { NoAccess } from "@/components/shell/no-access";
import { Section } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { ForbiddenError, canCompareReps, canExport, canViewRep } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { NA, formatDelta, formatMeasure } from "@/lib/format";
import { getRepDashboard, type Comparison } from "@/lib/services/dashboard";
import { getRepScorecard, type RepScorecardData } from "@/lib/services/scorecard";
import { getRepWork, workCountText, type RepWorkLine, type WorkGroup } from "@/lib/services/checklist";
import { parseFilterState, type SearchParams } from "@/lib/services/filters";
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

const WORK_GROUPS: WorkGroup[] = ["today", "overdue", "upcoming"];
const WORK_TITLE: Record<WorkGroup, string> = { today: "Due today", overdue: "Overdue", upcoming: "Coming up" };
const WORK_SHOWN = 8;

/** One part of the work list: one line per customer, what to do, and when it is due. */
function WorkGroupList({ title, count, lines, moreHref, overdue }: { title: string; count: string; lines: RepWorkLine[]; moreHref: string; overdue: boolean }) {
  return (
    <section aria-label={title}>
      <h3 className="text-[14px] font-semibold text-ink">
        {title} <span className="font-normal text-ink-3">· {count}</span>
      </h3>
      <ul className="mt-1.5 divide-y divide-line rounded-lg border border-line">
        {lines.slice(0, WORK_SHOWN).map((l) => (
          <li key={l.key} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-3.5 py-2 text-[13px]">
            <div className="min-w-0">
              {l.url ? (
                <a href={l.url} target="_blank" rel="noreferrer" className="font-semibold text-ink hover:underline">
                  {l.customerName}
                </a>
              ) : (
                <span className="font-semibold text-ink">{l.customerName}</span>
              )}
              <span className="text-ink-3"> · {l.recordLabel}</span>
              <div className="text-ink-2">{l.titles.join(" · ")}</div>
            </div>
            <span className={cn("shrink-0 text-[12px] font-medium", overdue ? "text-bad-ink" : "text-ink-2")}>{l.dueLabel}</span>
          </li>
        ))}
      </ul>
      {lines.length > WORK_SHOWN && (
        <p className="mt-1 text-[12px] text-ink-3">
          Showing {WORK_SHOWN} of {lines.length} customers.{" "}
          <Link href={moreHref} className="font-medium text-brand-ink hover:underline">
            See all in the Action Center
          </Link>
        </p>
      )}
    </section>
  );
}

export default async function RepPage({ params, searchParams }: { params: Promise<{ repId: string }>; searchParams: Promise<SearchParams> }) {
  const { repId } = await params;
  const viewer = await requireViewer();
  if (!canViewRep(viewer, repId)) return <NoAccess message="Sales representatives can only open their own dashboard." />;

  let d: Awaited<ReturnType<typeof getRepDashboard>>;
  let sc: RepScorecardData;
  let work: Awaited<ReturnType<typeof getRepWork>> | null;
  try {
    const sp = await searchParams;
    [d, sc, work] = await Promise.all([
      getRepDashboard(viewer, repId, sp),
      getRepScorecard(viewer, repId, sp),
      // The same lines as the Action Center; the page still shows if they can't be read.
      getRepWork(viewer, repId, parseFilterState(sp).productLine).catch((e) => {
        console.error("Work list for the salesperson's page could not be read:", e);
        return null;
      }),
    ]);
  } catch (e) {
    if (e instanceof ForbiddenError) return <NoAccess message={e.message} />;
    throw e;
  }
  const { frame } = d;
  const manager = canCompareReps(viewer);
  const metricHref = (key: string, extra: Record<string, string> = {}) => `/metrics/${key}${frameQuery(frame, { rep: d.rep.id, ...extra })}`;
  const workHref = `/action-center${frameQuery(frame, { rep: d.rep.id })}`;

  return (
    <>
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {manager && (
            <Link href={`/reps${frameQuery(frame, {}, false)}`} className="text-[13px] text-ink-3 hover:text-ink">
              ← Sales Representatives
            </Link>
          )}
          <Filters frame={frame} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Toolbar frame={frame} exportReport={canExport(viewer) ? "rep_summary" : null} printReport={canExport(viewer) ? "individual_rep" : null} />
        </div>
      </div>

      <RepHeader name={d.rep.name} row={sc.board.row} columns={sc.board.columns} />
      <div className="mt-5">
        <NextPoints next={sc.nextPoints} settled={sc.settled} />
      </div>

      <details className="mt-5 rounded-2xl border border-line bg-surface px-5 py-3.5">
        <summary className="cursor-pointer text-[14px] font-semibold text-ink">
          Work list{" "}
          {work && (
            <span className="font-normal text-ink-3">
              · {WORK_GROUPS.map((g) => `${WORK_TITLE[g]}: ${workCountText(work.counts[g])}`).join(" · ")}
            </span>
          )}
        </summary>
        <p className="mt-2 mb-3 text-[12px] text-ink-3">
          The same open work as {d.rep.name.split(/\s+/)[0]}&apos;s Action Center, one line per customer. Read-only here: names open the record in Salesforce.{" "}
          <Link href={workHref} className="font-medium text-brand-ink hover:underline">
            Open the Action Center
          </Link>
        </p>
        {!work ? (
          <p className="rounded-lg border border-line px-4 py-6 text-center text-[13px] text-ink-3">The work list couldn&apos;t be read just now. The Action Center has it.</p>
        ) : sc.verifiedCount === 0 ? (
          <p className="rounded-lg border border-line px-4 py-6 text-center text-[13px] text-ink-3">The work list fills in once management has verified the data behind it.</p>
        ) : work.lines.length === 0 ? (
          <p className="rounded-lg border border-line px-4 py-6 text-center text-[13px] text-ink-3">Nothing needs attention right now.</p>
        ) : (
          <div className="space-y-5">
            {WORK_GROUPS.filter((g) => work.counts[g].customers > 0).map((g) => (
              <WorkGroupList key={g} title={WORK_TITLE[g]} count={workCountText(work.counts[g])} lines={work.lines.filter((l) => l.group === g)} moreHref={workHref} overdue={g === "overdue"} />
            ))}
          </div>
        )}
        {work && work.unverified > 0 && (
          <p className="mt-4 rounded-lg border border-dashed border-line-strong px-4 py-3 text-[13px] text-ink-2">
            <span className="font-semibold text-ink">Needs management review:</span> {work.unverified} {work.unverified === 1 ? "item rests" : "items rest"} on unverified data, not shown to the
            salesperson.{" "}
            <Link href={`/action-center${frameQuery(frame, { rep: d.rep.id, show: "unverified" })}`} className="font-medium text-brand-ink hover:underline">
              See them
            </Link>
          </p>
        )}
      </details>

      <details className="mt-4 rounded-2xl border border-line bg-surface px-5 py-3.5">
        <summary className="cursor-pointer text-[14px] font-semibold text-ink">Details by category</summary>
        <div className="mt-3">
          <RepMetricTable d={sc} hrefFor={metricHref} />
        </div>
      </details>

      <details className="mt-4 rounded-2xl border border-line bg-surface px-5 py-3.5">
        <summary className="cursor-pointer text-[14px] font-semibold text-ink">Trends and peers</summary>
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
