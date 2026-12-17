import "server-only";
import { cookies } from "next/headers";
import { passcodeSettings } from "@/lib/auth/passcode";
import { getViewer } from "@/lib/auth/session";
import { TV_COOKIE, readTvKey, tvKey } from "@/lib/auth/tv-link";
import { getRepository } from "@/lib/data";
import type { DataRepository } from "@/lib/data/repository";
import { runSalesforceSync } from "@/lib/integrations/salesforce/sync";
import { TV_LATE_AFTER_MS, latestTvSlot, nextTvSlot, nextUpdateText, tvClock, type TvCalendar } from "@/lib/tv/schedule";
import { readTvState, snapshotFromBoard, type TvState, type TvView } from "@/lib/tv/snapshot";
import { teamBoardForTv } from "./scorecard";
import { clearDatasetCache, loadWorld, warmDatasetCache } from "./world";

/**
 * The office TV scoreboard's scheduled updates (8, 10, 12, 2 and 4 Eastern
 * on working days; see lib/tv/schedule.ts).
 *
 * Each update is built once, by whichever server asks first after its time
 * (Supabase's 15-minute daytime refresh, or a TV checking for news), under a
 * shared claim so several TVs never start several builds or syncs. A build:
 *
 *  1. makes sure a Salesforce sync (calls, emails, quotes) finished after the
 *     update time, waiting for one that is already running rather than
 *     starting a second;
 *  2. reads the records fresh and computes the scoreboard once, the same way
 *     the dashboard does;
 *  3. saves the team score and every salesperson's points together.
 *
 * TVs only ever show a saved update, so they all show the same results, a
 * TV switched on at 11:30 shows the 10:00 results, and nothing changes on
 * screen between updates. A failed build keeps the previous results and is
 * retried about BUILD_HOLD_MINUTES later.
 */

const STATE_KEY = "tv.scoreboard" as const;
const LINK_KEY = "tv.link" as const;
const BUILD_JOB = "tv_update";
/** A build that hasn't finished after this long is treated as lost; another may start. */
const BUILD_HOLD_MINUTES = 6;
/** How long a build waits for a sync that someone else started. */
const WAIT_FOR_SYNC_MS = 200_000;

function calendarOf(rules: { workDays: number[]; holidays: string[] }): TvCalendar {
  return { workDays: rules.workDays, holidays: rules.holidays };
}

export async function readTvStateFrom(repo: DataRepository): Promise<TvState> {
  return readTvState(await repo.getStoredValue(STATE_KEY));
}

/** True once a Salesforce sync finished successfully at or after `since`, or when Salesforce isn't set up. */
async function syncedSince(repo: DataRepository, since: Date): Promise<boolean> {
  const status = await repo.getSyncStatus();
  const sf = status.sources.find((s) => s.source === "salesforce");
  if (!sf || sf.state === "not_configured" || sf.state === "demo") return true;
  return sf.lastSuccessAt !== null && new Date(sf.lastSuccessAt).getTime() >= since.getTime();
}

/** Bring Salesforce up to date for an update time; false if it couldn't be done in time. */
async function syncFor(repo: DataRepository, slot: Date): Promise<boolean> {
  if (await syncedSince(repo, slot)) return true;
  const result = await runSalesforceSync({ job: "scheduled", deadline: Date.now() + 200_000 });
  if (result.status === "success" || result.status === "partial") return true;
  if (!result.busy) return false;
  // Another sync is running (the daytime refresh, or someone's Sync now): wait for it.
  const until = Date.now() + WAIT_FOR_SYNC_MS;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 10_000));
    if (await syncedSince(repo, slot)) return true;
  }
  return false;
}

export type TvBuildResult = "current" | "built" | "busy" | "failed";

/**
 * Build the TV update that is due, if any. Safe to call often and from many
 * places: it does nothing when the latest update is saved, and only one
 * caller at a time builds. Never throws.
 */
