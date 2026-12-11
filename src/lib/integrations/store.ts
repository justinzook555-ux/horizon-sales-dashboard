import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";
import type { SyncSource, SyncRunStatus } from "@/lib/data/repository";
import { DEFAULT_SALESFORCE_MAPPING, parseStoredMapping, type SalesforceMapping } from "./salesforce/mapping";
import { DEFAULT_QUICKBOOKS_MAPPING, parseStoredQuickBooksMapping, type QuickBooksMapping } from "./quickbooks/mapping";

/**
 * Database bookkeeping for the sync jobs (live mode only): field mappings,
 * incremental watermarks and the sync run log. Uses the service role, so
 * callers must already have checked permissions (or be the cron job).
 */

async function getJson(key: string): Promise<unknown> {
  const { data, error } = await supabaseAdmin().from("integration_settings").select("value").eq("key", key).maybeSingle();
  if (error) throw new Error(error.message);
  return data?.value ?? null;
}

async function setJson(key: string, value: unknown, actor: string, auditDetail: string) {
  const db = supabaseAdmin();
  const { error } = await db.from("integration_settings").upsert({ key, value, updated_at: new Date().toISOString(), updated_by: actor });
  if (error) throw new Error(error.message);
  await db.from("audit_log").insert({ actor, action: `settings.${key}`, detail: auditDetail });
}

export async function loadSalesforceMapping(): Promise<SalesforceMapping> {
  const stored = await getJson("salesforce.mapping");
  return stored ? parseStoredMapping(stored) : structuredClone(DEFAULT_SALESFORCE_MAPPING);
}

export async function saveSalesforceMapping(m: SalesforceMapping, actor: string, detail: string) {
  await setJson("salesforce.mapping", m, actor, detail);
}

export async function loadQuickBooksMapping(): Promise<QuickBooksMapping> {
  const stored = await getJson("quickbooks.mapping");
  return stored ? parseStoredQuickBooksMapping(stored) : structuredClone(DEFAULT_QUICKBOOKS_MAPPING);
}

export async function saveQuickBooksMapping(m: QuickBooksMapping, actor: string, detail: string) {
  await setJson("quickbooks.mapping", m, actor, detail);
}

// --- Watermarks ------------------------------------------------------------

export async function getWatermark(source: SyncSource, object: string): Promise<Date | null> {
  const { data, error } = await supabaseAdmin().from("sync_state").select("watermark").eq("source", source).eq("object", object).maybeSingle();
  if (error) throw new Error(error.message);
  return data?.watermark ? new Date(data.watermark as string) : null;
}

export async function setWatermark(source: SyncSource, object: string, watermark: Date) {
  const { error } = await supabaseAdmin()
    .from("sync_state")
    .upsert({ source, object, watermark: watermark.toISOString(), updated_at: new Date().toISOString() }, { onConflict: "source,object" });
  if (error) throw new Error(error.message);
}

// --- Run log -------------------------------------------------------------------

export interface RunHandle {
  id: string;
  read: number;
  written: number;
  details: Record<string, unknown>;
}

export async function startRun(source: SyncSource, job: string): Promise<RunHandle> {
  const { data, error } = await supabaseAdmin().from("sync_runs").insert({ source, job, status: "running" }).select("id").single();
  if (error) throw new Error(error.message);
  return { id: String(data.id), read: 0, written: 0, details: {} };
}

export async function finishRun(run: RunHandle, status: Exclude<SyncRunStatus, "running">, message: string | null) {
  await supabaseAdmin()
    .from("sync_runs")
    .update({
      status,
      finished_at: new Date().toISOString(),
      records_read: run.read,
      records_written: run.written,
      message: message ? message.slice(0, 2000) : null,
      details: run.details,
    })
    .eq("id", run.id);
}

/** Record a run that could not start (e.g. mapping not verified). */
export async function logBlockedRun(source: SyncSource, job: string, message: string) {
  await supabaseAdmin()
    .from("sync_runs")
    .insert({ source, job, status: "blocked", finished_at: new Date().toISOString(), message });
}

/**
 * Prevent two runs for the same source overlapping (e.g. a manual refresh while
 * the scheduled job is still going). Runs stuck as "running" for over
 * 20 minutes are treated as crashed and closed.
 */
export async function acquireJob(source: SyncSource): Promise<boolean> {
  const db = supabaseAdmin();
  const staleBefore = new Date(Date.now() - 20 * 60_000).toISOString();
  await db
    .from("sync_runs")
    .update({ status: "failed", finished_at: new Date().toISOString(), message: "Run stopped unexpectedly (time limit or crash)." })
    .eq("source", source)
    .eq("status", "running")
    .lt("started_at", staleBefore);
  const { count } = await db.from("sync_runs").select("id", { count: "exact", head: true }).eq("source", source).eq("status", "running");
  return (count ?? 0) === 0;
}
