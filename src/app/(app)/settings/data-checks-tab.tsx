import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react";
import Link from "next/link";
import { Notice, Section } from "@/components/shell/page-header";
import { Card, CardContent } from "@/components/ui/card";
import type { Viewer } from "@/lib/auth/permissions";
import { dateOnly } from "@/lib/format";
import type { CallLinkDiagnostics, UnlinkedCallRemedy } from "@/lib/metrics/call-link-diagnostics";
import type { CheckLevel, FunnelStep } from "@/lib/metrics/data-checks";
import { dataChecksData } from "@/lib/services/settings";
import { formatKeySpan } from "@/lib/time/ranges";
import { cn } from "@/lib/utils";

const LEVEL: Record<CheckLevel, { icon: typeof CheckCircle2; cls: string; label: string }> = {
  ok: { icon: CheckCircle2, cls: "text-good", label: "Looks right" },
  warning: { icon: AlertTriangle, cls: "text-[#c98a00]", label: "Check this" },
  problem: { icon: XCircle, cls: "text-bad", label: "Affects scores" },
  info: { icon: Info, cls: "text-ink-3", label: "For information" },
};

const PRESETS = [
  { key: "last_30_days", label: "Last 30 days" },
  { key: "this_month", label: "This month" },
  { key: "last_month", label: "Last month" },
  { key: "last_90_days", label: "Last 90 days" },
] as const;
type Preset = (typeof PRESETS)[number]["key"];

