import "server-only";
import { quickbooksConfigured } from "@/lib/env";
import { supabaseAdmin, upsertChunks } from "@/lib/supabase/admin";
import { acquireJob, finishRun, getWatermark, loadQuickBooksMapping, setWatermark, startRun } from "../store";
import { initialWatermark, type SyncResult } from "../salesforce/sync";
import { QuickBooksClient, connectionStatus } from "./client";
import { entitiesFor, transactionRow, type QbTransaction } from "./normalize";

/**
 * QuickBooks Online sync (read-only). Reads invoices, sales receipts
 * and (optionally) credits changed since the last run, and removes deleted
 * ones using QuickBooks' change feed. Rows are stored even before the rep
 * and deal mapping is verified, so the completeness report can show what is
 * unmapped; they only feed "dollars sold" once QuickBooks is switched on as
 * the sales source.
 */

export async function repIdsByQuickBooksKey(): Promise<Map<string, string>> {
  const { data, error } = await supabaseAdmin().from("rep_external_ids").select("external_key, rep_id").eq("source", "quickbooks");
  if (error) throw new Error(error.message);
  return new Map((data ?? []).map((r) => [String(r.external_key).toLowerCase(), String(r.rep_id)]));
}

export async function runQuickBooksSync(opts: { job?: "scheduled" | "manual" | "backfill"; client?: QuickBooksClient } = {}): Promise<SyncResult> {
  if (!quickbooksConfigured()) return { status: "skipped", message: "QuickBooks credentials are not set.", read: 0, written: 0 };
  if (!(await connectionStatus()).connected) return { status: "skipped", message: "QuickBooks is not connected yet.", read: 0, written: 0 };
  if (!(await acquireJob("quickbooks"))) return { status: "skipped", message: "A QuickBooks sync is already running.", read: 0, written: 0, busy: true };

  const run = await startRun("quickbooks", opts.job ?? "scheduled");
  const client = opts.client ?? new QuickBooksClient();
  const notes: string[] = [];
  try {
    const mapping = await loadQuickBooksMapping();
    const reps = await repIdsByQuickBooksKey();
    const runStart = new Date();
    for (const entity of entitiesFor(mapping)) {
      const mark = await getWatermark("quickbooks", entity);
      const where = mark
        ? `MetaData.LastUpdatedTime >= '${mark.toISOString()}'`
        : `TxnDate >= '${initialWatermark().toISOString().slice(0, 10)}'`;
      const txns = await client.query<QbTransaction>(entity, where);
      const rows = txns.map((t) => transactionRow(entity, t, mapping, reps)).filter((r): r is Record<string, unknown> => r !== null);
      run.read += txns.length;
      run.written += await upsertChunks("sales_transactions", rows.map((r) => ({ ...r, synced_at: new Date().toISOString() })));

      if (mark) {
        if (Date.now() - mark.getTime() < 29 * 86_400_000) {
          const { deleted, truncated } = await client.deletedSince([entity], mark);
          const ids = (deleted.get(entity) ?? []).map((id) => `${entity}:${id}`);
          for (let i = 0; i < ids.length; i += 200) {
            const { error } = await supabaseAdmin().from("sales_transactions").update({ is_deleted: true, synced_at: new Date().toISOString() }).in("id", ids.slice(i, i + 200));
            if (error) throw new Error(error.message);
          }
          if (truncated) notes.push(`More than 1,000 ${entity} changes since the last run; deletions are re-checked nightly.`);
        } else {
          notes.push(`The last ${entity} sync was over 30 days ago, so deletions before then are re-checked nightly.`);
        }
      }
      // A small overlap: anything saved while this run was reading is read again next time.
      await setWatermark("quickbooks", entity, new Date(runStart.getTime() - 5 * 60_000));
    }
    const unmapped = await supabaseAdmin()
      .from("sales_transactions")
      .select("id", { count: "exact", head: true })
      .eq("is_deleted", false)
      .is("rep_id", null);
    if ((unmapped.count ?? 0) > 0) notes.push(`${unmapped.count} transactions are not matched to a rep yet.`);
    run.details = { apiCalls: client.calls };
    const msg = ["Up to date.", ...notes].join(" ");
    await finishRun(run, "success", msg);
    return { status: "success", message: msg, read: run.read, written: run.written };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    run.details = { apiCalls: client.calls };
    await finishRun(run, "failed", msg);
    return { status: "failed", message: msg, read: run.read, written: run.written };
  }
}

/** Re-read QuickBooks from the start (after the mapping changes). */
export async function resetQuickBooksWatermarks() {
  await supabaseAdmin().from("sync_state").delete().eq("source", "quickbooks");
}
