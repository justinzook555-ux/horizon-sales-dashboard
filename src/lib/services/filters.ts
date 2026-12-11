import { PRODUCT_LINES } from "@/lib/config/roster";
import { isRangePreset, previousComparableRange, resolveRange, type DateRange, type RangePreset } from "@/lib/time/ranges";
import type { BusinessRules } from "@/lib/config/business-rules";

export type SearchParams = Record<string, string | string[] | undefined>;

export interface FilterState {
  preset: RangePreset;
  from: string | null;
  to: string | null;
  productLine: string | null;
  repId: string | null;
}

export interface Filters extends FilterState {
  range: DateRange;
  previous: DateRange;
}

function one(v: string | string[] | undefined): string | null {
  const x = Array.isArray(v) ? v[0] : v;
  return x && x.trim() ? x.trim() : null;
}

export function parseFilterState(sp: SearchParams, defaultPreset: RangePreset = "this_month"): FilterState {
  const preset = one(sp.range);
  const pl = one(sp.pl);
  return {
    preset: isRangePreset(preset) ? preset : defaultPreset,
    from: one(sp.from),
    to: one(sp.to),
    productLine: pl && (PRODUCT_LINES as readonly string[]).includes(pl) ? pl : null,
    repId: one(sp.rep),
  };
}

export function resolveFilters(state: FilterState, rules: BusinessRules, asOf: Date): Filters {
  const range = resolveRange(state.preset, {
    now: asOf,
    timezone: rules.timezone,
    weekStartsOn: rules.weekStartsOn,
    customStart: state.from,
    customEnd: state.to,
  });
  return { ...state, range, previous: previousComparableRange(range, rules.weekStartsOn) };
}

/** Rebuild a query string preserving filters (used for links between pages). */
export function filterQuery(state: Partial<FilterState>, extra: Record<string, string | null | undefined> = {}): string {
  const p = new URLSearchParams();
  if (state.preset) p.set("range", state.preset);
  if (state.preset === "custom") {
    if (state.from) p.set("from", state.from);
    if (state.to) p.set("to", state.to);
  }
  if (state.productLine) p.set("pl", state.productLine);
  if (state.repId) p.set("rep", state.repId);
  for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
}