function Funnel({ title, note, steps }: { title: string; note?: string; steps: FunnelStep[] }) {
  // Every step counts records from the first line, so shares are of that line.
  const base = steps[0]?.count ?? 0;
  const share = (n: number) => (base > 0 ? (n / base) * 100 : null);
  return (
    <Card>
      <CardContent className="pt-4">
        <h3 className="text-[14px] font-semibold">{title}</h3>
        {note && <p className="mt-0.5 text-[12px] text-ink-3">{note}</p>}
        <ol className="mt-3 space-y-2">
          {steps.map((s) => {
            const p = share(s.count);
            return (
              <li key={s.label}>
                <div className="flex justify-between gap-2 text-[12px]">
                  <span className="text-ink-2">{s.label}</span>
                  <span className="font-medium tabular">
                    {s.count.toLocaleString("en-US")}
                    <span className="ml-1 font-normal text-ink-3">({p === null ? "—" : `${p.toFixed(1)}%`})</span>
                  </span>
                </div>
                <div className="mt-0.5 h-2 overflow-hidden rounded-full bg-[#eceef2]" aria-hidden>
                  <div className="h-full rounded-full bg-series-1" style={{ width: p === null ? "0%" : `${Math.max(1, p)}%` }} />
                </div>
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}

const REMEDY: Record<UnlinkedCallRemedy, string> = {
  count_only: "Nothing to fix: not a separate call",
  fix_in_salesforce: "Fix in Salesforce or RingCentral",
  needs_approval: "Could be linked under a new rule, only with your approval",
  never_link: "Never linked automatically (too uncertain)",
  none: "Nothing the dashboard can do",
};

const num = (n: number) => n.toLocaleString("en-US");

function UnlinkedCalls({ c }: { c: CallLinkDiagnostics }) {
  const t = c.totals;
  const causes = c.causes.filter((x) => x.count > 0);
  return (
    <Card>
      <CardContent className="pt-4">
        <p className="text-[13px] text-ink">
          {num(t.outbound)} outbound calls: {num(t.direct)} attached in Salesforce, {num(t.phoneMatched)} matched by phone number,{" "}
          <span className="font-semibold">{num(t.unlinked)} not linked to anyone</span>.
        </p>
        {!c.customerPhonesLoaded && (
          <p className="mt-1 text-[12px] text-bad-ink">No lead or customer phone numbers have been read yet, so every number shows as not found.</p>
        )}
        {causes.length > 0 && (
          <table className="mt-3 w-full border-collapse text-[13px]">
            <thead className="border-b border-line text-[11px] font-semibold text-ink-3">
              <tr>
                <th className="py-2 pr-3 text-left">Why the call isn&apos;t linked</th>
                <th className="px-3 py-2 text-right">Calls</th>
                <th className="px-3 py-2 text-right whitespace-nowrap">Different numbers</th>
                <th className="w-56 py-2 pl-3 text-left">What can be done</th>
              </tr>
            </thead>
            <tbody>
              {causes.map((x) => (
                <tr key={x.cause} className="border-b border-line align-top last:border-0">
                  <td className="py-2 pr-3">
                    <span className="font-medium text-ink">{x.label}</span>
                    <span className="mt-0.5 block text-[12px] text-ink-3">{x.explanation}</span>
                  </td>
                  <td className="px-3 py-2 text-right tabular">{num(x.count)}</td>
                  <td className="px-3 py-2 text-right tabular">{x.distinctNumbers ? num(x.distinctNumbers) : "—"}</td>
                  <td className={cn("py-2 pl-3 text-[12px]", x.remedy === "needs_approval" ? "font-semibold text-ink" : "text-ink-2")}>{REMEDY[x.remedy]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <ul className="mt-3 space-y-1 border-t border-line pt-3 text-[12px] text-ink-2">
          <li>
            Calls matched by a number that is on 2 or 3 customers (currently linked to all of them): {num(c.phoneMatchedToSeveralCustomers)}
          </li>
          <li>
            Calls attached only to an account or contact: {num(c.attachedOnlyToAccountOrContact.count)}, of which{" "}
            {num(c.attachedOnlyToAccountOrContact.reachingNoLeadOrOpportunity)} lead to no lead or quote the dashboard has.
          </li>
        </ul>
      </CardContent>
    </Card>
  );
}

export async function DataChecksTab({ viewer, preset }: { viewer: Viewer; preset: string | null }) {
  const chosen: Preset = PRESETS.some((p) => p.key === preset) ? (preset as Preset) : "last_30_days";
  const { w, checks: d, calls } = await dataChecksData(viewer, chosen);
  const q = w.ctx.dataQuality;

  return (
    <div className="space-y-8">
      <Notice>
        Before a metric counts toward anyone&apos;s score, check that the records behind it are complete. These checks count what has
        actually been synced from Salesforce for {formatKeySpan(d.range.startKey, d.range.endKey)}. Nothing here changes any data.
      </Notice>

      <nav className="flex flex-wrap gap-1.5" aria-label="Period">
        {PRESETS.map((p) => (
          <Link
            key={p.key}
            href={`/settings?tab=data&period=${p.key}`}
            aria-current={p.key === chosen ? "page" : undefined}
            className={cn(
              "rounded-full border px-3 py-1 text-[13px]",
              p.key === chosen ? "border-navy bg-navy text-white" : "border-line-strong bg-surface text-ink-2 hover:bg-hover",
            )}
          >
            {p.label}
          </Link>
        ))}
      </nav>

      <Section title="Findings">
        <div className="grid gap-3 lg:grid-cols-2">
          {d.checks.map((c) => {
            const L = LEVEL[c.level];
            const Icon = L.icon;
            return (
              <Card key={c.key}>
                <CardContent className="pt-4">
                  <div className="flex items-start gap-2">
                    <Icon className={cn("mt-0.5 size-4 shrink-0", L.cls)} aria-label={L.label} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <h3 className="text-[14px] font-semibold">{c.title}</h3>
                        <span className="text-[11px] font-medium text-ink-3">{L.label}</span>
                      </div>
                      <p className="mt-1 text-[13px] text-ink">{c.finding}</p>
                      {c.advice && <p className="mt-1 text-[12px] text-ink-2">{c.advice}</p>}
                      {c.figures.length > 0 && (
                        <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[12px]">
                          {c.figures.map((f) => (
                            <div key={f.label}>
                              <dt className="inline text-ink-3">{f.label}: </dt>
                              <dd className="inline font-medium tabular">{f.value}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </Section>

      <Section
        title="Where the numbers drop off"
        description="Every line in a box counts from the same records as its first line, so each percentage is a share of that first line. A big drop shows where activity is missing or not linked."
      >
        <div className="grid gap-3 lg:grid-cols-3">
          <Funnel title="New leads → first contact" steps={d.leadFunnel} />
          <Funnel title="Quotes → follow-up" note={d.followUpCohort} steps={d.followUpFunnel} />
          <Funnel title="Quotes → talk after quote" note={d.engagementCohort} steps={d.engagementFunnel} />
        </div>
      </Section>

      <Section title="Activity imported" description="Reps' own activity in this period, excluding automated and administrative records.">
        <Card>
          <table className="w-full border-collapse text-[13px]">
            <thead className="border-b border-line bg-[#fafbfc] text-[11px] font-semibold text-ink-3">
              <tr>
                <th className="px-4 py-2 text-left">Kind</th>
                <th className="px-4 py-2 text-right">Records</th>
                <th className="px-4 py-2 text-right">Attached in Salesforce</th>
                <th className="px-4 py-2 text-right">Matched by phone number</th>
              </tr>
            </thead>
            <tbody>
              {d.activityByKind.map((a) => (
                <tr key={a.kind} className="border-b border-line last:border-0">
                  <td className="px-4 py-2">{a.kind}</td>
                  <td className={cn("px-4 py-2 text-right tabular", a.total === 0 && "text-bad-ink")}>{a.total.toLocaleString("en-US")}</td>
                  <td className="px-4 py-2 text-right tabular">{a.total ? `${((a.linked / a.total) * 100).toFixed(0)}%` : "—"}</td>
                  <td className="px-4 py-2 text-right tabular">{a.total && a.byPhone ? `${((a.byPhone / a.total) * 100).toFixed(0)}%` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </Section>

      <Section
        title="Outbound calls not linked to a customer"
        description="Why some outbound calls in this period aren't tied to a lead, quote or customer. Counted the same way as the table above. Nothing here links or changes any call."
      >
        <UnlinkedCalls c={calls} />
      </Section>

      <Section title="About this data" description="Clean-up applied to every figure in the dashboard (all time).">
        <Card>
          <CardContent className="pt-4">
            <ul className="grid gap-1 text-[13px] text-ink-2 sm:grid-cols-2">
              <li>Duplicate call logs removed: {q.duplicateCallsRemoved.toLocaleString()}</li>
              <li>Call legs answered on another phone (not counted): {q.routedCallLegsRemoved.toLocaleString()}</li>
              <li>Calls with more than one log for one person (figures they affect are provisional): {q.ambiguousCallCopies.toLocaleString()}</li>
              <li>Calls whose logs name different records (links not combined): {q.callsWithConflictingLinks.toLocaleString()}</li>
              <li>Quote revisions grouped into one quote: {q.quoteRevisionsGrouped.toLocaleString()}</li>
              <li>Payments grouped into single deals: {q.transactionsGroupedIntoDeals.toLocaleString()}</li>
              <li>Records owned by people outside the roster (excluded): {q.recordsOwnedByNonRoster.toLocaleString()}</li>
              <li>Leads without a product line: {q.leadsWithoutProductLine.toLocaleString()}</li>
              <li>Quoted opportunities without a product line: {q.quotedOppsWithoutProductLine.toLocaleString()}</li>
              <li>Quoted opportunities without an amount: {q.quotedOppsWithoutAmount.toLocaleString()}</li>
              <li>Calls with an unknown result: {q.callsWithUnknownResult.toLocaleString()}</li>
              <li>Calls without a duration: {q.callsWithoutDuration.toLocaleString()}</li>
              <li>
                Call data available from: {dateOnly(`${w.rules.callDataAvailableFrom}T12:00:00Z`, w.rules.timezone)} (earlier periods show N/A, not zero)
              </li>
            </ul>
          </CardContent>
        </Card>
      </Section>
    </div>
  );
}
