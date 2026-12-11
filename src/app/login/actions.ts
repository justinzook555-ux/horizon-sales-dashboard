"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { env, supabaseConfigured } from "@/lib/env";
import { createSupabaseUserClient } from "@/lib/supabase/server";

/** Only same-site paths are allowed as the post-sign-in destination. */
function safeNext(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return "/";
  return raw;
}

export async function sendLinkAction(form: FormData) {
  if (env.dataMode !== "live") redirect("/");
  if (!supabaseConfigured()) redirect("/login");
  const email = z.string().trim().toLowerCase().email().safeParse(form.get("email"));
  if (!email.success) redirect("/login?error=Enter%20a%20valid%20email%20address.");
  const next = safeNext(String(form.get("next") ?? ""));
  const base = env.appUrl()?.replace(/\/$/, "");
  if (!base) redirect("/login?error=APP_URL%20is%20not%20set%2C%20so%20sign-in%20links%20can%E2%80%99t%20be%20sent.");
  const supabase = await createSupabaseUserClient();
  // shouldCreateUser: false — only people an administrator added can sign in.
  await supabase.auth.signInWithOtp({
    email: email.data,
    options: { shouldCreateUser: false, emailRedirectTo: `${base}/auth/callback?next=${encodeURIComponent(next)}` },
  });
  // Same message whether or not the address has access (no account probing).
  redirect("/login?sent=1");
}
