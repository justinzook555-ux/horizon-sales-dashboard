import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
import type { BusinessRules } from "@/lib/config/business-rules";
import type { Dataset } from "@/lib/domain/types";

/**
 * The shared copy of the dashboard's records.
 *
 * Reading every record from the database takes a server about 170 requests
 * and several seconds, and Vercel starts fresh servers often (after a quiet
 * spell, for each deploy, and when several people are on at once), so most
 * page views were waiting for that read. Instead, whoever has just read the
 * records (each sync, as it finishes, and any server that had to read the
 * database) saves them as one compressed file in Supabase Storage, and a
 * fresh server downloads that one file.
 *
 * This module only turns a copy into bytes and back, so it can be tested on
 * its own; snapshot-store.ts does the saving and loading.
 */

/**
 * Bumped whenever the record format or what goes in it changes, so an older
 * file is never used (2: fewer sequence rows, 16 Dec 2026; 3: column by
 * column with Brotli, 17 Dec 2026).
 */
export const SNAPSHOT_VERSION = 3;

export interface SnapshotMeta {
  v: number;
  /** When the database read behind this copy began (ms): the records are at least this fresh. */
  at: number;
  /** The start of the dashboard window it was read for (World's `since`, as ISO). */
  since: string;
  /** The rules that decide which records are read (see snapshotSig). */
  sig: string;
}

/** The rules that change which records are read (the time windows). */
export function snapshotSig(rules: Pick<BusinessRules, "callDataAvailableFrom" | "timezone">): string {
  return JSON.stringify([rules.callDataAvailableFrom, rules.timezone]);
}

/** The record lists in a copy, each saved column by column (see encodeSnapshot). */
const TABLES = ["leads", "opportunities", "quotes", "activities", "sales"] as const;
type TableName = (typeof TABLES)[number];

/**
 * One record list, column by column: each field's values in one array, so
 * field names aren't repeated for every record, and dates as numbers, which
 * are much quicker to turn back into dates than text. `absent` lists the
 * rows that don't have the field at all, for fields where that differs from
 * an empty (null) value.
 */
interface Columns {
  n: number;
  fields: string[];
  cols: unknown[][];
  dates: string[];
  /** Fields where a missing value is stored as null and means "not there" (no record has an actual null). */
  nullMeansAbsent: string[];
  /** Fields that some records have as null and others don't have: the rows without them. */
  absent: Record<string, number[]>;
}

function toColumns(rows: object[]): Columns {
  const fields: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) if (!seen.has(k)) (seen.add(k), fields.push(k));
  const cols: unknown[][] = [];
  const dates: string[] = [];
  const nullMeansAbsent: string[] = [];
  const absent: Record<string, number[]> = {};
  for (const f of fields) {
    const col = new Array<unknown>(rows.length);
    let isDate = false;
    let hasNull = false;
    const missing: number[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] as Record<string, unknown>;
      if (!(f in r) || r[f] === undefined) {
        missing.push(i);
        col[i] = null;
        continue;
      }
      const v = r[f];
      if (v instanceof Date) {
        isDate = true;
        col[i] = v.getTime();
      } else {
        if (v === null) hasNull = true;
        col[i] = v;
      }
    }
    cols.push(col);
    if (isDate) dates.push(f);
    if (missing.length && !hasNull) nullMeansAbsent.push(f);
    else if (missing.length) absent[f] = missing;
  }
  return { n: rows.length, fields, cols, dates, nullMeansAbsent, absent };
}

function fromColumns(t: Columns): object[] {
  const m = t.fields.length;
  const isDate = t.fields.map((f) => t.dates.includes(f));
  const skipNull = t.fields.map((f) => t.nullMeansAbsent.includes(f));
  const missing = t.fields.map((f) => (t.absent[f]?.length ? new Set(t.absent[f]) : null));
  const rows = new Array<Record<string, unknown>>(t.n);
  // Record by record, fields in the same order, so every record of a list has the same shape.
  for (let i = 0; i < t.n; i++) {
    const r: Record<string, unknown> = {};
    for (let j = 0; j < m; j++) {
      const v = t.cols[j][i];
      if (v === null) {
        if (skipNull[j] || missing[j]?.has(i)) continue;
        r[t.fields[j]] = null;
      } else r[t.fields[j]] = isDate[j] ? new Date(v as number) : v;
    }
    rows[i] = r;
  }
  return rows;
}

function isColumns(t: unknown): t is Columns {
  const x = t as Columns | null;
  return (
    !!x &&
    Number.isInteger(x.n) &&
    Array.isArray(x.fields) &&
    Array.isArray(x.cols) &&
    x.cols.length === x.fields.length &&
    x.cols.every((c) => Array.isArray(c) && c.length === x.n) &&
    Array.isArray(x.dates) &&
    Array.isArray(x.nullMeansAbsent) &&
    !!x.absent &&
    typeof x.absent === "object"
  );
}

/**
 * The copy as bytes: the record lists column by column, as JSON, compressed
 * with Brotli. About a quarter the size of plain compressed JSON, and
 * quicker to open, which is what a fresh server waits for.
 */
export function encodeSnapshot(meta: SnapshotMeta, data: Dataset): Buffer {
  const { leads, opportunities, quotes, activities, sales, ...rest } = data;
  const lists: Record<TableName, object[]> = { leads, opportunities, quotes, activities, sales };
  const tables = Object.fromEntries(TABLES.map((k) => [k, toColumns(lists[k])]));
  const json = Buffer.from(JSON.stringify({ meta, rest, tables }), "utf8");
  return brotliCompressSync(json, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_SIZE_HINT]: json.length },
  });
}

function isMeta(m: unknown): m is SnapshotMeta {
  const x = m as SnapshotMeta | null;
  return !!x && x.v === SNAPSHOT_VERSION && typeof x.at === "number" && typeof x.since === "string" && typeof x.sig === "string";
}

/** The small description saved next to the copy, or null if it isn't one this version understands. */
export function parseMeta(json: string): SnapshotMeta | null {
  try {
    const m = JSON.parse(json) as unknown;
    return isMeta(m) ? m : null;
  } catch {
    return null;
  }
}

/** The copy, with its dates restored, or null if the bytes aren't a copy this version understands. */
export function decodeSnapshot(bytes: Uint8Array): { meta: SnapshotMeta; data: Dataset } | null {
  let parsed: { meta?: unknown; rest?: Omit<Dataset, TableName>; tables?: Record<string, unknown> };
  try {
    parsed = JSON.parse(brotliDecompressSync(bytes).toString("utf8")) as typeof parsed;
  } catch {
    return null;
  }
  const { meta, rest, tables } = parsed;
  if (!isMeta(meta) || !rest || typeof rest !== "object" || !tables) return null;
  if (!TABLES.every((k) => isColumns(tables[k]))) return null;
  const lists = Object.fromEntries(TABLES.map((k) => [k, fromColumns(tables[k] as Columns)])) as Pick<Dataset, TableName>;
  return { meta, data: { ...rest, ...lists } as Dataset };
}
