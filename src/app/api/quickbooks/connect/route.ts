import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { setupNeededResponse } from "@/lib/auth/api";
import { getViewer } from "@/lib/auth/session";
import { canConfigureIntegrations } from "@/lib/auth/permissions";
import { env, quickbooksConfigured } from "@/lib/env";
import { authorizeUrl } from "@/lib/integrations/quickbooks/client";

export const dynamic = "force-dynamic";

const QB_STATE_COOKIE = "hz_qb_state";

/** Administrator starts the QuickBooks connection (Intuit sign-in and consent). */
export async function GET(req: Request) {
  const back = (msg: string) => NextResponse.redirect(new URL(`/settings?tab=integrations&error=${encodeURIComponent(msg)}`, req.url));
  const notReady = setupNeededResponse();
  if (notReady) return notReady;
  const viewer = await getViewer();
  if (!viewer) return NextResponse.redirect(new URL("/login", req.url));
  if (!canConfigureIntegrations(viewer)) return back("Only administrators can connect QuickBooks.");
  if (env.dataMode !== "live") return back("QuickBooks can't be connected in demo mode.");
  if (!quickbooksConfigured()) return back("QuickBooks app credentials are not set yet. See docs/SETUP.md.");

  const state = randomBytes(32).toString("base64url");
  const res = NextResponse.redirect(authorizeUrl(state));
  res.cookies.set(QB_STATE_COOKIE, state, { httpOnly: true, secure: true, sameSite: "lax", path: "/api/quickbooks", maxAge: 600 });
  return res;
}
