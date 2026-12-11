"use client";

import { ArrowDown, ArrowUp, ArrowUpDown, Columns3 } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusIcon } from "@/components/ui/status";
import { TBody, TD, TFoot, TH, THead, TR, Table } from "@/components/ui/table";
import { NA, hours, money, num, pct } from "@/lib/format";
import type { TeamColumnKey, TeamRow } from "@/lib/metrics/team-table";
import { cn } from "@/lib/utils";

const COLUMNS: { key: TeamColumnKey; label: string; numeric: boolean; defaultOn: boolean; hint?: string }[] = [
  { key: "productLines", label: "Product line", numeric: false, defaultOn: false },
  { key: "quotesCreated", label: "Quotes", numeric: true, defaultOn: true, hint: "Quoted opportunities whose first quote falls in the range (revisions counted once)." },
  { key: "winRate", label: "Win rate", numeric: true, defaultOn: true, hint: "Mature quote cohorts only." },
  { key: "firstContactHours", label: "First contact", numeric: true, defaultOn: true, hint: "Median business hours to first contact, with same-day rate." },
  { key: "followUp", label: "Follow-up", numeric: true, defaultOn: true, hint: "Quotes completing every follow-up milestone." },
  { key: "engagement", label: "Engagement", numeric: true, defaultOn: true },
  { key: "talkBeforeQuote", label: "Talk before quote", numeric: true, defaultOn: true },
  { key: "dollarsSold", label: "Dollars sold", numeric: true, defaultOn: true },
  { key: "avgDealSize", label: "Avg deal", numeric: true, defaultOn: true },
  { key: "outboundCalls", label: "Outbound calls", numeric: true, defaultOn: true },
  { key: "inboundCalls", label: "Inbound calls", numeric: true, defaultOn: false },
  { key: "talkMinutes", label: "Talk time", numeric: true, defaultOn: true },
];

const STORAGE_KEY = "hz.teamTable.columns.v2";

function sortValue(r: TeamRow, k: TeamColumnKey | "name"): number | string | null {
  switch (k) {
    case "name":
      return r.name;
    case "productLines":
      return r.productLines.join(", ");
    default:
      return r[k] as number | null;
  }
}

