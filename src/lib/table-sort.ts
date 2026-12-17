import type { Cell, SimpleTable } from "@/lib/services/metric-detail";

export type SortDir = "asc" | "desc";

/** What a cell sorts by: its sort value, else a number read from its text (for numeric columns), else its text. */
export function sortValue(cell: Cell | undefined, numeric: boolean): number | string | null {
  if (!cell) return null;
  if (cell.sort !== undefined) return cell.sort;
  if (cell.text === "—" || cell.text === "") return null;
  if (numeric) {
    const n = Number(cell.text.replace(/[^0-9.-]/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return cell.text.toLowerCase();
}

/** The direction a column starts in when first clicked: names A→Z, everything else (dates, amounts) newest or largest first. */
export function firstSortDir(key: string): SortDir {
  return key === "name" || key === "rep" || key === "who" ? "asc" : "desc";
}

/** The table's rows sorted by one column. Blank cells always go last; ties keep the server's order. */
export function sortRows(table: SimpleTable, key: string, dir: SortDir): SimpleTable["rows"] {
  const numeric = !!table.columns.find((c) => c.key === key)?.numeric;
  const keyed = table.rows.map((r, i) => ({ r, i, v: sortValue(r.cells[key], numeric) }));
  keyed.sort((a, b) => {
    if (a.v === null || b.v === null) return a.v === b.v ? a.i - b.i : a.v === null ? 1 : -1;
    const cmp = typeof a.v === "number" && typeof b.v === "number" ? a.v - b.v : String(a.v).localeCompare(String(b.v));
    return (dir === "asc" ? cmp : -cmp) || a.i - b.i;
  });
  return keyed.map((k) => k.r);
}
