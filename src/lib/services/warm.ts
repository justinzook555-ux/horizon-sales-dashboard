import "server-only";
import type { Viewer } from "@/lib/auth/permissions";
import { passcodeSettings } from "@/lib/auth/passcode";
import { WARM_HEADER, WARM_PATH, warmKey } from "@/lib/auth/warm-key";
import { getTeamScorecard } from "./scorecard";
import { prepareServer } from "./world";

/** Stands in for a person when the wake-up call works out the team page once. Never stored or shown. */
const WARM_VIEWER: Viewer = { userId: "system:warm", email: null, name: "Wake-up call", role: "admin", repId: null };

/**
 * On the page server (app/warm/page.tsx): load the newest records and get
 * their figures ready. A server that has just started also works out the
 * team page once, because the first run of that code is the slowest.
 */
export async function warmPageServer(): Promise<string> {
  const t = Date.now();
  const { status, newServer } = await prepareServer();
  if (newServer) await getTeamScorecard(WARM_VIEWER, {}).catch((e) => console.error("Wake-up call: the team page failed:", e));
  return `${status}${newServer ? ", new server" : ""}, ${Date.now() - t} ms`;
}

/** The dashboard's public address, for the wake-up call: Vercel's production address when known, else the address this request came to. */
export function siteOrigin(requestUrl: string): string {
  const prod = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  return prod ? `https://${prod}` : new URL(requestUrl).origin;
}

/**
 * On the sync's server, after a sync: send the page server its wake-up call
 * and wait for it to finish. Never throws; false when it didn't work.
 */
export async function wakePageServer(origin: string): Promise<boolean> {
  const key = await warmKey(passcodeSettings());
  if (!key) return false;
  try {
    const res = await fetch(new URL(WARM_PATH, origin), { headers: { [WARM_HEADER]: key }, cache: "no-store", signal: AbortSignal.timeout(90_000) });
    if (!res.ok) console.error(`Wake-up call to the page server answered ${res.status}.`);
    return res.ok;
  } catch (e) {
    console.error("Wake-up call to the page server failed:", e);
    return false;
  }
}
