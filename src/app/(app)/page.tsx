import type { Metadata } from "next";
import { PageHeader } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { ScorecardTable } from "@/components/scorecard/scorecard-table";
import { ScoreLegend } from "@/components/scorecard/score-style";
import { LosingPointsList, TeamScoreHero } from "@/components/scorecard/team-overview";
import { canExport, isManager } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import { getTeamScorecard } from "@/lib/services/scorecard";
import type { SearchParams } from "@/lib/services/filters";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Team Scorecard" };

/** Categories whose drill-down can list just the misses. */
const MISS_LIST = new Set(["first_contact", "follow_up", "engagement", "talk_before_quote"]);

function SectionTitle({ title, right }: { title: string; right?: React.ReactNode }) {
  return (
    <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
      <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
      {right}
    </div>
  );
}

/**
 * The daily scoreboard: how the team is doing (score), where it is losing
 * points (categories, worst first) and who (the rep scorecard). The detail
 * behind any number is one click away.
 */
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
  const scored = d.summary.state === "scored";
  const setupLinks = isManager(viewer) ? { data: "/settings?tab=data", scorecard: "/settings?tab=scorecard" } : null;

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

      {scored ? (
        <section aria-label="Team score and where points are lost" className="grid gap-3 lg:grid-cols-[minmax(320px,400px)_1fr]">
          <TeamScoreHero team={d.team} summary={d.summary} setupLinks={setupLinks} gapHref={(k) => `${join(`/metrics/${k}`, MISS_LIST.has(k) ? { missed: "1" } : {})}#records`} />
          <div className="flex min-w-0 flex-col">
            <SectionTitle title="Where we're losing points" right={<span className="text-[11px] text-ink-3">Worst first · click a category for who and why</span>} />
            <div className="flex-1">
              <LosingPointsList categories={d.categories} hrefFor={(k) => join(`/metrics/${k}`)} />
            </div>
          </div>
        </section>
      ) : (
        <section aria-label="Team score">
          <TeamScoreHero team={d.team} summary={d.summary} setupLinks={setupLinks} gapHref={(k) => join(`/metrics/${k}`)} />
        </section>
      )}

      <section aria-label="Rep scorecard" className="mt-5">
        <SectionTitle
          title={scored ? (d.canCompare ? "Rep scorecard" : "Your scorecard") : d.canCompare ? "Rep figures" : "Your figures"}
          right={scored ? <ScoreLegend /> : <span className="text-[11px] text-ink-3">Figures only: not scored or ranked until categories are verified</span>}
        />
        <ScorecardTable
          rows={d.rows}
          targets={d.targets}
          columnNotes={d.columnNotes}
          totals={d.totals}
          team={d.team}
          categoriesTotal={d.team.categoriesTotal}
          query={q}
          linkReps={d.canCompare}
          scored={scored}
        />
        {d.judged.length > 0 && (
          <p className="mt-1.5 text-[11px] text-ink-3">
            Quote categories only judge quotes whose window has closed:{" "}
            {d.judged.map((l, i) => (
              <span key={l.key}>
                {i > 0 && "; "}
                {SCORE_METRIC_DEFS[l.key].short} — {l.label.replace(/^Quotes sent /, "sent ")}
              </span>
            ))}
            .
          </p>
        )}
      </section>
    </>
  );
}
