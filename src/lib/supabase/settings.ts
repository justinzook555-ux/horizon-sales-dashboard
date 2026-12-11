/**
 * Where the Supabase connection settings are read from. Server-side only:
 * nothing here is sent to the browser (the dashboard never talks to Supabase
 * from the browser).
 *
 * Accepts the names Vercel's Supabase integration creates as well as the
 * ones a manual setup uses, so either route works without renaming:
 *   address:    SUPABASE_URL or NEXT_PUBLIC_SUPABASE_URL
 *   public key: SUPABASE_ANON_KEY, SUPABASE_PUBLISHABLE_KEY,
 *               NEXT_PUBLIC_SUPABASE_ANON_KEY or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
 *   server key: SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SECRET_KEY (secret)
 *
 * No "server-only" import, so the proxy (middleware) can use it too.
 */

export const SUPABASE_URL_NAMES = ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"];
export const SUPABASE_PUBLIC_KEY_NAMES = ["SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"];
export const SUPABASE_SERVER_KEY_NAMES = ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY"];

/** The first of these environment variables that has a value, or null. */
export function firstSet(names: readonly string[], source: Record<string, string | undefined> = process.env): string | null {
  for (const n of names) {
    const v = source[n];
    if (v && v.trim()) return v.trim();
  }
  return null;
}

export function supabaseSettings(source: Record<string, string | undefined> = process.env) {
  return {
    url: firstSet(SUPABASE_URL_NAMES, source),
    publicKey: firstSet(SUPABASE_PUBLIC_KEY_NAMES, source),
    serverKey: firstSet(SUPABASE_SERVER_KEY_NAMES, source),
  };
}
