import type { Metadata } from "next";
import Link from "next/link";
import { NoAccess } from "@/components/shell/no-access";
import { Notice, PageHeader } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { Card } from "@/components/ui/card";
import { canExport, isAdmin } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { NA, hours, minutes, money, num, pct } from "@/lib/format";
import { PAGE_EXTRA_BOARDS, type LeaderboardUnit } from "@/lib/metrics/leaderboard";
import { BoardPicker } from "@/components/scorecard/board-picker";
import { Circle, CircleLegend, SCORE_INK } from "@/components/scoreboard/circle";
import type { CircleColor } from "@/lib/metrics/board";
import type { ScoreColor } from "@/lib/metrics/scorecard";
import { SCORE_METRICS, SCORE_METRIC_DEFS } from "@/lib/config/scorecard";
import { getLeaderboard, leaderboardChoices } from "@/lib/services/dashboard";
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
const EXTRA_BOARDS = new Set<string>(PAGE_EXTRA_BOARDS);

const OVERALL = { key: "overall", label: "Overall score" };
const CATEGORY_BOARDS = SCORE_METRICS.map((k) => ({ key: k as string, label: SCORE_METRIC_DEFS[k].label }));

export default async function LeaderboardPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  const sp = await searchParams;
  const requested = Array.isArray(sp.board) ? sp.board[0] : sp.board;
  const extra = (await leaderboardChoices(viewer)).filter((b) => EXTRA_BOARDS.has(b.key));
  if (requested && extra.some((b) => b.key === requested)) return <LegacyBoard viewer={viewer} d={await getLeaderboard(viewer, sp)} extra={extra} />;

  const d = await getScoreLeaderboard(viewer, sp);
  const { frame } = d;
  const overall = d.board === "overall";
  // Only worth a column when the previous period has figures to compare with.
  const showChange = overall ? d.ranked.some((e) => e.change !== null) : d.ranked.some((e) => e.previous !== "—");
  const circleOf = (c: ScoreColor): CircleColor => (c === "green" ? "green" : c === "red" ? "red" : "gray");
  return (
    <>
      <PageHeader
        title="Leaderboard"
        description="Ranked on the same points and targets as the scoreboard."
        actions={<Toolbar frame={frame} exportReport={canExport(viewer) ? `leaderboard_${d.board}` : null} />}
      >
        <div className="flex flex-wrap items-end gap-2.5">
          <BoardPicker current={d.board} overall={OVERALL} categories={CATEGORY_BOARDS} other={extra} />
          <Filters frame={frame} />
        </div>
      </PageHeader>
      <div className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-6 py-4">
          <h2 className="text-[18px] font-bold text-ink">{d.label}</h2>
          <div className="text-[14px] text-ink-2">
            Team <span className="font-bold text-ink tabular-nums">{d.team.text}</span>
            <span className="ml-2 text-ink-3">· {overall ? "goal" : "target"} {d.team.target}</span>
            {(d.judgedLabel ?? d.cohortLabel) && <span className="ml-2 text-ink-3">· Judges {(d.judgedLabel ?? d.cohortLabel)!.replace(/^Q/, "q")}</span>}
          </div>
        </div>
        {d.notCounted && (
          <p className="border-b border-line bg-[#f6f7f9] px-6 py-2.5 text-[13px] text-ink-2">
            {d.notCounted}{" "}
            {isAdmin(viewer) && (
              <Link href="/settings?tab=scorecard" className="font-medium text-brand-ink hover:underline">
                Scorecard &amp; targets →
              </Link>
            )}
          </p>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="text-[11px] font-semibold tracking-wide text-ink-3 uppercase">
                <th scope="col" className="w-16 px-6 py-2.5">
                  Rank
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Salesperson
                </th>
                {overall ? (
                  <>
                    <th scope="col" className="px-3 py-2.5 text-center">
                      Points
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-center">
                      Score
                    </th>
                    {showChange && (
                      <th scope="col" className="px-6 py-2.5 text-right">
                        Change
                      </th>
                    )}
                  </>
                ) : (
                  <>
                    <th scope="col" className="px-3 py-2.5 text-center">
                      Result
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-center">
                      Target
                    </th>
                    {showChange && (
                      <th scope="col" className="px-6 py-2.5 text-right">
                        Previous period
                      </th>
                    )}
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {d.ranked.map((e) => {
                const mine = viewer.repId === e.repId;
                return (
                  <tr key={e.repId} className={cn("border-t border-line", mine && "bg-brand-wash/50")}>
                    <td className="px-6 py-3 text-[22px] font-bold text-ink-2 tabular-nums">{e.rank}</td>
                    <th scope="row" className="px-3 py-3 text-[16px] font-semibold text-ink">
                      {d.canCompare ? (
                        <Link href={`/reps/${e.repId}${frameQuery(frame, {}, false)}`} className="hover:underline">
                          {e.name}
                        </Link>
                      ) : (
                        e.name
                      )}
                      {mine && <span className="ml-1.5 text-[11px] font-medium text-brand-ink">(you)</span>}
                    </th>
                    {overall ? (
                      <>
                        <td className="px-3 py-3 text-center font-bold text-ink tabular-nums">
                          <span className="text-[24px]">{e.points ?? "—"}</span>
                          {e.eligible !== null && <span className="text-[16px] text-ink-3">/{e.eligible}</span>}
                        </td>
                        <td className={cn("px-3 py-3 text-center text-[20px] font-bold tabular-nums", SCORE_INK[e.color])}>{e.detail}</td>
                        {showChange && (
                        <td className="px-6 py-3 text-right text-[13px] tabular-nums">
                          {e.change === null ? (
                            <span className="text-ink-3">—</span>
                          ) : e.change === 0 ? (
                            <span className="text-ink-3">No change</span>
                          ) : (
                            <span className={cn("font-semibold", e.change > 0 ? "text-good-ink" : "text-bad-ink")} title={`Previous period: ${e.previous}`}>
                              {e.change > 0 ? "▲" : "▼"} {Math.abs(e.change)} pts
                            </span>
                          )}
                        </td>
                        )}
                      </>
                    ) : (
                      <>
                        <td className="px-3 py-3">
                          <span className="flex flex-col items-center gap-1">
                            <Circle color={circleOf(e.color)} size="md" />
                            <span className="text-[15px] leading-none font-semibold text-ink tabular-nums">{e.display}</span>
                          </span>
                        </td>
                        <td className="px-3 py-3 text-center text-[14px] text-ink-2 tabular-nums">{e.detail.replace(/^Target /, "")}</td>
                        {showChange && <td className="px-6 py-3 text-right text-[14px] text-ink-3 tabular-nums">{e.previous}</td>}
                      </>
                    )}
                  </tr>
                );
              })}
              {d.ranked.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-6 py-8 text-center text-[13px] text-ink-3">
                    {overall && d.notCounted ? "No one is ranked yet." : "No one can be ranked for these filters."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-6 py-3">
          <CircleLegend />
          <span className="text-[12px] text-ink-3">{overall ? `Score = points earned ÷ points counted.${showChange ? " Change is in percentage points from the previous period." : ""} Ties share a rank.` : "Ties share a rank."}</span>
        </div>
      </div>
      {/* When nobody can be ranked the reason is already said once above; a list of identical rows adds nothing. */}
      {d.unranked.length > 0 && !(d.ranked.length === 0 && d.notCounted) && (
        <div className="mt-4 rounded-2xl border border-line bg-surface px-6 py-3">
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

  return (
    <>
      <PageHeader
        title="Leaderboard"
        description="A measure kept from before the scorecard. It is not part of the score."
        actions={<Toolbar frame={frame} exportReport={canExport(viewer) ? `leaderboard_${d.board.key}` : null} />}
      >
        <div className="flex flex-wrap items-end gap-2.5">
          <BoardPicker current={d.board.key} overall={OVERALL} categories={CATEGORY_BOARDS} other={extra} />
          <Filters frame={frame} />
        </div>
      </PageHeader>

      {d.cohortNote && (
        <div className="mb-3">
          <Notice>{d.cohortNote}</Notice>
        </div>
      )}

      <Card>
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-5 py-3">
          <h2 className="text-[16px] font-semibold">{result.def.label}</h2>
          <div className="text-[13px] text-ink-2">
            {result.teamValueLabel}: <span className="font-medium text-ink tabular">{fmt(result.teamValue, unit)}{result.teamProvisional && "*"}</span>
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
                  <div className="text-[14px] font-semibold tabular" title={e.provisional ? (result.provisionalNote ?? undefined) : undefined}>
                    {fmt(e.value, unit)}
                    {e.provisional && "*"}
                  </div>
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
        {result.provisionalNote && <div className="border-t border-line px-5 py-2 text-[11px] text-ink-3">{result.provisionalNote}</div>}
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
