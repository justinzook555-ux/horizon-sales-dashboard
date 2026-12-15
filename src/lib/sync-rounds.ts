import { num } from "@/lib/format";

/**
 * The Sync now button's loop: run one sync round after another while the
 * import still has more to read, so a long import finishes with one click.
 * Kept free of React and server code so it can be tested on its own.
 */

export interface RoundResult {
  ok: boolean;
  message: string;
  read: number;
  written: number;
  /** Stopped at its time limit with more to read. */
  more: boolean;
  /** Another sync of the same source was already running. */
  busy: boolean;
}

export interface RoundsOutcome {
  tone: "ok" | "info" | "error";
  text: string;
  rounds: number;
  read: number;
  written: number;
}

export interface RoundsDeps {
  label: string;
  round: () => Promise<RoundResult>;
  /** Progress text while it works. */
  progress: (text: string) => void;
  /** True once the user asked to stop (checked between rounds). */
  stopRequested: () => boolean;
  wait: (ms: number) => Promise<void>;
  /** Round attempts per click, busy waits included. */
  maxAttempts?: number;
  busyWaitMs?: number;
}

export async function runUntilCaughtUp(d: RoundsDeps): Promise<RoundsOutcome> {
  const maxAttempts = d.maxAttempts ?? 36;
  const busyWaitMs = d.busyWaitMs ?? 30_000;
  let read = 0;
  let written = 0;
  let rounds = 0;
  const done = (tone: RoundsOutcome["tone"], text: string): RoundsOutcome => ({ tone, text, rounds, read, written });
  const summary = () => `${num(read)} read, ${num(written)} saved${rounds > 1 ? ` over ${rounds} rounds` : ""}`;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    d.progress(rounds ? `Round ${rounds + 1}: ${num(read)} records read so far. It keeps going until it's caught up.` : "Running… this can take a few minutes.");
    let r: RoundResult;
    try {
      r = await d.round();
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      return done("error", `${d.label}: the sync stopped with an error (${why}). See Sync history below; Sync now continues where it stopped.`);
    }
    read += r.read;
    written += r.written;
    if (r.busy) {
      if (d.stopRequested() || attempt === maxAttempts) return done("info", `${d.label}: ${r.message} It carries on by itself.`);
      d.progress(`${r.message} Trying again in ${Math.round(busyWaitMs / 1000)} seconds…`);
      await d.wait(busyWaitMs);
      continue;
    }
    rounds++;
    if (!r.ok) return done("error", `${d.label}: ${r.message} (${summary()})`);
    if (!r.more) return done("ok", `${d.label}: ${r.message} (${summary()})`);
    if (d.stopRequested() || attempt === maxAttempts) {
      return done("info", `${d.label}: stopped after ${rounds} round${rounds === 1 ? "" : "s"} (${summary()}). Not caught up yet; Sync now or the next scheduled sync continues where this stopped.`);
    }
  }
  return done("info", `${d.label}: not caught up yet (${summary()}).`);
}
