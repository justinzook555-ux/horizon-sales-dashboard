import { TZDate } from "@date-fns/tz";
import type { BusinessRules } from "@/lib/config/business-rules";

/**
 * Timezone-aware business calendar.
 *
 * Conventions used throughout the app:
 * - A "date key" is a local calendar date in the business timezone, "YYYY-MM-DD".
 * - Instants are plain JS Dates (UTC under the hood).
 * - ISO weekdays: 1 = Monday ... 7 = Sunday.
 */

export interface BusinessCalendar {
  timezone: string;
  workDays: ReadonlySet<number>;
  startMinutes: number;
  endMinutes: number;
  holidays: ReadonlySet<string>;
}

const DAY_MS = 86_400_000;

function parseHm(hm: string): number {
  const [h, m] = hm.split(":").map(Number);
  return h * 60 + m;
}

export function calendarFromRules(rules: Pick<BusinessRules, "timezone" | "workDays" | "dayStart" | "dayEnd" | "holidays">): BusinessCalendar {
  const startMinutes = parseHm(rules.dayStart);
  const endMinutes = parseHm(rules.dayEnd);
  if (endMinutes <= startMinutes) throw new Error("Business day must end after it starts");
  return {
    timezone: rules.timezone,
    workDays: new Set(rules.workDays),
    startMinutes,
    endMinutes,
    holidays: new Set(rules.holidays),
  };
}

// ---------------------------------------------------------------------------
// Date keys
// ---------------------------------------------------------------------------

const keyFormatters = new Map<string, Intl.DateTimeFormat>();
const timeFormatters = new Map<string, Intl.DateTimeFormat>();

function keyFormatter(tz: string) {
  let f = keyFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    keyFormatters.set(tz, f);
  }
  return f;
}

function timeFormatter(tz: string) {
  let f = timeFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    timeFormatters.set(tz, f);
  }
  return f;
}

// The same instants are converted again and again (each call, for every figure and period), so each instant's date
// and time of day in a timezone are worked out once. Emptied when full, so they never grow without limit.
const MAX_REMEMBERED = 200_000;
const keysByTz = new Map<string, Map<number, string>>();
const minutesByTz = new Map<string, Map<number, number>>();

function remembered<T>(byTz: Map<string, Map<number, T>>, d: Date, tz: string, work: () => T): T {
  if (!(d instanceof Date)) return work();
  let known = byTz.get(tz);
  if (!known) byTz.set(tz, (known = new Map()));
  const t = d.getTime();
  const v = known.get(t);
  if (v !== undefined) return v;
  const out = work();
  if (known.size >= MAX_REMEMBERED) known.clear();
  known.set(t, out);
  return out;
}

/** Local calendar date of an instant in the given timezone. */
export function dateKeyInTz(d: Date, tz: string): string {
  return remembered(keysByTz, d, tz, () => keyFormatter(tz).format(d));
}

/** Minutes since local midnight of an instant in the given timezone. */
export function minutesOfDayInTz(d: Date, tz: string): number {
  return remembered(minutesByTz, d, tz, () => {
    const parts = timeFormatter(tz).formatToParts(d);
    const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
    const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
    return (h % 24) * 60 + m;
  });
}

export function parseKey(key: string): { y: number; m: number; d: number } {
  const [y, m, d] = key.split("-").map(Number);
  return { y, m, d };
}

function keyFromUtcMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function utcMsOfKey(key: string): number {
  const { y, m, d } = parseKey(key);
  return Date.UTC(y, m - 1, d);
}

export function addDaysToKey(key: string, n: number): string {
  return keyFromUtcMs(utcMsOfKey(key) + n * DAY_MS);
}

/** Whole days from a to b (b - a). */
export function daysBetweenKeys(a: string, b: string): number {
  return Math.round((utcMsOfKey(b) - utcMsOfKey(a)) / DAY_MS);
}

