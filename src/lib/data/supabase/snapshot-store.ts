import "server-only";
import type { Dataset } from "@/lib/domain/types";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { SNAPSHOT_VERSION, decodeSnapshot, encodeSnapshot, parseMeta, type SnapshotMeta } from "../snapshot";

/**
 * Where the shared copy of the records lives (see ../snapshot.ts): a private
 * Supabase Storage bucket, created the first time a copy is saved. Only the
 * server's secret key can read it, the same as the database tables.
 */
export const SNAPSHOT_BUCKET = "dashboard-cache";
const DATA_PATH = `records-v${SNAPSHOT_VERSION}.bin`;
const META_PATH = `records-v${SNAPSHOT_VERSION}.meta.json`;

const notFound = (e: { message?: string } | null | undefined) => /not.?found|does not exist|404/i.test(e?.message ?? "");

async function download(path: string): Promise<Uint8Array | null> {
  const { data, error } = await supabaseAdmin().storage.from(SNAPSHOT_BUCKET).download(path);
  if (error) {
    if (notFound(error)) return null;
    throw new Error(`Reading the shared copy failed: ${error.message}`);
  }
  return new Uint8Array(await data.arrayBuffer());
}

async function upload(path: string, body: Uint8Array, contentType: string): Promise<void> {
  const storage = supabaseAdmin().storage;
  const put = () => storage.from(SNAPSHOT_BUCKET).upload(path, body, { upsert: true, contentType, cacheControl: "0" });
  let { error } = await put();
  if (error && notFound(error)) {
    // First save: make the (private) bucket, then try again.
    const made = await storage.createBucket(SNAPSHOT_BUCKET, { public: false });
    if (made.error && !/exists/i.test(made.error.message)) throw new Error(`Creating the storage bucket failed: ${made.error.message}`);
    ({ error } = await put());
  }
  if (error) throw new Error(`Saving the shared copy failed: ${error.message}`);
}

/** The description of the latest shared copy (a few bytes), or null if there is none yet. */
export async function readSharedMeta(): Promise<SnapshotMeta | null> {
  const bytes = await download(META_PATH);
  return bytes ? parseMeta(new TextDecoder().decode(bytes)) : null;
}

/** The latest shared copy, or null if there is none yet (or it's in an older format). */
export async function readSharedCopy(): Promise<{ meta: SnapshotMeta; data: Dataset } | null> {
  const bytes = await download(DATA_PATH);
  return bytes ? decodeSnapshot(bytes) : null;
}

/**
 * Save a copy for every server, unless the one already there is at least as
 * fresh. The description is written after the records, so it never
 * describes records that aren't there yet.
 */
export async function writeSharedCopy(meta: SnapshotMeta, data: Dataset): Promise<"saved" | "newer_exists"> {
  const existing = await readSharedMeta().catch(() => null);
  if (existing && existing.since === meta.since && existing.sig === meta.sig && existing.at >= meta.at) return "newer_exists";
  await upload(DATA_PATH, encodeSnapshot(meta, data), "application/octet-stream");
  await upload(META_PATH, new TextEncoder().encode(JSON.stringify(meta)), "application/json");
  return "saved";
}
