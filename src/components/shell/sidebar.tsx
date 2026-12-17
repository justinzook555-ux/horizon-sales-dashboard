"use client";

import { BarChart3, ClipboardList, FileText, LayoutDashboard, LogOut, Settings, Trophy, Users } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";

export interface NavItem {
  href: string;
  label: string;
  icon: "dashboard" | "reps" | "leaderboard" | "actions" | "reports" | "settings";
  /** A small count beside the label (the administrator's reviews waiting). */
  badge?: number;
  badgeLabel?: string;
}

function Badge({ item, className }: { item: NavItem; className?: string }) {
  if (!item.badge) return null;
  return (
    <span className={cn("inline-flex min-w-5 items-center justify-center rounded-full bg-brand px-1.5 text-[11px] leading-5 font-bold text-white tabular-nums", className)} title={item.badgeLabel}>
      {item.badge > 99 ? "99+" : item.badge}
      <span className="sr-only"> ({item.badgeLabel})</span>
    </span>
  );
}

const ICONS = {
  dashboard: LayoutDashboard,
  reps: Users,
  leaderboard: Trophy,
  actions: ClipboardList,
  reports: FileText,
  settings: Settings,
};

// Filters that carry over when moving between pages.
const CARRY = ["range", "from", "to", "pl"];

export function Sidebar({
  items,
  user,
  canSignOut,
}: {
  items: NavItem[];
  user: { name: string; roleLabel: string };
  canSignOut: boolean;
}) {
  const pathname = usePathname();
  const sp = useSearchParams();
  const carried = new URLSearchParams();
  for (const k of CARRY) {
    const v = sp.get(k);
    if (v) carried.set(k, v);
  }
  const q = carried.toString();

  const isActive = (item: NavItem) => (item.href === "/" ? pathname === "/" || pathname.startsWith("/metrics") || pathname.startsWith("/scoring") : pathname.startsWith(item.href));
  const hrefOf = (item: NavItem) => (item.icon === "settings" || !q ? item.href : `${item.href}?${q}`);

  return (
    <>
    {/* Phones and small tablets: a compact bar across the top instead of the side menu. */}
    <header className="no-print sticky top-0 z-30 bg-navy text-white md:hidden">
      <div className="flex items-center gap-2 px-4 pt-3 pb-2">
        <div className="flex size-7 items-center justify-center rounded-md bg-brand">
          <BarChart3 className="size-4" aria-hidden />
        </div>
        <div className="text-[14px] font-semibold tracking-tight">Horizon Structures</div>
      </div>
      <nav className="flex gap-1 overflow-x-auto px-3 pb-2.5" aria-label="Main">
        {items.map((item) => (
          <Link
            key={item.href}
            href={hrefOf(item)}
            aria-current={isActive(item) ? "page" : undefined}
            className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] whitespace-nowrap text-white/75", isActive(item) && "bg-white/15 font-medium text-white")}
          >
            {item.label}
            <Badge item={item} />
          </Link>
        ))}
      </nav>
    </header>
    <aside className="no-print fixed inset-y-0 left-0 z-30 hidden w-60 flex-col bg-navy text-white md:flex">
      <div className="flex items-center gap-2.5 px-5 pt-5 pb-6">
        <div className="flex size-9 items-center justify-center rounded-md bg-brand">
          <BarChart3 className="size-5" aria-hidden />
        </div>
        <div className="leading-tight">
          <div className="text-[15px] font-semibold tracking-tight">Horizon Structures</div>
          <div className="text-[12px] text-white/60">Sales Performance</div>
        </div>
      </div>
      <nav className="flex-1 space-y-0.5 px-3" aria-label="Main">
        {items.map((item) => {
          const Icon = ICONS[item.icon];
          const active = isActive(item);
          const href = hrefOf(item);
          return (
            <Link
              key={item.href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-3 rounded-md px-3 py-2 text-[14px] text-white/75 transition-colors hover:bg-white/8 hover:text-white",
                active && "bg-white/12 font-medium text-white",
              )}
            >
              <Icon className="size-[18px] shrink-0" aria-hidden />
              <span className="flex-1">{item.label}</span>
              <Badge item={item} />
            </Link>
          );
        })}
      </nav>
      <div className="border-t border-white/10 px-5 py-4">
        <div className="truncate text-[13px] font-medium">{user.name}</div>
        <div className="text-[12px] text-white/55">{user.roleLabel}</div>
        {canSignOut && (
          <form action="/auth/signout" method="post" className="mt-2">
            <button className="inline-flex items-center gap-1.5 text-[12px] text-white/60 hover:text-white">
              <LogOut className="size-3.5" aria-hidden /> Sign out
            </button>
          </form>
        )}
      </div>
    </aside>
    </>
  );
}
