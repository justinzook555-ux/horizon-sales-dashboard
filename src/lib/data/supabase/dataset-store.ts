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

/** The Salesforce sync's source for sequence rows (SEQUENCE_SOURCE there). */
export const SEQUENCE_ACTIVITY_SOURCE = "salesforce_sequence";

const linked = (v: unknown) => typeof v === "string" && v.length > 0;

/**
 * The sequence rows the dashboard reads. Almost every lead is put on a
 * sequence, each with several messages: about 100,000 rows in four months at
 * Horizon, and reading them all stopped the dashboard loading (16 Dec 2026).
 * Only these can count, from `fromIso` (the day before call data begins):
 * - enrolments ("put on a sequence"), for first contact;
 * - messages linked to an opportunity, account or contact, for follow-up:
 *   follow-up is judged on quotes, and the sync links a converted lead's
 *   messages to the opportunity it became.
 * `or` is the database filter; `keep` the same test on one row (keep the two
 * in step). Other activities pass both unchanged.
 */
export function sequenceActivityFilter(fromIso: string): { or: string; keep: (r: Row) => boolean } {
  return {
    or: `source.neq.${SEQUENCE_ACTIVITY_SOURCE},and(occurred_at.gte."${fromIso}",or(kind.eq.other,opportunity_id.not.is.null,account_id.not.is.null,contact_id.not.is.null))`,
    keep: (r) =>
      r.source !== SEQUENCE_ACTIVITY_SOURCE ||
      (onOrAfter(r, "occurred_at", fromIso) && (r.kind === "other" || linked(r.opportunity_id) || linked(r.account_id) || linked(r.contact_id))),
  };
}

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
