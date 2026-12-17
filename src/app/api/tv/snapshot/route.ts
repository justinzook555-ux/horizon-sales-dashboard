import { NextResponse, after } from "next/server";
import { setupNeededResponse } from "@/lib/auth/api";
import { ensureTvSnapshot, getTvView, tvAccess } from "@/lib/services/tv";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * The TV checks here about once a minute. It gets the saved update (the
 * team score and each salesperson's points, nothing else) and, when a
 * scheduled update is due and nobody has built it yet, starts building it
 * after the reply. Building is shared: however many TVs ask, one build runs.
 */
export async function GET() {
  const notReady = setupNeededResponse();
  if (notReady) return notReady;
  if (!(await tvAccess())) return NextResponse.json({ error: "Open the TV link again." }, { status: 401 });
  const view = await getTvView();
  if (view.due) after(() => ensureTvSnapshot().then(() => undefined));
  return NextResponse.json(view, { headers: { "Cache-Control": "no-store" } });
}
