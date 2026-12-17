import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { TBody, TD, TFoot, TH, THead, TR, Table } from "@/components/ui/table";
import type { Cell, SimpleTable } from "@/lib/services/metric-detail";
import { cn } from "@/lib/utils";

const TONE: Record<string, string> = {
  good: "text-good-ink",
  bad: "text-bad-ink",
  warn: "text-warn-ink",
};

export function CellView({ cell }: { cell: Cell | undefined }) {
  if (!cell) return <span className="text-ink-3">—</span>;
  const cls = cn("tabular", cell.muted && "text-ink-3", cell.tone && `font-medium ${TONE[cell.tone]}`);
  if (cell.href) {
    const external = cell.href.startsWith("http");
    return external ? (
      <a href={cell.href} target="_blank" rel="noopener noreferrer" className={cn(cls, "inline-flex items-center gap-1 text-ink hover:text-series-1 hover:underline")}>
        {cell.text}
        <ExternalLink className="size-3 text-ink-3" aria-label="(opens Salesforce)" />
      </a>
    ) : (
      <Link href={cell.href} className={cn(cls, "text-ink hover:text-series-1 hover:underline")}>
        {cell.text}
      </Link>
    );
  }
  return <span className={cls}>{cell.text}</span>;
}

export function SimpleTableView({
  table,
  nameColumn,
  rowHref,
  empty = "Nothing to show for these filters.",
}: {
  table: SimpleTable;
  /** Label for a leading "name" column, when rows carry one. */
  nameColumn?: string;
  rowHref?: (id: string) => string | null;
  empty?: string;
}) {
  const cols = nameColumn ? [{ key: "name", label: nameColumn, numeric: false }, ...table.columns] : table.columns;
  return (
    <Table>
      <THead>
        <tr>
          {cols.map((c) => (
            <TH key={c.key} className={c.numeric ? "text-right" : undefined}>
              {c.label}
            </TH>
          ))}
        </tr>
      </THead>
      <TBody>
        {table.rows.map((r) => {
          const href = rowHref?.(r.id) ?? null;
          return (
            <TR key={r.id}>
              {cols.map((c, i) => (
                <TD key={c.key} className={cn(c.numeric && "text-right", i === 0 && "font-medium whitespace-nowrap")}>
                  {i === 0 && href ? (
                    <Link href={href} className="text-ink hover:text-series-1 hover:underline">
                      {r.cells[c.key]?.text}
                    </Link>
                  ) : (
                    <CellView cell={r.cells[c.key]} />
                  )}
                </TD>
              ))}
            </TR>
          );
        })}
        {table.rows.length === 0 && (
          <TR>
            <TD colSpan={cols.length} className="py-8 text-center text-ink-3">
              {empty}
            </TD>
          </TR>
        )}
      </TBody>
      {table.total && (
        <TFoot>
          <tr>
            {cols.map((c) => (
              <TD key={c.key} className={c.numeric ? "text-right" : undefined}>
                <CellView cell={table.total!.cells[c.key]} />
              </TD>
            ))}
          </tr>
        </TFoot>
      )}
    </Table>
  );
}
