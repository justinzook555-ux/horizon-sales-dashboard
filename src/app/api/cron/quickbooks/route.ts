import { NextResponse, after } from "next/server";
import { env } from "@/lib/env";
import { isCronRequest } from "@/lib/integrations/cron-auth";
import { runQuickBooksSync } from "@/lib/integrations/quickbooks/sync";
import { warmDatasetCache } from "@/lib/services/world";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * QuickBooks invoices, sales receipts and credits. Called nightly by Vercel
 * Cron, and during the working day by GitHub Actions as a backup to
 * /api/cron/daytime (see src/lib/integrations/schedule.ts).
 */
export async function GET(req: Request) {
  if (!isCronRequest(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (env.dataMode !== "live") return NextResponse.json({ status: "skipped", message: "Demo mode: nothing to sync." });
  const result = await runQuickBooksSync({ job: "scheduled" });
  // Pre-load the new figures after replying, so the next page view doesn't wait.
  after(warmDatasetCache);
  return NextResponse.json(result, { status: result.status === "failed" ? 500 : 200 });
}
