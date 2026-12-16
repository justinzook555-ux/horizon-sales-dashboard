import { NextResponse, after } from "next/server";
import { env } from "@/lib/env";
import { isCronRequest } from "@/lib/integrations/cron-auth";
import { runReconcile } from "@/lib/integrations/reconcile";
import { warmDatasetCache } from "@/lib/services/world";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Nightly: compare with Salesforce, remove purged records, write the data-quality report. */
export async function GET(req: Request) {
  if (!isCronRequest(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (env.dataMode !== "live") return NextResponse.json({ status: "skipped", message: "Demo mode: nothing to reconcile." });
  const result = await runReconcile();
  // Share the checked records after replying, so the next page view doesn't wait.
  after(warmDatasetCache);
  return NextResponse.json(result, { status: result.status === "failed" ? 500 : 200 });
}
