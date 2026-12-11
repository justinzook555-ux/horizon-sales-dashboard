import {
  addDaysToKey,
  addMonthsToKey,
  dateKeyInTz,
  daysBetweenKeys,
  firstOfMonthKey,
  isoWeekdayOfKey,
  lastOfMonthKey,
  makeKey,
  parseKey,
  startOfDayInTz,
} from "./calendar";

export const RANGE_PRESETS = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "this_week", label: "This week" },
  { key: "last_week", label: "Last week" },
  { key: "this_month", label: "This month" },
  { key: "last_month", label: "Last month" },
  { key: "last_30_days", label: "Last 30 days" },
  { key: "last_90_days", label: "Last 90 days" },
  { key: "this_quarter", label: "This quarter" },
  { key: "ytd", label: "Year to date" },
  { key: "custom", label: "Custom range" },
] as const;

export type RangePreset = (typeof RANGE_PRESETS)[number]["key"];

export function isRangePreset(v: unknown): v is RangePreset {
  return typeof v === "string" && RANGE_PRESETS.some((p) => p.key === v);
}

/**
 * A reporting window. startKey and endKey are local dates in the business
 * timezone, both inclusive. start/end are the matching instants, with `end`
 * exclusive (local midnight after endKey).
 */
export interface DateRange {
  preset: RangePreset;
  label: string;
  startKey: string;
  endKey: string;
  start: Date;
  end: Date;
  timezone: string;
}

export interface RangeOptions {
  now: Date;
  timezone: string;
  weekStartsOn: number;
  customStart?: string | null;
  customEnd?: string | null;
}

export function rangeFromKeys(startKey: string, endKey: string, timezone: string, preset: RangePreset = "custom", label?: string): DateRange {
  return {
    preset,
    label: label ?? formatKeySpan(startKey, endKey),
    startKey,
    endKey,
    start: startOfDayInTz(startKey, timezone),
    end: startOfDayInTz(addDaysToKey(endKey, 1), timezone),
    timezone,
  };
}

export function startOfWeekKey(key: string, weekStartsOn: number): string {
  const dow = isoWeekdayOfKey(key);
  const back = (dow - weekStartsOn + 7) % 7;
  return addDaysToKey(key, -back);
}

export function startOfQuarterKey(key: string): string {
  const { y, m } = parseKey(key);
  const qm = Math.floor((m - 1) / 3) * 3 + 1;
  return makeKey(y, qm, 1);
}

const KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function resolveRange(preset: RangePreset, opts: RangeOptions): DateRange {
  const tz = opts.timezone;
  const today = dateKeyInTz(opts.now, tz);
  const label = RANGE_PRESETS.find((p) => p.key === preset)?.label ?? "Custom range";
  const mk = (s: string, e: string) => rangeFromKeys(s, e, tz, preset, preset === "custom" ? undefined : label);

  switch (preset) {
    case "today":
      return mk(today, today);
    case "yesterday": {
      const y = addDaysToKey(today, -1);
      return mk(y, y);
    }
    case "this_week":
      return mk(startOfWeekKey(today, opts.weekStartsOn), today);
    case "last_week": {
      const s = addDaysToKey(startOfWeekKey(today, opts.weekStartsOn), -7);
      return mk(s, addDaysToKey(s, 6));
    }
    case "this_month":
      return mk(firstOfMonthKey(today), today);
    case "last_month": {
      const s = addMonthsToKey(firstOfMonthKey(today), -1);
      return mk(s, lastOfMonthKey(s));
    }
    case "last_30_days":
      return mk(addDaysToKey(today, -29), today);
    case "last_90_days":
      return mk(addDaysToKey(today, -89), today);
    case "this_quarter":
      return mk(startOfQuarterKey(today), today);
    case "ytd": {
      const { y } = parseKey(today);
      return mk(makeKey(y, 1, 1), today);
    }
    case "custom": {
      let s = opts.customStart && KEY_RE.test(opts.customStart) ? opts.customStart : addDaysToKey(today, -29);
      let e = opts.customEnd && KEY_RE.test(opts.customEnd) ? opts.customEnd : today;
      if (e < s) [s, e] = [e, s];
      // Guard against absurd ranges (max ~5 years).
      if (daysBetweenKeys(s, e) > 1830) s = addDaysToKey(e, -1830);
      return mk(s, e);
    }
  }
}

