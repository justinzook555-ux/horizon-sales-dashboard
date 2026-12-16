"use client";

import { X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Keeps the TV screen current without anyone touching it: reloads the
 * page's figures every few minutes (the same shared, cached read every page
 * uses; it never starts a sync). Escape leaves TV mode.
 */
export function TvControls({ exitHref, everyMinutes = 5 }: { exitHref: string; everyMinutes?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = window.setInterval(() => router.refresh(), everyMinutes * 60_000);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") router.push(exitHref);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("keydown", onKey);
    };
  }, [router, exitHref, everyMinutes]);
  return (
    <Link
      href={exitHref}
      className="inline-flex items-center gap-1.5 rounded-md border border-line px-3 py-1.5 text-[15px] font-medium text-ink-3 hover:bg-hover hover:text-ink"
      aria-label="Exit TV mode"
    >
      <X className="size-4" aria-hidden /> Exit TV mode
    </Link>
  );
}
