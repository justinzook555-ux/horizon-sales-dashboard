"use client";

import { Loader2 } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";

interface Board {
  key: string;
  label: string;
}

/** Leaderboard chooser: overall score, then each scorecard category, then other (unscored) rankings. */
export function BoardPicker({ current, overall, categories, other }: { current: string; overall: Board; categories: Board[]; other: Board[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [pending, start] = useTransition();

  function choose(board: string) {
    const p = new URLSearchParams(sp.toString());
    if (board === overall.key) p.delete("board");
    else p.set("board", board);
    const q = p.toString();
    start(() => router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false }));
  }

  return (
    <div className="no-print flex flex-col gap-1">
      <span className="text-[11px] font-medium text-ink-3">Rank by</span>
      <div className="flex items-center gap-2">
        <Select value={current} onValueChange={choose}>
          <SelectTrigger className="w-64" aria-label="Rank by">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={overall.key}>{overall.label}</SelectItem>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>Scorecard categories</SelectLabel>
              {categories.map((b) => (
                <SelectItem key={b.key} value={b.key}>
                  {b.label}
                </SelectItem>
              ))}
            </SelectGroup>
            {other.length > 0 && (
              <>
                <SelectSeparator />
                <SelectGroup>
                  <SelectLabel>Other (not scored)</SelectLabel>
                  {other.map((b) => (
                    <SelectItem key={b.key} value={b.key}>
                      {b.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </>
            )}
          </SelectContent>
        </Select>
        {pending && <Loader2 className="size-4 animate-spin text-ink-3" aria-label="Loading" />}
      </div>
    </div>
  );
}
