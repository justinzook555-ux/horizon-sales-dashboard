import { gunzipSync, gzipSync } from "node:zlib";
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

/** Bumped whenever the record format or what goes in it changes, so an older file is never used (2: fewer sequence rows, 16 Dec 2026). */
export const SNAPSHOT_VERSION = 2;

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

export function encodeSnapshot(meta: SnapshotMeta, data: Dataset): Buffer {
  return gzipSync(JSON.stringify({ meta, data }), { level: 6 });
}

const date = (v: unknown): Date => new Date(v as string);
const dateOrNull = (v: unknown): Date | null => (v === null || v === undefined ? null : new Date(v as string));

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
  let parsed: { meta?: unknown; data?: Dataset };
  try {
    parsed = JSON.parse(gunzipSync(bytes).toString("utf8")) as typeof parsed;
  } catch {
    return null;
  }
  const { meta, data } = parsed;
  if (!isMeta(meta) || !data) return null;
  for (const k of ["leads", "opportunities", "quotes", "activities", "sales"] as const) {
    if (!Array.isArray(data[k])) return null;
  }
  // JSON has no dates: restore every date field (domain/types.ts).
  for (const l of data.leads) l.createdAt = date(l.createdAt);
  for (const o of data.opportunities) {
    o.createdAt = date(o.createdAt);
    o.closedAt = dateOrNull(o.closedAt);
  }
  for (const q of data.quotes) {
    q.createdAt = date(q.createdAt);
    q.sentAt = dateOrNull(q.sentAt);
  }
  for (const a of data.activities) a.occurredAt = date(a.occurredAt);
  for (const s of data.sales) s.date = date(s.date);
  return { meta, data };
}
