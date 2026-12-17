"use client";

import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import { useMemo, useState } from "react";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import type { SimpleTable } from "@/lib/services/metric-detail";
import { firstSortDir, sortRows, type SortDir } from "@/lib/table-sort";
import { cn } from "@/lib/utils";
import { CellView } from "./simple-table";

/**
 * A records table whose columns sort when their heading is clicked (dates
 * by date, amounts by amount); a second click reverses the order. Blank
 * cells always go last. Until a heading is clicked, rows keep the order the
 * server gave them.
 */
export function SortableTableView({ table, empty = "Nothing to show for these filters." }: { table: SimpleTable; empty?: string }) {
  const [sort, setSort] = useState<{ key: string; dir: SortDir } | null>(null);
  const rows = useMemo(() => (sort ? sortRows(table, sort.key, sort.dir) : table.rows), [table, sort]);

  // Short columns (dates, amounts, names) stay on one line; long notes wrap.
  const nowrap = useMemo(
    () => new Set(table.columns.filter((c) => table.rows.every((r) => (r.cells[c.key]?.text ?? "").length <= 24)).map((c) => c.key)),
    [table],
  );

  const toggle = (key: string) =>
    setSort((s) => (s?.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: firstSortDir(key) }));

  return (
    <Table>
      <THead>
        <tr>
          {table.columns.map((c) => {
            const on = sort?.key === c.key;
            const Icon = !on ? ChevronsUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
            return (
              <TH key={c.key} className={c.numeric ? "text-right" : undefined} aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
                <button
                  type="button"
                  onClick={() => toggle(c.key)}
                  className={cn("inline-flex items-center gap-1 whitespace-nowrap hover:text-ink", on && "text-ink")}
                  title={`Sort by ${c.label.toLowerCase()}`}
                >
                  {c.label}
                  <Icon className={cn("size-3", on ? "text-ink" : "text-ink-3")} aria-hidden="true" />
                </button>
              </TH>
            );
          })}
        </tr>
      </THead>
      <TBody>
        {rows.map((r) => (
          <TR key={r.id}>
            {table.columns.map((c, i) => (
              <TD key={c.key} className={cn(c.numeric && "text-right", (i === 0 || nowrap.has(c.key)) && "whitespace-nowrap", i === 0 && "font-medium")}>
                <CellView cell={r.cells[c.key]} />
              </TD>
            ))}
          </TR>
        ))}
        {rows.length === 0 && (
          <TR>
            <TD colSpan={table.columns.length} className="py-8 text-center text-ink-3">
              {empty}
            </TD>
          </TR>
        )}
      </TBody>
    </Table>
  );
}
