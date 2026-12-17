/**
 * The office TV's own link (live mode).
 *
 * The administrator creates it in Settings → TV display. Opening it on the
 * TV stores a cookie that opens the TV scoreboard and nothing else: no other
 * page, no customer records, no settings. It shows only the team score and
 * each salesperson's points.
 *
 * The link and the cookie hold the same value: "tv.<version>.<signature>",
 * the signature made with ADMIN_PASSCODE, so it can't be forged. The
 * server also checks the version against the one stored by Settings, so
 * "Replace TV link" signs every TV out, and changing ADMIN_PASSCODE does too.
 * Web Crypto only, so the proxy can check the signature. Nothing here
 * reaches the browser.
 */

import { passcodeProblem, type PasscodeSettings } from "./passcode";

export const TV_COOKIE = "hz_tv";
/** Browsers cap cookie lifetimes at 400 days; the TV renews it on every load. */
export const TV_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

/** The paths a TV link opens. */
export function isTvPath(path: string): boolean {
  return path === "/tv" || path.startsWith("/api/tv/");
}

async function sign(version: number, admin: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(admin), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`horizon-sales-dashboard:tv:${version}:v1`)));
  let bin = "";
  for (const b of mac) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The key for a TV link version, or null if the passcodes aren't ready. */
export async function tvKey(version: number, s: PasscodeSettings): Promise<string | null> {
  if (passcodeProblem(s) || !Number.isInteger(version) || version < 1) return null;
  return `tv.${version}.${await sign(version, s.admin!)}`;
}

/** The version a TV key was made for when its signature is right, else null (the server still checks the version is current). */
export async function readTvKey(value: string | null | undefined, s: PasscodeSettings): Promise<number | null> {
  if (!value || passcodeProblem(s)) return null;
  const m = /^tv\.(\d{1,9})\.[A-Za-z0-9_-]{20,}$/.exec(value);
  if (!m) return null;
  const version = Number(m[1]);
  const expected = await tvKey(version, s);
  if (!expected || expected.length !== value.length) return null;
  let diff = 0;
  for (let i = 0; i < value.length; i++) diff |= value.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0 ? version : null;
}
