import { Suspense } from "react";
import { DemoBanner } from "@/components/shell/demo-banner";
import { Sidebar, type NavItem } from "@/components/shell/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { canExport, isAdmin, isManager, type Viewer } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { ConfigurationError, getRepository } from "@/lib/data";
import { pendingReviewCount } from "@/lib/services/checklist";

export const dynamic = "force-dynamic";

const ROLE_LABEL: Record<Viewer["role"], string> = {
  admin: "Administrator",
  management: "Management",
  rep: "Sales representative",
};

function navFor(v: Viewer, reviews = 0): NavItem[] {
  const items: NavItem[] = [{ href: "/", label: "Team Dashboard", icon: "dashboard" }];
  if (isManager(v)) items.push({ href: "/reps", label: "Sales Representatives", icon: "reps" });
  else if (v.repId) items.push({ href: `/reps/${v.repId}`, label: "My Dashboard", icon: "reps" });
  items.push({ href: "/leaderboard", label: "Leaderboard", icon: "leaderboard" });
  items.push({ href: "/action-center", label: "Action Center", icon: "actions", ...(reviews > 0 ? { badge: reviews, badgeLabel: `${reviews} waiting for your review` } : {}) });
  if (canExport(v)) items.push({ href: "/reports", label: "Reports", icon: "reports" });
  if (isManager(v)) items.push({ href: "/settings", label: "Settings", icon: "settings" });
  return items;
}

/** The menu, with the administrator's review count; streamed on its own so it never holds up the page. */
async function Menu({ viewer, user, canSignOut }: { viewer: Viewer; user: { name: string; roleLabel: string }; canSignOut: boolean }) {
  const reviews = await pendingReviewCount(viewer);
  return <Sidebar items={navFor(viewer, reviews)} user={user} canSignOut={canSignOut} />;
}

function SetupRequired({ message }: { message: string }) {
  return (
    <main className="mx-auto max-w-xl px-6 py-24">
      <h1 className="text-xl font-semibold">Setup needed</h1>
      <p className="mt-2 text-sm text-ink-2">{message}</p>
      <p className="mt-2 text-sm text-ink-2">See docs/SETUP.md for the step-by-step configuration guide.</p>
    </main>
  );
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  let repoMode: "demo" | "live";
  try {
    repoMode = getRepository().mode;
  } catch (e) {
    if (e instanceof ConfigurationError) return <SetupRequired message={e.message} />;
    throw e;
  }
  const viewer = await requireViewer();
  const isDemo = repoMode === "demo";
  // Live: access is by passcode; a personal passcode names the salesperson.
  const roleLabel = isDemo
    ? ROLE_LABEL[viewer.role]
    : isAdmin(viewer)
      ? "Admin passcode"
      : viewer.repId
        ? "Personal passcode"
        : "Team passcode";
  const demoUsers = isDemo
    ? (await getRepository().listUsers())
        .filter((u) => u.active)
        .map((u) => ({ id: u.id, label: `${u.name} (${ROLE_LABEL[u.role]})` }))
    : [];

  return (
    <TooltipProvider delayDuration={200}>
      <Suspense fallback={<div className="fixed inset-y-0 left-0 hidden w-60 bg-navy md:block" />}>
        <Menu viewer={viewer} user={{ name: viewer.name, roleLabel }} canSignOut={!isDemo} />
      </Suspense>
      <div className="min-h-screen md:pl-60 print:pl-0">
        {isDemo && <DemoBanner users={demoUsers} current={viewer.userId} />}
        <main className="print-full mx-auto max-w-[1480px] px-4 py-5 sm:px-8 sm:py-7">{children}</main>
        <footer className="no-print mx-auto max-w-[1480px] px-4 pb-8 text-[11px] text-ink-3 sm:px-8">
          Read-only reporting. This dashboard never changes Salesforce records or contacts customers.
          {isAdmin(viewer) ? " Opened with the administrator passcode." : ""}
        </footer>
      </div>
    </TooltipProvider>
  );
}
