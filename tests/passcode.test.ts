import { describe, expect, it } from "vitest";
import { accessCookieValue, matchPasscode, passcodeProblem, passcodeSettings, verifyAccessCookie } from "@/lib/auth/passcode";

const settings = passcodeSettings({ TEAM_PASSCODE: "blue barn sunrise", ADMIN_PASSCODE: "red silo midnight" });

describe("passcode settings", () => {
  it("are ready when both are set, long enough and different", () => {
    expect(passcodeProblem(settings)).toBeNull();
  });

  it("explain what's missing or wrong", () => {
    expect(passcodeProblem(passcodeSettings({}))).toMatch(/both need to be set/);
    expect(passcodeProblem(passcodeSettings({ TEAM_PASSCODE: "blue barn sunrise", ADMIN_PASSCODE: " " }))).toMatch(/both need to be set/);
    expect(passcodeProblem(passcodeSettings({ TEAM_PASSCODE: "short", ADMIN_PASSCODE: "red silo midnight" }))).toMatch(/at least 8/);
    expect(passcodeProblem(passcodeSettings({ TEAM_PASSCODE: "same passcode", ADMIN_PASSCODE: "same passcode" }))).toMatch(/different/);
  });
});

describe("typing a passcode", () => {
  it("opens team or admin access", () => {
    expect(matchPasscode("blue barn sunrise", settings)).toBe("team");
    expect(matchPasscode("red silo midnight", settings)).toBe("admin");
  });

  it("ignores spaces around it but is otherwise exact", () => {
    expect(matchPasscode("  blue barn sunrise ", settings)).toBe("team");
    expect(matchPasscode("Blue Barn Sunrise", settings)).toBeNull();
    expect(matchPasscode("blue barn sunris", settings)).toBeNull();
    expect(matchPasscode("", settings)).toBeNull();
  });

  it("opens nothing until the passcodes are set up properly", () => {
    const same = passcodeSettings({ TEAM_PASSCODE: "same passcode", ADMIN_PASSCODE: "same passcode" });
    expect(matchPasscode("same passcode", same)).toBeNull();
  });
});

describe("the remembered-device cookie", () => {
  it("grants the level it was issued for", async () => {
    const team = await accessCookieValue("team", settings);
    const admin = await accessCookieValue("admin", settings);
    expect(await verifyAccessCookie(team, settings)).toBe("team");
    expect(await verifyAccessCookie(admin, settings)).toBe("admin");
  });

  it("doesn't contain the passcode", async () => {
    const team = (await accessCookieValue("team", settings))!;
    expect(team).not.toContain("blue");
    expect(team.startsWith("team.")).toBe(true);
  });

  it("can't be upgraded from team to admin by editing it", async () => {
    const team = (await accessCookieValue("team", settings))!;
    const forged = "admin" + team.slice("team".length);
    expect(await verifyAccessCookie(forged, settings)).toBeNull();
  });

  it("stops working when that passcode changes, and only that one", async () => {
    const team = await accessCookieValue("team", settings);
    const admin = await accessCookieValue("admin", settings);
    const changed = passcodeSettings({ TEAM_PASSCODE: "green field noon", ADMIN_PASSCODE: "red silo midnight" });
    expect(await verifyAccessCookie(team, changed)).toBeNull();
    expect(await verifyAccessCookie(admin, changed)).toBe("admin");
  });

  it("rejects junk and missing values", async () => {
    for (const v of [undefined, null, "", "team", "team.", "admin.abc", "owner.abc", "."]) {
      expect(await verifyAccessCookie(v, settings)).toBeNull();
    }
  });

  it("is refused while the passcodes aren't set up", async () => {
    const team = await accessCookieValue("team", settings);
    expect(await verifyAccessCookie(team, passcodeSettings({}))).toBeNull();
    expect(await accessCookieValue("team", passcodeSettings({}))).toBeNull();
  });
});

describe("personal passcodes", () => {
  it("are easy to type and different every time", async () => {
    const { generateRepPasscode } = await import("@/lib/auth/passcode");
    const codes = new Set(Array.from({ length: 200 }, () => generateRepPasscode()));
    expect(codes.size).toBe(200);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{3}-[a-z2-9]{3}-[a-z2-9]{3}$/);
  });

  it("are stored only as a salted hash and match the right salesperson, ignoring capitals, spaces and dashes", async () => {
    const { hashRepPasscode, matchRepPasscode, newSalt } = await import("@/lib/auth/passcode");
    const a = { repId: "005A00000000001AAA", salt: newSalt(), code: "k7m-q4x-9tp" };
    const b = { repId: "005A00000000002AAA", salt: newSalt(), code: "h3n-w8r-2cd" };
    const entries = await Promise.all([a, b].map(async (x) => ({ repId: x.repId, salt: x.salt, hash: await hashRepPasscode(x.code, x.salt) })));
    expect(entries[0].hash).not.toContain("k7m");
    expect(await hashRepPasscode(a.code, newSalt())).not.toBe(entries[0].hash);
    expect(await matchRepPasscode("k7m-q4x-9tp", entries)).toBe(a.repId);
    expect(await matchRepPasscode(" K7M Q4X 9TP ", entries)).toBe(a.repId);
    expect(await matchRepPasscode("h3nw8r2cd", entries)).toBe(b.repId);
    expect(await matchRepPasscode("k7m-q4x-9tq", entries)).toBeNull();
    expect(await matchRepPasscode("", entries)).toBeNull();
    expect(await matchRepPasscode("k7m", entries)).toBeNull();
  });

  it("give a cookie that names the salesperson and can't be edited to name someone else", async () => {
    const { readRepCookie, repCookieValue } = await import("@/lib/auth/passcode");
    const v = (await repCookieValue("005A00000000001AAA", 3, settings))!;
    expect(await verifyAccessCookie(v, settings)).toBe("rep");
    expect(await readRepCookie(v, settings)).toEqual({ repId: "005A00000000001AAA", version: 3 });
    const forged = v.replace("005A00000000001AAA", "005A00000000002AAA");
    expect(await readRepCookie(forged, settings)).toBeNull();
    expect(await verifyAccessCookie(forged, settings)).toBeNull();
    const bumped = v.replace(".3.", ".4.");
    expect(await readRepCookie(bumped, settings)).toBeNull();
    // A salesperson's cookie never opens admin or team access.
    expect(await verifyAccessCookie(v.replace(/^rep\./, "admin."), settings)).toBeNull();
  });

  it("stop working when the admin passcode changes", async () => {
    const { readRepCookie, repCookieValue } = await import("@/lib/auth/passcode");
    const v = (await repCookieValue("005A00000000001AAA", 1, settings))!;
    const changed = passcodeSettings({ TEAM_PASSCODE: "blue barn sunrise", ADMIN_PASSCODE: "new admin words" });
    expect(await readRepCookie(v, changed)).toBeNull();
    expect(await verifyAccessCookie(v, changed)).toBeNull();
  });
});