export async function ensureTvSnapshot(now = new Date()): Promise<TvBuildResult> {
  let repo: DataRepository;
  try {
    repo = getRepository();
  } catch {
    return "failed";
  }
  let slot: Date | null = null;
  try {
    const rules = await repo.getRules();
    slot = latestTvSlot(now, calendarOf(rules));
    const state = await readTvStateFrom(repo);
    const first = !state.latest;
    if (!first && (!slot || new Date(state.latest!.slotAt).getTime() >= slot.getTime())) return "current";
    if (!(await repo.claimJob(BUILD_JOB, now, BUILD_HOLD_MINUTES))) return "busy";

    // The very first time there is nothing to show yet: use the records as
    // they are rather than make the screen wait for a sync.
    if (repo.mode === "live" && slot && !first) {
      if (!(await syncFor(repo, slot))) throw new Error("Salesforce could not be brought up to date.");
      clearDatasetCache("latest");
      if (!(await warmDatasetCache())) throw new Error("The records could not be read.");
    }
    const w = await loadWorld();
    // After a sync the records were just re-read, so they can't be behind. The
    // very first update uses what there is rather than leave the screen empty.
    if (w.figuresBehind && !first) throw new Error("The records were not up to date.");
    const { board, period } = teamBoardForTv(w);
    const snap = snapshotFromBoard(board, { slotAt: slot ?? now, builtAt: new Date(), period, isDemo: w.isDemo });
    await repo.setStoredValue(STATE_KEY, { latest: snap, attempt: { at: snap.builtAt, slotAt: snap.slotAt, ok: true } } satisfies TvState, "TV scoreboard", { audit: false });
    await repo.releaseJob(BUILD_JOB).catch(() => undefined);
    return "built";
  } catch (e) {
    console.error("TV scoreboard update failed (the previous results stay on screen; it will try again):", e);
    try {
      const state = await readTvStateFrom(repo);
      await repo.setStoredValue(
        STATE_KEY,
        { latest: state.latest, attempt: { at: new Date().toISOString(), slotAt: (slot ?? now).toISOString(), ok: false } } satisfies TvState,
        "TV scoreboard",
        { audit: false },
      );
    } catch {
      // Nothing more to do; the next check tries again.
    }
    // The claim is kept until it runs out, so the retry comes a few minutes
    // later rather than with every TV's next check.
    return "failed";
  }
}

export async function getTvView(now = new Date()): Promise<TvView> {
  const repo = getRepository();
  const [rules, state] = await Promise.all([repo.getRules(), readTvStateFrom(repo)]);
  const cal = calendarOf(rules);
  const snap = state.latest;
  const slot = latestTvSlot(now, cal);
  const next = snap ? nextTvSlot(new Date(snap.slotAt), cal) : null;
  const due = !snap || (slot !== null && new Date(snap.slotAt).getTime() < slot.getTime());
  return {
    snapshot: snap,
    updated: snap ? tvClock(new Date(snap.builtAt)) : null,
    next: next ? nextUpdateText(next, now) : null,
    nextAt: next?.toISOString() ?? null,
    late: Boolean(next && now.getTime() > next.getTime() + TV_LATE_AFTER_MS),
    due,
  };
}

// ---------------------------------------------------------------------------
// Who may see the TV
// ---------------------------------------------------------------------------

/** The current TV link version, or null when no TV link has been made. */
export async function currentTvLinkVersion(repo: DataRepository = getRepository()): Promise<number | null> {
  const v = (await repo.getStoredValue(LINK_KEY)) as { version?: unknown } | null;
  return typeof v?.version === "number" && v.version >= 1 ? v.version : null;
}

/**
 * Who is watching: a signed-in person ("viewer", who can leave TV mode for
 * the dashboard) or a TV opened with the TV link ("tv", the scoreboard
 * only). Null: neither.
 */
export async function tvAccess(): Promise<"viewer" | "tv" | null> {
  const store = await cookies();
  const key = store.get(TV_COOKIE)?.value;
  if (key) {
    const version = await readTvKey(key, passcodeSettings());
    if (version !== null && version === (await currentTvLinkVersion())) return "tv";
  }
  return (await getViewer()) ? "viewer" : null;
}

/** Make (or replace) the TV link; every TV on the old link is signed out. Returns the new link's key. */
export async function replaceTvLink(actor: string): Promise<string> {
  const repo = getRepository();
  const version = ((await currentTvLinkVersion(repo)) ?? 0) + 1;
  const key = await tvKey(version, passcodeSettings());
  if (!key) throw new Error("Set TEAM_PASSCODE and ADMIN_PASSCODE in Vercel first.");
  await repo.setStoredValue(LINK_KEY, { version, createdAt: new Date().toISOString() }, actor);
  return key;
}

/** Turn the TV link off: every TV on it is signed out until a new one is made. */
export async function removeTvLink(actor: string): Promise<void> {
  await getRepository().setStoredValue(LINK_KEY, { version: 0, removedAt: new Date().toISOString() }, actor);
}

/** The current TV link's key (for the administrator's Settings page only), or null. */
export async function currentTvKey(): Promise<string | null> {
  const version = await currentTvLinkVersion();
  return version === null ? null : tvKey(version, passcodeSettings());
}
