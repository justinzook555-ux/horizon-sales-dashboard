import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { createSupabaseUserClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (env.dataMode === "live") {
    const supabase = await createSupabaseUserClient();
    await supabase.auth.signOut();
    return NextResponse.redirect(new URL("/login", req.url), { status: 303 });
  }
  return NextResponse.redirect(new URL("/", req.url), { status: 303 });
}
