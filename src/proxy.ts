import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { supabaseSettings } from "@/lib/supabase/settings";

/**
 * Live mode: keeps the Supabase sign-in session fresh on every page request
 * and sends signed-out visitors to /login. (Pages and APIs still check the
 * person's role on the server; this is only the first gate.) Demo mode has
 * no sign-in, so nothing happens.
 */

const PUBLIC = ["/login", "/auth/", "/api/cron/", "/api/quickbooks/callback"];

export async function proxy(request: NextRequest) {
  if (process.env.DATA_MODE !== "live") return NextResponse.next();
  const { url, publicKey: anon } = supabaseSettings();
  if (!url || !anon) return NextResponse.next(); // the app shows its setup screen

  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, anon, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of list) response.cookies.set(name, value, options);
      },
    },
  });
  const { data } = await supabase.auth.getUser();
  const path = request.nextUrl.pathname;
  if (!data.user && !PUBLIC.some((p) => path === p || path.startsWith(p))) {
    if (path.startsWith("/api/")) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    const login = request.nextUrl.clone();
    login.pathname = "/login";
    login.search = path === "/" ? "" : `?next=${encodeURIComponent(path + request.nextUrl.search)}`;
    return NextResponse.redirect(login);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon|robots.txt).*)"],
};