/**
 * The previous comparable period:
 * - "to date" presets compare against the same elapsed span of the prior
 *   period (e.g. Dec 1–11 vs Nov 1–11),
 * - complete periods compare against the period before,
 * - rolling and custom windows compare against the preceding window of equal length.
 */
export function previousComparableRange(range: DateRange, weekStartsOn: number): DateRange {
  const tz = range.timezone;
  const len = daysBetweenKeys(range.startKey, range.endKey); // 0-based length
  const mk = (s: string, e: string) => rangeFromKeys(s, e, tz, range.preset, `Previous: ${formatKeySpan(s, e)}`);
  void weekStartsOn;

  switch (range.preset) {
    case "today":
    case "yesterday":
      return mk(addDaysToKey(range.startKey, -1), addDaysToKey(range.endKey, -1));
    case "this_week":
    case "last_week":
      return mk(addDaysToKey(range.startKey, -7), addDaysToKey(range.endKey, -7));
    case "this_month": {
      const s = addMonthsToKey(range.startKey, -1);
      const e = minKey(addDaysToKey(s, len), lastOfMonthKey(s));
      return mk(s, e);
    }
    case "last_month": {
      const s = addMonthsToKey(range.startKey, -1);
      return mk(s, lastOfMonthKey(s));
    }
    case "this_quarter": {
      const s = addMonthsToKey(range.startKey, -3);
      const qEnd = addDaysToKey(range.startKey, -1);
      return mk(s, minKey(addDaysToKey(s, len), qEnd));
    }
    case "ytd": {
      const { y } = parseKey(range.startKey);
      const s = makeKey(y - 1, 1, 1);
      const e = addMonthsToKey(range.endKey, -12);
      return mk(s, e);
    }
    default: {
      const e = addDaysToKey(range.startKey, -1);
      return mk(addDaysToKey(e, -len), e);
    }
  }
}

const WEEKLY_TREND_PRESETS: RangePreset[] = ["today", "yesterday", "this_week", "last_week"];

/**
 * Buckets for a small trend chart ending at the range's end: weekly for
 * day/week presets and short custom ranges, monthly otherwise (month-based
 * presets always trend by month, even early in the month). The last bucket
 * is clipped to endKey.
 */
export function trendBuckets(range: DateRange, count: number, weekStartsOn: number): DateRange[] {
  const span = daysBetweenKeys(range.startKey, range.endKey) + 1;
  const weekly = WEEKLY_TREND_PRESETS.includes(range.preset) || (range.preset === "custom" && span <= 14);
  const out: DateRange[] = [];
  if (weekly) {
    const lastStart = startOfWeekKey(range.endKey, weekStartsOn);
    for (let i = count - 1; i >= 0; i--) {
      const s = addDaysToKey(lastStart, -7 * i);
      const e = minKey(addDaysToKey(s, 6), range.endKey);
      out.push(rangeFromKeys(s, e, range.timezone, "custom", `Week of ${shortKey(s)}`));
    }
  } else {
    const lastStart = firstOfMonthKey(range.endKey);
    for (let i = count - 1; i >= 0; i--) {
      const s = addMonthsToKey(lastStart, -i);
      const e = minKey(lastOfMonthKey(s), range.endKey);
      out.push(rangeFromKeys(s, e, range.timezone, "custom", monthLabel(s)));
    }
  }
  return out;
}

/** Calendar months overlapping [startKey, endKey]. */
export function monthsBetween(startKey: string, endKey: string): string[] {
  const out: string[] = [];
  for (let k = firstOfMonthKey(startKey); k <= endKey; k = addMonthsToKey(k, 1)) out.push(k);
  return out;
}

export function minKey(a: string, b: string): string {
  return a < b ? a : b;
}
export function maxKey(a: string, b: string): string {
  return a > b ? a : b;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function monthLabel(key: string): string {
  const { y, m } = parseKey(key);
  return `${MONTHS[m - 1]} ${y}`;
}

export function shortKey(key: string): string {
  const { m, d } = parseKey(key);
  return `${MONTHS[m - 1]} ${d}`;
}

export function formatKeySpan(s: string, e: string): string {
  const a = parseKey(s);
  const b = parseKey(e);
  if (s === e) return `${MONTHS[a.m - 1]} ${a.d}, ${a.y}`;
  if (a.y === b.y) return `${MONTHS[a.m - 1]} ${a.d} – ${MONTHS[b.m - 1]} ${b.d}, ${b.y}`;
  return `${MONTHS[a.m - 1]} ${a.d}, ${a.y} – ${MONTHS[b.m - 1]} ${b.d}, ${b.y}`;
}
