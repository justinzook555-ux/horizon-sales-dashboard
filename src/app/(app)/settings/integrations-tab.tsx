import { CheckCircle2, CircleDashed, ExternalLink, XCircle } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { ConfirmButton } from "@/components/settings/confirm-button";
import { Notice, Section } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import type { Viewer } from "@/lib/auth/permissions";
import type { SourceFreshness, SyncRun } from "@/lib/data/repository";
import { dateTime, money, num, relativeAge } from "@/lib/format";
import { MAPPING_SECTIONS, sectionProblems, type MappingSection, type SalesforceMapping } from "@/lib/integrations/salesforce/mapping";
import type { DataQuality } from "@/lib/metrics/context";
import { integrationsData, type IntegrationsData } from "@/lib/services/settings";
import { loadWorld } from "@/lib/services/world";
import { cn } from "@/lib/utils";
import {
  disconnectQuickBooksAction,
  mapQuickBooksRepAction,
  saveQuickBooksMappingAction,
  saveSalesforceMappingAction,
  setQuickBooksForSalesAction,
} from "./actions";
import { SyncNowButton } from "./sync-now-button";

const STATE: Record<SourceFreshness["state"], { label: string; variant: "good" | "warning" | "critical" | "neutral" | "brand" }> = {
  fresh: { label: "Up to date", variant: "good" },
  stale: { label: "Behind schedule", variant: "warning" },
  failing: { label: "Last run failed or blocked", variant: "critical" },
  never: { label: "Never run", variant: "neutral" },
  not_configured: { label: "Not connected", variant: "neutral" },
  demo: { label: "Demo data", variant: "brand" },
};

const RUN_VARIANT: Record<SyncRun["status"], "good" | "warning" | "critical" | "neutral"> = {
  success: "good",
  partial: "warning",
  running: "neutral",
  failed: "critical",
  blocked: "critical",
};

function Text({ label, name, value, help, mono = true, placeholder }: { label: string; name: string; value: string | null; help?: ReactNode; mono?: boolean; placeholder?: string }) {
  return (
    <label className="block space-y-1">
      <span className="text-[12px] font-medium text-ink-2">{label}</span>
      <Input name={name} defaultValue={value ?? ""} placeholder={placeholder} className={mono ? "font-mono text-[12px]" : ""} />
      {help && <span className="block text-[12px] text-ink-3">{help}</span>}
    </label>
  );
}

function List({ label, name, values, help }: { label: string; name: string; values: string[]; help?: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-[12px] font-medium text-ink-2">{label}</span>
      <Textarea name={name} defaultValue={values.join("\n")} rows={Math.max(2, Math.min(6, values.length + 1))} className="font-mono text-[12px]" />
      {help && <span className="block text-[12px] text-ink-3">{help}</span>}
    </label>
  );
}

const THREE_D_HELP =
  "One per line. A checkbox or link field marks a record when it is ticked or filled in (e.g. X3D_Quote__c); for a picklist, add = and the values that count (e.g. c_form_source__c = Barn Builder). A quote is 3-D when its opportunity or the lead it came from is marked; 3-D quotes need a phone call for follow-up. Needs the 3-D builder database update (docs/SETUP.md, step 2) first. Leave empty if unused.";
const PHONE_HELP =
  "One API name per line. A call logged with no record attached is linked to the lead or customer whose number it dialed (or called from). Numbers are compared as 10 digits, so formatting doesn't matter.";

