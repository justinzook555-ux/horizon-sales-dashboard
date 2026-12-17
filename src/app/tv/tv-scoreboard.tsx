"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ScoreColor } from "@/lib/metrics/scorecard";
import type { TvView } from "@/lib/tv/snapshot";

/**
 * The office TV scoreboard: very dark navy, the team percentage as large as
 * the screen allows on the left, every salesperson's points on the right,
 * colored by the approved score bands. Sizes are in screen-height units, so
 * it looks the same on a 1920×1080 and a 3840×2160 TV, and it fits any
 * number of salespeople without scrolling.
 *
 * It only changes when a new scheduled update has been saved: it checks
 * once a minute and swaps the whole board at once. If the internet drops it
 * keeps showing the last results and catches up when it's back. Escape (or
 * the button that appears when the mouse moves) leaves TV mode for
 * signed-in people; a TV opened with the TV link has nowhere else to go.
 */

const NAVY = "#0D1224";
const INK: Record<ScoreColor, string> = { green: "#50ED50", yellow: "#FFCA55", red: "#FF514D", gray: "#7D869B" };
const MUTED = "#B4BAC6";
const CHECK_EVERY_MS = 60_000;
const LATE_AFTER_MS = 20 * 60_000;

function easternHour(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(d));
}

export function TvScoreboard({ initial, canExit }: { initial: TvView; canExit: boolean }) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  const [now, setNow] = useState(() => Date.now());
  const [pointerAwake, setPointerAwake] = useState(false);
  const loadedAt = useRef(Date.now());

  const check = useCallback(async () => {
    try {
      const res = await fetch("/api/tv/snapshot", { cache: "no-store" });
      // The TV link was replaced or removed: reload so the TV shows the passcode page, not old figures.
      if (res.status === 401) return window.location.reload();
      if (!res.ok) return;
      const next = (await res.json()) as TvView;
      // Swap only for a complete saved update; never blank the board.
      if (next.snapshot) setView(next);
      else setView((v) => ({ ...v, late: next.late }));
    } catch {
      // Offline: keep showing the last results.
    } finally {
      setNow(Date.now());
      // Once a day, before the office opens, start fresh (picks up any new version of the page).
      if (Date.now() - loadedAt.current > 20 * 3_600_000 && easternHour(new Date()) === 6 && navigator.onLine) window.location.reload();
    }
  }, []);

  useEffect(() => {
    const t = window.setInterval(check, CHECK_EVERY_MS);
    const online = () => void check();
    window.addEventListener("online", online);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("online", online);
    };
  }, [check]);

  // Escape leaves TV mode; moving the mouse shows the exit button for a few seconds.
  useEffect(() => {
    let hide = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && canExit) router.push("/");
    };
    const wake = () => {
      setPointerAwake(true);
      window.clearTimeout(hide);
      hide = window.setTimeout(() => setPointerAwake(false), 3_000);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousemove", wake);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousemove", wake);
      window.clearTimeout(hide);
    };
  }, [canExit, router]);

  const snap = view.snapshot;
  const late = view.late || Boolean(view.nextAt && now > new Date(view.nextAt).getTime() + LATE_AFTER_MS);
  const team = snap?.team;
  const scored = Boolean(team && team.eligible > 0 && team.percent !== null);
  const reps = snap?.reps ?? [];
  // Five salespeople get the reference size; more share the same height.
  const rowFont = `min(9.4vh, ${(50 / Math.max(reps.length, 1)).toFixed(2)}vh)`;

  return (
    <main
      className="relative flex h-dvh w-screen flex-col overflow-hidden text-white select-none"
      style={{ background: NAVY, cursor: pointerAwake ? "default" : "none" }}
      aria-label="Sales scorecard"
    >
      <header className="shrink-0 text-center" style={{ paddingTop: "6.2vh", paddingBottom: "4.2vh" }}>
        <h1 className="font-semibold whitespace-nowrap uppercase" style={{ fontSize: "2.9vh", letterSpacing: "0.32em" }}>
          Horizon Structures
          <span style={{ margin: "0 1.1em" }} aria-hidden>
            |
          </span>
          <span className="sr-only">: </span>
          Sales Scorecard
        </h1>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[1fr_auto_1fr]" style={{ paddingBottom: "8vh" }}>
        {/* Team */}
        <section className="flex min-w-0 flex-col justify-center" style={{ paddingLeft: "6vw", paddingRight: "3vw" }} aria-label="Team score">
          <div className="font-extrabold uppercase" style={{ fontSize: "7.4vh", lineHeight: 1, letterSpacing: "0.005em" }}>
            Team Score
          </div>
          <div
            className="font-extrabold tabular-nums whitespace-nowrap"
            style={{ fontSize: "min(37vh, 15.5vw)", lineHeight: 0.98, letterSpacing: "-0.035em", color: scored ? INK[team!.color] : INK.gray, marginLeft: "-0.04em" }}
          >
            {scored ? `${Math.round(team!.percent!)}%` : "—"}
          </div>
          {team && (
            <>
              <div className="font-bold tabular-nums" style={{ fontSize: "5.6vh", lineHeight: 1.1, marginTop: "0.6vh" }}>
                {scored ? `${team.earned} / ${team.eligible} points` : "Not scored yet"}
              </div>
              <div className="font-bold uppercase" style={{ fontSize: "4.6vh", lineHeight: 1.1, marginTop: "2.4vh", color: MUTED }}>
                Goal {Math.round(team.goal * 10) / 10}%
              </div>
              {scored && (
                <div className="font-bold uppercase" style={{ fontSize: "2.9vh", letterSpacing: "0.08em", marginTop: "1.6vh", color: team.achieved ? INK.green : "#FFFFFF" }}>
                  {team.achieved ? "Team goal achieved ✓" : `${team.remaining} more ${team.remaining === 1 ? "point" : "points"} to reach our goal`}
                </div>
              )}
            </>
          )}
        </section>

        <div className="w-px" style={{ background: "rgba(255,255,255,0.32)" }} aria-hidden />

        {/* Salespeople */}
        <section className="flex min-w-0 flex-col justify-center" style={{ paddingLeft: "4.6vw", paddingRight: "4.4vw" }} aria-label="Points by salesperson">
          <ol className="flex flex-col" style={{ gap: `calc(${rowFont} * 0.42)` }}>
            {reps.map((r) => {
              const has = r.eligible > 0;
              return (
                <li key={r.id} className="flex items-baseline justify-between" style={{ fontSize: rowFont, lineHeight: 1.05, gap: "3vw" }}>
                  <span className="min-w-0 truncate font-bold">{r.name}</span>
                  <span className="shrink-0 font-extrabold tabular-nums" style={{ color: has ? INK[r.color] : INK.gray }}>
                    {has ? `${r.points}/${r.eligible}` : "—"}
                    <span className="sr-only">{has ? " points" : " not scored"}</span>
                  </span>
                </li>
              );
            })}
          </ol>
        </section>
      </div>

      <footer
        className="pointer-events-none absolute right-[3vw] bottom-[2.6vh] left-[3vw] flex items-end justify-between font-semibold uppercase"
        style={{ fontSize: "1.7vh", letterSpacing: "0.14em", color: MUTED }}
      >
        <span>
          {snap?.isDemo && <span style={{ color: INK.yellow }}>Sample data · </span>}
          {snap?.period}
        </span>
        <span>
          {view.updated ? `Updated ${view.updated}` : "Waiting for the first update"}
          {view.next && (late ? <span style={{ color: INK.yellow }}>{`  •  ${view.next} update delayed`}</span> : `  •  Next update ${view.next}`)}
        </span>
      </footer>

      {canExit && (
        <button
          type="button"
          onClick={() => router.push("/")}
          className="absolute top-[2vh] right-[2vw] rounded-md px-[1.2vh] py-[0.6vh] font-semibold transition-opacity duration-300"
          style={{ fontSize: "1.6vh", color: "#D5DAE4", border: "1px solid rgba(255,255,255,0.25)", opacity: pointerAwake ? 1 : 0, pointerEvents: pointerAwake ? "auto" : "none" }}
        >
          Exit TV mode (Esc)
        </button>
      )}
    </main>
  );
}
