/**
 * Passcode access (live mode). There are no accounts or passwords.
 *
 * Two shared passcodes, set in Vercel → Project → Settings → Environment Variables:
 *
 *   TEAM_PASSCODE   the sales team: every page and every rep's figures,
 *                   reports and exports. Settings can be viewed, not changed.
 *   ADMIN_PASSCODE  the administrator: everything, including changing
 *                   settings, connecting QuickBooks and running syncs.
 *
 * Each salesperson can also have a personal passcode (created in Settings,
 * see below), so the Action Center knows who checked an item off.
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
export async function verifyAccessCookie(value: string | null | undefined, s: PasscodeSettings): Promise<AccessLevel | "rep" | null> {
  if (!value || passcodeProblem(s)) return null;
  const level = value.slice(0, value.indexOf("."));
  if (level === "rep") return (await readRepCookie(value, s)) ? "rep" : null;
  if (level !== "team" && level !== "admin") return null;
  const expected = await accessCookieValue(level, s);
  return expected !== null && sameText(value, expected) ? level : null;
}

// ---------------------------------------------------------------------------
// Personal passcodes (one per salesperson)
//
// The administrator creates each salesperson's passcode in Settings. The
// database keeps only a salted hash of it. Typing it stores a cookie naming
// that salesperson, signed with the administrator passcode, so it can't be
// forged or altered; the server also checks it against the passcode's
// current version, so resetting or removing a passcode signs that person's
// devices out. Changing ADMIN_PASSCODE signs out every salesperson too.
// ---------------------------------------------------------------------------

const HASH_ITERATIONS = 120_000;

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Codes nobody should get: one digit repeated, or a straight run like 123456 or 654321. */
export function isObviousCode(code: string): boolean {
  return /^(\d)\1+$/.test(code) || "01234567890".includes(code) || "09876543210".includes(code);
}

/**
 * A new personal passcode: six random digits, e.g. "482913". Only a million
 * exist, so sign-in limits wrong tries (see lib/auth/personal-sign-in.ts).
 */
export function generateRepPasscode(): string {
  // Draw below the largest multiple of a million so every code is equally likely.
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  const n = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(n);
    if (n[0] >= limit) continue;
    const code = String(n[0] % 1_000_000).padStart(6, "0");
    if (!isObviousCode(code)) return code;
  }
}

/** Personal passcodes ignore spaces and dashes (and capitals, for codes made before they were numbers). */
export function normalizeRepPasscode(typed: string): string {
  return typed.toLowerCase().replace(/[\s-]+/g, "");
}

export function newSalt(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(16)));
}

export async function hashRepPasscode(typed: string, salt: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(normalizeRepPasscode(typed)), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: HASH_ITERATIONS }, key, 256);
  return b64url(new Uint8Array(bits));
}

/** Which salesperson a typed passcode belongs to, or null. Checks every entry so the answer takes the same time either way. */
export async function matchRepPasscode(typed: string, entries: { repId: string; salt: string; hash: string }[]): Promise<string | null> {
  if (normalizeRepPasscode(typed).length < 6) return null;
  let found: string | null = null;
  for (const e of entries) {
    const h = await hashRepPasscode(typed, e.salt);
    if (sameText(h, e.hash) && found === null) found = e.repId;
  }
  return found;
}

const REP_ID = /^[A-Za-z0-9_-]{1,64}$/;

async function repSignature(repId: string, version: number, s: PasscodeSettings): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(s.admin!), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`horizon-sales-dashboard:access:rep:${repId}:${version}:v1`)));
  return b64url(mac);
}

/** The cookie value for a salesperson's personal passcode, or null if passcodes aren't ready. */
export async function repCookieValue(repId: string, version: number, s: PasscodeSettings): Promise<string | null> {
  if (passcodeProblem(s) || !REP_ID.test(repId)) return null;
  return `rep.${repId}.${version}.${await repSignature(repId, version, s)}`;
}

/** The salesperson and passcode version a cookie names, when its signature is genuine; null otherwise. */
export async function readRepCookie(value: string | null | undefined, s: PasscodeSettings): Promise<{ repId: string; version: number } | null> {
  if (!value || passcodeProblem(s)) return null;
  const [kind, repId, v, sig, ...rest] = value.split(".");
  const version = Number(v);
  if (kind !== "rep" || rest.length || !REP_ID.test(repId ?? "") || !Number.isInteger(version) || version < 1 || !sig) return null;
  const expected = await repSignature(repId, version, s);
  return sameText(sig, expected) ? { repId, version } : null;
}