function SectionFields({ k, m }: { k: MappingSection; m: SalesforceMapping }) {
  switch (k) {
    case "leads":
      return (
        <>
          <Text label="Lead product line field" name="productLineField" value={m.leads.productLineField} placeholder="e.g. Product_Line__c" help="API name of the Lead field holding Barns, Sheds, Kennels, Greenhouses or Coops. Leave empty if leads have none." />
          <List label="Fields that mark a 3-D builder lead" name="threeDFields" values={m.leads.threeDFields} help={THREE_D_HELP} />
          <List label="Lead phone fields" name="phoneFields" values={m.leads.phoneFields} help={PHONE_HELP} />
        </>
      );
    case "opportunities": {
      const o = m.opportunities;
      return (
        <>
          <Text label="Opportunity product line field" name="productLineField" value={o.productLineField} placeholder="e.g. Product_Line__c" />
          <List label="Fields that mark a 3-D builder opportunity" name="threeDFields" values={o.threeDFields} help={THREE_D_HELP} />
          <List label="Customer phone fields (read through the opportunity)" name="phoneFields" values={o.phoneFields} help={PHONE_HELP} />
          <List
            label="Stages that count as a sale"
            name="wonStageValues"
            values={o.wonStageValues}
            help="One per line, e.g. Order. Opportunities in these stages count as won even though Salesforce still has them open. Salesforce's own Closed Won stage always counts."
          />
          <Text label="Won/lost date field" name="closedAtField" value={o.closedAtField} help="CloseDate holds a date only (treated as the start of that day). Used only once an opportunity is closed or in a sale stage; if this field is empty on a record, CloseDate is used." />
          <Text label="Amount field" name="amountField" value={o.amountField} />
          <Text label="Primary contact field" name="contactField" value={o.contactField} help="Links calls and emails with the contact to this opportunity. Leave empty if unused." />
        </>
      );
    }
    case "quotes": {
      const q = m.quotes;
      return (
        <>
          <Text label="Quote object" name="object" value={q.object} help="Quote is Salesforce's standard object. CPQ or custom tools use another object, e.g. SBQQ__Quote__c." />
          <Text label="Link to opportunity" name="opportunityField" value={q.opportunityField} />
          <Text label="Quote amount" name="amountField" value={q.amountField} />
          <Text label="Date the quote was sent" name="sentAtField" value={q.sentAtField} help="Leave empty to use the date the quote was created. Win rate and follow-up timing start from this date." />
          <Text label="Status field" name="statusField" value={q.statusField} />
          <Text label="Name field" name="nameField" value={q.nameField} />
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-ink-2">Each quote version sent is saved as a PDF on the opportunity</span>
            <NativeSelect name="pdfFilesAreQuotes" defaultValue={q.pdfFilesAreQuotes ? "true" : "false"} className="max-w-32">
              <option value="false">No</option>
              <option value="true">Yes</option>
            </NativeSelect>
            <span className="block text-[12px] text-ink-3">
              Yes: every PDF in an opportunity&apos;s Files counts as one quote sent, dated when it was saved, so revised quotes are counted. PDFs saved after the sale are ignored. Win rate still counts each opportunity once.
            </span>
          </label>
        </>
      );
    }
    case "calls": {
      const c = m.calls;
      return (
        <>
          <Text label="Call direction field (Task)" name="directionField" value={c.directionField} help="A task with a value in this field is treated as a call." />
          <div className="grid gap-3 sm:grid-cols-2">
            <List label="Values meaning inbound" name="inboundValues" values={c.inboundValues} />
            <List label="Values meaning outbound" name="outboundValues" values={c.outboundValues} />
          </div>
          <Text label="Call length in seconds" name="durationSecondsField" value={c.durationSecondsField} />
          <Text label="Call outcome field" name="resultField" value={c.resultField} placeholder="Ask RingCentral / your Salesforce admin" help="Where RingCentral records whether the call connected, went to voicemail or was missed. Until this is set, connected-call measures show N/A." />
          <div className="grid gap-3 sm:grid-cols-3">
            <List label="Outcome values: connected" name="connectedValues" values={c.connectedValues} />
            <List label="Outcome values: voicemail" name="voicemailValues" values={c.voicemailValues} />
            <List label="Outcome values: missed" name="missedValues" values={c.missedValues} />
          </div>
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-ink-2">Treat calls of at least this many seconds as connected (optional)</span>
            <Input type="number" min={1} name="connectedIfSecondsAtLeast" defaultValue={c.connectedIfSecondsAtLeast ?? ""} className="max-w-32" />
            <span className="block text-[12px] text-ink-3">Leave empty unless management decides call length alone is good enough when no outcome is recorded.</span>
          </label>
          <Text label="Telephony session id (for removing duplicates)" name="callKeyField" value={c.callKeyField} />
          <Text label="When the call happened" name="occurredAtField" value={c.occurredAtField} help="CreatedDate is when the task was logged. Use another field if RingCentral records the call start separately." />
          <Text label="Number dialed (outbound calls)" name="toNumberField" value={c.toNumberField} help="Used to match a call logged with nothing attached to the lead or customer with that number. Leave empty to turn matching off." />
          <Text label="Caller's number (inbound calls)" name="fromNumberField" value={c.fromNumberField} />
        </>
      );
    }
    case "emails": {
      const e = m.emails;
      return (
        <>
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-ink-2">Email tasks with no matching email message</span>
            <NativeSelect name="taskWithoutMessage" defaultValue={e.taskWithoutMessage} className="max-w-sm">
              <option value="ignore">Ignore them</option>
              <option value="outbound">Count them as emails sent by the rep</option>
            </NativeSelect>
          </label>
          <List label="Subjects containing any of these are automated" name="automatedSubjectContains" values={e.automatedSubjectContains} help="One per line, e.g. Out of office, Automatic reply, Your quote is ready." />
          <List label="Automated senders" name="automatedFromAddresses" values={e.automatedFromAddresses} help="Full addresses, or @domain.com for a whole domain (e.g. a marketing tool)." />
        </>
      );
    }
    case "tasks": {
      const t = m.tasks;
      return (
        <>
          <List label="Task types that are real conversations" name="conversationTypeValues" values={t.conversationTypeValues} help="Values of the Task Type field, e.g. In-person visit. These count as verified conversations." />
          <List label="Task types that are administrative" name="administrativeTypeValues" values={t.administrativeTypeValues} help="Never counted as customer contact." />
          <List label="Automation users (Salesforce User Ids)" name="automatedUserIds" values={t.automatedUserIds} help="Activity owned or created by these users is treated as automated." />
        </>
      );
    }
    case "sequences": {
      const q = m.sequences;
      return (
        <>
          <Text label="Sequence message object" name="object" value={q.object} help="The object behind the lead's Sequence History list (one record per message, numbered SS-…). Setup → Object Manager shows its API name." />
          <Text label="Link to the lead" name="leadField" value={q.leadField} />
          <div className="grid gap-3 sm:grid-cols-3">
            <Text label="Link to the opportunity (optional)" name="opportunityField" value={q.opportunityField} />
            <Text label="Link to the account (optional)" name="accountField" value={q.accountField} />
            <Text label="Link to the contact (optional)" name="contactField" value={q.contactField} />
          </div>
          <Text label="Link to the sequence" name="sequenceField" value={q.sequenceField} help="Tells one sequence from another (e.g. Horse Barn). A lead counts as put on a sequence when its messages were created." />
          <Text label="When the message is sent" name="dateField" value={q.dateField} help="Scheduled Date (Time). A date-only field such as Date Scheduled counts as the start of that day." />
          <Text label="Status field" name="statusField" value={q.statusField} help="Leave empty only if every record counts." />
          <List label="Status values that count" name="countedValues" values={q.countedValues} help="One per line: Sent and Scheduled. A lead with a scheduled message has been put on a sequence; each message counts as follow-up once its date comes. Other statuses (e.g. cancelled) don't count." />
          <Text label="Sequence name (optional)" name="nameField" value={q.nameField} help="Shown as the message's subject, e.g. c_sequence__r.Name." />
        </>
      );
    }
    case "productLines":
      return (
        <label className="block space-y-1">
          <span className="text-[12px] font-medium text-ink-2">Values that differ from the product line names</span>
          <Textarea
            name="aliases"
            defaultValue={Object.entries(m.productLines.aliases)
              .map(([a, b]) => `${a} = ${b}`)
              .join("\n")}
            rows={4}
            className="font-mono text-[12px]"
            placeholder={"Garden Shed = Sheds\nDog Kennel = Kennels"}
          />
          <span className="block text-[12px] text-ink-3">
            One per line: Salesforce value = Barns, Sheds, Kennels, Greenhouses or Coops. Exact names match automatically; anything else appears in the data-quality report.
          </span>
        </label>
      );
  }
}

