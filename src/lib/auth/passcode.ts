/**
 * Passcode access (live mode). There are no individual logins.
 *
 * Two passcodes, set in Vercel → Project → Settings → Environment Variables:
 *
 *   TEAM_PASSCODE   the sales team: every page and every rep's figures,
 *                   reports and exports. Settings can be viewed, not changed.
 *   ADMIN_PASSCODE  the administrator: everything, including changing
 *                   settings, connecting QuickBooks and running syncs.
 *
 * Typing one stores a cookie on that device, so each device asks once. The
 * cookie is renewed on every visit and lasts 400 days (the most browsers
 * allow) from the last visit. Changing a passcode in Vercel signs out every
 * device that used it.
 *
 * The cookie holds the access level plus a signature made with that level's
 * passcode, so it can't be forged without knowing the passcode, and it stops
 * working as soon as the passcode changes. Web Crypto only, so this file
 * works both in the proxy and in server code. Nothing here reaches the
 * browser.
 */

export const ACCESS_COOKIE = "hz_access";
/** Browsers cap cookie lifetimes at 400 days. */
export const ACCESS_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;
export const MIN_PASSCODE_LENGTH = 8;

export type AccessLevel = "team" | "admin";

export interface PasscodeSettings {
  team: string | null;
  admin: string | null;
}

type Source = Record<string, string | undefined>;

export function passcodeSettings(source: Source = process.env): PasscodeSettings {
  const read = (name: string) => {
    const v = source[name]?.trim();
    return v ? v : null;
  };
  return { team: read("TEAM_PASSCODE"), admin: read("ADMIN_PASSCODE") };
}

/** Why the passcodes can't be used yet, or null when they're ready. */
export function passcodeProblem(s: PasscodeSettings): string | null {
  if (!s.team || !s.admin) return "TEAM_PASSCODE and ADMIN_PASSCODE both need to be set in Vercel.";
  if (s.team.length < MIN_PASSCODE_LENGTH || s.admin.length < MIN_PASSCODE_LENGTH) {
    return `TEAM_PASSCODE and ADMIN_PASSCODE each need at least ${MIN_PASSCODE_LENGTH} characters.`;
  }
  if (s.team === s.admin) return "TEAM_PASSCODE and ADMIN_PASSCODE need to be different.";
  return null;
}

/** Compares without stopping at the first difference (no timing hints). */
function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** Which access level a typed passcode opens, or null. */
export function matchPasscode(typed: string, s: PasscodeSettings): AccessLevel | null {
  const input = typed.trim();
  if (!input || passcodeProblem(s)) return null;
  // Check both every time so the answer takes the same time either way.
  const admin = sameText(input, s.admin!);
  const team = sameText(input, s.team!);
  return admin ? "admin" : team ? "team" : null;
}

async function signature(level: AccessLevel, passcode: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(passcode), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`horizon-sales-dashboard:access:${level}:v1`)));
  let bin = "";
  for (const b of mac) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The cookie value for an access level, or null if passcodes aren't ready. */
export async function accessCookieValue(level: AccessLevel, s: PasscodeSettings): Promise<string | null> {
  if (passcodeProblem(s)) return null;
  const passcode = level === "admin" ? s.admin! : s.team!;
  return `${level}.${await signature(level, passcode)}`;
}

/** The access level a cookie grants under the current passcodes, or null. */
export async function verifyAccessCookie(value: string | null | undefined, s: PasscodeSettings): Promise<AccessLevel | null> {
  if (!value || passcodeProblem(s)) return null;
  const level = value.slice(0, value.indexOf("."));
  if (level !== "team" && level !== "admin") return null;
  const expected = await accessCookieValue(level, s);
  return expected !== null && sameText(value, expected) ? level : null;
}
