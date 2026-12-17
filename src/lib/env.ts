import "server-only";
import { MIN_PASSCODE_LENGTH } from "@/lib/auth/passcode";
import { SUPABASE_SERVER_KEY_NAMES, SUPABASE_URL_NAMES, firstSet, supabaseSettings } from "@/lib/supabase/settings";

/**
 * Server-side configuration. Secrets are read from environment variables
 * only (set in Vercel → Project → Settings → Environment Variables, or in
 * .env.local for development). Nothing in this file is sent to the browser.
 */

export type DataMode = "demo" | "live";

function str(name: string): string | null {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : null;
}

export const env = {
  get dataMode(): DataMode {
    return str("DATA_MODE") === "live" ? "live" : "demo";
  },
  /** See src/lib/supabase/settings.ts for the accepted names. */
  supabaseUrl: () => supabaseSettings().url,
  supabaseServiceKey: () => supabaseSettings().serverKey,

  salesforceLoginUrl: () => str("SALESFORCE_LOGIN_URL"),
  salesforceClientId: () => str("SALESFORCE_CLIENT_ID"),
  salesforceClientSecret: () => str("SALESFORCE_CLIENT_SECRET"),
  salesforceApiVersion: () => str("SALESFORCE_API_VERSION") ?? "62.0",
  /** Used only to build "Open in Salesforce" links. */
  salesforceInstanceUrl: () => str("SALESFORCE_INSTANCE_URL"),

  quickbooksClientId: () => str("QUICKBOOKS_CLIENT_ID"),
  quickbooksClientSecret: () => str("QUICKBOOKS_CLIENT_SECRET"),
  quickbooksEnvironment: () => (str("QUICKBOOKS_ENVIRONMENT") === "sandbox" ? "sandbox" : "production") as "sandbox" | "production",
  quickbooksRedirectUri: () => str("QUICKBOOKS_REDIRECT_URI"),

  tokenEncryptionKey: () => str("TOKEN_ENCRYPTION_KEY"),
  /** Optional Anthropic API key: Claude writes the Action Center's "Last email" summaries instead of the free excerpt. */
  anthropicApiKey: () => str("ANTHROPIC_API_KEY"),
  cronSecret: () => str("CRON_SECRET"),
};

export function supabaseConfigured(): boolean {
  return Boolean(env.supabaseUrl() && env.supabaseServiceKey());
}

export function salesforceConfigured(): boolean {
  return Boolean(env.salesforceLoginUrl() && env.salesforceClientId() && env.salesforceClientSecret());
}

/** Email summaries need Salesforce (for the text). The Anthropic key is optional. */
export function summariesConfigured(): boolean {
  return salesforceConfigured();
}

export function quickbooksConfigured(): boolean {
  return Boolean(env.quickbooksClientId() && env.quickbooksClientSecret() && env.quickbooksRedirectUri() && env.tokenEncryptionKey());
}

export function salesforceRecordUrl(objectName: string, id: string): string | null {
  const base = env.salesforceInstanceUrl();
  if (!base) return null;
  return `${base.replace(/\/$/, "")}/lightning/r/${objectName}/${encodeURIComponent(id)}/view`;
}

export interface EnvCheck {
  name: string;
  set: boolean;
  needed: "always" | "live" | "salesforce" | "quickbooks" | "summaries";
  purpose: string;
}

/**
 * Which settings are present (names only; values are never shown or sent
 * to the browser). Used by Settings → Integrations and docs/SETUP.md.
 */
export function configurationChecklist(): EnvCheck[] {
  const has = (n: string) => str(n) !== null;
  const row = (name: string, needed: EnvCheck["needed"], purpose: string): EnvCheck => ({ name, set: has(name), needed, purpose });
  const anyOf = (names: string[], needed: EnvCheck["needed"], purpose: string): EnvCheck => ({ name: names.join(" or "), set: firstSet(names) !== null, needed, purpose });
  return [
    row("DATA_MODE", "always", "\"live\" to show real data; anything else shows labelled demo data."),
    anyOf(SUPABASE_URL_NAMES, "live", "Supabase project address (set automatically by Vercel's Supabase integration)."),
    anyOf(SUPABASE_SERVER_KEY_NAMES, "live", "Supabase server key (secret; set automatically by the integration)."),
    row("TEAM_PASSCODE", "live", `Passcode the sales team types once per device (at least ${MIN_PASSCODE_LENGTH} characters).`),
    row("ADMIN_PASSCODE", "live", "A different passcode for the administrator; it also allows changing settings."),
    row("CRON_SECRET", "live", "Protects the scheduled sync jobs."),
    row("SALESFORCE_LOGIN_URL", "salesforce", "Your Salesforce My Domain address."),
    row("SALESFORCE_CLIENT_ID", "salesforce", "Consumer key of the read-only Salesforce connected app."),
    row("SALESFORCE_CLIENT_SECRET", "salesforce", "Consumer secret of that app (secret)."),
    row("SALESFORCE_INSTANCE_URL", "salesforce", "Used to build \"Open in Salesforce\" links."),
    row("QUICKBOOKS_CLIENT_ID", "quickbooks", "Client ID of the Intuit developer app."),
    row("QUICKBOOKS_CLIENT_SECRET", "quickbooks", "Client secret of that app (secret)."),
    row("QUICKBOOKS_REDIRECT_URI", "quickbooks", "The dashboard's address + /api/quickbooks/callback, registered in the Intuit app."),
    row("QUICKBOOKS_ENVIRONMENT", "quickbooks", "\"production\" (default) or \"sandbox\" for testing."),
    row("TOKEN_ENCRYPTION_KEY", "quickbooks", "Encrypts stored QuickBooks tokens (secret)."),
    row("ANTHROPIC_API_KEY", "summaries", "Optional, paid. Anthropic API key (secret): Claude rewrites each \"Last email\" in the Action Center as one sentence. Without it (free), the email's key sentences are shown in the writer's own words."),
  ];
}
