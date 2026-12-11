import { NextResponse } from "next/server";
import { setupNeededResponse } from "@/lib/auth/api";
import { getViewer } from "@/lib/auth/session";
import { clearDatasetCache } from "@/lib/services/world";

/**
 * Reloads dashboard data from the database on the next page view.
 * (Pulling new records from Salesforce/QuickBooks is the sync job's
 * responsibility; administrators can start one from Settings.)
 */
export async function POST() {
  const notReady = setupNeededResponse();
  if (notReady) return notReady;
  const viewer = await getViewer();
  if (!viewer) return NextResponse.json({ error: "Enter the team passcode first." }, { status: 401 });
  clearDatasetCache();
  return NextResponse.json({ ok: true });
}
