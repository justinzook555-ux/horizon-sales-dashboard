// Retries brief database hiccups on reads, so one slow moment on Supabase
// doesn't turn into an error page. No database client in here, so it can be
// tested on its own.
//
// The Supabase client already retries 503/520 answers and dropped
// connections on reads. This covers the rest of the "try again shortly"
// answers: a query cut off by the database's time limit, a full connection
// pool, and the gateway timeouts in front of the database. Only reads (GET
// and HEAD) are retried; anything that writes is sent once, as before.

/** HTTP answers that mean "busy, try again" (gateway timeouts, rate limit). */
const TRANSIENT_STATUSES = new Set([408, 429, 502, 504, 521, 522, 523, 524, 544]);

/** Database error codes (sent with HTTP 500) that clear up on their own. */
const TRANSIENT_DB_CODES = new Set([
  "57014", // statement timeout
  "53300", // too many connections
  "53400", // configuration limit exceeded
  "57P01", // admin shutdown (restart)
  "57P03", // cannot connect now
  "08000", "08001", "08003", "08006", // connection problems
  "40001", // serialization failure
  "40P01", // deadlock
  "PGRST000", "PGRST001", "PGRST003", // data API could not reach the database
]);

/** Waits before the second and third tries. */
export const RETRY_DELAYS_MS = [700, 2_000];

export async function isTransientAnswer(res: Response): Promise<boolean> {
  if (TRANSIENT_STATUSES.has(res.status)) return true;
  if (res.status !== 500) return false;
  try {
    const body = (await res.clone().json()) as { code?: unknown } | null;
    return TRANSIENT_DB_CODES.has(String(body?.code ?? ""));
  } catch {
    return false;
  }
}

/**
 * A retry must reach the database again. While a page is being rendered,
 * Next.js hands back the earlier answer to an identical read instead of
 * sending it, so each retry carries its own attempt number (as the Supabase
 * client does for its own retries) and its own cancel signal, which also
 * opts it out of that reuse.
 */
function retryInit(init: RequestInit | undefined, attempt: number): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set("X-Retry-Count", String(attempt));
  return { ...init, headers, signal: init?.signal ?? new AbortController().signal };
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A fetch that tries a read up to three times while the answer is "busy". */
export function withReadRetries(
  base: typeof fetch,
  delays: number[] = RETRY_DELAYS_MS,
  sleep: (ms: number) => Promise<void> = wait,
): typeof fetch {
  return async (input, init) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method !== "GET" && method !== "HEAD") return base(input, init);
    for (let attempt = 0; ; attempt++) {
      const res = await base(input, attempt === 0 ? init : retryInit(init, attempt));
      if (attempt >= delays.length || init?.signal?.aborted || !(await isTransientAnswer(res))) return res;
      await res.body?.cancel().catch(() => undefined);
      // A little jitter so several servers don't all retry at the same moment.
      await sleep(Math.round(delays[attempt] * (0.8 + Math.random() * 0.4)));
    }
  };
}