function compactDuration(totalMinutes: number | null): string {
  if (totalMinutes === null) return NA;
  const m = Math.round(totalMinutes);
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

function Cell({ r, k }: { r: TeamRow; k: TeamColumnKey }) {
  const status = r.status[k];
  let main: string;
  let sub: string | null = null;
  switch (k) {
    case "productLines":
      return <span className="text-ink-2">{r.productLines.join(", ") || "—"}</span>;
    case "quotesCreated":
      main = num(r.quotesCreated);
      break;
    case "winRate":
      main = pct(r.winRate);
      sub = r.winRateSample ? `n=${r.winRateSample}` : null;
      break;
    case "firstContactHours":
      main = hours(r.firstContactHours);
      sub = r.sameDayPct !== null ? `${pct(r.sameDayPct, 0)} same day` : null;
      break;
    case "followUp":
      main = pct(r.followUp);
      sub = r.followUpSample ? `n=${r.followUpSample}` : null;
      break;
    case "engagement":
      main = pct(r.engagement);
      sub = r.engagementSample ? `n=${r.engagementSample}` : null;
      break;
    case "talkBeforeQuote":
      main = pct(r.talkBeforeQuote);
      sub = r.talkSample ? `n=${r.talkSample}` : null;
      break;
    case "dollarsSold":
      main = money(r.dollarsSold);
      sub = `${num(r.deals)} deal${r.deals === 1 ? "" : "s"}`;
      break;
    case "avgDealSize":
      main = money(r.avgDealSize);
      break;
    case "outboundCalls":
      main = num(r.outboundCalls);
      sub = r.outboundPerWeek !== null ? `${r.outboundPerWeek.toFixed(1)}/rep/wk` : null;
      break;
    case "inboundCalls":
      main = num(r.inboundCalls);
      break;
    case "talkMinutes":
      main = compactDuration(r.talkMinutes);
      break;
  }
  return (
    <div className="flex items-center justify-end gap-1.5">
      {status && <StatusIcon status={status} />}
      <div className="text-right">
        <div className={cn("tabular", main === NA ? "text-ink-3" : "text-ink")}>{main}</div>
        {sub && <div className="text-[11px] text-ink-3 tabular">{sub}</div>}
      </div>
    </div>
  );
}

export function TeamTable({ rows, total, query, linkReps }: { rows: TeamRow[]; total: TeamRow | null; query: string; linkReps: boolean }) {
  const [visible, setVisible] = useState<TeamColumnKey[]>(COLUMNS.filter((c) => c.defaultOn).map((c) => c.key));
  const [sort, setSort] = useState<{ key: TeamColumnKey | "name"; dir: "asc" | "desc" }>({ key: "dollarsSold", dir: "desc" });

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
      if (Array.isArray(saved)) setVisible(COLUMNS.filter((c) => saved.includes(c.key)).map((c) => c.key));
    } catch {
      /* ignore */
    }
  }, []);

  const toggle = (k: TeamColumnKey, on: boolean) => {
    const next = on ? COLUMNS.filter((c) => c.key === k || visible.includes(c.key)).map((c) => c.key) : visible.filter((x) => x !== k);
    setVisible(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const sorted = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => {
      const va = sortValue(a, sort.key);
      const vb = sortValue(b, sort.key);
      // Missing values always sort last.
      if (va === null && vb === null) return 0;
      if (va === null) return 1;
      if (vb === null) return -1;
      const c = typeof va === "string" ? va.localeCompare(vb as string) : (va as number) - (vb as number);
      return sort.dir === "asc" ? c : -c;
    });
    return copy;
  }, [rows, sort]);

  const cols = COLUMNS.filter((c) => visible.includes(c.key));

  const header = (key: TeamColumnKey | "name", label: string, numeric: boolean, hint?: string) => {
    const active = sort.key === key;
    const Icon = active ? (sort.dir === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
    return (
      <TH key={key} className={numeric ? "text-right" : undefined} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"} title={hint}>
        <button
          type="button"
          onClick={() => setSort({ key, dir: active && sort.dir === "desc" ? "asc" : active ? "desc" : numeric ? "desc" : "asc" })}
          className={cn("inline-flex items-end gap-1 text-left hover:text-ink", numeric && "text-right", active && "text-ink")}
        >
          {label}
          <Icon className="size-3" aria-hidden />
        </button>
      </TH>
    );
  };

  return (
    <div className="rounded-lg border border-line bg-surface">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <span className="text-[12px] text-ink-3">Click a column heading to sort. Icons mark figures against target.</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
              <Columns3 aria-hidden /> Columns
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Show columns</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {COLUMNS.map((c) => (
              <DropdownMenuCheckboxItem key={c.key} checked={visible.includes(c.key)} onCheckedChange={(v) => toggle(c.key, v === true)} onSelect={(e) => e.preventDefault()}>
                {c.label}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Table>
        <THead>
          <tr>
            {header("name", "Rep", false)}
            {cols.map((c) => header(c.key, c.label, c.numeric, c.hint))}
          </tr>
        </THead>
        <TBody>
          {sorted.map((r) => (
            <TR key={r.repId ?? r.name}>
              <TD className="whitespace-nowrap">
                {linkReps && r.repId ? (
                  <Link href={`/reps/${r.repId}${query}`} className="font-medium text-ink hover:text-series-1 hover:underline">
                    {r.name}
                  </Link>
                ) : (
                  <span className="font-medium">{r.name}</span>
                )}
                {!visible.includes("productLines") && r.productLines.length > 0 && <div className="text-[11px] text-ink-3">{r.productLines.join(" · ")}</div>}
              </TD>
              {cols.map((c) => (
                <TD key={c.key} className={c.numeric ? "text-right" : undefined}>
                  <Cell r={r} k={c.key} />
                </TD>
              ))}
            </TR>
          ))}
          {sorted.length === 0 && (
            <TR>
              <TD colSpan={cols.length + 1} className="py-8 text-center text-ink-3">
                No reps match these filters.
              </TD>
            </TR>
          )}
        </TBody>
        {total && (
          <TFoot>
            <tr>
              <TD className="whitespace-nowrap">{total.name}</TD>
              {cols.map((c) => (
                <TD key={c.key} className={c.numeric ? "text-right" : undefined}>
                  <Cell r={total} k={c.key} />
                </TD>
              ))}
            </tr>
          </TFoot>
        )}
      </Table>
    </div>
  );
}
