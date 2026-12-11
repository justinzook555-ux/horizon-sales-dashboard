import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getRepository } from "@/lib/data";
import { env } from "@/lib/env";
import { ACCESS_COOKIE, passcodeSettings, verifyAccessCookie } from "./passcode";
import type { Viewer } from "./permissions";

export const DEMO_USER_COOKIE = "hz_demo_user";

/** Team passcode: every page and every rep; can't change settings. */
export const TEAM_VIEWER: Viewer = { userId: "team", email: null, name: "Sales team", role: "management", repId: null };
/** Admin passcode: everything, including settings, connections and syncs. */
export const ADMIN_VIEWER: Viewer = { userId: "admin", email: null, name: "Administrator", role: "admin", repId: null };

/**
 * Who is looking at the page.
 *
 * Live mode: decided by the passcode cookie (see ./passcode.ts). There are
 * no individual logins, so the change log records "Administrator" rather
 * than a person's name.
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
  const level = await verifyAccessCookie(store.get(ACCESS_COOKIE)?.value, passcodeSettings());
  if (level === "admin") return ADMIN_VIEWER;
  if (level === "team") return TEAM_VIEWER;
  return null;
});

export async function requireViewer(): Promise<Viewer> {
  const v = await getViewer();
  if (!v) redirect("/login");
  return v;
}
