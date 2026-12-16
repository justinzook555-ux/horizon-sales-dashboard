import type { Metadata } from "next";
import { CircleLegend } from "@/components/scoreboard/circle";
import { ScoreHeader } from "@/components/scoreboard/score-header";
import { Scoreboard } from "@/components/scoreboard/scoreboard";
import { frameQuery } from "@/components/shell/toolbar";
import { requireViewer } from "@/lib/auth/session";
import { getTeamScorecard } from "@/lib/services/scorecard";
import type { SearchParams } from "@/lib/services/filters";
import { TvControls } from "./tv-controls";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
export const metadata: Metadata = { title: "TV" };

const REFRESH_MINUTES = 5;

/**
 * The office TV: the team score and the scoreboard only, sized for a
 * 1920×1080 screen with no scrolling. No sidebar, filters, buttons or
 * customer names.
 */
export default async function TvPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  const d = await getTeamScorecard(viewer, await searchParams);
  const { frame, board } = d;
  const q = frameQuery(frame, {}, false);
  const at = frame.figuresAt ?? frame.sync.lastSuccessfulSync;
  const updated = at
    ? new Intl.DateTimeFormat("en-US", { timeZone: frame.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(at))
    : null;

  return (
    <main className="flex min-h-screen flex-col gap-3 bg-page px-10 py-4">
      <ScoreHeader team={board.team} subtitle={`${d.period} · ${d.subject}`} tv right={<TvControls exitHref={`/${q}`} everyMinutes={REFRESH_MINUTES} />} />
      <Scoreboard board={board} linkReps={false} tv />
      <footer className="flex items-center justify-between gap-6">
        <CircleLegend size="md" className="text-[18px]" />
        <span className="text-[16px] text-ink-3">
          {frame.isDemo && <span className="mr-3 font-semibold text-brand-ink">Demo data</span>}
          {updated ? `Updated ${updated}` : "Not synced yet"} · refreshes every {REFRESH_MINUTES} minutes
        </span>
      </footer>
    </main>
  );
}
