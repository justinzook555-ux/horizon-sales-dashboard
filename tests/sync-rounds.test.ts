import { describe, expect, it } from "vitest";
import { runUntilCaughtUp, type RoundResult } from "@/lib/sync-rounds";

const round = (over: Partial<RoundResult> = {}): RoundResult => ({ ok: true, message: "Up to date.", read: 0, written: 0, more: false, busy: false, ...over });
const timeLimit = (read: number) => round({ ok: true, message: "Time limit reached; the next run continues where this one stopped.", read, written: read, more: true });

function harness(results: RoundResult[], stopAfter = Infinity) {
  let calls = 0;
  const waits: number[] = [];
  const progress: string[] = [];
  return {
    deps: {
      label: "Salesforce",
      round: async () => {
        const r = results[calls++];
        if (!r) throw new Error("no more scripted rounds");
        return r;
      },
      progress: (t: string) => progress.push(t),
      stopRequested: () => calls >= stopAfter,
      wait: async (ms: number) => {
        waits.push(ms);
      },
    },
    calls: () => calls,
    waits,
    progress,
  };
}

describe("Sync now keeps going until caught up", () => {
  it("runs round after round while there is more to read, then reports the total", async () => {
    const h = harness([timeLimit(30_000), timeLimit(28_000), round({ read: 5_000, written: 4_900 })]);
    const out = await runUntilCaughtUp(h.deps);
    expect(h.calls()).toBe(3);
    expect(out).toMatchObject({ tone: "ok", rounds: 3, read: 63_000, written: 62_900 });
    expect(out.text).toBe("Salesforce: Up to date. (63,000 read, 62,900 saved over 3 rounds)");
    expect(h.progress[1]).toContain("Round 2: 30,000 records read so far");
  });

  it("one round when already up to date", async () => {
    const h = harness([round({ read: 12, written: 12 })]);
    const out = await runUntilCaughtUp(h.deps);
    expect(h.calls()).toBe(1);
    expect(out.text).toBe("Salesforce: Up to date. (12 read, 12 saved)");
  });

  it("stops at the first failure and says so", async () => {
    const h = harness([timeLimit(1_000), round({ ok: false, message: "Salesforce refused the request." }), round()]);
    const out = await runUntilCaughtUp(h.deps);
    expect(h.calls()).toBe(2);
    expect(out.tone).toBe("error");
    expect(out.text).toContain("Salesforce refused the request.");
  });

  it("waits and tries again while a scheduled sync is running", async () => {
    const busy = round({ message: "A Salesforce sync is already running.", busy: true });
    const h = harness([busy, busy, round({ read: 40, written: 40 })]);
    const out = await runUntilCaughtUp(h.deps);
    expect(h.waits).toEqual([30_000, 30_000]);
    expect(out).toMatchObject({ tone: "ok", rounds: 1, read: 40 });
  });

  it("Stop after this round: finishes the round in progress and starts no more", async () => {
    const h = harness([timeLimit(1_000), timeLimit(1_000), timeLimit(1_000)], 2);
    const out = await runUntilCaughtUp(h.deps);
    expect(h.calls()).toBe(2);
    expect(out.tone).toBe("info");
    expect(out.text).toContain("stopped after 2 rounds");
    expect(out.text).toContain("Not caught up yet");
  });

  it("gives up after the round limit without losing anything", async () => {
    const h = harness(Array.from({ length: 10 }, () => timeLimit(100)));
    const out = await runUntilCaughtUp({ ...h.deps, maxAttempts: 4 });
    expect(h.calls()).toBe(4);
    expect(out.text).toContain("stopped after 4 rounds");
  });

  it("an error in the connection itself ends the loop with a plain message", async () => {
    const h = harness([]);
    const out = await runUntilCaughtUp(h.deps);
    expect(out.tone).toBe("error");
    expect(out.text).toContain("the sync stopped with an error");
  });
});
