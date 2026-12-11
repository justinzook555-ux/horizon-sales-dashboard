import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { NoAccess } from "@/components/shell/no-access";
import { Notice, PageHeader, Section } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { canConfigureIntegrations } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { env, salesforceConfigured } from "@/lib/env";
import { dateTime, num } from "@/lib/format";
import { inspectSalesforce } from "@/lib/integrations/salesforce/inspect";
import { reportMarkdown, type ReportField, type ReportObject } from "@/lib/integrations/salesforce/inspect-report";
import { loadWorld } from "@/lib/services/world";

export const metadata: Metadata = { title: "Salesforce setup report" };
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Settings → Connections & data → "Scan Salesforce setup". Lists Horizon's
 * real Salesforce fields and values so the field mapping can be checked.
 * Read-only: it describes objects and counts values; nothing is changed or
 * stored.
 */
export default async function SalesforceReportPage() {
  const viewer = await requireViewer();
  if (!canConfigureIntegrations(viewer)) return <NoAccess message="Only administrators can scan the Salesforce setup." />;

  const back = (
    <Link href="/settings?tab=integrations" className="text-[13px] text-ink-3 hover:text-ink">
      ← Connections &amp; data
    </Link>
  );
  const header = (
    <PageHeader
      title="Salesforce setup report"
      description="Horizon's real Salesforce fields and values, for checking the field mapping. Reading this changes nothing in Salesforce. Open it next to the mapping forms (or download it) and go through each section with your Salesforce administrator."
    />
  );

  if (env.dataMode !== "live" || !salesforceConfigured()) {
    return (
      <>
        <div className="mb-2">{back}</div>
        {header}
        <Notice tone="warning">
          {env.dataMode !== "live"
            ? "Demo mode: there is no Salesforce connection to scan."
            : "The Salesforce settings (SALESFORCE_LOGIN_URL, SALESFORCE_CLIENT_ID, SALESFORCE_CLIENT_SECRET) are not set in Vercel yet. See docs/SETUP.md, section 4."}
        </Notice>
      </>
    );
  }

  return (
    <>
      <div className="mb-2">{back}</div>
      {header}
      <Suspense fallback={<Notice>Scanning Salesforce… this usually takes under a minute.</Notice>}>
        <Report />
      </Suspense>
    </>
  );
}

async function Report() {
  const [w, report] = await Promise.all([
    loadWorld(),
    inspectSalesforce().catch((e: unknown) => (e instanceof Error ? e : new Error(String(e)))),
  ]);
  if (report instanceof Error) {
    return (
      <Notice tone="warning">
        The scan could not finish: {report.message}. Check the Salesforce settings in Vercel and that the integration user can read Leads,
        Opportunities, Quotes and Tasks, then reload this page.
      </Notice>
    );
  }
  const tz = w.rules.timezone;
  const download = `data:text/markdown;charset=utf-8,${encodeURIComponent(reportMarkdown(report))}`;

  return (
    <div className="space-y-8">
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-4 text-[13px]">
          <div className="space-y-0.5 text-ink-2">
            <p>
              Scanned {dateTime(report.generatedAt, tz)} · API version {report.apiVersion} · API use{" "}
              {report.apiUsage ? `${num(report.apiUsage.used)} of ${num(report.apiUsage.max)} calls in the last 24 hours` : "unknown"}
            </p>
            <p>{report.quoteLikeObjects.length ? `Other quote-like objects found: ${report.quoteLikeObjects.join(", ")}` : "No custom quote objects found."}</p>
          </div>
          <a
            href={download}
            download={`salesforce-setup-${report.generatedAt.slice(0, 10)}.md`}
            className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-[13px] font-medium hover:bg-hover"
          >
            Download as a file
          </a>
        </CardContent>
      </Card>
      {report.problems.length > 0 && (
        <Notice tone="warning">
          {report.problems.map((p) => (
            <span key={p} className="block">
              {p}
            </span>
          ))}
        </Notice>
      )}

      <Section
        title="How values are actually used"
        description="Counts of the values Horizon's records really contain. Use these to fill in the lists in the mapping, for example which call results mean connected, voicemail or missed."
      >
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {report.usage.map((u) => (
            <Card key={u.label}>
              <CardContent className="pt-4">
                <p className="mb-2 text-[13px] font-semibold">{u.label}</p>
                {u.error ? (
                  <p className="text-[12px] text-ink-3">Couldn&apos;t count: {u.error}</p>
                ) : u.rows.length === 0 ? (
                  <p className="text-[12px] text-ink-3">No records.</p>
                ) : (
                  <Table>
                    <TBody>
                      {[...u.rows]
                        .sort((a, b) => b.count - a.count)
                        .map((r) => (
                          <TR key={r.value}>
                            <TD className="py-1 text-[12px]">{r.value === "null" || r.value === "(blank)" ? <span className="text-ink-3">(blank)</span> : r.value}</TD>
                            <TD className="py-1 text-right text-[12px] tabular">{num(r.count)}</TD>
                          </TR>
                        ))}
                    </TBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      </Section>

      <Section
        title="Objects and fields"
        description="Each object's fields. The likely ones for the mapping (product line, quote sent date, call result, RingCentral) are listed first; open “All fields” for the rest."
      >
        <div className="space-y-3">
          {report.objects.map((o) => (
            <ObjectCard key={o.name} o={o} />
          ))}
        </div>
      </Section>
    </div>
  );
}

function ObjectCard({ o }: { o: ReportObject }) {
  const notable = o.fields.filter((f) => f.notable);
  return (
    <Card>
      <details>
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-3.5">
          <span className="text-[14px] font-semibold">
            {o.label} <span className="font-mono text-[12px] font-normal text-ink-3">{o.name}</span>
          </span>
          <span className="flex gap-1">
            <Badge variant="neutral">{notable.length} likely</Badge>
            <Badge variant="outline">{o.fields.length} fields</Badge>
          </span>
        </summary>
        <div className="space-y-3 border-t border-line px-5 py-4">
          {notable.length > 0 ? <FieldTable fields={notable} /> : <p className="text-[12px] text-ink-3">No fields stand out by name.</p>}
          <details>
            <summary className="cursor-pointer text-[13px] text-ink-2">All fields ({o.fields.length})</summary>
            <div className="mt-2">
              <FieldTable fields={o.fields} />
            </div>
          </details>
        </div>
      </details>
    </Card>
  );
}

function FieldTable({ fields }: { fields: ReportField[] }) {
  return (
    <Table>
      <THead>
        <TR>
          <TH>Field (API name)</TH>
          <TH>Label</TH>
          <TH>Type</TH>
          <TH>Values</TH>
        </TR>
      </THead>
      <TBody>
        {fields.map((f) => (
          <TR key={f.name}>
            <TD className="font-mono text-[12px]">
              {f.name}
              {f.custom && <span className="ml-1.5 font-sans text-[11px] text-ink-3">custom</span>}
            </TD>
            <TD className="text-[12px]">{f.label}</TD>
            <TD className="text-[12px] text-ink-2">
              {f.type}
              {f.referenceTo.length > 0 && ` → ${f.referenceTo.join(", ")}`}
            </TD>
            <TD className="max-w-md text-[12px] text-ink-2">
              {f.picklist.slice(0, 25).join(", ")}
              {f.picklist.length > 25 && ` … (${f.picklist.length} in all)`}
            </TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}
