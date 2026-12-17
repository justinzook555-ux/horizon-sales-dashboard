import { NextResponse, after } from "next/server";
import { env } from "@/lib/env";
import { DAYTIME_SOURCES, claimDaytimeRun, type DaytimeSource } from "@/lib/integrations/daytime";
import { runQuickBooksSync } from "@/lib/integrations/quickbooks/sync";
import { runSalesforceSync } from "@/lib/integrations/salesforce/sync";
import { ensureTvSnapshot } from "@/lib/services/tv";
import { siteOrigin, wakePageServer } from "@/lib/services/warm";
import { warmDatasetCache } from "@/lib/services/world";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * The daytime refresh: /api/cron/daytime?source=salesforce (or quickbooks).
 * Supabase's scheduler calls it every 15 minutes on weekdays (see
 * supabase/daytime-sync.sql and src/lib/integrations/schedule.ts).
 *
 * It needs no secret: it only starts a sync the schedule wants anyway
 * (working hours, at most once per source every few minutes; see
 * src/lib/integrations/daytime.ts) and never returns any data. It answers
 * straight away and the sync carries on after the reply, so the scheduler
 * doesn't wait. Results are in Settings → Connections & data → Sync history.
 *
 * After a sync it also wakes the server that shows the dashboard's pages
 * (lib/services/warm.ts), so it has the new figures ready before anyone asks.
 *
 * Each call also builds the office TV's scheduled update when one is due
 * (8, 10, 12, 2 and 4 Eastern), after this call's sync has finished, so the
 * TV never needs a sync of its own (see lib/services/tv.ts).
 */
export async function GET(req: Request) {
  const source = new URL(req.url).searchParams.get("source") as DaytimeSource | null;
  if (!source || !DAYTIME_SOURCES.includes(source)) return NextResponse.json({ error: "Unknown source." }, { status: 400 });
  if (env.dataMode !== "live") return NextResponse.json({ status: "skipped", message: "Demo mode: nothing to sync." });

  const origin = siteOrigin(req.url);
  const claim = await claimDaytimeRun(source, new Date());
  if (!claim.ok) {
    if (source === "salesforce") after(() => ensureTvSnapshot().then(() => undefined));
    return NextResponse.json({ status: "not_due", message: claim.reason });
  }

  after(async () => {
    try {
      if (source === "salesforce") await runSalesforceSync({ job: "scheduled", deadline: Date.now() + 240_000 });
      else await runQuickBooksSync({ job: "scheduled" });
    } catch (e) {
      console.error(`Daytime ${source} sync failed to start:`, e);
    }
    // Save the new records for every server, then have the page server load
    // them and get their figures ready, so the next page view waits for neither.
    await warmDatasetCache();
    if (source === "salesforce") await ensureTvSnapshot();
    await wakePageServer(origin);
  });
  return NextResponse.json({ status: "started" }, { status: 202 });
}
