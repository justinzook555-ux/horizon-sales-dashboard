import { MEASURES, type Direction, type MeasureKey } from "@/lib/config/metrics";
import type { SalesRep } from "@/lib/domain/types";
import { businessDaysInKeys, firstOfMonthKey, lastOfMonthKey, type BusinessCalendar } from "@/lib/time/calendar";
import { maxKey, minKey, monthsBetween } from "@/lib/time/ranges";

/**
 * Targets and benchmarks.
 *
 * - A TARGET is what management expects. Status: proposed → provisional → approved.
 * - A BENCHMARK is a historical reference figure. Status: unverified → verified.
 *
 * Records are never edited in place: a change ends the old record
 * (effectiveTo) and starts a new one, so any past period is judged against
 * the target that was in effect at the time.
 *
 * Precedence: individual rep → product line → company-wide.
 */

export type TargetScope = "company" | "product_line" | "rep";
export type TargetKind = "target" | "benchmark";
export type TargetStatus = "proposed" | "provisional" | "approved" | "unverified" | "verified";

export interface TargetRecord {
  id: string;
  measure: MeasureKey;
  scope: TargetScope;
  /** Rep id for scope=rep, product line name for scope=product_line, null for company. */
  scopeId: string | null;
  kind: TargetKind;
  status: TargetStatus;
  value: number;
  /** Inclusive local date keys. */
  effectiveFrom: string;
  effectiveTo: string | null;
  source: string;
  notes: string | null;
  createdAt: string;
  createdBy: string | null;
}

export function isEffective(t: TargetRecord, onKey: string): boolean {
  return t.effectiveFrom <= onKey && (t.effectiveTo === null || onKey <= t.effectiveTo);
}

function latest(list: TargetRecord[]): TargetRecord | null {
  if (!list.length) return null;
  return [...list].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : a.effectiveFrom > b.effectiveFrom ? -1 : a.createdAt < b.createdAt ? 1 : -1))[0];
}

export interface TargetSubject {
  repId?: string | null;
  /** Product line filter currently applied, if any. */
  productLine?: string | null;
  /** The rep's product lines, primary first. */
  repProductLines?: string[];
}

export function resolveTarget(
  records: TargetRecord[],
  measure: MeasureKey,
  subject: TargetSubject,
  onKey: string,
): TargetRecord | null {
  const active = records.filter((t) => t.kind === "target" && t.measure === measure && isEffective(t, onKey));
  if (subject.repId) {
    const rep = latest(active.filter((t) => t.scope === "rep" && t.scopeId === subject.repId));
    if (rep) return rep;
  }
  const lines = subject.productLine ? [subject.productLine] : (subject.repProductLines ?? []);
  for (const pl of lines) {
    const t = latest(active.filter((x) => x.scope === "product_line" && x.scopeId === pl));
    if (t) return t;
  }
  return latest(active.filter((t) => t.scope === "company"));
}

export function benchmarksFor(records: TargetRecord[], measure: MeasureKey, onKey: string): TargetRecord[] {
  return records.filter((t) => t.kind === "benchmark" && t.measure === measure && isEffective(t, onKey));
}

export type StatusLevel = "good" | "warning" | "critical" | "none";

/**
 * Green: meeting or beating target. Amber: within the amber band on the
 * wrong side. Red: worse than that. Gray (none): no value, no target,
 * informational measure, or too small a sample.
 */
export function evaluateStatus(
  value: number | null,
  target: number | null,
  direction: Direction,
  amberBandPercent: number,
): StatusLevel {
  if (value === null || target === null || direction === "informational") return "none";
  const band = Math.abs(target) * (amberBandPercent / 100);
  if (direction === "higher_is_better") {
    if (value >= target) return "good";
    return value >= target - band ? "warning" : "critical";
  }
  if (value <= target) return "good";
  return value <= target + band ? "warning" : "critical";
}

export function measureDirection(m: MeasureKey): Direction {
  return MEASURES[m].direction;
}

/**
 * Scale a monthly amount target to an arbitrary date range, month by month,
 * in proportion to business days covered.
 */
export function monthlyTargetForRange(monthly: number, startKey: string, endKey: string, cal: BusinessCalendar): number {
  let total = 0;
  for (const m of monthsBetween(startKey, endKey)) {
    const mStart = firstOfMonthKey(m);
    const mEnd = lastOfMonthKey(m);
    const days = businessDaysInKeys(mStart, mEnd, cal);
    if (days === 0) continue;
    const inRange = businessDaysInKeys(maxKey(mStart, startKey), minKey(mEnd, endKey), cal);
    total += monthly * (inRange / days);
  }
  return total;
}

/**
 * Team revenue target = sum of each rep's own resolved target. If any rep in
 * scope has no target, the team target is unknown (null) rather than
 * silently understated.
 */
export function teamMonthlySalesTarget(
  records: TargetRecord[],
  reps: SalesRep[],
  productLine: string | null,
  onKey: string,
): { value: number | null; missing: string[]; statuses: TargetStatus[] } {
  let total = 0;
  const missing: string[] = [];
  const statuses = new Set<TargetStatus>();
  for (const r of reps) {
    const t = resolveTarget(records, "monthly_sales_dollars", { repId: r.id, productLine, repProductLines: r.productLines }, onKey);
    if (!t) missing.push(r.name);
    else {
      total += t.value;
      statuses.add(t.status);
    }
  }
  return { value: missing.length || reps.length === 0 ? null : total, missing, statuses: [...statuses] };
}

/** The least-firm status among several (approved < provisional < proposed). */
export function weakestStatus(statuses: TargetStatus[]): TargetStatus | null {
  for (const s of ["proposed", "provisional", "unverified", "approved", "verified"] as TargetStatus[]) {
    if (statuses.includes(s)) return s;
  }
  return null;
}
