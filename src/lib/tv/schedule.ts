// When the office TV scoreboard updates: five times each working day, at
// 8:00, 10:00, 12:00, 2:00 and 4:00 Eastern (daylight saving handled by the
// time zone). Between those times the TV shows the same results all day,
// so everyone sees the same numbers. Plain functions: no database, no React.

import { addDaysToKey, dateKeyInTz, isoWeekdayOfKey, zonedInstant } from "@/lib/time/calendar";

export const TV_TIMEZONE = "America/New_York";
/** Hours of the day (Eastern) when the TV updates. */
export const TV_UPDATE_HOURS = [8, 10, 12, 14, 16] as const;

/** Which days are working days (ISO weekdays 1 = Monday … 7 = Sunday) and which dates are holidays. */
export interface TvCalendar {
  workDays: number[];
  holidays: string[];
}

function isWorkDay(key: string, cal: TvCalendar): boolean {
  return cal.workDays.includes(isoWeekdayOfKey(key)) && !cal.holidays.includes(key);
}

/** The update times on one calendar day (none on weekends and holidays). */
export function tvSlotsOn(dayKey: string, cal: TvCalendar): Date[] {
  if (!isWorkDay(dayKey, cal)) return [];
  return TV_UPDATE_HOURS.map((h) => zonedInstant(dayKey, h * 60, TV_TIMEZONE));
}

/** The latest update time at or before `now`, or null if none in the last three weeks. */
export function latestTvSlot(now: Date, cal: TvCalendar): Date | null {
  const today = dateKeyInTz(now, TV_TIMEZONE);
  for (let d = 0; d <= 21; d++) {
    const slots = tvSlotsOn(addDaysToKey(today, -d), cal).filter((s) => s.getTime() <= now.getTime());
    if (slots.length) return slots[slots.length - 1];
  }
  return null;
}

/** The first update time after `after`, or null if none in the next three weeks. */
export function nextTvSlot(after: Date, cal: TvCalendar): Date | null {
  const day = dateKeyInTz(after, TV_TIMEZONE);
  for (let d = 0; d <= 21; d++) {
    const slot = tvSlotsOn(addDaysToKey(day, d), cal).find((s) => s.getTime() > after.getTime());
    if (slot) return slot;
  }
  return null;
}

/** "10:00 AM" (or "10:03 AM" for an update that finished a little after its slot). */
export function tvClock(d: Date): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: TV_TIMEZONE, hour: "numeric", minute: "2-digit" }).format(d);
}

/**
 * The words for the next update: "12:00 PM" later today, "8:00 AM" the next
 * morning, and the weekday ("MON 8:00 AM") when it is more than a day away.
 */
export function nextUpdateText(next: Date | null, now: Date): string | null {
  if (!next) return null;
  const today = dateKeyInTz(now, TV_TIMEZONE);
  const day = dateKeyInTz(next, TV_TIMEZONE);
  if (day === today || day === addDaysToKey(today, 1)) return tvClock(next);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: TV_TIMEZONE, weekday: "short" }).format(next).toUpperCase();
  return `${weekday} ${tvClock(next)}`;
}

/** How long after an update time the TV keeps waiting quietly before it says the update is late. */
export const TV_LATE_AFTER_MS = 20 * 60_000;
