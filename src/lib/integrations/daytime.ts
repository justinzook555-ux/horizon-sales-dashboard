import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { DAYTIME_MIN_GAP_MINUTES, SYNC_SCHEDULE, inDaytimeWindow } from "./schedule";

/**
 * The daytime refresh needs no secret, so anyone could call its address.
 * That is safe because a call can only start a sync the schedule wants
 * anyway: on a weekday during working hours, and at most once per source
 * every DAYTIME_MIN_GAP_MINUTES. The time of the last start is kept in
 * sync_state (source "schedule"), and the claim is a single conditional
 * UPDATE, so when several calls arrive together only one of them wins.
 */

export type DaytimeSource = "salesforce" | "quickbooks";
export const DAYTIME_SOURCES: DaytimeSource[] = ["salesforce", "quickbooks"];

const STATE_SOURCE = "schedule";
const objectFor = (source: DaytimeSource) => `daytime_${source}`;

export type DaytimeClaim = { ok: true } | { ok: false; reason: string };

export async function claimDaytimeRun(source: DaytimeSource, now: Date): Promise<DaytimeClaim> {
  if (!inDaytimeWindow(SYNC_SCHEDULE[source], now)) {
    return { ok: false, reason: "Outside the daytime schedule; the nightly run covers this time." };
  }
  const db = supabaseAdmin();
  const key = { source: STATE_SOURCE, object: objectFor(source) };
  const created = await db
    .from("sync_state")
    .upsert({ ...key, watermark: new Date(0).toISOString() }, { onConflict: "source,object", ignoreDuplicates: true });
  if (created.error) throw new Error(created.error.message);
  const before = new Date(now.getTime() - DAYTIME_MIN_GAP_MINUTES * 60_000).toISOString();
  const { data, error } = await db
    .from("sync_state")
    .update({ watermark: now.toISOString(), updated_at: now.toISOString() })
    .eq("source", key.source)
    .eq("object", key.object)
    .lt("watermark", before)
    .select("object");
  if (error) throw new Error(error.message);
  return data && data.length > 0 ? { ok: true } : { ok: false, reason: `A daytime sync started less than ${DAYTIME_MIN_GAP_MINUTES} minutes ago.` };
}

/** When the daytime refresh last started each sync (null: never, i.e. not set up yet). */
export async function lastDaytimeStarts(): Promise<Record<DaytimeSource, string | null>> {
  const { data, error } = await supabaseAdmin().from("sync_state").select("object, watermark").eq("source", STATE_SOURCE);
  if (error) throw new Error(error.message);
  const out: Record<DaytimeSource, string | null> = { salesforce: null, quickbooks: null };
  for (const s of DAYTIME_SOURCES) {
    const row = (data ?? []).find((r) => r.object === objectFor(s));
    const at = row?.watermark ? new Date(String(row.watermark)) : null;
    out[s] = at && at.getTime() > 0 ? at.toISOString() : null;
  }
  return out;
}
