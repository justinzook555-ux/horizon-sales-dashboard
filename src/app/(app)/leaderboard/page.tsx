import type { Metadata } from "next";
import Link from "next/link";
import { NoAccess } from "@/components/shell/no-access";
import { Notice, PageHeader } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { Card } from "@/components/ui/card";
import { canExport } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { NA, hours, minutes, money, num, pct } from "@/lib/format";
import type { LeaderboardUnit } from "@/lib/metrics/leaderboard";
import { ScoreLegend, ScoreMark, SCORE_STYLE } from "@/components/scorecard/score-style";
import { SCORE_METRICS, SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import { getLeaderboard, leaderboardChoices, type PageFrame } from "@/lib/services/dashboard";
import { getScoreLeaderboard } from "@/lib/services/scorecard";
import type { SearchParams } from "@/lib/services/filters";
import { cn } from "@/lib/utils";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Leaderboard" };

function fmt(v: number | null, unit: LeaderboardUnit): string {
  if (v === null) return NA;
  switch (unit) {
    case "currency":
      return money(v);
    case "percent":
      return pct(v);
    case "hours":
      return hours(v);
    case "count":
      return num(v);
    case "minutes":
      return minutes(v);
  }
}

/** Boards kept from before the scorecard, for measures it doesn't score. */
const EXTRA_BOARDS = new Set(["fastest_response", "connected_calls"]);

function BoardNav({ frame, current, scoreBoards, extra }: { frame: PageFrame; current: string; scoreBoards: { key: string; label: string }[]; extra: { key: string; label: string }[] }) {
  const pill = (b: { key: string; label: string }, small = false) => (
    <Link
      key={b.key}
      href={`/leaderboard${frameQuery(frame, { board: b.key }, false)}`}
      aria-current={b.key === current ? "page" : undefined}
      className={cn(
        "rounded-full border px-3 py-1",
        small ? "text-[12px]" : "text-[13px]",
        b.key === current ? "border-navy bg-navy text-white" : "border-line-strong bg-surface text-ink-2 hover:bg-hover",
      )}
    >
      {b.label}
    </Link>
  );
  return (
    <nav className="no-print mb-4 space-y-2" aria-label="Leaderboards">
      <div className="flex flex-wrap gap-1.5">{scoreBoards.map((b) => pill(b))}</div>
      {extra.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[12px] text-ink-3">More:</span>
          {extra.map((b) => pill(b, true))}
        </div>
      )}
    </nav>
  );
}

