import { ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { money } from "@/lib/format";
import type { DecoratedAction } from "@/lib/services/dashboard";

const PRIORITY = {
  high: { label: "High", variant: "critical" as const },
  medium: { label: "Medium", variant: "warning" as const },
  low: { label: "Low", variant: "neutral" as const },
};

const RECORD_LABEL = { Lead: "Lead", Opportunity: "Quote", Task: "Call" };

/** Read-only list of records needing attention. Links open Salesforce; nothing here changes a record. */
export function ActionList({
  items,
  showRep = true,
  empty = "Nothing needs attention.",
  limit,
}: {
  items: DecoratedAction[];
  timezone: string;
  showRep?: boolean;
  empty?: string;
  limit?: number;
}) {
  const shown = limit ? items.slice(0, limit) : items;
  return (
    <div className="rounded-lg border border-line bg-surface">
      <Table>
        <THead>
          <tr>
            <TH>Priority</TH>
            <TH>Customer</TH>
            {showRep && <TH>Rep</TH>}
            <TH>Why it&apos;s flagged</TH>
            <TH className="text-right">Quote value</TH>
            <TH className="text-right">Days since activity</TH>
          </tr>
        </THead>
        <TBody>
          {shown.map((i) => (
            <TR key={i.id}>
              <TD>
                {i.verified ? (
                  <Badge variant={PRIORITY[i.priority].variant}>{PRIORITY[i.priority].label}</Badge>
                ) : (
                  <span title="Rests on data that hasn't been verified yet: the work may already have been done.">
                    <Badge variant="neutral">Unverified</Badge>
                  </span>
                )}
              </TD>
              <TD>
                {i.url ? (
                  <a href={i.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-ink hover:text-series-1 hover:underline">
                    {i.customerName}
                    <ExternalLink className="size-3 text-ink-3" aria-label="(opens Salesforce)" />
                  </a>
                ) : (
                  <span className="font-medium">{i.customerName}</span>
                )}
                <div className="text-[11px] text-ink-3">
                  {RECORD_LABEL[i.recordType]}
                  {i.productLine ? ` · ${i.productLine}` : ""}
                </div>
              </TD>
              {showRep && <TD className="whitespace-nowrap">{i.repName}</TD>}
              <TD>
                <ul className="space-y-0.5">
                  {i.reasons.map((r) => (
                    <li key={r.code} className={r.verified ? "text-[13px]" : "text-[13px] text-ink-3"}>
                      {r.label}
                      {!r.verified && <span className="ml-1 text-[11px]">(unverified)</span>}
                    </li>
                  ))}
                </ul>
              </TD>
              <TD className="text-right tabular">{i.quoteValue !== null ? money(i.quoteValue) : <span className="text-ink-3">—</span>}</TD>
              <TD className="text-right tabular">{i.daysSinceLastActivity ?? <span className="text-ink-3">none yet</span>}</TD>
            </TR>
          ))}
          {shown.length === 0 && (
            <TR>
              <TD colSpan={showRep ? 6 : 5} className="py-6 text-center text-ink-3">
                {empty}
              </TD>
            </TR>
          )}
        </TBody>
      </Table>
    </div>
  );
}
