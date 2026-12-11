import "server-only";
import { env } from "@/lib/env";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { decrypt, encrypt, parseKey } from "../crypto";
import { describeFailure, fetchWithRetry } from "../http";

/**
 * QuickBooks Online: OAuth 2.0 (authorization code) and a read-only API
 * client. Tokens are encrypted with TOKEN_ENCRYPTION_KEY before they are
 * stored in integration_tokens, a table with no row-level-security policies
 * (only the server's service role can read it).
 */

const AUTHORIZE_URL = "https://appcenter.intuit.com/connect/oauth2";
const TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const REVOKE_URL = "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";
const SCOPE = "com.intuit.quickbooks.accounting";
const MINOR_VERSION = "75";

function apiBase(): string {
  return env.quickbooksEnvironment() === "sandbox" ? "https://sandbox-quickbooks.api.intuit.com" : "https://quickbooks.api.intuit.com";
}

function credentials(): { id: string; secret: string; redirect: string } {
  const id = env.quickbooksClientId();
  const secret = env.quickbooksClientSecret();
  const redirect = env.quickbooksRedirectUri();
  if (!id || !secret || !redirect) throw new Error("QuickBooks is not configured. Set QUICKBOOKS_CLIENT_ID, QUICKBOOKS_CLIENT_SECRET and QUICKBOOKS_REDIRECT_URI.");
  return { id, secret, redirect };
}

function basicAuth(): string {
  const c = credentials();
  return `Basic ${Buffer.from(`${c.id}:${c.secret}`).toString("base64")}`;
}

export function authorizeUrl(state: string): string {
  const c = credentials();
  const p = new URLSearchParams({ client_id: c.id, response_type: "code", scope: SCOPE, redirect_uri: c.redirect, state });
  return `${AUTHORIZE_URL}?${p.toString()}`;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  x_refresh_token_expires_in: number;
}

async function tokenRequest(body: URLSearchParams, what: string): Promise<TokenResponse> {
  const res = await fetchWithRetry(TOKEN_URL, {
    method: "POST",
    headers: { Authorization: basicAuth(), "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
  });
  if (!res.ok) throw await describeFailure(res, what);
  return (await res.json()) as TokenResponse;
}

async function storeTokens(t: TokenResponse, realmId: string) {
  const key = parseKey(env.tokenEncryptionKey());
  const now = Date.now();
  const { error } = await supabaseAdmin()
    .from("integration_tokens")
    .upsert({
      provider: "quickbooks",
      realm_id: realmId,
      access_token_enc: encrypt(t.access_token, key),
      refresh_token_enc: encrypt(t.refresh_token, key),
      access_expires_at: new Date(now + t.expires_in * 1000).toISOString(),
      refresh_expires_at: new Date(now + t.x_refresh_token_expires_in * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    });
  if (error) throw new Error(error.message);
}

/** Finish the OAuth connection: exchange the one-time code for tokens. */
export async function exchangeCode(code: string, realmId: string) {
  const t = await tokenRequest(new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: credentials().redirect }), "QuickBooks connection");
  await storeTokens(t, realmId);
}

export interface QuickBooksConnection {
  connected: boolean;
  realmId: string | null;
  refreshExpiresAt: string | null;
}

export async function connectionStatus(): Promise<QuickBooksConnection> {
  const { data } = await supabaseAdmin().from("integration_tokens").select("realm_id, refresh_expires_at, refresh_token_enc").eq("provider", "quickbooks").maybeSingle();
  return {
    connected: Boolean(data?.refresh_token_enc),
    realmId: (data?.realm_id as string | undefined) ?? null,
    refreshExpiresAt: (data?.refresh_expires_at as string | undefined) ?? null,
  };
}

