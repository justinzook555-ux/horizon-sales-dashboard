import { env } from "@/lib/env";
import { describeFailure, fetchWithRetry, type RetryOptions } from "../http";
import type { SalesforceRecord } from "./soql";

export { readField, soqlDateTime, soqlString, type SalesforceRecord } from "./soql";

/**
 * Minimal, read-only Salesforce REST client.
 *
 * Authentication: OAuth 2.0 client credentials flow against the org's
 * My Domain URL, using a Connected App / External Client App whose
 * "Run As" user has read-only access. The client never writes to
 * Salesforce: it only calls the query, queryAll, describe and limits
 * endpoints.
 */

interface QueryPage {
  totalSize: number;
  done: boolean;
  nextRecordsUrl?: string;
  records: SalesforceRecord[];
}

export interface FieldDescribe {
  name: string;
  label: string;
  type: string;
  custom: boolean;
  picklistValues?: { value: string; label: string; active: boolean }[];
  referenceTo?: string[];
  /** For a link field: the name used to read through it, e.g. c_lead__r. */
  relationshipName?: string | null;
}

export interface ObjectDescribe {
  name: string;
  label: string;
  fields: FieldDescribe[];
}

export class ApiLimitError extends Error {
  constructor(readonly used: number, readonly max: number) {
    super(`Salesforce API usage is at ${used} of ${max} calls for the last 24 hours. Sync paused to leave room for other tools.`);
    this.name = "ApiLimitError";
  }
}

export interface SalesforceClientOptions {
  loginUrl?: string;
  clientId?: string;
  clientSecret?: string;
  apiVersion?: string;
  /** Stop when this share of the daily API allowance has been used (0-1). */
  maxApiUsageShare?: number;
  retry?: RetryOptions;
}

export class SalesforceClient {
  private token: { accessToken: string; instanceUrl: string } | null = null;
  private readonly loginUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  readonly apiVersion: string;
  private readonly maxShare: number;
  private readonly retry: RetryOptions;
  /** Latest "api-usage=used/max" reported by Salesforce. */
  apiUsage: { used: number; max: number } | null = null;
  calls = 0;

  constructor(opts: SalesforceClientOptions = {}) {
    const loginUrl = opts.loginUrl ?? env.salesforceLoginUrl();
    const clientId = opts.clientId ?? env.salesforceClientId();
    const clientSecret = opts.clientSecret ?? env.salesforceClientSecret();
    if (!loginUrl || !clientId || !clientSecret) {
      throw new Error("Salesforce is not configured. Set SALESFORCE_LOGIN_URL, SALESFORCE_CLIENT_ID and SALESFORCE_CLIENT_SECRET.");
    }
    this.loginUrl = loginUrl.replace(/\/$/, "");
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.apiVersion = (opts.apiVersion ?? env.salesforceApiVersion()).replace(/^v/, "");
    this.maxShare = opts.maxApiUsageShare ?? 0.8;
    this.retry = opts.retry ?? {};
  }

  private async authenticate(): Promise<{ accessToken: string; instanceUrl: string }> {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });
    const res = await fetchWithRetry(
      `${this.loginUrl}/services/oauth2/token`,
      { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body },
      this.retry,
    );
    if (!res.ok) throw await describeFailure(res, "Salesforce sign-in");
    const j = (await res.json()) as { access_token: string; instance_url: string };
    this.token = { accessToken: j.access_token, instanceUrl: j.instance_url.replace(/\/$/, "") };
    return this.token;
  }

  get instanceUrl(): string | null {
    return this.token?.instanceUrl ?? null;
  }

  /** GET a REST path, re-authenticating once if the session expired. */
  private async get<T>(path: string, what: string): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const tok = this.token ?? (await this.authenticate());
      const url = path.startsWith("http") ? path : `${tok.instanceUrl}${path}`;
      const res = await fetchWithRetry(url, { headers: { Authorization: `Bearer ${tok.accessToken}`, Accept: "application/json" } }, this.retry);
      this.calls++;
      this.trackLimits(res);
      if (res.status === 401 && attempt === 0) {
        this.token = null;
        continue;
      }
      if (!res.ok) throw await describeFailure(res, what);
      return (await res.json()) as T;
    }
    throw new Error(`${what} failed: could not re-authenticate with Salesforce.`);
  }

  private trackLimits(res: Response) {
    const info = res.headers.get("sforce-limit-info");
    const m = info?.match(/api-usage=(\d+)\/(\d+)/);
    if (!m) return;
    this.apiUsage = { used: Number(m[1]), max: Number(m[2]) };
    if (this.apiUsage.max > 0 && this.apiUsage.used / this.apiUsage.max >= this.maxShare) {
      throw new ApiLimitError(this.apiUsage.used, this.apiUsage.max);
    }
  }

  private base(): string {
    return `/services/data/v${this.apiVersion}`;
  }

  /**
   * Run a SOQL query and stream every page. `includeDeleted` uses queryAll,
   * which also returns deleted and archived rows (needed to remove deleted
   * records from the dashboard).
   */
  async *queryPages(soql: string, includeDeleted = false): AsyncGenerator<SalesforceRecord[]> {
    const endpoint = includeDeleted ? "queryAll" : "query";
    let page = await this.get<QueryPage>(`${this.base()}/${endpoint}?q=${encodeURIComponent(soql)}`, "Salesforce query");
    yield page.records.map(stripAttributes);
    while (!page.done && page.nextRecordsUrl) {
      page = await this.get<QueryPage>(page.nextRecordsUrl, "Salesforce query (next page)");
      yield page.records.map(stripAttributes);
    }
  }

  async queryAll(soql: string, includeDeleted = false): Promise<SalesforceRecord[]> {
    const out: SalesforceRecord[] = [];
    for await (const page of this.queryPages(soql, includeDeleted)) out.push(...page);
    return out;
  }

  async count(soql: string): Promise<number> {
    const page = await this.get<QueryPage>(`${this.base()}/query?q=${encodeURIComponent(soql)}`, "Salesforce count");
    return page.totalSize;
  }

  async describe(objectName: string): Promise<ObjectDescribe> {
    return this.get<ObjectDescribe>(`${this.base()}/sobjects/${encodeURIComponent(objectName)}/describe`, `Describe ${objectName}`);
  }

  async listObjects(): Promise<{ name: string; label: string; custom: boolean; queryable: boolean }[]> {
    const j = await this.get<{ sobjects: { name: string; label: string; custom: boolean; queryable: boolean }[] }>(`${this.base()}/sobjects`, "List objects");
    return j.sobjects;
  }

  async limits(): Promise<Record<string, { Max: number; Remaining: number }>> {
    return this.get(`${this.base()}/limits`, "Salesforce limits");
  }
}

function stripAttributes(r: SalesforceRecord): SalesforceRecord {
  const out: SalesforceRecord = { Id: r.Id };
  for (const [k, v] of Object.entries(r)) {
    if (k === "attributes") continue;
    out[k] = v && typeof v === "object" && !Array.isArray(v) && "attributes" in (v as object) ? stripAttributes(v as SalesforceRecord) : v;
  }
  return out;
}

