import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getRepository } from "@/lib/data";
import { env } from "@/lib/env";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { createSupabaseUserClient } from "@/lib/supabase/server";
import type { Viewer } from "./permissions";

export const DEMO_USER_COOKIE = "hz_demo_user";

/**
 * Who is looking at the page.
 *
 * Live mode: the Supabase Auth session, matched to an active row in
 * app_users (which holds the role and linked Salesforce rep). A signed-in
 * person without an app_users row has no access.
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
  const supabase = await createSupabaseUserClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  const { data: row } = await supabaseAdmin().from("app_users").select("*").eq("id", data.user.id).maybeSingle();
  if (!row || !row.active) return null;
  return {
    userId: data.user.id,
    email: data.user.email ?? (row.email as string),
    name: (row.name as string) || data.user.email || "User",
    role: row.role as Viewer["role"],
    repId: (row.rep_id as string | null) ?? null,
  };
});

export async function requireViewer(): Promise<Viewer> {
  const v = await getViewer();
  if (!v) redirect("/login");
  return v;
}
