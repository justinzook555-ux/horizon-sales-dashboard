import type { SyncSource } from "@/lib/data/repository";

/**
 * When each sync job runs. Two free schedulers share the work, because
 * Vercel's free (Hobby) plan allows each scheduled job to run only once a day:
 *
 *  - Vercel Cron (vercel.json) runs every job once a night, at some point
 *    within the hour given here.
 *  - GitHub Actions (.github/workflows/sync.yml) runs the Salesforce and
 *    QuickBooks syncs every 30 minutes on weekdays, 11:00–23:30 UTC (about
 *    7 am–7 pm Eastern in summer, 6 am–6 pm in winter).
 *
 * Keep this file, vercel.json and the workflow in step when changing a
 * schedule. The dashboard uses it to tell whether data is behind schedule.
 */
export interface JobSchedule {
  /** Vercel's nightly run starts at some point within this UTC hour. */
  nightlyHourUtc: number;
  /** The daytime runs from GitHub Actions, if any. */
  daytime?: { everyMinutes: number; weekdaysUtc: number[]; firstHourUtc: number; lastHourUtc: number };
  label: string;
}

const WEEKDAYS = [1, 2, 3, 4, 5];
const DAYTIME = { everyMinutes: 30, weekdaysUtc: WEEKDAYS, firstHourUtc: 11, lastHourUtc: 23 };

export const SYNC_SCHEDULE: Record<SyncSource, JobSchedule> = {
  salesforce: { nightlyHourUtc: 6, daytime: DAYTIME, label: "Every 30 minutes on weekdays, about 7 am to 7 pm Eastern, plus nightly" },
  quickbooks: { nightlyHourUtc: 7, daytime: DAYTIME, label: "Every 30 minutes on weekdays, about 7 am to 7 pm Eastern, plus nightly" },
  reconcile: { nightlyHourUtc: 8, label: "Nightly" },
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Allowance for late starts: GitHub's scheduler can run well behind at busy times. */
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
