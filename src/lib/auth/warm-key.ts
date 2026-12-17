/**
 * The page server's wake-up call (app/warm/page.tsx).
 *
 * On Vercel the pages and the syncs run on different servers, and a server
 * nobody has used for a while is shut down. So after each sync, the sync's
 * server asks the page server to load the new records and get their figures
 * ready (lib/services/warm.ts), and the next person to open a page doesn't
 * wait for that.
 *
 * The request carries this key, made from ADMIN_PASSCODE, so nobody else can
 * make the page server do that work: without it /warm is "not found". It
 * returns no data either way. Web Crypto only, like the other keys here.
 */

import { passcodeProblem, type PasscodeSettings } from "./passcode";

export const WARM_PATH = "/warm";
export const WARM_HEADER = "x-horizon-warm";

/** The key, or null if the passcodes aren't ready. */
export async function warmKey(s: PasscodeSettings): Promise<string | null> {
  if (passcodeProblem(s)) return null;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(s.admin!), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode("horizon-sales-dashboard:warm:v1")));
  let bin = "";
  for (const b of mac) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Whether a request's key is the right one (compared in constant time). */
export async function isWarmKey(value: string | null | undefined, s: PasscodeSettings): Promise<boolean> {
  const expected = await warmKey(s);
  if (!value || !expected || value.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < value.length; i++) diff |= value.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
