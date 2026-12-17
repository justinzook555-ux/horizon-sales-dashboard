import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { WARM_HEADER, WARM_PATH, isWarmKey, warmKey } from "@/lib/auth/warm-key";
import { proxy } from "@/proxy";

/**
 * The page server's wake-up call: only the sync's server, which knows the
 * administrator passcode, can make the page server load new records. It
 * shows no data to anyone.
 */

const settings = { team: "team passcode 1", admin: "admin passcode 2" };

describe("the wake-up call's key", () => {
  it("is accepted only when made with the administrator passcode", async () => {
    const key = await warmKey(settings);
    expect(key).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(await isWarmKey(key, settings)).toBe(true);
    expect(await isWarmKey(key, { ...settings, admin: "another admin code" })).toBe(false);
    expect(await isWarmKey(key!.slice(0, -1) + (key!.endsWith("A") ? "B" : "A"), settings)).toBe(false);
    expect(await isWarmKey(null, settings)).toBe(false);
    expect(await isWarmKey("", settings)).toBe(false);
  });

  it("doesn't exist while the passcodes aren't set up", async () => {
    expect(await warmKey({ team: undefined, admin: undefined } as never)).toBeNull();
    expect(await isWarmKey("anything", { team: undefined, admin: undefined } as never)).toBe(false);
  });

  it("is different from the TV link and the sign-in cookie (its own purpose)", async () => {
    const { tvKey } = await import("@/lib/auth/tv-link");
    expect(await tvKey(1, settings)).not.toContain((await warmKey(settings))!);
  });
});

describe("the proxy and the wake-up address", () => {
  const env = process.env;
  const run = async (path: string, headers: Record<string, string> = {}) => {
    process.env = { ...env, DATA_MODE: "live", TEAM_PASSCODE: settings.team, ADMIN_PASSCODE: settings.admin };
    try {
      return await proxy(new NextRequest(new URL(path, "https://dash.example"), { headers }));
    } finally {
      process.env = env;
    }
  };

  it("lets the wake-up address through to the page, which checks the key itself", async () => {
    const res = await run(WARM_PATH);
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("opens nothing else without signing in", async () => {
    expect((await run("/warmer")).status).toBe(307);
    expect((await run("/", { [WARM_HEADER]: (await warmKey(settings))! })).status).toBe(307);
    expect((await run("/api/reports", { [WARM_HEADER]: (await warmKey(settings))! })).status).toBe(401);
  });
});
