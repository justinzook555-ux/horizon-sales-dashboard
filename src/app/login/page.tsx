import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { env, supabaseConfigured } from "@/lib/env";
import { sendLinkAction } from "./actions";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  if (env.dataMode !== "live") redirect("/");
  const sp = await searchParams;
  if (!supabaseConfigured()) {
    return (
      <main className="mx-auto max-w-xl px-6 py-24">
        <h1 className="text-xl font-semibold">Setup needed</h1>
        <p className="mt-2 text-sm text-ink-2">
          Sign-in isn&apos;t available yet because the Supabase settings are missing. See docs/SETUP.md for the step-by-step guide.
        </p>
      </main>
    );
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-page px-4">
      <div className="w-full max-w-sm rounded-lg border border-line bg-surface p-7">
        <p className="text-[13px] font-semibold uppercase tracking-wide text-brand">Horizon Structures</p>
        <h1 className="mt-1 text-[20px] font-semibold">Sales Performance</h1>
        {sp.sent ? (
          <p role="status" className="mt-4 text-[14px] text-ink-2">
            If that address has access, a sign-in link is on its way. It works once and expires after a short time. You can close this tab.
          </p>
        ) : (
          <form action={sendLinkAction} className="mt-5 space-y-3">
            <input type="hidden" name="next" value={sp.next ?? ""} />
            <label className="block space-y-1">
              <span className="text-[13px] font-medium text-ink-2">Work email</span>
              <Input type="email" name="email" required autoComplete="email" autoFocus />
            </label>
            <Button type="submit" className="w-full">
              Email me a sign-in link
            </Button>
            {sp.error && (
              <p role="alert" className="text-[13px] text-bad-ink">
                {sp.error}
              </p>
            )}
            <p className="text-[12px] text-ink-3">No password needed. Ask an administrator if you need access.</p>
          </form>
        )}
      </div>
    </main>
  );
}
