import { NextResponse } from "next/server";
import { passcodeSettings } from "@/lib/auth/passcode";
import { TV_COOKIE, TV_MAX_AGE_SECONDS, readTvKey } from "@/lib/auth/tv-link";
import { env } from "@/lib/env";
import { currentTvLinkVersion } from "@/lib/services/tv";

export const dynamic = "force-dynamic";

/**
 * The TV link: /tv/connect?key=…  Opening it on the TV stores the TV
 * cookie (the scoreboard only) and opens the scoreboard. An old or wrong
 * link goes to the passcode page instead.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const to = (path: string) => new URL(path, url.origin);
  if (env.dataMode !== "live") return NextResponse.redirect(to("/tv"));
  const key = url.searchParams.get("key");
  const version = await readTvKey(key, passcodeSettings());
  const current = version === null ? null : await currentTvLinkVersion().catch(() => null);
  if (version === null || version !== current) return NextResponse.redirect(to("/login?next=%2Ftv"));
  const res = NextResponse.redirect(to("/tv"));
  res.cookies.set(TV_COOKIE, key!, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: TV_MAX_AGE_SECONDS,
  });
  return res;
}
