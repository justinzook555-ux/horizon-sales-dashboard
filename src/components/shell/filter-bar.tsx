"use client";

import { Loader2 } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RANGE_PRESETS } from "@/lib/time/ranges";

const ALL = "__all";

export interface FilterBarProps {
  preset: string;
  from: string | null;
  to: string | null;
  /** The resolved dates, shown next to the preset. */
  rangeLabel: string;
  productLine: string | null;
  productLines: readonly string[];
  repId?: string | null;
  reps?: { id: string; name: string }[];
  showRep?: boolean;
  showProductLine?: boolean;
  /** Hide the date controls on pages that don't use a date range. */
  showRange?: boolean;
}

export function FilterBar(props: FilterBarProps) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [pending, start] = useTransition();
  const [from, setFrom] = useState(props.from ?? "");
  const [to, setTo] = useState(props.to ?? "");
  const [preset, setPreset] = useState(props.preset);

  useEffect(() => {
    setPreset(props.preset);
    setFrom(props.from ?? "");
    setTo(props.to ?? "");
  }, [props.preset, props.from, props.to]);

  function apply(changes: Record<string, string | null>) {
    const p = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === "" || v === ALL) p.delete(k);
      else p.set(k, v);
    }
    if (p.get("range") !== "custom") {
      p.delete("from");
      p.delete("to");
    }
    const q = p.toString();
    start(() => router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false }));
  }

  return (
    <div className="no-print flex flex-wrap items-end gap-2.5" role="group" aria-label="Filters">
      {props.showRange !== false && (
      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium text-ink-3">Date range</span>
        <Select
          value={preset}
          onValueChange={(v) => {
            setPreset(v);
            if (v !== "custom") apply({ range: v });
          }}
        >
          <SelectTrigger className="w-44" aria-label="Date range">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RANGE_PRESETS.map((r) => (
              <SelectItem key={r.key} value={r.key}>
                {r.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      )}

      {props.showRange !== false && preset === "custom" && (
        <form
          className="flex items-end gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (from && to) apply({ range: "custom", from, to });
          }}
        >
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-ink-3">From</span>
            <Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="w-38" required />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-ink-3">To</span>
            <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="w-38" required />
          </label>
          <button type="submit" className="h-9 rounded-md bg-navy px-3 text-sm font-medium text-white hover:bg-navy-2">
            Apply
          </button>
        </form>
      )}

      {props.showProductLine !== false && (
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-ink-3">Product line</span>
          <Select value={props.productLine ?? ALL} onValueChange={(v) => apply({ pl: v })}>
            <SelectTrigger className="w-40" aria-label="Product line">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All product lines</SelectItem>
              <SelectSeparator />
              {props.productLines.map((pl) => (
                <SelectItem key={pl} value={pl}>
                  {pl}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {props.showRep && props.reps && props.reps.length > 1 && (
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-ink-3">Sales rep</span>
          <Select value={props.repId ?? ALL} onValueChange={(v) => apply({ rep: v })}>
            <SelectTrigger className="w-48" aria-label="Sales rep">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All reps</SelectItem>
              <SelectSeparator />
              {props.reps.map((r) => (
                <SelectItem key={r.id} value={r.id}>
                  {r.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      <div className="flex h-9 items-center gap-1.5 pl-1 text-[12px] text-ink-3">
        {pending ? <Loader2 className="size-3.5 animate-spin" aria-label="Updating" /> : null}
        {props.showRange !== false && <span className="tabular">{props.rangeLabel}</span>}
      </div>
    </div>
  );
}
