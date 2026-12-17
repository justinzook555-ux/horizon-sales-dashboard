import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { BoardRow } from "@/lib/metrics/board";
import type { OtherMetric } from "@/lib/services/scorecard";

/**
 * Figures that don't count toward the score (e.g. Quotes Created, Talk
 * After Quote), kept out of the way in a closed section. No circles: they
 * earn no points.
 */
export function OtherMetrics({ metrics, rows, hrefFor }: { metrics: OtherMetric[]; rows: Pick<BoardRow, "repId" | "name">[]; hrefFor: (key: string) => string }) {
  if (!metrics.length) return null;
  return (
    <details className="group no-print rounded-2xl border border-line bg-surface">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-3.5 text-[14px] font-semibold text-ink select-none [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 text-ink-3 transition-transform group-open:rotate-90" aria-hidden />
        Other metrics
        <span className="font-normal text-ink-3">· not part of the score</span>
      </summary>
      <div className="overflow-x-auto border-t border-line px-5 pt-2 pb-4">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="text-[11px] tracking-wide text-ink-3 uppercase">
              <th scope="col" className="py-2 pr-4 text-left font-semibold">
                Metric
              </th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                Team
              </th>
              {rows.map((r) => (
                <th key={r.repId} scope="col" className="px-3 py-2 text-right font-semibold whitespace-nowrap normal-case">
                  {r.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {metrics.map((m) => {
              const byRep = new Map(m.values.map((v) => [v.repId, v.value]));
              return (
                <tr key={m.key} className="border-t border-line">
                  <th scope="row" className="py-2 pr-4 text-left font-medium whitespace-nowrap text-ink">
                    <Link href={hrefFor(m.key)} prefetch={false} className="hover:underline hover:underline-offset-4">
                      {m.label}
                    </Link>
                    {m.target !== "No target" && <span className="ml-2 text-[11px] font-normal text-ink-3">Target {m.target}</span>}
                  </th>
                  <td className="px-3 py-2 text-right font-semibold text-ink tabular-nums">{m.team}</td>
                  {rows.map((r) => (
                    <td key={r.repId} className="px-3 py-2 text-right text-ink-2 tabular-nums">
                      {byRep.get(r.repId) ?? "—"}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}