function daytimeText(at: string | null, tz: string, asOf: Date): string {
  return at ? `Last started ${dateTime(at, tz)} (${relativeAge(at, asOf)})` : "Not started yet (needs a one-time setup in Supabase).";
}

function qualityRows(q: DataQuality): { label: string; value: number; good: boolean; detail: string }[] {
  return [
    { label: "Calls with no recognised outcome", value: q.callsWithUnknownResult, good: q.callsWithUnknownResult === 0, detail: "Connected-call measures need the call outcome mapping." },
    { label: "Calls with no duration", value: q.callsWithoutDuration, good: q.callsWithoutDuration === 0, detail: "Excluded from talk time." },
    { label: "Duplicate call logs removed", value: q.duplicateCallsRemoved, good: true, detail: "The same call leg logged twice: counted once." },
    {
      label: "Call legs answered on another phone",
      value: q.routedCallLegsRemoved,
      good: true,
      detail: "An unanswered leg (RingCentral \"Stopped\" at Horizon) of a call whose session id is shared by a leg that was answered or went to voicemail, or a repeat ring of a call nobody answered: not counted as anyone's call or missed call.",
    },
    {
      label: "Calls with more than one log for one person",
      value: q.ambiguousCallCopies,
      good: q.ambiguousCallCopies === 0,
      detail:
        "One person has several logs with the same call session id and direction. The data can't tell one call logged twice from separate calls (e.g. a call transferred back), so figures they could change are marked provisional and aren't scored unless every reading agrees. Their CALL_UNIQUE_ID values in Salesforce may help tell them apart, but what that id identifies per leg isn't confirmed.",
    },
    {
      label: "Calls whose logs name different records",
      value: q.callsWithConflictingLinks,
      good: q.callsWithConflictingLinks === 0,
      detail: "Logs of one call are linked to different leads, contacts, opportunities or accounts. Each log keeps its own links; none are combined.",
    },
    { label: "Leads with no product line", value: q.leadsWithoutProductLine, good: q.leadsWithoutProductLine === 0, detail: "Product line filters fall back to the rep's assigned lines." },
    { label: "Quoted opportunities with no product line", value: q.quotedOppsWithoutProductLine, good: q.quotedOppsWithoutProductLine === 0, detail: "Same fallback as above." },
    { label: "Quoted opportunities with no amount", value: q.quotedOppsWithoutAmount, good: q.quotedOppsWithoutAmount === 0, detail: "Left out of dollar win rate." },
    { label: "Quote revisions grouped", value: q.quoteRevisionsGrouped, good: true, detail: "Revisions of one opportunity's quote count once." },
    { label: "Transactions grouped into deals", value: q.transactionsGroupedIntoDeals, good: true, detail: "Deposits and installments count as one deal." },
    { label: "Records owned by people not on the roster", value: q.recordsOwnedByNonRoster, good: true, detail: "Not counted (includes excluded people)." },
  ];
}