export function addMonthsToKey(key: string, n: number): string {
  const { y, m, d } = parseKey(key);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const dim = daysInMonth(ny, nm);
  return makeKey(ny, nm, Math.min(d, dim));
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function makeKey(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function isoWeekdayOfKey(key: string): number {
  const dow = new Date(utcMsOfKey(key)).getUTCDay(); // 0 = Sunday
  return dow === 0 ? 7 : dow;
}

export function firstOfMonthKey(key: string): string {
  const { y, m } = parseKey(key);
  return makeKey(y, m, 1);
}

export function lastOfMonthKey(key: string): string {
  const { y, m } = parseKey(key);
  return makeKey(y, m, daysInMonth(y, m));
}

// Working out a wall-clock time in a timezone is slow, and the same few
// (date, time) pairs come up thousands of times per page: remember them.
const zonedCache = new Map<string, number>();

/** The instant of a local wall-clock time on a given local date. */
export function zonedInstant(key: string, minutesOfDay: number, tz: string): Date {
  const cacheKey = `${tz}|${key}|${minutesOfDay}`;
  let ms = zonedCache.get(cacheKey);
  if (ms === undefined) {
    const { y, m, d } = parseKey(key);
    const h = Math.floor(minutesOfDay / 60);
    const min = minutesOfDay % 60;
    ms = new TZDate(y, m - 1, d, h, min, 0, 0, tz).getTime();
    if (zonedCache.size >= 100_000) zonedCache.clear();
    zonedCache.set(cacheKey, ms);
  }
  return new Date(ms);
}

export function startOfDayInTz(key: string, tz: string): Date {
  return zonedInstant(key, 0, tz);
}

// ---------------------------------------------------------------------------
// Business days
// ---------------------------------------------------------------------------

export function isBusinessDay(key: string, cal: BusinessCalendar): boolean {
  return cal.workDays.has(isoWeekdayOfKey(key)) && !cal.holidays.has(key);
}

export function nextBusinessDayKey(key: string, cal: BusinessCalendar): string {
  let k = key;
  for (let i = 0; i < 3660; i++) {
    k = addDaysToKey(k, 1);
    if (isBusinessDay(k, cal)) return k;
  }
  throw new Error("No business day found within 10 years; check work days and holidays");
}

export function openOfBusinessDay(key: string, cal: BusinessCalendar): Date {
  return zonedInstant(key, cal.startMinutes, cal.timezone);
}

export function closeOfBusinessDay(key: string, cal: BusinessCalendar): Date {
  return zonedInstant(key, cal.endMinutes, cal.timezone);
}

/** True when an instant falls on a business day, from opening time up to (not including) closing time. */
export function isWithinBusinessHours(instant: Date, cal: BusinessCalendar): boolean {
  if (!isBusinessDay(dateKeyInTz(instant, cal.timezone), cal)) return false;
  const m = minutesOfDayInTz(instant, cal.timezone);
  return m >= cal.startMinutes && m < cal.endMinutes;
}

/**
 * The business day an event "belongs to". Something that happens on a
 * business day before closing time belongs to that day (even before opening);
 * anything after closing, or on a weekend/holiday, belongs to the next
 * business day.
 */
export function businessDayKeyFor(instant: Date, cal: BusinessCalendar): string {
  const key = dateKeyInTz(instant, cal.timezone);
  if (isBusinessDay(key, cal) && minutesOfDayInTz(instant, cal.timezone) < cal.endMinutes) return key;
  return nextBusinessDayKey(key, cal);
}

export function addBusinessDaysToKey(key: string, n: number, cal: BusinessCalendar): string {
  let k = key;
  for (let i = 0; i < n; i++) k = nextBusinessDayKey(k, cal);
  return k;
}

/**
 * Close of business on the n-th business day after the business day the
 * instant belongs to. n = 0 is "same business day".
 */
export function businessDayDeadline(instant: Date, n: number, cal: BusinessCalendar): Date {
  return closeOfBusinessDay(addBusinessDaysToKey(businessDayKeyFor(instant, cal), n, cal), cal);
}

/**
 * When a new lead that arrived at `instant` must be contacted (the Same-Day
 * Contact rule; the maintainer's decision, 18 December 2026):
 * - arriving during business hours before the lunchtime cutoff: by close of
 *   that business day;
 * - at or after the cutoff: by the same time on the next business day, so days
 *   off don't use up its 24 hours (Friday 2 PM is due Monday 2 PM);
 * - outside business hours: it counts as arriving when the office next opens.
 * Leads that arrived before `sameDayCutoffFrom` keep the earlier rule: close of
 * the business day they belong to.
 */
export function sameDayContactDeadline(
  instant: Date,
  cal: BusinessCalendar,
  rules: Pick<BusinessRules, "sameDayCutoff" | "sameDayCutoffFrom">,
): Date {
  if (dateKeyInTz(instant, cal.timezone) < rules.sameDayCutoffFrom) return businessDayDeadline(instant, 0, cal);
  const key = businessDayKeyFor(instant, cal);
  const inHours = isWithinBusinessHours(instant, cal);
  const minutes = inHours ? minutesOfDayInTz(instant, cal.timezone) : cal.startMinutes;
  if (minutes < parseHm(rules.sameDayCutoff)) return closeOfBusinessDay(key, cal);
  // The same clock time (seconds included) on the next business day.
  const arrived = inHours ? instant.getTime() : openOfBusinessDay(key, cal).getTime();
  const intoMinute = arrived - zonedInstant(key, minutes, cal.timezone).getTime();
  return new Date(zonedInstant(nextBusinessDayKey(key, cal), minutes, cal.timezone).getTime() + intoMinute);
}

/** Business-hours time elapsed between two instants, in milliseconds. */
export function businessMillisBetween(a: Date, b: Date, cal: BusinessCalendar): number {
  if (b.getTime() <= a.getTime()) return 0;
  const endKey = dateKeyInTz(b, cal.timezone);
  let key = dateKeyInTz(a, cal.timezone);
  let total = 0;
  for (let i = 0; i < 3660 && key <= endKey; i++) {
    if (isBusinessDay(key, cal)) {
      const open = openOfBusinessDay(key, cal).getTime();
      const close = closeOfBusinessDay(key, cal).getTime();
      const s = Math.max(a.getTime(), open);
      const e = Math.min(b.getTime(), close);
      if (e > s) total += e - s;
    }
    key = addDaysToKey(key, 1);
  }
  return total;
}

export function businessHoursBetween(a: Date, b: Date, cal: BusinessCalendar): number {
  return businessMillisBetween(a, b, cal) / 3_600_000;
}

/** Number of business days in [startKey, endKey] (both inclusive). */
export function businessDaysInKeys(startKey: string, endKey: string, cal: BusinessCalendar): number {
  let n = 0;
  for (let k = startKey, i = 0; k <= endKey && i < 40000; k = addDaysToKey(k, 1), i++) {
    if (isBusinessDay(k, cal)) n++;
  }
  return n;
}

export function businessHoursPerDay(cal: BusinessCalendar): number {
  return (cal.endMinutes - cal.startMinutes) / 60;
}
