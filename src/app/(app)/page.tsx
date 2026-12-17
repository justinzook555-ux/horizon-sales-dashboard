import { Monitor } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { OtherMetrics } from "@/components/scoreboard/other-metrics";
import { ScoreHeader } from "@/components/scoreboard/score-header";
import { Scoreboard } from "@/components/scoreboard/scoreboard";
import { canExport } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { BOARD_LABEL } from "@/lib/scoreboard";
import { getTeamScorecard } from "@/lib/services/scorecard";
import type { SearchParams } from "@/lib/services/filters";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Team Dashboard" };

/**
 * The team scoreboard, readable from across the room: the team score, then
 * one circle per salesperson per target. Every green circle earns one point;
 * the number under it says why it is green or red.
 */
export default async function TeamDashboardPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  const d = await getTeamScorecard(viewer, await searchParams);
  const { frame, board } = d;
  const q = frameQuery(frame, {}, false);

  return (
    <>
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-3">
        <Filters frame={frame} showRep={false} />
        <div className="flex flex-wrap items-center gap-2">
          <Toolbar frame={frame} exportReport={canExport(viewer) ? "scorecard" : null} printReport={canExport(viewer) ? "team_summary" : null} />
          <Link
            prefetch={false}
            href={`/tv${q}`}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-[13px] font-semibold text-ink hover:bg-hover"
          >
            <Monitor className="size-4" aria-hidden /> TV mode
          </Link>
        </div>
      </div>

      <ScoreHeader team={board.team} subtitle={`${d.period} · ${d.subject}`} scoringHref={`/scoring${q}`} />

      <section aria-label="Scoreboard" className="mt-4">
        <Scoreboard board={board} linkReps={d.canCompare} />
        {d.judged.length > 0 && (
          <p className="mt-2 px-1 text-[12px] text-ink-3">
            {d.judged.map((j, i) => (
              <span key={j.key}>
                {i > 0 && " · "}
                {BOARD_LABEL[j.key]} judges {j.label.replace(/^Quotes sent/, "quotes sent")}
              </span>
            ))}
          </p>
        )}
      </section>

      <div className="mt-5">
        <OtherMetrics metrics={d.other} rows={board.rows} hrefFor={(k) => `/metrics/${k}${q}`} />
      </div>
    </>
  );
}
