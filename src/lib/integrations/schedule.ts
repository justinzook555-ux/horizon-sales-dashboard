import type { SyncSource } from "@/lib/data/repository";

/**
 * When each sync job runs. Vercel's free (Hobby) plan allows each scheduled
 * job to run only once a day, so the daytime refresh is started elsewhere:
 *
 *  - Vercel Cron (vercel.json) runs every job once a night, at some point
 *    within the hour given here.
 *  - Supabase's scheduler (pg_cron, set up once with supabase/daytime-sync.sql)
 *    calls /api/cron/daytime every 15 minutes on weekdays, 11:00–23:45 UTC
 *    (about 7 am–7 pm Eastern in summer, 6 am–6 pm in winter). That endpoint
 *    starts a Salesforce or QuickBooks sync only inside this window and at
 *    most once per DAYTIME_MIN_GAP_MINUTES, so it needs no secret.
 *  - GitHub Actions (.github/workflows/sync.yml) is a backup that asks for the
 *    same syncs every 30 minutes. GitHub runs it late or not at all at busy
 *    times, so the dashboard doesn't rely on it.
 *
 * Keep this file, vercel.json, supabase/daytime-sync.sql and the workflow in
 * step when changing a schedule. The dashboard uses this file to tell whether
 * data is behind schedule.
 */
export interface JobSchedule {
  /** Vercel's nightly run starts at some point within this UTC hour. */
  nightlyHourUtc: number;
  /** The daytime runs (Supabase's scheduler, with GitHub Actions as a backup), if any. */
  daytime?: { everyMinutes: number; weekdaysUtc: number[]; firstHourUtc: number; lastHourUtc: number };
  label: string;
}

const WEEKDAYS = [1, 2, 3, 4, 5];
const DAYTIME = { everyMinutes: 15, weekdaysUtc: WEEKDAYS, firstHourUtc: 11, lastHourUtc: 23 };
const DAYTIME_LABEL = "Every 15 minutes on weekdays, about 7 am to 7 pm Eastern, plus nightly";

/** The daytime endpoint starts at most one run per source in this many minutes. */
export const DAYTIME_MIN_GAP_MINUTES = 10;

export const SYNC_SCHEDULE: Record<SyncSource, JobSchedule> = {
  salesforce: { nightlyHourUtc: 6, daytime: DAYTIME, label: DAYTIME_LABEL },
  quickbooks: { nightlyHourUtc: 7, daytime: DAYTIME, label: DAYTIME_LABEL },
  reconcile: { nightlyHourUtc: 8, label: "Nightly" },
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Allowance for late starts and for a long catch-up that takes several runs. */
const GRACE = HOUR;

/**
 * A successful run must have finished after this time for the data to count
 * as up to date: the start of the latest scheduled run that should be done
 * by now. Null if nothing was due in the last week.
 */
export function freshSince(s: JobSchedule, now: Date): Date | null {
  const base = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const t = now.getTime();
  let best: number | null = null;
  const consider = (start: number, dueBy: number) => {
    if (dueBy <= t && (best === null || start > best)) best = start;
  };
  for (let d = 0; d < 8; d++) {
    const day = base - d * DAY;
    const nightly = day + s.nightlyHourUtc * HOUR;
    consider(nightly, nightly + HOUR + GRACE);
    const dt = s.daytime;
    if (dt && dt.weekdaysUtc.includes(new Date(day).getUTCDay())) {
      for (let at = day + dt.firstHourUtc * HOUR; at < day + (dt.lastHourUtc + 1) * HOUR; at += dt.everyMinutes * MIN) consider(at, at + GRACE);
    }
  }
  return best === null ? null : new Date(best);
}

/** True when the last successful run is older than the schedule allows. */
export function isBehindSchedule(s: JobSchedule, lastSuccessAt: string | null, now: Date): boolean {
  if (!lastSuccessAt) return true;
  const since = freshSince(s, now);
  return since !== null && new Date(lastSuccessAt).getTime() < since.getTime();
}

/** True during the daytime refresh window: a listed weekday (UTC), from the first hour to the end of the last. */
export function inDaytimeWindow(s: JobSchedule, now: Date): boolean {
  const dt = s.daytime;
  if (!dt || !dt.weekdaysUtc.includes(now.getUTCDay())) return false;
  const h = now.getUTCHours();
  return h >= dt.firstHourUtc && h <= dt.lastHourUtc;
}
