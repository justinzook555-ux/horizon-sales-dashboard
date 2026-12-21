import type { DateRange } from "@/lib/time/ranges";

/** Which reps and product line a calculation covers. */
export interface Scope {
  repIds: string[];
  productLine: string | null;
}

/**
 * A percentage kept as numerator and denominator so team figures can be
 * combined correctly (sum of numerators ÷ sum of denominators), never by
 * averaging individual percentages.
 */
export interface Ratio {
  num: number;
  den: number;
  /** Percentage 0–100, or null when the denominator is zero. */
  value: number | null;
}

export function ratio(num: number, den: number): Ratio {
  return { num, den, value: den > 0 ? (num / den) * 100 : null };
}

export interface Coverage {
  /** Nothing in the range can be measured (e.g. entirely before call data). */
  unavailable: boolean;
  /** Part of the range was excluded because source data does not exist for it. */
  partial: boolean;
  note: string | null;
}

export const FULL_COVERAGE: Coverage = { unavailable: false, partial: false, note: null };

export function inRange(d: Date, range: Pick<DateRange, "start" | "end">): boolean {
  const t = d.getTime();
  return t >= range.start.getTime() && t < range.end.getTime();
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

export const DAY_MS = 86_400_000;

/**
 * The ways some call logs can be read, named in every note on a figure that could differ by them (see
 * dedupeActivities: one leg logged twice or separate legs; missed legs left out or counted by the session rule).
 */
export const CALL_LOG_READINGS =
  "one call logged twice or separate calls; a missed leg answered on another phone or not; whose missed call it was, when a call rang several people and nobody answered";

export function addMs(d: Date, ms: number): Date {
  return new Date(d.getTime() + ms);
}
