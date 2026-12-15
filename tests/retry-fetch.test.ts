import { describe, expect, it } from "vitest";
import { withReadRetries } from "@/lib/supabase/retry-fetch";

/**
 * One slow moment on the database used to fail every page that was waiting
 * for the same load (the repeated "server error" on several pages). Reads now
 * retry the "busy, try again" answers; writes are never repeated.
 */

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const TIMEOUT = () => json(500, { code: "57014", message: "canceling statement due to statement timeout" });
const OK = () => json(200, [{ id: "a" }]);

function scripted(answers: (() => Response)[]) {
  const calls: string[] = [];
  const inits: (RequestInit | undefined)[] = [];
  const f = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(init?.method ?? "GET");
    inits.push(init);
    const next = answers.shift();
    if (!next) throw new Error("no more answers");
    return next();
  }) as typeof fetch;
  return { f, calls, inits };
}
const noWait = async () => undefined;

describe("read retries", () => {
  it("retries a read cut off by the database's time limit, then returns the answer", async () => {
    const { f, calls } = scripted([TIMEOUT, OK]);
    const res = await withReadRetries(f, [700, 2000], noWait)("https://db/x", { method: "GET" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ id: "a" }]);
    expect(calls).toHaveLength(2);
  });

  it("sends each retry as a new request, so it isn't answered from Next.js's per-page reuse", async () => {
    const { f, inits } = scripted([TIMEOUT, TIMEOUT, OK]);
    await withReadRetries(f, [1, 1], noWait)("https://db/x", { method: "GET", headers: { apikey: "k" } });
    expect(inits).toHaveLength(3);
    expect(new Headers(inits[0]?.headers).get("X-Retry-Count")).toBeNull();
    expect(new Headers(inits[1]?.headers).get("X-Retry-Count")).toBe("1");
    expect(new Headers(inits[2]?.headers).get("X-Retry-Count")).toBe("2");
    expect(new Headers(inits[2]?.headers).get("apikey")).toBe("k");
    expect(inits[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(inits[1]?.signal).not.toBe(inits[2]?.signal);
  });

  it("tries at most three times, then hands back the last answer", async () => {
    const { f, calls } = scripted([() => json(504, {}), () => json(504, {}), () => json(504, { code: "PGRST003" }), OK]);
    const res = await withReadRetries(f, [700, 2000], noWait)("https://db/x");
    expect(res.status).toBe(504);
    expect(calls).toHaveLength(3);
  });

  it("retries gateway timeouts, rate limits and a full connection pool", async () => {
    for (const busy of [() => json(502, {}), () => json(429, {}), () => json(524, {}), () => json(500, { code: "53300" }), () => json(500, { code: "PGRST003" })]) {
      const { f, calls } = scripted([busy, OK]);
      expect((await withReadRetries(f, [1], noWait)("https://db/x")).status).toBe(200);
      expect(calls).toHaveLength(2);
    }
  });

  it("does not retry real errors (bad query, missing table, not allowed)", async () => {
    for (const bad of [() => json(400, { code: "PGRST100" }), () => json(404, { code: "42P01" }), () => json(401, {}), () => json(500, { code: "42703" })]) {
      const { f, calls } = scripted([bad, OK]);
      const res = await withReadRetries(f, [1], noWait)("https://db/x");
      expect(res.status).not.toBe(200);
      expect(calls).toHaveLength(1);
    }
  });

  it("never repeats a write", async () => {
    for (const method of ["POST", "PATCH", "DELETE", "PUT"]) {
      const { f, calls } = scripted([TIMEOUT, OK]);
      const res = await withReadRetries(f, [1], noWait)("https://db/x", { method });
      expect(res.status).toBe(500);
      expect(calls).toEqual([method]);
    }
  });
});
