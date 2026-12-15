import { NextResponse, type NextRequest } from "next/server";
import { ACCESS_COOKIE, ACCESS_MAX_AGE_SECONDS, passcodeSettings, verifyAccessCookie } from "@/lib/auth/passcode";

/**
 * Live mode: the first gate. Visitors without a valid passcode cookie are
 * sent to the passcode page (APIs answer 401). Pages and APIs still check
 * the access level on the server; this only keeps strangers out early.
 * Each page visit renews the cookie, so a device in regular use stays in.
 * Demo mode has no passcode, so nothing happens.
 *
 * Open without a passcode: the passcode page itself, sign-out, the
 * scheduled sync endpoints (they check CRON_SECRET, except the
 * daytime refresh, which can only start a sync that is due anyway) and the QuickBooks
 * return address (it checks for the administrator itself).
 */

const PUBLIC = ["/login", "/auth/signout", "/api/cron/", "/api/quickbooks/callback"];

export async function proxy(request: NextRequest) {
  if (process.env.DATA_MODE?.trim() !== "live") return NextResponse.next();
  const path = request.nextUrl.pathname;
  if (PUBLIC.some((p) => path === p || path.startsWith(p))) return NextResponse.next();

  const cookie = request.cookies.get(ACCESS_COOKIE)?.value;
  if (cookie && (await verifyAccessCookie(cookie, passcodeSettings()))) {
    const response = NextResponse.next();
    if (request.method === "GET" && !path.startsWith("/api/")) {
      response.cookies.set(ACCESS_COOKIE, cookie, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: ACCESS_MAX_AGE_SECONDS,
      });
    }
    return response;
  }

  if (path.startsWith("/api/")) return NextResponse.json({ error: "Enter the team passcode first." }, { status: 401 });
  const login = request.nextUrl.clone();
  login.pathname = "/login";
  login.search = path === "/" ? "" : `?next=${encodeURIComponent(path + request.nextUrl.search)}`;
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon|robots.txt).*)"],
};
