/**
 * fetch with retries for the external APIs. Retries network errors,
 * 429 (rate limited) and 5xx responses with exponential backoff and jitter,
 * honouring Retry-After when the server sends it. Other errors are returned
 * to the caller unchanged.
 */

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export interface RetryOptions {
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** For tests. */
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function retryAfterMs(res: Response): number | null {
  const h = res.headers.get("retry-after");
  if (!h) return null;
  const secs = Number(h);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(h);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

export async function fetchWithRetry(url: string, init: RequestInit, opts: RetryOptions = {}): Promise<Response> {
  const retries = opts.retries ?? 4;
  const base = opts.baseDelayMs ?? 500;
  const max = opts.maxDelayMs ?? 20_000;
  const sleep = opts.sleep ?? defaultSleep;
  const f = opts.fetchImpl ?? fetch;

  let lastError: unknown = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await f(url, { ...init, signal: AbortSignal.timeout(60_000) });
      if (res.status !== 429 && res.status < 500) return res;
      lastError = new HttpError(`HTTP ${res.status}`, res.status, await res.text().catch(() => ""));
      if (attempt === retries) break;
      const wait = retryAfterMs(res) ?? Math.min(max, base * 2 ** attempt) * (0.5 + Math.random() / 2);
      await sleep(Math.min(wait, max));
    } catch (e) {
      lastError = e;
      if (attempt === retries) break;
      await sleep(Math.min(max, base * 2 ** attempt) * (0.5 + Math.random() / 2));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** Short, safe description of a failed response (never includes headers or tokens). */
export async function describeFailure(res: Response, what: string): Promise<HttpError> {
  const body = await res.text().catch(() => "");
  let detail = body.slice(0, 300);
  try {
    const j = JSON.parse(body) as unknown;
    if (Array.isArray(j) && j[0] && typeof j[0] === "object") {
      const e = j[0] as { errorCode?: string; message?: string };
      detail = [e.errorCode, e.message].filter(Boolean).join(": ");
    } else if (j && typeof j === "object") {
      const e = j as { error?: string; error_description?: string; Fault?: { Error?: { Message?: string; Detail?: string }[] } };
      detail = e.Fault?.Error?.[0] ? `${e.Fault.Error[0].Message ?? ""} ${e.Fault.Error[0].Detail ?? ""}`.trim() : [e.error, e.error_description].filter(Boolean).join(": ") || detail;
    }
  } catch {
    // not JSON
  }
  return new HttpError(`${what} failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`, res.status, body);
}
