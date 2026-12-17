"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { SourceFreshness } from "@/lib/data/repository";
import type { LoadInfo } from "@/lib/services/world";
import { cn } from "@/lib/utils";

const STATE: Record<SourceFreshness["state"], { dot: string; text: string }> = {
  fresh: { dot: "bg-good", text: "Up to date" },
  stale: { dot: "bg-warn", text: "Behind schedule" },
  failing: { dot: "bg-bad", text: "Last sync failed" },
  never: { dot: "bg-none", text: "Never synced" },
  not_configured: { dot: "bg-none", text: "Not connected" },
  demo: { dot: "bg-brand", text: "Demo data" },
};

export function Freshness({
  sources,
  lastSuccessfulSync,
  isDemo,
  timezone,
  figuresAt = null,
  figuresBehind = false,
  load = null,
}: {
  sources: SourceFreshness[];
  lastSuccessfulSync: string | null;
  isDemo: boolean;
  timezone: string;
  /** When the figures on this page were read from the database. */
  figuresAt?: string | null;
  /** Older figures are shown because a refresh was slow or failed. */
  figuresBehind?: boolean;
  /** How this page got its records (administrators only). */
  load?: LoadInfo | null;
}) {
  const worst = sources.find((s) => s.state === "failing") ?? sources.find((s) => s.state === "stale") ?? null;
  const fmt = (iso: string | null) =>
    iso
      ? new Intl.DateTimeFormat("en-US", { timeZone: timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso))
      : "never";
  const headline = isDemo ? "Demo data" : figuresBehind ? `Figures from ${fmt(figuresAt)}` : `Last sync ${fmt(lastSuccessfulSync)}`;
  const dot = isDemo ? STATE.demo.dot : worst ? STATE[worst.state].dot : lastSuccessfulSync ? STATE.fresh.dot : STATE.never.dot;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-[13px] text-ink-2 hover:bg-hover"
          aria-label={`Data freshness: ${headline}. Show details`}
        >
          <span className={cn("size-2 rounded-full", dot)} aria-hidden />
          <span className="tabular">{headline}</span>
          {figuresBehind && !isDemo ? (
            <span className="text-[12px] font-medium text-warn-ink">· Updating</span>
          ) : (
            worst && !isDemo && <span className="text-[12px] font-medium text-warn-ink">· {STATE[worst.state].text}</span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-96">
        <div className="mb-2 text-[13px] font-semibold">Data freshness</div>
        {!isDemo && figuresAt && (
          <p className="mb-2.5 text-[12px] text-ink-2">
            {figuresBehind
              ? `These figures were read at ${fmt(figuresAt)}, before the latest sync (${fmt(lastSuccessfulSync)}). Newer ones are loading and appear on a later page view, or press Refresh.`
              : `Figures on this page were read at ${fmt(figuresAt)}.`}
          </p>
        )}
        {load && <p className="mb-2.5 text-[12px] text-ink-3">{loadText(load)}</p>}
        <ul className="space-y-2.5">
          {sources.map((s) => (
            <li key={s.source} className="flex gap-2.5">
              <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", STATE[s.state].dot)} aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[13px] font-medium">{s.label}</span>
                  <span className="text-[12px] text-ink-3">{STATE[s.state].text}</span>
                </div>
                <div className="text-[12px] text-ink-3">Last success: {fmt(s.lastSuccessAt)}</div>
                <div className="text-[12px] text-ink-3">Runs: {s.schedule}</div>
                {s.message && <div className="mt-0.5 text-[12px] text-ink-2">{s.message}</div>}
              </div>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** For administrators: where this page's records came from and how long it waited, to see where time goes. */
export function loadText(l: LoadInfo): string {
  const secs = `${(l.ms / 1000).toFixed(1)} s`;
  const server = l.newServer ? "A server that had just started" : "A running server";
  if (l.from === "memory") return `Speed: ${server} already had the records in memory; this page waited ${secs} for them.`;
  return `Speed: ${server} read the records from ${l.from === "shared" ? "the shared copy" : "the database"}; this page waited ${secs}.`;
}

export function RefreshButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <button
      type="button"
      onClick={() =>
        start(async () => {
          setError(null);
          const res = await fetch("/api/refresh", { method: "POST" });
          if (!res.ok) setError("Refresh failed");
          router.refresh();
        })
      }
      disabled={pending}
      className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-[13px] font-medium text-ink hover:bg-hover disabled:opacity-60"
      title="Reload the dashboard with the latest synchronized data"
    >
      <RefreshCw className={cn("size-4", pending && "animate-spin")} aria-hidden />
      {error ?? "Refresh"}
    </button>
  );
}
