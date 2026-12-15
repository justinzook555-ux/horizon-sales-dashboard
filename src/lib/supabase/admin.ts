import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { withReadRetries } from "./retry-fetch";

let client: SupabaseClient | null = null;

/**
 * Service-role client. Bypasses row-level security, so it is ONLY used in
 * server code after the caller's permissions have been checked, and by the
 * scheduled sync jobs. The service key never reaches the browser.
 */
export function supabaseAdmin(): SupabaseClient {
  if (client) return client;
  const url = env.supabaseUrl();
  const key = env.supabaseServiceKey();
  if (!url || !key) throw new Error("Supabase server key is not configured (SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SECRET_KEY).");
  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    // Reads are retried when the database is briefly busy (retry-fetch.ts).
    global: { fetch: withReadRetries((input, init) => fetch(input, init)) },
  });
  return client;
}

/** Fetch every row of a query, 1,000 at a time (Supabase's page size). */
export async function fetchAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = 1000,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    if (!data?.length) break;
    out.push(...data);
    if (data.length < pageSize) break;
  }
  return out;
}

/** Upsert in chunks so large syncs stay under request size limits. */
export async function upsertChunks(table: string, rows: Record<string, unknown>[], onConflict = "id", chunk = 500): Promise<number> {
  let written = 0;
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const { error } = await supabaseAdmin().from(table).upsert(part, { onConflict });
    if (error) throw new Error(`${table}: ${error.message}`);
    written += part.length;
  }
  return written;
}
