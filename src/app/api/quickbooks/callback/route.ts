import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { setupNeededResponse } from "@/lib/auth/api";
import { getViewer } from "@/lib/auth/session";
import { canConfigureIntegrations } from "@/lib/auth/permissions";
import { env } from "@/lib/env";
import { exchangeCode } from "@/lib/integrations/quickbooks/client";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const QB_STATE_COOKIE = "hz_qb_state";

/** Intuit sends the administrator back here after they approve the connection. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const done = (kind: "ok" | "error", msg: string) => {
    const res = NextResponse.redirect(new URL(`/settings?tab=integrations&${kind}=${encodeURIComponent(msg)}`, req.url));
    res.cookies.set(QB_STATE_COOKIE, "", { path: "/api/quickbooks", maxAge: 0 });
    return res;
  };

  const notReady = setupNeededResponse();
  if (notReady) return notReady;
  const viewer = await getViewer();
  if (!viewer) return NextResponse.redirect(new URL("/login", req.url));
  if (!canConfigureIntegrations(viewer)) return done("error", "Only administrators can connect QuickBooks.");
  if (env.dataMode !== "live") return done("error", "QuickBooks can't be connected in demo mode.");
  if (url.searchParams.get("error")) return done("error", "QuickBooks connection was cancelled.");

  const state = url.searchParams.get("state") ?? "";
  const expected = (await cookies()).get(QB_STATE_COOKIE)?.value ?? "";
  const a = Buffer.from(state);
  const b = Buffer.from(expected);
  if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) {
    return done("error", "The QuickBooks sign-in expired or didn't match. Please try Connect again.");
  }
  const code = url.searchParams.get("code");
  const realmId = url.searchParams.get("realmId");
  if (!code || !realmId) return done("error", "QuickBooks did not return a company. Please try again.");

  try {
    await exchangeCode(code, realmId);
    await supabaseAdmin().from("audit_log").insert({ actor: viewer.email ?? viewer.name, action: "quickbooks.connect", detail: `Connected QuickBooks company ${realmId}` });
  } catch (e) {
    return done("error", e instanceof Error ? e.message : "QuickBooks connection failed.");
  }
  return done("ok", "QuickBooks connected. The first sync runs within the hour, or start one below.");
}
