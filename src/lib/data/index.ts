import "server-only";
import { env, supabaseConfigured } from "@/lib/env";
import { DemoRepository } from "./demo/demo-repository";
import type { DataRepository } from "./repository";
import { SupabaseRepository } from "./supabase/supabase-repository";

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

let demo: DemoRepository | null = null;
let live: SupabaseRepository | null = null;

/**
 * DATA_MODE=live uses Supabase (real, synchronized data).
 * Anything else uses clearly-labelled demonstration data.
 */
export function getRepository(): DataRepository {
  if (env.dataMode === "live") {
    if (!supabaseConfigured()) {
      throw new ConfigurationError(
        "DATA_MODE is 'live' but the Supabase database isn't connected yet. Connect it in Vercel (Storage → Supabase), or set SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    live ??= new SupabaseRepository();
    return live;
  }
  demo ??= new DemoRepository();
  return demo;
}
