import { Download, Printer } from "lucide-react";
import { Freshness, RefreshButton } from "@/components/shell/freshness";
import { FilterBar } from "@/components/shell/filter-bar";
import { PRODUCT_LINES } from "@/lib/config/roster";
import type { PageFrame } from "@/lib/services/dashboard";
import { filterQuery } from "@/lib/services/filters";
import { formatKeySpan } from "@/lib/time/ranges";

export function frameQuery(frame: PageFrame, extra: Record<string, string | null | undefined> = {}, includeRep = true) {
  const f = frame.filters;
  return filterQuery({ preset: f.preset, from: f.from, to: f.to, productLine: f.productLine, repId: includeRep ? f.repId : null }, extra);
}

/** Freshness, refresh and (where permitted) export buttons for a page header. */
export function Toolbar({ frame, exportReport, printReport }: { frame: PageFrame; exportReport?: string | null; printReport?: string | null }) {
  return (
    <>
      <Freshness
        sources={frame.sync.sources}
        lastSuccessfulSync={frame.sync.lastSuccessfulSync}
        isDemo={frame.isDemo}
        timezone={frame.timezone}
        figuresAt={frame.figuresAt}
        figuresBehind={frame.figuresBehind}
        load={frame.load}
      />
      <RefreshButton />
      {printReport && (
        <a
          href={`/print${frameQuery(frame, { report: printReport })}`}
          target="_blank"
          rel="noopener"
          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-[13px] font-medium text-ink hover:bg-hover"
        >
          <Printer className="size-4" aria-hidden /> Print
        </a>
      )}
      {exportReport && (
        <a
          href={`/api/export${frameQuery(frame, { report: exportReport })}`}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-navy px-3 text-[13px] font-medium text-white hover:bg-navy-2"
        >
          <Download className="size-4" aria-hidden /> Export CSV
        </a>
      )}
    </>
  );
}

export function Filters({
  frame,
  showRep = false,
  showProductLine = true,
  showRange = true,
}: {
  frame: PageFrame;
  showRep?: boolean;
  showProductLine?: boolean;
  showRange?: boolean;
}) {
  const f = frame.filters;
  return (
    <FilterBar
      preset={f.preset}
      from={f.from}
      to={f.to}
      rangeLabel={formatKeySpan(f.range.startKey, f.range.endKey)}
      productLine={f.productLine}
      productLines={PRODUCT_LINES}
      repId={f.repId}
      reps={frame.reps.map((r) => ({ id: r.id, name: r.name }))}
      showRep={showRep}
      showProductLine={showProductLine}
      showRange={showRange}
    />
  );
}
