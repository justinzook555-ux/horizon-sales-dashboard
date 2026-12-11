"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ACCESS_COOKIE, ACCESS_MAX_AGE_SECONDS, accessCookieValue, matchPasscode, passcodeProblem, passcodeSettings } from "@/lib/auth/passcode";
import { env, supabaseConfigured } from "@/lib/env";

/** Only same-site paths are allowed as the destination after the passcode. */
function safeNext(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return "/";
  return raw;
}

export async function enterPasscodeAction(form: FormData) {
  if (env.dataMode !== "live") redirect("/");
  const settings = passcodeSettings();
  if (!supabaseConfigured() || passcodeProblem(settings)) redirect("/login");
  const next = safeNext(String(form.get("next") ?? ""));

  const level = matchPasscode(String(form.get("passcode") ?? ""), settings);
  if (!level) {
    // Slows down anyone trying passcodes one after another.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    redirect(`/login?error=wrong${next === "/" ? "" : `&next=${encodeURIComponent(next)}`}`);
  }

  const value = await accessCookieValue(level, settings);
  if (!value) redirect("/login");
  (await cookies()).set(ACCESS_COOKIE, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: ACCESS_MAX_AGE_SECONDS,
  });
  redirect(next);
}
