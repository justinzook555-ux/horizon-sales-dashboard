import type { Metadata } from "next";
import { Notice, PageHeader } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { ScorecardTable } from "@/components/scorecard/scorecard-table";
import { ScoreLegend } from "@/components/scorecard/score-style";
import { AttentionPanel, CategoryGrid, TeamScoreHero } from "@/components/scorecard/team-overview";
import { canExport, isManager } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { SCORE_METRIC_DEFS, isScoreMetricKey } from "@/lib/config/scorecard";
import { getTeamScorecard } from "@/lib/services/scorecard";
import type { SearchParams } from "@/lib/services/filters";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Team Scorecard" };

function SectionTitle({ n, title, right }: { n: number; title: string; right?: React.ReactNode }) {
  return (
    <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
      <h2 className="text-[14px] font-semibold text-ink">
        <span className="mr-1.5 text-ink-3">{n}.</span>
        {title}
      </h2>
      {right}
    </div>
  );
}

export default async function TeamScorecardPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  const d = await getTeamScorecard(viewer, await searchParams);
  const { frame } = d;
  const q = frameQuery(frame, {}, false);
  const join = (path: string, extra: Record<string, string> = {}) => {
    const p = new URLSearchParams(q.slice(1));
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    const s = p.toString();
    return `${path}${s ? `?${s}` : ""}`;
  };
  const subject = frame.filters.productLine ? `${frame.filters.productLine} reps` : "Whole sales team";

  return (
    <>
      <PageHeader
        title="Team Scorecard"
        description={
          <>
            {subject} · {frame.filters.range.label} · compared with {d.team.previousLabel}
          </>
        }
        actions={<Toolbar frame={frame} exportReport={canExport(viewer) ? "scorecard" : null} printReport={canExport(viewer) ? "team_summary" : null} />}
      >
        <Filters frame={frame} showRep={false} />
      </PageHeader>

      {frame.salesSource === "salesforce_provisional" && (
        <div className="mb-3">
          <Notice tone="warning">Dollars sold are provisional (Salesforce closed-won) until QuickBooks is connected and verified.</Notice>
        </div>
      )}

      <section aria-label="Overall performance and categories" className="grid gap-3 xl:grid-cols-[220px_1fr]">
        <div className="flex flex-col">
          <SectionTitle n={1} title="Overall" />
          <TeamScoreHero team={d.team} settingsHref={isManager(viewer) ? "/settings?tab=scorecard" : null} />
        </div>
        <div className="min-w-0">
          <SectionTitle n={2} title="By category" right={<span className="text-[11px] text-ink-3">Click a category for the detail</span>} />
          <CategoryGrid categories={d.categories} hrefFor={(k) => join(`/metrics/${k}`)} />
        </div>
      </section>

      <section aria-label="Rep scorecard" className="mt-5">
        <SectionTitle n={3} title={d.canCompare ? "Rep scorecard" : "Your scorecard"} right={<ScoreLegend yellowFrom={d.team.yellowFrom} />} />
        <ScorecardTable rows={d.rows} targets={d.targets} totals={d.totals} team={d.team} query={q} linkReps={d.canCompare} />
        {d.lagged.length > 0 && (
          <p className="mt-1.5 text-[11px] text-ink-3">
            Judged on quotes old enough to be judged:{" "}
            {d.lagged.map((l, i) => (
              <span key={l.key}>
                {i > 0 && "; "}
                {SCORE_METRIC_DEFS[l.key].short} — {l.label.replace(/^Quotes sent /, "")}
              </span>
            ))}
            .
          </p>
        )}
      </section>

      {d.canCompare && (
        <section aria-label="Areas needing attention" className="mt-5">
          <SectionTitle n={4} title="Areas needing attention" />
          <AttentionPanel
            a={d.attention}
            metricHref={(k, repId) => (isScoreMetricKey(k) ? join(`/metrics/${k}`, repId ? { rep: repId } : {}) : "#")}
            repHref={(id) => join(`/reps/${id}`)}
          />
        </section>
      )}
    </>
  );
}
