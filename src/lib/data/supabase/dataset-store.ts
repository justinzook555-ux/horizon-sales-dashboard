/**
 * The server's copy of the raw database rows behind the dashboard, so a
 * refresh only reads what changed instead of every record again.
 *
 * Every save to these tables sets synced_at (the syncs, deletions, the
 * nightly check and rep matching all do), so "rows with synced_at since the
 * last read" is everything new, changed or removed. Each changed row replaces
 * the stored one, or drops it when it was deleted or no longer falls inside
 * the dashboard's time window. A full read still happens on a server's first
 * load, when the windows change (rules, a new year, QuickBooks switched on),
 * and every few hours as a safety net.
 *
 * Kept free of database code so it can be tested on its own.
 */

export type Row = Record<string, unknown>;
export const TABLES = ["leads", "opportunities", "quotes", "activities", "sales"] as const;
export type TableName = (typeof TABLES)[number];
export type RawTables = Record<TableName, Map<string, Row>>;

export interface RawStore {
  /** The time windows and options the rows were read with; a change means a full read. */
  key: string;
  /** When the latest read (full or changes only) began. */
  readAt: number;
  /** When the latest full read began. */
  fullAt: number;
  tables: RawTables;
}

/** A full read at least this often, in case something changed a row without setting synced_at. */
export const FULL_READ_EVERY_MS = 6 * 60 * 60_000;
/** Changes are read from a little before the last read began, so a save that was in progress then is not missed. */
export const CHANGE_OVERLAP_MS = 5 * 60_000;

export type ReadPlan = { kind: "full" } | { kind: "changes"; since: string };

export function planRead(store: RawStore | undefined, key: string, now: number): ReadPlan {
  if (!store || store.key !== key || now - store.fullAt >= FULL_READ_EVERY_MS) return { kind: "full" };
  return { kind: "changes", since: new Date(store.readAt - CHANGE_OVERLAP_MS).toISOString() };
}

/** Apply changed rows: replace or add the ones to keep, drop the rest (deleted, or outside the window). */
export function mergeChanged(table: Map<string, Row>, changed: Row[], keep: (r: Row) => boolean): void {
  for (const r of changed) {
    const id = String(r.id);
    if (keep(r)) table.set(id, r);
    else table.delete(id);
  }
}

export const emptyTables = (): RawTables => ({
  leads: new Map(),
  opportunities: new Map(),
  quotes: new Map(),
  activities: new Map(),
  sales: new Map(),
});

export const isDeletedRow = (r: Row) => r.is_deleted === true;
/** True when the row's timestamp column is on or after `fromIso`. */
export const onOrAfter = (r: Row, column: string, fromIso: string) => {
  const v = r[column];
  return typeof v === "string" && Date.parse(v) >= Date.parse(fromIso);
};

const g = globalThis as unknown as { __hzRawStore?: RawStore };
export const rawStore = {
  get: (): RawStore | undefined => g.__hzRawStore,
  set: (s: RawStore) => {
    g.__hzRawStore = s;
  },
  clear: () => {
    delete g.__hzRawStore;
  },
};
