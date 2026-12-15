import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { money } from "@/lib/format";
import { TIMING_LABELS, type Timing } from "@/lib/metrics/action-center";
import type { DecoratedAction } from "@/lib/services/dashboard";
import { cn } from "@/lib/utils";

const PRIORITY = {
  high: { label: "High", variant: "critical" as const },
  medium: { label: "Medium", variant: "warning" as const },
  low: { label: "Low", variant: "neutral" as const },
};

const RECORD_LABEL = { Lead: "Lead", Opportunity: "Quote", Task: "Call" };

const TIMING_INK: Record<Timing, string> = {
  overdue: "text-bad-ink",
  today: "text-warn-ink",
  upcoming: "text-brand-ink",
  expired: "text-ink-3",
};

/** "Overdue", "By 5:00 PM today", "By Fri, Dec 18", "Closed Dec 10". */
export function dueLabel(i: Pick<DecoratedAction, "timing" | "due" | "reasons">, tz: string): string {
  const day = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(d);
  const time = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
  if (i.timing === "expired") {
    const closed = i.reasons.map((r) => r.due).filter((d): d is Date => d !== null).sort((a, b) => b.getTime() - a.getTime())[0];
    return closed ? `Closed ${day(closed)}` : TIMING_LABELS.expired;
  }
  if (i.timing === "overdue") return "Overdue";
  if (!i.due) return "Today";
  return i.timing === "today" ? `By ${time(i.due)} today` : `By ${day(i.due)}`;
}

/** Read-only list of records needing attention. Links open Salesforce; nothing here changes a record. */
export function ActionList({
  items,
  timezone,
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
  const tz = timezone;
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
            <TH>When</TH>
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
              <TD className={cn("text-[12px] font-medium whitespace-nowrap", i.verified ? TIMING_INK[i.timing] : "text-ink-3")}>{dueLabel(i, tz)}</TD>
              <TD className="text-right tabular">{i.quoteValue !== null ? money(i.quoteValue) : <span className="text-ink-3">—</span>}</TD>
              <TD className="text-right tabular">{i.daysSinceLastActivity ?? <span className="text-ink-3">none yet</span>}</TD>
            </TR>
          ))}
          {shown.length === 0 && (
            <TR>
              <TD colSpan={showRep ? 7 : 6} className="py-6 text-center text-ink-3">
                {empty}
              </TD>
            </TR>
          )}
        </TBody>
      </Table>
    </div>
  );
}

export interface ActionGroup {
  key: string;
  title: string;
  note?: string;
  items: DecoratedAction[];
  /** Where the full list for this group is (Action Center, filtered). */
  moreHref?: string | null;
}

/** Verified work grouped by when it is due; each group capped, with a link to the rest. */
export function GroupedActionList({
  groups,
  timezone,
  showRep = false,
  limit = 10,
  empty = "Nothing needs attention.",
}: {
  groups: ActionGroup[];
  timezone: string;
  showRep?: boolean;
  limit?: number;
  empty?: string;
}) {
  const shown = groups.filter((g) => g.items.length > 0);
  if (!shown.length) return <p className="rounded-lg border border-line bg-surface px-4 py-6 text-center text-[13px] text-ink-3">{empty}</p>;
  return (
    <div className="space-y-5">
      {shown.map((g) => (
        <section key={g.key} aria-label={g.title}>
          <h3 className="text-[14px] font-semibold text-ink">
            {g.title} <span className="font-normal text-ink-3 tabular">({g.items.length.toLocaleString("en-US")})</span>
          </h3>
          {g.note && <p className="mb-1.5 text-[12px] text-ink-3">{g.note}</p>}
          <div className={g.note ? "" : "mt-1.5"}>
            <ActionList items={g.items} timezone={timezone} showRep={showRep} limit={limit} />
          </div>
          {g.items.length > limit && (
            <p className="mt-1 text-[12px] text-ink-3">
              Showing {limit} of {g.items.length.toLocaleString("en-US")}.{" "}
              {g.moreHref && (
                <Link href={g.moreHref} className="font-medium text-brand-ink hover:underline">
                  See all in the Action Center →
                </Link>
              )}
            </p>
          )}
        </section>
      ))}
    </div>
  );
}