export default async function LeaderboardPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  const sp = await searchParams;
  const requested = Array.isArray(sp.board) ? sp.board[0] : sp.board;
  const extra = (await leaderboardChoices(viewer)).filter((b) => EXTRA_BOARDS.has(b.key));
  if (requested && extra.some((b) => b.key === requested)) return <LegacyBoard viewer={viewer} d={await getLeaderboard(viewer, sp)} extra={extra} />;

  const d = await getScoreLeaderboard(viewer, sp);
  const { frame } = d;
  const max = Math.max(...d.ranked.map((e) => e.value ?? 0), 1);
  return (
    <>
      <PageHeader
        title="Leaderboard"
        description="Ranked on the same scores and targets as the scorecard."
        actions={<Toolbar frame={frame} exportReport={canExport(viewer) ? `leaderboard_${d.board}` : null} />}
      >
        <Filters frame={frame} />
      </PageHeader>
      <BoardNav frame={frame} current={d.board} scoreBoards={d.boards} extra={extra} />
      <Card>
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-5 py-3">
          <h2 className="text-[16px] font-semibold">{d.label}</h2>
          <div className="text-[13px] text-ink-2">
            Team: <span className="font-medium text-ink tabular">{d.team.text}</span>
            <span className="ml-2 text-ink-3">· target {d.team.target}</span>
            {d.cohortLabel && <span className="ml-2 text-ink-3">· {d.cohortLabel}</span>}
          </div>
        </div>
        <ol className="divide-y divide-line">
          {d.ranked.map((e) => {
            const mine = viewer.repId === e.repId;
            const w = d.board === "overall" ? Math.max(2, e.value ?? 0) : Math.max(2, ((e.value ?? 0) / max) * 100);
            return (
              <li key={e.repId} className={cn("grid grid-cols-[40px_200px_1fr_150px_90px] items-center gap-3 px-5 py-2.5", mine && "bg-brand-wash/60")}>
                <span className="text-[15px] font-semibold text-ink-2 tabular">{e.rank}</span>
                <div className="min-w-0">
                  <div className="truncate text-[14px] font-medium">
                    {d.canCompare ? (
                      <Link href={`/reps/${e.repId}${frameQuery(frame, {}, false)}`} className="hover:underline">
                        {e.name}
                      </Link>
                    ) : (
                      e.name
                    )}
                    {mine && <span className="ml-1.5 text-[11px] font-medium text-brand-ink">(you)</span>}
                  </div>
                  <div className="truncate text-[11px] text-ink-3">{e.productLines.join(" · ")}</div>
                </div>
                <div className="relative h-4 rounded-full bg-[#eceef2]" aria-hidden>
                  <div className={cn("absolute inset-y-0 left-0 rounded-full", SCORE_STYLE[e.color].bar)} style={{ width: `${Math.min(100, w)}%` }} />
                </div>
                <div className="text-right">
                  <div className={cn("inline-flex items-center gap-1 text-[15px] font-semibold tabular", SCORE_STYLE[e.color].ink)}>
                    {e.display}
                    <ScoreMark color={e.color} />
                  </div>
                  <div className="text-[11px] text-ink-3 tabular">{e.detail}</div>
                </div>
                <div className="text-right text-[11px] text-ink-3 tabular">
                  Before: {e.previous}
                  {e.change !== null && e.change !== 0 && (
                    <div className={e.change > 0 ? "text-good-ink" : "text-bad-ink"} title="Change in percentage points from the previous period">
                      {e.change > 0 ? "▲" : "▼"} {Math.abs(e.change)} pct. pts
                    </div>
                  )}
                </div>
              </li>
            );
          })}
          {d.ranked.length === 0 && <li className="px-5 py-8 text-center text-[13px] text-ink-3">No one can be ranked for these filters.</li>}
        </ol>
        <div className="border-t border-line px-5 py-2">
          <ScoreLegend yellowFrom={d.yellowFrom} />
        </div>
      </Card>
      {d.unranked.length > 0 && (
        <div className="mt-4 rounded-lg border border-line bg-surface px-5 py-3">
          <h3 className="text-[13px] font-semibold text-ink-2">Not ranked</h3>
          <ul className="mt-1.5 space-y-1 text-[13px]">
            {d.unranked.map((e) => (
              <li key={e.repId} className="flex justify-between gap-3">
                <span>{e.name}</span>
                <span className="text-ink-3">
                  {e.display !== "—" ? `${e.display} · ` : ""}
                  {e.reason}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

async function LegacyBoard({ viewer, d, extra }: { viewer: Awaited<ReturnType<typeof requireViewer>>; d: Awaited<ReturnType<typeof getLeaderboard>>; extra: { key: string; label: string }[] }) {
  if (!d.board || !d.result) return <NoAccess message="No leaderboards have been made visible to sales reps yet." />;
  const { frame, result } = d;
  const unit = result.def.unit;
  const max = Math.max(...result.ranked.map((e) => e.value ?? 0), result.teamValue ?? 0, 1);
  const scoreBoards = [{ key: "overall", label: "Overall score" }, ...SCORE_METRICS.map((k) => ({ key: k, label: SCORE_METRIC_DEFS[k].label }))];

  return (
    <>
      <PageHeader
        title="Leaderboard"
        description="A measure kept from before the scorecard. It is not part of the score."
        actions={<Toolbar frame={frame} exportReport={canExport(viewer) ? `leaderboard_${d.board.key}` : null} />}
      >
        <Filters frame={frame} />
      </PageHeader>
      <BoardNav frame={frame} current={d.board.key} scoreBoards={scoreBoards} extra={extra} />

      {d.cohortNote && (
        <div className="mb-3">
          <Notice>{d.cohortNote}</Notice>
        </div>
      )}

      <Card>
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-5 py-3">
          <h2 className="text-[16px] font-semibold">{result.def.label}</h2>
          <div className="text-[13px] text-ink-2">
            {result.teamValueLabel}: <span className="font-medium text-ink tabular">{fmt(result.teamValue, unit)}</span>
            {result.def.lowerIsBetter && <span className="ml-2 text-ink-3">Lower is better</span>}
            {result.minimumSample !== null && (
              <span className="ml-2 text-ink-3">
                · ranked with at least {result.minimumSample} {result.def.sampleLabel}
              </span>
            )}
          </div>
        </div>
        <ol className="divide-y divide-line">
          {result.ranked.map((e) => {
            const mine = viewer.repId === e.repId;
            const w = Math.max(2, ((e.value ?? 0) / max) * 100);
            return (
              <li key={e.repId} className={cn("grid grid-cols-[48px_200px_1fr_120px] items-center gap-3 px-5 py-2.5", mine && "bg-brand-wash/60")}>
                <span className="text-[15px] font-semibold text-ink-2 tabular">{e.rank}</span>
                <div className="min-w-0">
                  <div className="truncate text-[14px] font-medium">
                    {e.name}
                    {mine && <span className="ml-1.5 text-[11px] font-medium text-brand-ink">(you)</span>}
                  </div>
                  <div className="truncate text-[11px] text-ink-3">{e.productLines.join(" · ")}</div>
                </div>
                <div className="relative h-5" aria-hidden>
                  <div className="absolute inset-y-0 left-0 rounded-r-[4px] bg-series-1" style={{ width: `${w}%` }} />
                  {result.teamValue !== null && (
                    <div className="absolute inset-y-[-4px] border-l-[1.5px] border-dashed border-navy/60" style={{ left: `${(result.teamValue / max) * 100}%` }} title={`${result.teamValueLabel}: ${fmt(result.teamValue, unit)}`} />
                  )}
                </div>
                <div className="text-right">
                  <div className="text-[14px] font-semibold tabular">{fmt(e.value, unit)}</div>
                  <div className="text-[11px] text-ink-3 tabular">
                    {num(e.sample)} {result.def.sampleLabel}
                  </div>
                </div>
              </li>
            );
          })}
          {result.ranked.length === 0 && <li className="px-5 py-8 text-center text-[13px] text-ink-3">No one has enough records to rank for these filters.</li>}
        </ol>
        {result.teamValue !== null && result.ranked.length > 0 && (
          <div className="flex items-center gap-2 border-t border-line px-5 py-2 text-[11px] text-ink-3">
            <span className="inline-block h-3 border-l-[1.5px] border-dashed border-navy/60" aria-hidden /> Dashed line: {result.teamValueLabel.toLowerCase()}
          </div>
        )}
      </Card>

      {result.unranked.length > 0 && (
        <div className="mt-4 rounded-lg border border-line bg-surface px-5 py-3">
          <h3 className="text-[13px] font-semibold text-ink-2">Not ranked</h3>
          <ul className="mt-1.5 space-y-1 text-[13px]">
            {result.unranked.map((e) => (
              <li key={e.repId} className="flex justify-between gap-3">
                <span>{e.name}</span>
                <span className="text-ink-3">
                  {e.value !== null ? `${fmt(e.value, unit)} · ` : ""}
                  {e.reason}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
