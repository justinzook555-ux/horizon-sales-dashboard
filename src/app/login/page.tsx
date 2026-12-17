import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { passcodeProblem, passcodeSettings } from "@/lib/auth/passcode";
import { env, supabaseConfigured } from "@/lib/env";
import { enterPasscodeAction } from "./actions";

export const metadata: Metadata = { title: "Enter passcode" };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  if (env.dataMode !== "live") redirect("/");
  const sp = await searchParams;
  const problem = !supabaseConfigured()
    ? "The Supabase database settings are missing."
    : passcodeProblem(passcodeSettings());
  if (problem) {
    return (
      <main className="mx-auto max-w-xl px-6 py-24">
        <h1 className="text-xl font-semibold">Setup needed</h1>
        <p className="mt-2 text-sm text-ink-2">The dashboard can&apos;t open yet. {problem}</p>
        <p className="mt-2 text-sm text-ink-2">See docs/SETUP.md for the step-by-step guide.</p>
      </main>
    );
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-page px-4">
      <div className="w-full max-w-sm rounded-lg border border-line bg-surface p-7">
        <p className="text-[13px] font-semibold uppercase tracking-wide text-brand">Horizon Structures</p>
        <h1 className="mt-1 text-[20px] font-semibold">Sales Performance</h1>
        <form action={enterPasscodeAction} className="mt-5 space-y-3">
          <input type="hidden" name="next" value={sp.next ?? ""} />
          <label className="block space-y-1">
            <span className="text-[13px] font-medium text-ink-2">Passcode</span>
            <Input type="password" name="passcode" required autoComplete="current-password" autoFocus />
          </label>
          <Button type="submit" className="w-full">
            Open dashboard
          </Button>
          {sp.error === "wrong" && (
            <p role="alert" className="text-[13px] text-bad-ink">
              That passcode isn&apos;t right. Check it and try again.
            </p>
          )}
          {sp.error === "paused" && (
            <p role="alert" className="text-[13px] text-bad-ink">
              Too many wrong passcodes were tried, so personal passcodes are paused for up to an hour. The team passcode still works.
            </p>
          )}
          {sp.error === "unavailable" && (
            <p role="alert" className="text-[13px] text-bad-ink">
              Personal passcodes can&apos;t be checked right now. Try again in a few minutes, or use the team passcode.
            </p>
          )}
          <p className="text-[12px] text-ink-3">
            Use the team passcode, or your personal passcode so the Action Center knows it&apos;s you. You only need to enter it once on this device.
          </p>
        </form>
      </div>
    </main>
  );
}
