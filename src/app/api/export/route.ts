import { NextResponse, type NextRequest } from "next/server";
import { ForbiddenError } from "@/lib/auth/permissions";
import { setupNeededResponse } from "@/lib/auth/api";
import { getViewer } from "@/lib/auth/session";
import type { SearchParams } from "@/lib/services/filters";
import { ReportInputError, buildReport, reportToCsv } from "@/lib/services/reports";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const notReady = setupNeededResponse();
  if (notReady) return notReady;
  const viewer = await getViewer();
  if (!viewer) return NextResponse.json({ error: "Enter the team passcode first." }, { status: 401 });
  const sp: SearchParams = Object.fromEntries(req.nextUrl.searchParams.entries());
  const key = typeof sp.report === "string" ? sp.report : "";
  try {
    const report = await buildReport(viewer, key, sp);
    return new NextResponse(reportToCsv(report), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${report.filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof ForbiddenError) return NextResponse.json({ error: e.message }, { status: 403 });
    if (e instanceof ReportInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
