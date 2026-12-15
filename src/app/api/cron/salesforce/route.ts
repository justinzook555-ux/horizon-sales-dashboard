import { NextResponse, after } from "next/server";
import { env } from "@/lib/env";
import { isCronRequest } from "@/lib/integrations/cron-auth";
import { runSalesforceSync } from "@/lib/integrations/salesforce/sync";
import { warmDatasetCache } from "@/lib/services/world";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Salesforce records and RingCentral call logs (Salesforce Tasks). Called
 * nightly by Vercel Cron, and during the working day by GitHub Actions as a
 * backup to /api/cron/daytime (see src/lib/integrations/schedule.ts).
 */
export async function GET(req: Request) {
  if (!isCronRequest(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (env.dataMode !== "live") return NextResponse.json({ status: "skipped", message: "Demo mode: nothing to sync." });
  const result = await runSalesforceSync({ job: "scheduled", deadline: Date.now() + 240_000 });
  // Pre-load the new figures after replying, so the next page view doesn't wait.
  after(warmDatasetCache);
  return NextResponse.json(result, { status: result.status === "failed" ? 500 : 200 });
}
