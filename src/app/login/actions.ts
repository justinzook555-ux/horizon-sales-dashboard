"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  ACCESS_COOKIE,
  ACCESS_MAX_AGE_SECONDS,
  accessCookieValue,
  matchPasscode,
  matchRepPasscode,
  passcodeProblem,
  passcodeSettings,
  repCookieValue,
} from "@/lib/auth/passcode";
import { getRepository } from "@/lib/data";
import { env, supabaseConfigured } from "@/lib/env";

/** A salesperson's personal passcode: the cookie that names them, or null. */
async function personalCookie(typed: string, settings: ReturnType<typeof passcodeSettings>): Promise<string | null> {
  const repo = getRepository();
  const [codes, reps] = await Promise.all([repo.getRepPasscodes(), repo.getReps()]);
  const repId = await matchRepPasscode(typed, codes);
  const rep = reps.find((r) => r.id === repId);
  const code = codes.find((c) => c.repId === repId);
  if (!rep || !code || !rep.active || rep.excluded) return null;
  return repCookieValue(rep.id, code.version, settings);
}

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

  const typed = String(form.get("passcode") ?? "");
  const level = matchPasscode(typed, settings);
  const value = level ? await accessCookieValue(level, settings) : await personalCookie(typed, settings);
  if (!value) {
    // Slows down anyone trying passcodes one after another.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    redirect(`/login?error=wrong${next === "/" ? "" : `&next=${encodeURIComponent(next)}`}`);
  }
  (await cookies()).set(ACCESS_COOKIE, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: ACCESS_MAX_AGE_SECONDS,
  });
  redirect(next);
}
