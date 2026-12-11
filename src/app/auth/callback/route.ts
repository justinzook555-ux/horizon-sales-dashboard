import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { createSupabaseUserClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** The emailed sign-in link lands here and starts the session. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const raw = url.searchParams.get("next") ?? "/";
  const next = raw.startsWith("/") && !raw.startsWith("//") && !raw.startsWith("/\\") ? raw : "/";
  const supabase = await createSupabaseUserClient();
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;

  let ok = false;
  if (code) ok = !(await supabase.auth.exchangeCodeForSession(code)).error;
  else if (tokenHash && type) ok = !(await supabase.auth.verifyOtp({ token_hash: tokenHash, type })).error;

  if (!ok) return NextResponse.redirect(new URL("/login?error=That%20sign-in%20link%20has%20expired%20or%20was%20already%20used.%20Request%20a%20new%20one.", req.url));
  return NextResponse.redirect(new URL(next, req.url));
}
