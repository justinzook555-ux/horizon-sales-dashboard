"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { runUntilCaughtUp, type RoundsOutcome } from "@/lib/sync-rounds";
import { syncFinishedAction, syncRoundAction } from "./actions";

type Status = { tone: RoundsOutcome["tone"]; text: string };

/**
 * Sync now. A Salesforce round stops after about three and a half minutes;
 * when it still has more to read, this button starts the next round by
 * itself (src/lib/sync-rounds.ts), so a long import, such as two years of
 * emails, finishes with one click. If a scheduled sync is already running,
 * it waits and tries again. Leaving the page stops it after the round in
 * progress; nothing is lost, the next sync continues where it stopped.
 */
export function SyncNowButton({ source, label, sourceLabel, disabled }: { source: string; label: string; sourceLabel: string; disabled: boolean }) {
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const stop = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stop.current = true;
    };
  }, []);

  async function run() {
    stop.current = false;
    setRunning(true);
    const outcome = await runUntilCaughtUp({
      label: sourceLabel,
      round: () => syncRoundAction(source),
      progress: (text) => {
        if (mounted.current) setStatus({ tone: "info", text });
      },
      stopRequested: () => stop.current,
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    if (!mounted.current) return;
    setStatus({ tone: outcome.tone, text: outcome.text });
    setRunning(false);
    try {
      await syncFinishedAction();
    } catch {
      // The data is saved either way; the page shows it on the next visit.
    }
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={disabled || running} aria-busy={running} onClick={run}>
          {running ? "Running…" : label}
        </Button>
        {running && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              stop.current = true;
              setStatus({ tone: "info", text: "Stopping after this round…" });
            }}
          >
            Stop after this round
          </Button>
        )}
      </div>
      {status && (
        <p role="status" className={status.tone === "error" ? "text-[12px] text-bad-ink" : status.tone === "ok" ? "text-[12px] text-good-ink" : "text-[12px] text-ink-2"}>
          {status.text}
        </p>
      )}
    </div>
  );
}
