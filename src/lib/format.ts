import type { MeasureUnit } from "@/lib/config/metrics";

const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const int = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const one = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1, minimumFractionDigits: 1 });

export const NA = "N/A";

export function money(n: number | null | undefined): string {
  return n === null || n === undefined || !Number.isFinite(n) ? NA : usd0.format(n);
}

export function moneyCompact(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return NA;
  const a = Math.abs(n);
  if (a >= 1_000_000) return `${n < 0 ? "-" : ""}$${(a / 1_000_000).toFixed(a >= 10_000_000 ? 1 : 2)}M`;
  if (a >= 10_000) return `${n < 0 ? "-" : ""}$${Math.round(a / 1000)}K`;
  return usd0.format(n);
}

export function pct(n: number | null | undefined, digits = 1): string {
  return n === null || n === undefined || !Number.isFinite(n) ? NA : `${n.toFixed(digits)}%`;
}

export function num(n: number | null | undefined): string {
  return n === null || n === undefined || !Number.isFinite(n) ? NA : int.format(n);
}

export function num1(n: number | null | undefined): string {
  return n === null || n === undefined || !Number.isFinite(n) ? NA : one.format(n);
}

export function hours(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return NA;
  if (n < 1) return `${Math.round(n * 60)} min`;
  return `${n.toFixed(1)} hrs`;
}

export function minutes(totalMinutes: number | null | undefined): string {
  if (totalMinutes === null || totalMinutes === undefined || !Number.isFinite(totalMinutes)) return NA;
  const m = Math.round(totalMinutes);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function seconds(s: number | null | undefined): string {
  if (s === null || s === undefined || !Number.isFinite(s)) return NA;
  const r = Math.round(s);
  if (r < 60) return `${r}s`;
  return `${Math.floor(r / 60)}m ${String(r % 60).padStart(2, "0")}s`;
}

export function formatMeasure(value: number | null | undefined, unit: MeasureUnit): string {
  switch (unit) {
    case "percent":
      return pct(value);
    case "currency":
      return money(value);
    case "count":
      return num(value);
    case "count_per_week":
      return value === null || value === undefined ? NA : `${num1(value)}/wk`;
    case "minutes_per_week":
      return value === null || value === undefined ? NA : `${minutes(value)}/wk`;
    case "hours":
      return hours(value);
  }
}

/** Signed difference, e.g. "+2.4 pts", "−$12,000". */
export function formatDelta(value: number | null | undefined, unit: MeasureUnit): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  // Decide the sign on the value as displayed, so −0.04 shows as "±0.0".
  const shown = unit === "currency" ? Math.round(value) : Math.round(value * 10) / 10;
  const sign = shown > 0 ? "+" : shown < 0 ? "−" : "±";
  const a = Math.abs(shown);
  switch (unit) {
    case "percent":
      return `${sign}${a.toFixed(1)} pts`;
    case "currency":
      return `${sign}${moneyCompact(a)}`;
    case "count":
      return `${sign}${num1(a)}`;
    case "count_per_week":
      return `${sign}${num1(a)}/wk`;
    case "minutes_per_week":
      return `${sign}${minutes(a)}/wk`;
    case "hours":
      return `${sign}${hours(a)}`;
  }
}

const dtf = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string, opts: Intl.DateTimeFormatOptions, key: string) {
  const k = `${tz}|${key}`;
  let f = dtf.get(k);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, ...opts });
    dtf.set(k, f);
  }
  return f;
}

/**
 * A date in a time zone, with a formatter built once and reused: building
 * one is slow (much slower than formatting), and the Action Center formats
 * thousands of dates per view. Same output as toLocaleString("en-US", ...),
 * including "Invalid Date" for a bad date (a formatter would throw instead).
 */
export function formatInTz(d: Date | string | number, tz: string, opts: Intl.DateTimeFormatOptions): string {
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "Invalid Date";
  return fmt(tz, opts, JSON.stringify(opts)).format(date);
}

export function dateTime(d: Date | string | null | undefined, tz: string): string {
  if (!d) return NA;
  return fmt(tz, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }, "dt").format(new Date(d));
}

export function dateOnly(d: Date | string | null | undefined, tz: string): string {
  if (!d) return NA;
  return fmt(tz, { month: "short", day: "numeric", year: "numeric" }, "d").format(new Date(d));
}

export function relativeAge(from: Date | string | null | undefined, now: Date): string {
  if (!from) return "never";
  const ms = now.getTime() - new Date(from).getTime();
  const min = Math.round(ms / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} hr${h === 1 ? "" : "s"} ago`;
  return `${Math.round(h / 24)} days ago`;
}
