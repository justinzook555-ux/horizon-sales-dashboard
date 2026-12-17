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
  it("are six random digits, never an obvious one like 123456 or 111111", async () => {
    const { generateRepPasscode, isObviousCode } = await import("@/lib/auth/passcode");
    const codes = Array.from({ length: 2000 }, () => generateRepPasscode());
    for (const c of codes) {
      expect(c).toMatch(/^\d{6}$/);
      expect(isObviousCode(c)).toBe(false);
    }
    expect(new Set(codes).size).toBeGreaterThan(1990);
    // Every digit turns up in every position.
    for (let pos = 0; pos < 6; pos++) expect(new Set(codes.map((c) => c[pos])).size).toBe(10);
    for (const bad of ["000000", "999999", "123456", "234567", "567890", "654321", "098765", "012345"]) expect(isObviousCode(bad)).toBe(true);
    for (const ok of ["482913", "120456", "135790"]) expect(isObviousCode(ok)).toBe(false);
  });

  it("match six-digit codes typed with or without a space or dash", async () => {
    const { hashRepPasscode, matchRepPasscode, newSalt } = await import("@/lib/auth/passcode");
    const salt = newSalt();
    const entries = [{ repId: "005A00000000001AAA", salt, hash: await hashRepPasscode("482913", salt) }];
    expect(await matchRepPasscode("482913", entries)).toBe("005A00000000001AAA");
    expect(await matchRepPasscode("482 913", entries)).toBe("005A00000000001AAA");
    expect(await matchRepPasscode("482-913", entries)).toBe("005A00000000001AAA");
    expect(await matchRepPasscode("482914", entries)).toBeNull();
    expect(await matchRepPasscode("48291", entries)).toBeNull();
  });

  // Letter codes made before passcodes became numbers keep working until they are reset.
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

describe("wrong personal-passcode tries", () => {
  type Code = { repId: string; salt: string; hash: string; version: number; setAt: string; setBy: string };
  async function fakeRepo(opts: { counterFails?: boolean } = {}) {
    const { hashRepPasscode, newSalt } = await import("@/lib/auth/passcode");
    const salt = newSalt();
    const codes: Code[] = [{ repId: "005A00000000001AAA", salt, hash: await hashRepPasscode("482913", salt), version: 7, setAt: "", setBy: "admin" }];
    const reps = [{ id: "005A00000000001AAA", name: "Pat Rep", active: true, excluded: false }];
    const repo = {
      tries: 0,
      async signInTry(delta: 1 | -1) {
        if (opts.counterFails) throw new Error("function sign_in_try does not exist");
        repo.tries = Math.max(0, repo.tries + delta);
        return repo.tries;
      },
      getRepPasscodes: async () => codes,
      getReps: async () => reps,
    };
    return repo as typeof repo & Parameters<typeof import("@/lib/auth/personal-sign-in").checkPersonalPasscode>[1];
  }

  it("let the right passcode in without using up a try", async () => {
    const { checkPersonalPasscode } = await import("@/lib/auth/personal-sign-in");
    const repo = await fakeRepo();
    expect(await checkPersonalPasscode("482 913", repo)).toEqual({ kind: "ok", repId: "005A00000000001AAA", version: 7 });
    expect(repo.tries).toBe(0);
  });

  it("pause personal passcodes after 10 wrong tries, even for the right one", async () => {
    const { checkPersonalPasscode, PERSONAL_TRIES_PER_HOUR } = await import("@/lib/auth/personal-sign-in");
    expect(PERSONAL_TRIES_PER_HOUR).toBe(10);
    const repo = await fakeRepo();
    for (let i = 0; i < 10; i++) expect((await checkPersonalPasscode(String(100000 + i), repo)).kind).toBe("wrong");
    expect((await checkPersonalPasscode("100010", repo)).kind).toBe("paused");
    expect((await checkPersonalPasscode("482913", repo)).kind).toBe("paused");
  });

  it("count tries sent all at once", async () => {
    const { checkPersonalPasscode } = await import("@/lib/auth/personal-sign-in");
    const repo = await fakeRepo();
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => checkPersonalPasscode(String(200000 + i), repo)));
    expect(results.filter((r) => r.kind === "wrong")).toHaveLength(10);
    expect(results.filter((r) => r.kind === "paused")).toHaveLength(30);
  });

  it("stay closed if the try counter can't be reached", async () => {
    const { checkPersonalPasscode } = await import("@/lib/auth/personal-sign-in");
    expect((await checkPersonalPasscode("482913", await fakeRepo({ counterFails: true }))).kind).toBe("unavailable");
  });
});