export async function disconnect() {
  const db = supabaseAdmin();
  const { data } = await db.from("integration_tokens").select("refresh_token_enc").eq("provider", "quickbooks").maybeSingle();
  if (data?.refresh_token_enc) {
    try {
      const token = decrypt(String(data.refresh_token_enc), parseKey(env.tokenEncryptionKey()));
      await fetchWithRetry(REVOKE_URL, {
        method: "POST",
        headers: { Authorization: basicAuth(), "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ token }),
      });
    } catch {
      // Revoking is best effort; the stored tokens are removed either way.
    }
  }
  await db.from("integration_tokens").delete().eq("provider", "quickbooks");
}

/** A valid access token, refreshing it (and rotating the refresh token) when needed. */
async function accessToken(): Promise<{ token: string; realmId: string }> {
  const { data, error } = await supabaseAdmin().from("integration_tokens").select("*").eq("provider", "quickbooks").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data?.refresh_token_enc || !data.realm_id) throw new Error("QuickBooks is not connected. An administrator must connect it in Settings → Integrations.");
  const key = parseKey(env.tokenEncryptionKey());
  const realmId = String(data.realm_id);
  const expires = data.access_expires_at ? new Date(String(data.access_expires_at)).getTime() : 0;
  if (data.access_token_enc && expires - Date.now() > 5 * 60_000) {
    return { token: decrypt(String(data.access_token_enc), key), realmId };
  }
  if (data.refresh_expires_at && new Date(String(data.refresh_expires_at)).getTime() < Date.now()) {
    throw new Error("The QuickBooks connection has expired. An administrator must reconnect it in Settings → Integrations.");
  }
  const t = await tokenRequest(new URLSearchParams({ grant_type: "refresh_token", refresh_token: decrypt(String(data.refresh_token_enc), key) }), "QuickBooks token refresh");
  await storeTokens(t, realmId);
  return { token: t.access_token, realmId };
}

export class QuickBooksClient {
  private auth: { token: string; realmId: string } | null = null;
  calls = 0;

  private async get<T>(path: string, what: string): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      this.auth ??= await accessToken();
      const sep = path.includes("?") ? "&" : "?";
      const url = `${apiBase()}/v3/company/${encodeURIComponent(this.auth.realmId)}${path}${sep}minorversion=${MINOR_VERSION}`;
      const res = await fetchWithRetry(url, { headers: { Authorization: `Bearer ${this.auth.token}`, Accept: "application/json" } });
      this.calls++;
      if (res.status === 401 && attempt === 0) {
        this.auth = null;
        await supabaseAdmin().from("integration_tokens").update({ access_expires_at: new Date(0).toISOString() }).eq("provider", "quickbooks");
        continue;
      }
      if (!res.ok) throw await describeFailure(res, what);
      return (await res.json()) as T;
    }
    throw new Error(`${what} failed: QuickBooks rejected the refreshed token.`);
  }

  /** Run a QuickBooks query and return every page (1,000 rows per page). */
  async query<T = Record<string, unknown>>(entity: string, where: string): Promise<T[]> {
    const out: T[] = [];
    for (let start = 1; ; start += 1000) {
      const q = `SELECT * FROM ${entity}${where ? ` WHERE ${where}` : ""} STARTPOSITION ${start} MAXRESULTS 1000`;
      const j = await this.get<{ QueryResponse: Record<string, T[] | number | undefined> }>(`/query?query=${encodeURIComponent(q)}`, `QuickBooks ${entity} query`);
      const rows = (j.QueryResponse[entity] as T[] | undefined) ?? [];
      out.push(...rows);
      if (rows.length < 1000) break;
    }
    return out;
  }

  async count(entity: string, where: string): Promise<number> {
    const q = `SELECT COUNT(*) FROM ${entity}${where ? ` WHERE ${where}` : ""}`;
    const j = await this.get<{ QueryResponse: { totalCount?: number } }>(`/query?query=${encodeURIComponent(q)}`, `QuickBooks ${entity} count`);
    return j.QueryResponse.totalCount ?? 0;
  }

  /**
   * Change data capture: ids changed or deleted since a time (QuickBooks keeps
   * 30 days). Returns deleted ids per entity, and whether a list was cut off
   * at QuickBooks' 1,000-per-entity limit.
   */
  async deletedSince(entities: string[], since: Date): Promise<{ deleted: Map<string, string[]>; truncated: boolean }> {
    const j = await this.get<{ CDCResponse: { QueryResponse: Record<string, { Id: string; status?: string }[] | number>[] }[] }>(
      `/cdc?entities=${entities.join(",")}&changedSince=${encodeURIComponent(since.toISOString())}`,
      "QuickBooks change feed",
    );
    const deleted = new Map<string, string[]>();
    let truncated = false;
    for (const block of j.CDCResponse?.[0]?.QueryResponse ?? []) {
      for (const entity of entities) {
        const rows = block[entity];
        if (!Array.isArray(rows)) continue;
        if (rows.length >= 1000) truncated = true;
        const ids = rows.filter((r) => r.status === "Deleted").map((r) => r.Id);
        if (ids.length) deleted.set(entity, [...(deleted.get(entity) ?? []), ...ids]);
      }
    }
    return { deleted, truncated };
  }

  async companyName(): Promise<string | null> {
    this.auth ??= await accessToken();
    const j = await this.get<{ CompanyInfo?: { CompanyName?: string } }>(`/companyinfo/${encodeURIComponent(this.auth.realmId)}`, "QuickBooks company info");
    return j.CompanyInfo?.CompanyName ?? null;
  }
}
