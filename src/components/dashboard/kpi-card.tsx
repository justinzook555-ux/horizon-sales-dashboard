import { ArrowDownRight, ArrowRight, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { Sparkline, type ChartUnit } from "@/components/charts/charts";
import { StatusPill } from "@/components/ui/status";
import { InfoTip } from "@/components/ui/tooltip";
import { MEASURES, type MeasureUnit } from "@/lib/config/metrics";
import { formatDelta, formatMeasure } from "@/lib/format";
import type { KpiCardData } from "@/lib/metrics/kpis";
import { cn } from "@/lib/utils";

export function chartUnitFor(u: MeasureUnit): ChartUnit {
  switch (u) {
    case "percent":
      return "percent";
    case "currency":
      return "currency";
    case "count":
      return "count";
    case "count_per_week":
      return "per_week";
    case "minutes_per_week":
      return "minutes";
    case "hours":
      return "hours";
  }
}

/** Plain-language reading of the big number. */
const CAPTION: Record<KpiCardData["key"], string> = {
  win_rate: "of mature quotes won",
  speed_to_contact: "of new leads contacted the same business day",
  follow_up: "of quotes met every follow-up milestone",
  engagement: "of quotes had customer engagement within 14 days",
  talk_before_quote: "of quotes had a real conversation first",
  sales: "sold in this date range",
  calls: "outbound calls per rep per week",
};

const TARGET_STATUS: Record<string, string> = {
  approved: "Approved",
  provisional: "Provisional",
  proposed: "Proposed",
  verified: "Verified",
  unverified: "Unverified",
};

function better(card: KpiCardData, delta: number | null): boolean | null {
  if (delta === null || delta === 0 || card.direction === "informational") return null;
  return card.direction === "higher_is_better" ? delta > 0 : delta < 0;
}

function Delta({ card, delta, title }: { card: KpiCardData; delta: number | null; title?: string }) {
  if (delta === null) return <span className="text-ink-3">—</span>;
  const b = better(card, delta);
  const Icon = delta > 0 ? ArrowUpRight : delta < 0 ? ArrowDownRight : ArrowRight;
  return (
    <span className="inline-flex items-center gap-0.5" title={title}>
      <Icon className={cn("size-3.5 shrink-0", b === true && "text-good-ink", b === false && "text-bad-ink", b === null && "text-ink-3")} aria-hidden />
      <span className="font-medium text-ink tabular">{formatDelta(delta, card.unit)}</span>
      {b !== null && <span className="sr-only">{b ? "(better)" : "(worse)"}</span>}
    </span>
  );
}

export function KpiCard({ card, href }: { card: KpiCardData; href: string }) {
  const def = MEASURES[card.measure];
  return (
    <article className="flex flex-col rounded-lg border border-line bg-surface p-4 transition-shadow hover:shadow-[0_2px_10px_rgba(21,32,51,0.06)]">
      <header className="flex items-center gap-1.5">
        <h3 className="truncate text-[13px] font-semibold text-ink-2">{card.label}</h3>
        <InfoTip>{def.description}</InfoTip>
      </header>

      <div className="mt-2 flex items-center justify-between gap-2">
        <span className={cn("text-[28px] leading-none font-semibold tracking-tight tabular", card.value === null ? "text-ink-3" : "text-ink")}>{card.display}</span>
        <StatusPill status={card.status} label={card.statusLabel} />
      </div>
      <div className="mt-1.5 text-[12px] leading-snug text-ink-2">{CAPTION[card.key]}</div>
      {card.cohortLabel && (
        <div className="mt-0.5 text-[11px] text-ink-3" title="These quotes are old enough to be judged. Quotes from the selected dates are too recent.">
          {card.cohortLabel}
        </div>
      )}

      <table className="mt-3 w-full rounded-md bg-[#f8f9fb] text-[12px]">
        <tbody>
          <tr>
            <th scope="row" className="py-1.5 pl-2.5 text-left align-top font-normal text-ink-3">
              Target
              {card.target && <div className="text-[10px] font-medium uppercase tracking-wide">{TARGET_STATUS[card.target.status]}</div>}
            </th>
            <td className="py-1.5 align-top font-medium text-ink tabular">
              {card.target ? formatMeasure(card.target.value, card.unit) : <span className="font-normal text-ink-3">Not set</span>}
            </td>
            <td className="py-1.5 pr-2.5 text-right align-top whitespace-nowrap">
              {card.target && <Delta card={card} delta={card.vsTarget} title="Difference from target" />}
            </td>
          </tr>
          <tr className="border-t border-line/70">
            <th scope="row" className="py-1.5 pl-2.5 text-left align-top font-normal text-ink-3" title={card.previousLabel}>
              Previous
            </th>
            <td className="py-1.5 align-top font-medium text-ink tabular" title={card.previousLabel}>
              {formatMeasure(card.previous, card.unit)}
            </td>
            <td className="py-1.5 pr-2.5 text-right align-top whitespace-nowrap">
              <Delta card={card} delta={card.change} title={`Change from ${card.previousLabel}`} />
            </td>
          </tr>
        </tbody>
      </table>

      <div className="mt-3">
        <Sparkline
          data={card.trend}
          unit={chartUnitFor(card.unit)}
          target={card.target?.value ?? null}
          ariaLabel={`${card.label} trend over the last ${card.trend.length} periods`}
        />
      </div>

      {card.secondary.length > 0 && (
        <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-line pt-3 text-[12px]">
          {card.secondary.slice(0, 2).map((s) => (
            <div key={s.label} className="min-w-0">
              <dt className="truncate text-ink-3" title={s.label}>
                {s.label}
              </dt>
              <dd className="font-medium text-ink tabular">{s.value}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="mt-auto flex items-center justify-between pt-3 text-[12px]">
        <span className="text-ink-3 tabular" title="Number of records behind the headline figure">
          n = {card.sample.toLocaleString("en-US")}
        </span>
        <Link href={href} className="font-medium text-series-1 hover:underline">
          Details →
        </Link>
      </div>
    </article>
  );
}
