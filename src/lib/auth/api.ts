import "server-only";
import { NextResponse } from "next/server";
import { env, supabaseConfigured } from "@/lib/env";

/**
 * For API routes: in live mode without the Supabase settings there is no way
 * to check who is asking, so answer "not set up yet" instead of crashing.
 * Returns null when the route can carry on.
 */
export function setupNeededResponse(): NextResponse | null {
  if (env.dataMode === "live" && !supabaseConfigured()) {
    return NextResponse.json(
      { error: "The dashboard isn't set up yet (the Supabase settings are missing). See docs/SETUP.md." },
      { status: 503 },
    );
  }
  return null;
}
