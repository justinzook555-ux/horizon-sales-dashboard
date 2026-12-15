import type { Metadata } from "next";
import { BarChart3 } from "lucide-react";
import { NoAccess } from "@/components/shell/no-access";
import { ForbiddenError } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { NA, dateOnly, dateTime, hours, minutes, money, num, num1, pct } from "@/lib/format";
import type { SearchParams } from "@/lib/services/filters";
import { PrintButton } from "./print-button";
import { ReportInputError, buildReport, type ColumnUnit, type Report, type Value } from "@/lib/services/reports";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Printable report" };
export const dynamic = "force-dynamic";

function show(v: Value, unit: ColumnUnit, tz: string): string {
  if (v === null || v === undefined || v === "") return unit === "text" ? "" : NA;
  if (v instanceof Date) return unit === "datetime" ? dateTime(v, tz) : dateOnly(v, tz);
  if (typeof v === "string") return v;
  switch (unit) {
    case "percent":
      return pct(v);
    case "currency":
      return money(v);
    case "count":
      return num(v);
    case "decimal":
      return num1(v);
    case "hours":
      return hours(v);
    case "minutes":
      return minutes(v);
    default:
      return String(v);
  }
}

export default async function PrintPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  const sp = await searchParams;
  const key = typeof sp.report === "string" ? sp.report : "";
  let report: Report;
  try {
    report = await buildReport(viewer, key, sp);
  } catch (e) {
    if (e instanceof ForbiddenError || e instanceof ReportInputError) return <NoAccess message={e.message} />;
    throw e;
  }

  return (
    <div className="mx-auto max-w-[1100px] bg-white px-8 py-8 print:max-w-none print:px-0 print:py-0">
      <header className="flex items-start justify-between gap-4 border-b-2 border-navy pb-4">
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-md bg-brand text-white">
            <BarChart3 className="size-5" aria-hidden />
          </div>
          <div>
            <div className="text-[12px] font-medium uppercase tracking-wide text-ink-3">Horizon Structures · Sales Performance</div>
            <h1 className="text-[22px] font-semibold">{report.title}</h1>
          </div>
        </div>
        <PrintButton />
      </header>

      {report.isDemo && (
        <div className="mt-4 rounded border-2 border-brand px-3 py-2 text-[13px] font-semibold text-brand-ink">
          DEMONSTRATION DATA: generated sample figures, not real Horizon Structures results.
        </div>
      )}

      <dl className="mt-4 grid grid-cols-[180px_1fr] gap-x-4 gap-y-1 text-[12px]">
        {report.meta
          .filter((m) => m.label !== "Report")
          .map((m) => (
            <div key={m.label} className="contents">
              <dt className="text-ink-3">{m.label}</dt>
              <dd>{m.value}</dd>
            </div>
          ))}
      </dl>

      {report.sections.map((s) => (
        <section key={s.title} className="mt-6 break-inside-avoid-page">
          <h2 className="text-[15px] font-semibold">{s.title}</h2>
          {s.note && <p className="mt-0.5 text-[12px] text-ink-3">{s.note}</p>}
          <table className="mt-2 w-full border-collapse text-[11px]">
            <thead>
              <tr className="border-b border-ink">
                {s.columns.map((c) => (
                  <th key={c.label} className={`px-1.5 py-1 align-bottom font-semibold ${c.unit === "text" || c.unit === "date" ? "text-left" : "text-right"}`}>
                    {c.unit === "minutes" ? c.label.replace(/ \(minutes\)$/, "") : c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.rows.map((r, i) => (
                <tr key={i} className="border-b border-line break-inside-avoid">
                  {r.map((v, j) => {
                    const u = s.columns[j]?.unit ?? "text";
                    const text = show(v, u, report.timezone);
                    const isLink = typeof v === "string" && v.startsWith("http");
                    return (
                      <td key={j} className={`px-1.5 py-1 align-top tabular ${u === "text" || u === "date" ? "text-left" : "text-right"}`}>
                        {isLink ? <span className="break-all text-[10px] text-ink-3">{text}</span> : text}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {s.rows.length === 0 && (
                <tr>
                  <td colSpan={s.columns.length} className="px-1.5 py-3 text-center text-ink-3">
                    No records for these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      ))}
      <footer className="mt-8 border-t border-line pt-2 text-[10px] text-ink-3">Internal and confidential. Read-only report generated from the Horizon Sales Performance Dashboard.</footer>
    </div>
  );
}