export async function IntegrationsTab({ viewer }: { viewer: Viewer }) {
  const [d, w] = await Promise.all([integrationsData(viewer), loadWorld()]);
  const runs = await w.repo.getSyncRuns(40);
  const tz = w.rules.timezone;
  const live = d.live;

  return (
    <div className="space-y-8">
      {!live && (
        <Notice tone="warning">
          Demo mode: the dashboard is showing generated demonstration data and has no Salesforce or QuickBooks connection. This page shows what an
          administrator sets up when going live (see docs/SETUP.md); the forms are disabled until then.
        </Notice>
      )}
      {d.loadError && <Notice tone="warning">Some connection details could not be loaded: {d.loadError}</Notice>}

      <Section
        title="Sync status"
        description="Salesforce, RingCentral and QuickBooks sync every 15 minutes during the working day on weekdays (started by Supabase's scheduler) and once every night; a reconciliation also runs nightly. Sync now runs one straight away and keeps going until it's caught up."
      >
        <div className="grid gap-3 md:grid-cols-3">
          {w.sync.sources.map((s) => (
            <Card key={s.source}>
              <CardContent className="space-y-2 pt-4">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-[14px] font-semibold">{s.label}</p>
                  <Badge variant={STATE[s.state].variant}>{STATE[s.state].label}</Badge>
                </div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
                  <dt className="text-ink-3">Last success</dt>
                  <dd>{s.lastSuccessAt ? `${dateTime(s.lastSuccessAt, tz)} (${relativeAge(s.lastSuccessAt, w.asOf)})` : "—"}</dd>
                  <dt className="text-ink-3">Last attempt</dt>
                  <dd>{s.lastAttemptAt ? dateTime(s.lastAttemptAt, tz) : "—"}</dd>
                  <dt className="text-ink-3">Schedule</dt>
                  <dd>{s.schedule}</dd>
                  {live && (s.source === "salesforce" || s.source === "quickbooks") && (
                    <>
                      <dt className="text-ink-3">Daytime refresh</dt>
                      <dd>{daytimeText(d.daytimeStarts[s.source], tz, w.asOf)}</dd>
                    </>
                  )}
                </dl>
                {s.message && <p className="text-[12px] text-ink-2">{s.message}</p>}
                <SyncNowButton
                  source={s.source}
                  sourceLabel={s.label}
                  label={s.source === "reconcile" ? "Run reconciliation now" : "Sync now"}
                  disabled={!live || (s.source === "salesforce" && !d.salesforceConfigured) || (s.source === "quickbooks" && !d.qbConnection.connected)}
                />
              </CardContent>
            </Card>
          ))}
        </div>
      </Section>

      <Section
        title="Server settings"
        description="Secret keys live only in Vercel's environment variables (Project → Settings → Environment Variables). This page shows whether each is set, never its value."
      >
        <Card>
          <Table>
            <THead>
              <TR>
                <TH>Setting</TH>
                <TH>Needed for</TH>
                <TH>Status</TH>
                <TH>Purpose</TH>
              </TR>
            </THead>
            <TBody>
              {d.checklist.map((c) => (
                <TR key={c.name}>
                  <TD className="font-mono text-[12px]">{c.name}</TD>
                  <TD className="text-[12px] text-ink-2">{{ always: "Always", live: "Live data", salesforce: "Salesforce", quickbooks: "QuickBooks", summaries: "Optional" }[c.needed]}</TD>
                  <TD>
                    {c.set ? (
                      <span className="inline-flex items-center gap-1 text-[12px] text-good-ink">
                        <CheckCircle2 className="size-3.5" aria-hidden /> Set
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[12px] text-ink-3">
                        <CircleDashed className="size-3.5" aria-hidden /> Not set
                      </span>
                    )}
                  </TD>
                  <TD className="text-[12px] text-ink-2">{c.purpose}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      </Section>

      <Section
        title="Salesforce field mapping"
        description="Which Salesforce fields hold each piece of data. Standard fields are pre-filled as suggestions only. Scan the Salesforce setup to see Horizon's real fields and values, compare each section, then tick Verified. Nothing is imported from a section until it is verified."
        actions={
          live && d.salesforceConfigured ? (
            <Link
              href="/settings/salesforce-report"
              className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-[13px] font-medium hover:bg-hover"
            >
              Scan Salesforce setup
            </Link>
          ) : (
            <Button variant="outline" disabled title={live ? "Set the Salesforce settings in Vercel first." : "Not available in demo mode."}>
              Scan Salesforce setup
            </Button>
          )
        }
      >
        {d.sfBlocked && (
          <div className="mb-3">
            <Notice tone="warning">{d.sfBlocked}</Notice>
          </div>
        )}
        <div className="space-y-3">
          {MAPPING_SECTIONS.map((s) => {
            const problems = sectionProblems(d.sfMapping, s.key);
            const ready = problems.length === 0;
            return (
              <Card key={s.key}>
                <details open={!ready && s.required && live}>
                  <summary className="flex cursor-pointer list-none items-start justify-between gap-3 px-5 py-4">
                    <div>
                      <p className="text-[15px] font-semibold">{s.label}</p>
                      <p className="mt-0.5 text-[13px] text-ink-3">{s.explains}</p>
                    </div>
                    <span className="flex shrink-0 gap-1">
                      <Badge variant="outline">{s.required ? "Required" : "Optional"}</Badge>
                      <Badge variant={ready ? "good" : s.required ? "warning" : "neutral"}>{ready ? "Verified" : "Not verified"}</Badge>
                    </span>
                  </summary>
                  <form action={saveSalesforceMappingAction} className="space-y-3 border-t border-line px-5 py-4">
                    <fieldset disabled={!live} className="space-y-3">
                      <input type="hidden" name="section" value={s.key} />
                      <SectionFields k={s.key} m={d.sfMapping} />
                      {problems.filter((p) => p !== "Not verified yet.").map((p) => (
                        <p key={p} className="text-[12px] text-warn-ink">
                          {p}
                        </p>
                      ))}
                      <label className="flex items-center gap-2 border-t border-line pt-3 text-[13px] font-medium">
                        <input type="checkbox" name="verified" defaultChecked={d.sfMapping[s.key].verified} className="size-4 accent-navy" />
                        Verified against Horizon&apos;s Salesforce
                      </label>
                      <Button size="sm" type="submit">
                        Save {s.label.toLowerCase()} mapping
                      </Button>
                    </fieldset>
                  </form>
                </details>
              </Card>
            );
          })}
        </div>
      </Section>

      <QuickBooksSection d={d} tz={tz} />

      <Section title="Data completeness" description="Checks on the records currently loaded into the dashboard, plus the latest nightly reconciliation.">
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Loaded data</CardTitle>
                <CardDescription>{w.isDemo ? "Demo data." : "Records currently used by the dashboard."}</CardDescription>
              </div>
            </CardHeader>
            <Table>
              <TBody>
                {qualityRows(w.ctx.dataQuality).map((r) => (
                  <TR key={r.label}>
                    <TD className="w-6">
                      {r.good ? <CheckCircle2 className="size-4 text-good-ink" aria-label="OK" /> : <XCircle className="size-4 text-warn-ink" aria-label="Needs attention" />}
                    </TD>
                    <TD>
                      {r.label}
                      <span className="block text-[12px] text-ink-3">{r.detail}</span>
                    </TD>
                    <TD className="text-right tabular-nums">{num(r.value)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </Card>
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Nightly reconciliation</CardTitle>
                <CardDescription>{d.report ? `Generated ${dateTime(d.report.generatedAt, tz)}` : "No reconciliation has run yet."}</CardDescription>
              </div>
            </CardHeader>
            {d.report && (
              <Table>
                <TBody>
                  {d.report.checks.map((c) => (
                    <TR key={c.label}>
                      <TD className="w-6">
                        {c.ok ? <CheckCircle2 className="size-4 text-good-ink" aria-label="OK" /> : <XCircle className="size-4 text-warn-ink" aria-label="Needs attention" />}
                      </TD>
                      <TD>
                        {c.label}
                        <span className="block text-[12px] text-ink-3">{c.detail}</span>
                      </TD>
                      <TD className="text-right tabular-nums">{c.value}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
            {d.report?.notes.length ? <CardContent className="pt-3 text-[12px] text-ink-2">{d.report.notes.join(" ")}</CardContent> : null}
          </Card>
        </div>
      </Section>

      <Section title="Sync history" description="The most recent runs, newest first.">
        <Card>
          <Table>
            <THead>
              <TR>
                <TH>Started</TH>
                <TH>Source</TH>
                <TH>Job</TH>
                <TH>Result</TH>
                <TH className="text-right">Read</TH>
                <TH className="text-right">Saved</TH>
                <TH>Message</TH>
              </TR>
            </THead>
            <TBody>
              {runs.map((r) => (
                <TR key={r.id}>
                  <TD className="whitespace-nowrap text-[12px]">{dateTime(r.startedAt, tz)}</TD>
                  <TD className="capitalize">{r.source}</TD>
                  <TD className="text-[12px] text-ink-2">{r.job}</TD>
                  <TD>
                    <Badge variant={RUN_VARIANT[r.status]}>{r.status}</Badge>
                  </TD>
                  <TD className="text-right tabular-nums">{num(r.recordsRead)}</TD>
                  <TD className="text-right tabular-nums">{num(r.recordsWritten)}</TD>
                  <TD className="max-w-md text-[12px] text-ink-2">{r.message}</TD>
                </TR>
              ))}
              {!runs.length && (
                <TR>
                  <TD colSpan={7} className="py-6 text-center text-ink-3">
                    {live ? "No sync has run yet." : "Demo mode has no sync runs."}
                  </TD>
                </TR>
              )}
            </TBody>
          </Table>
        </Card>
      </Section>
    </div>
  );
}

function QuickBooksSection({ d, tz }: { d: IntegrationsData; tz: string }) {
  const m = d.qbMapping;
  const live = d.live;
  const canConnect = live && d.quickbooksConfigured;
  return (
    <Section
      title="QuickBooks (official sales)"
      description="QuickBooks is the preferred source for dollars sold. Until it is connected, mapped and verified, dollars sold come from Salesforce closed-won opportunities and are labelled provisional."
    >
      <div className="grid gap-4 lg:grid-cols-[1fr_2fr]">
        <div className="space-y-4">
          <Card>
            <CardContent className="space-y-3 pt-4">
              <div className="flex items-start justify-between gap-2">
                <p className="text-[15px] font-semibold">Connection</p>
                <Badge variant={d.qbConnection.connected ? "good" : "neutral"}>{d.qbConnection.connected ? "Connected" : "Not connected"}</Badge>
              </div>
              {d.qbConnection.connected ? (
                <>
                  <p className="text-[12px] text-ink-2">
                    Company id {d.qbConnection.realmId}. Sign-in renews automatically; it must be reconnected only if unused until{" "}
                    {d.qbConnection.refreshExpiresAt ? dateTime(d.qbConnection.refreshExpiresAt, tz) : "—"}.
                  </p>
                  <form action={disconnectQuickBooksAction}>
                    <ConfirmButton size="sm" variant="outline" message="Disconnect QuickBooks? Dollars sold will switch back to Salesforce (provisional). Imported transactions are kept.">
                      Disconnect
                    </ConfirmButton>
                  </form>
                </>
              ) : (
                <>
                  <p className="text-[12px] text-ink-2">
                    {canConnect
                      ? "An administrator signs in to QuickBooks and approves read-only access. You'll come back here afterwards."
                      : "Set the QuickBooks settings listed above first (see docs/SETUP.md)."}
                  </p>
                  {canConnect ? (
                    <Button asChild size="sm">
                      <a href="/api/quickbooks/connect">
                        Connect QuickBooks <ExternalLink aria-hidden />
                      </a>
                    </Button>
                  ) : (
                    <Button size="sm" disabled>
                      Connect QuickBooks
                    </Button>
                  )}
                </>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardContent className="space-y-3 pt-4">
              <p className="text-[15px] font-semibold">Source for dollars sold</p>
              <p className="text-[13px]">
                Currently: <strong>{d.useQuickBooks ? "QuickBooks (official)" : "Salesforce closed-won (provisional)"}</strong>
              </p>
              {d.qbProblems.length > 0 && !d.useQuickBooks && (
                <ul className="list-disc space-y-0.5 pl-4 text-[12px] text-ink-2">
                  {(d.qbConnection.connected ? d.qbProblems : ["Connect QuickBooks.", ...d.qbProblems]).map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              )}
              <form action={setQuickBooksForSalesAction}>
                <input type="hidden" name="value" value={d.useQuickBooks ? "false" : "true"} />
                <Button size="sm" variant="outline" type="submit" disabled={!d.useQuickBooks && (!live || !d.qbConnection.connected || d.qbProblems.length > 0)}>
                  {d.useQuickBooks ? "Switch back to Salesforce (provisional)" : "Use QuickBooks for dollars sold"}
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>How QuickBooks transactions become deals</CardTitle>
              <CardDescription>QuickBooks Online has no built-in sales rep on invoices. Tell the dashboard where Horizon records it and how deposit and final invoices belong together.</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <form action={saveQuickBooksMappingAction}>
              <fieldset disabled={!live} className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-ink-2">Sales rep is recorded in</span>
                  <NativeSelect name="repSource" defaultValue={m.repSource}>
                    <option value="none">Not chosen yet</option>
                    <option value="custom_field">A custom field</option>
                    <option value="class">Class</option>
                    <option value="department">Location / department</option>
                  </NativeSelect>
                </label>
                <Text label="Custom field name (if a custom field)" name="repCustomFieldName" value={m.repCustomFieldName} mono={false} placeholder="e.g. Sales Rep" />
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-ink-2">One order is identified by</span>
                  <NativeSelect name="dealGrouping" defaultValue={m.dealGrouping}>
                    <option value="none">Not chosen yet</option>
                    <option value="custom_field">A custom field (order or opportunity number)</option>
                    <option value="doc_number_prefix">Invoice number before a separator (1042-1, 1042-2)</option>
                    <option value="linked_estimate">The estimate it was progress-invoiced from</option>
                    <option value="each_transaction">Every transaction is its own deal</option>
                  </NativeSelect>
                </label>
                <div className="grid grid-cols-[2fr_1fr] gap-2">
                  <Text label="Order custom field name" name="dealCustomFieldName" value={m.dealCustomFieldName} mono={false} />
                  <Text label="Separator" name="docNumberSeparator" value={m.docNumberSeparator} />
                </div>
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-ink-2">Dollars sold</span>
                  <NativeSelect name="amountBasis" defaultValue={m.amountBasis}>
                    <option value="excluding_tax">Exclude sales tax</option>
                    <option value="including_tax">Include sales tax</option>
                  </NativeSelect>
                </label>
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-ink-2">Product line comes from</span>
                  <NativeSelect name="productLineSource" defaultValue={m.productLineSource}>
                    <option value="none">Nowhere (use the rep&apos;s lines)</option>
                    <option value="class">Class</option>
                    <option value="custom_field">A custom field</option>
                  </NativeSelect>
                </label>
                <Text label="Product line custom field (if used)" name="productLineCustomFieldName" value={m.productLineCustomFieldName} mono={false} />
                <Text label="Salesforce Opportunity Id custom field (optional)" name="opportunityCustomFieldName" value={m.opportunityCustomFieldName} mono={false} />
                <div className="space-y-1.5 sm:col-span-2">
                  <label className="flex items-center gap-2 text-[13px]">
                    <input type="checkbox" name="includeSalesReceipts" defaultChecked={m.includeSalesReceipts} className="size-4 accent-navy" />
                    Include sales receipts (paid-at-sale transactions)
                  </label>
                  <label className="flex items-center gap-2 text-[13px]">
                    <input type="checkbox" name="includeCredits" defaultChecked={m.includeCredits} className="size-4 accent-navy" />
                    Subtract credit memos and refunds (from the deal they belong to)
                  </label>
                  <label className="flex items-center gap-2 border-t border-line pt-2 text-[13px] font-medium">
                    <input type="checkbox" name="verified" defaultChecked={m.verified} className="size-4 accent-navy" />
                    Verified with Horizon&apos;s bookkeeper
                  </label>
                </div>
                <div className="sm:col-span-2">
                  <Button size="sm" type="submit">
                    Save QuickBooks mapping
                  </Button>
                </div>
              </fieldset>
            </form>
          </CardContent>
        </Card>
      </div>

      {live && d.qbRepKeys.length > 0 && (
        <Card className="mt-4">
          <CardHeader>
            <div>
              <CardTitle>Match QuickBooks rep names to reps</CardTitle>
              <CardDescription>Each value found in QuickBooks in the last 12 months. Unmatched transactions are not counted for anyone.</CardDescription>
            </div>
          </CardHeader>
          <Table>
            <THead>
              <TR>
                <TH>QuickBooks value</TH>
                <TH className="text-right">Transactions</TH>
                <TH className="text-right">Amount</TH>
                <TH>Counts toward</TH>
              </TR>
            </THead>
            <TBody>
              {d.qbRepKeys.map((k) => (
                <TR key={k.key}>
                  <TD className={cn("font-medium", !k.repId && "text-warn-ink")}>{k.key}</TD>
                  <TD className="text-right tabular-nums">{num(k.transactions)}</TD>
                  <TD className="text-right tabular-nums">{money(k.amount)}</TD>
                  <TD>
                    <RepMatchForm k={k.key} repId={k.repId} />
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
    </Section>
  );
}

async function RepMatchForm({ k, repId }: { k: string; repId: string | null }) {
  const w = await loadWorld();
  const reps = w.allReps.filter((r) => !r.excluded);
  return (
    <form action={mapQuickBooksRepAction} className="flex items-center gap-2">
      <input type="hidden" name="key" value={k} />
      <NativeSelect name="repId" defaultValue={repId ?? ""} className="h-8 w-48" aria-label={`Rep for QuickBooks value ${k}`}>
        <option value="">Nobody (not counted)</option>
        {reps.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </NativeSelect>
      <Button size="xs" variant="outline" type="submit">
        Save
      </Button>
    </form>
  );
}
