import { NextResponse } from "next/server";
import { ACCESS_COOKIE } from "@/lib/auth/passcode";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

/** Forgets the passcode on this device (live mode). */
export async function POST(req: Request) {
  if (env.dataMode === "live") {
    const res = NextResponse.redirect(new URL("/login", req.url), { status: 303 });
    res.cookies.set(ACCESS_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
    return res;
  }
  return NextResponse.redirect(new URL("/", req.url), { status: 303 });
}
