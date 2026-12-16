import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getRepository } from "@/lib/data";
import { env } from "@/lib/env";
import { ACCESS_COOKIE, passcodeSettings, readRepCookie, verifyAccessCookie } from "./passcode";
import type { Viewer } from "./permissions";

export const DEMO_USER_COOKIE = "hz_demo_user";

/** Team passcode: every page and every rep; can't change settings. */
export const TEAM_VIEWER: Viewer = { userId: "team", email: null, name: "Sales team", role: "management", repId: null };
/** Admin passcode: everything, including settings, connections and syncs. */
export const ADMIN_VIEWER: Viewer = { userId: "admin", email: null, name: "Administrator", role: "admin", repId: null };

/**
 * Personal passcodes and the roster, read at most once a minute per server:
 * enough to notice a reset or removed passcode quickly without slowing pages.
 */
let people: { at: number; data: Promise<{ versions: Map<string, number>; names: Map<string, { name: string; active: boolean }> }> } | null = null;

function currentPeople() {
  if (!people || Date.now() - people.at > 60_000) {
    const repo = getRepository();
    const data = Promise.all([repo.getRepPasscodes(), repo.getReps()]).then(([codes, reps]) => ({
      versions: new Map(codes.map((c) => [c.repId, c.version])),
      names: new Map(reps.map((r) => [r.id, { name: r.name, active: r.active && !r.excluded }])),
    }));
    people = { at: Date.now(), data };
    data.catch(() => (people = null));
  }
  return people.data;
}

/** Forget the cached passcodes after one changes. */
export function forgetPersonalPasscodes() {
  people = null;
}

/**
 * Who is looking at the page.
 *
 * Live mode: decided by the passcode cookie (see ./passcode.ts). The shared
 * passcodes are "Administrator" and "Sales team"; a personal passcode names
 * the salesperson, for the Action Center checklist.
 *
 * Demo mode: a cookie chooses one of the demonstration users so each
 * permission level can be previewed. Demo mode never shows real data.
 */
export const getViewer = cache(async (): Promise<Viewer | null> => {
  if (env.dataMode !== "live") {
    const store = await cookies();
    const wanted = store.get(DEMO_USER_COOKIE)?.value ?? "demo-admin";
    const users = await getRepository().listUsers();
    const u = users.find((x) => x.id === wanted) ?? users[0];
    return { userId: u.id, email: u.email, name: u.name, role: u.role, repId: u.repId };
  }

  getRepository(); // throws a ConfigurationError naming the missing settings
  const store = await cookies();
  const cookie = store.get(ACCESS_COOKIE)?.value;
  const settings = passcodeSettings();
  const level = await verifyAccessCookie(cookie, settings);
  if (level === "admin") return ADMIN_VIEWER;
  if (level === "team") return TEAM_VIEWER;
  if (level === "rep") {
    // A salesperson's personal passcode: they see what the team passcode
    // sees (every page and every rep), and the Action Center knows it's them.
    const who = await readRepCookie(cookie, settings);
    const { versions, names } = await currentPeople();
    const rep = who ? names.get(who.repId) : undefined;
    if (!who || !rep?.active || versions.get(who.repId) !== who.version) return null;
    return { userId: `rep:${who.repId}`, email: null, name: rep.name, role: "management", repId: who.repId };
  }
  return null;
});

export async function requireViewer(): Promise<Viewer> {
  const v = await getViewer();
  if (!v) redirect("/login");
  return v;
}
