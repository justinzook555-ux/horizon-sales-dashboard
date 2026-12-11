import { Notice, Section } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { canManageGoals, type Viewer } from "@/lib/auth/permissions";
import { KPI_HEADLINE, KPI_LABELS, MEASURES, type MeasureKey } from "@/lib/config/metrics";
import { PRODUCT_LINES } from "@/lib/config/roster";
import { formatMeasure } from "@/lib/format";
import { isEffective, type TargetRecord } from "@/lib/metrics/targets";
import { goalsData } from "@/lib/services/settings";
import { dateKeyInTz } from "@/lib/time/calendar";
import { formatKeySpan } from "@/lib/time/ranges";
import { addTargetAction, endTargetAction, loadReferenceFiguresAction } from "./actions";

const STATUS_VARIANT: Record<TargetRecord["status"], "good" | "warning" | "info" | "neutral"> = {
  approved: "good",
  verified: "good",
  provisional: "warning",
  proposed: "info",
  unverified: "neutral",
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export async function GoalsTab({ viewer }: { viewer: Viewer }) {
  const { w, baselines } = await goalsData(viewer);
  const admin = canManageGoals(viewer);
  const today = dateKeyInTz(w.asOf, w.rules.timezone);
  const repName = new Map(w.allReps.map((r) => [r.id, r.name]));
  const scopeLabel = (t: TargetRecord) =>
    t.scope === "company" ? "Company" : t.scope === "product_line" ? `${t.scopeId} line` : (repName.get(t.scopeId ?? "") ?? t.scopeId ?? "");
  const order = Object.keys(MEASURES) as MeasureKey[];
  const sortRecords = (a: TargetRecord, b: TargetRecord) =>
    order.indexOf(a.measure) - order.indexOf(b.measure) || a.kind.localeCompare(b.kind) || a.scope.localeCompare(b.scope) || scopeLabel(a).localeCompare(scopeLabel(b));
  const current = w.targets.filter((t) => isEffective(t, today)).sort(sortRecords);
  const history = [...w.targets].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const targetable = order.filter((m) => MEASURES[m].targetable);
  const reps = w.allReps.filter((r) => !r.excluded);

  const recordRow = (t: TargetRecord, withEnd: boolean) => (
    <TR key={t.id}>
      <TD className="font-medium">{MEASURES[t.measure]?.label ?? t.measure}</TD>
      <TD>{scopeLabel(t)}</TD>
      <TD>
        <span className="flex flex-wrap gap-1">
          <Badge variant="outline">{cap(t.kind)}</Badge>
          <Badge variant={STATUS_VARIANT[t.status]}>{cap(t.status)}</Badge>
        </span>
      </TD>
      <TD className="tabular-nums">{formatMeasure(t.value, MEASURES[t.measure]?.unit ?? "percent")}</TD>
      <TD className="whitespace-nowrap">
        {formatKeySpan(t.effectiveFrom, t.effectiveFrom)}
        {t.effectiveTo ? ` – ${formatKeySpan(t.effectiveTo, t.effectiveTo)}` : " onward"}
      </TD>
      <TD className="max-w-64 text-[12px] text-ink-2">
        {t.source}
        {t.notes && <span className="block text-ink-3">{t.notes}</span>}
      </TD>
      {withEnd && (
        <TD>
          {!t.effectiveTo && (
            <details>
              <summary className="cursor-pointer text-[13px] font-medium text-series-1">End…</summary>
              <form action={endTargetAction} className="mt-2 flex items-center gap-1.5">
                <input type="hidden" name="id" value={t.id} />
                <Input type="date" name="effectiveTo" defaultValue={today} min={t.effectiveFrom} aria-label="Last day in effect" className="h-8 w-36" />
                <Button size="xs" variant="outline" type="submit">
                  End
                </Button>
              </form>
            </details>
          )}
        </TD>
      )}
    </TR>
  );

  return (
    <div className="space-y-8">
      <Notice>
        Targets come from management; benchmarks are historical reference figures. Nothing here changes automatically. A rep&apos;s own
        target wins over their product line&apos;s, which wins over the company&apos;s. Records are never edited or deleted: changing a value
        adds a new record and ends the old one, so past periods are always judged against what applied at the time.
      </Notice>

      <Section title="In effect today" description="Targets drive the green / amber / red status on each card. Benchmarks are shown for comparison only.">
        <Card>
          <Table>
            <THead>
              <TR>
                <TH>Measure</TH>
                <TH>Applies to</TH>
                <TH>Type and status</TH>
                <TH>Value</TH>
                <TH>Effective</TH>
                <TH>Source</TH>
                {admin && <TH className="w-24" />}
              </TR>
            </THead>
            <TBody>
              {current.map((t) => recordRow(t, admin))}
              {!current.length && (
                <TR>
                  <TD colSpan={admin ? 7 : 6} className="py-6 text-center text-ink-3">
                    No targets or benchmarks yet. Cards show N/A for status until a target exists.
                  </TD>
                </TR>
              )}
            </TBody>
          </Table>
        </Card>
      </Section>

      <Section
        title={`Team ${w.rules.baselineDays}-day baselines`}
        description={`The team's own recent performance, with a suggested target ${w.rules.suggestedImprovementPercent}% better. Suggestions are never applied automatically; each rep's own baseline is on their page.`}
      >
        <Card>
          <Table>
            <THead>
              <TR>
                <TH>Measure</TH>
                <TH>Period</TH>
                <TH>Baseline</TH>
                <TH>Sample</TH>
                <TH>Suggested target</TH>
                <TH>Notes</TH>
              </TR>
            </THead>
            <TBody>
              {baselines.map((b) => {
                const unit = MEASURES[KPI_HEADLINE[b.key]].unit;
                return (
                  <TR key={b.key}>
                    <TD className="font-medium">
                      {KPI_LABELS[b.key]}
                      <span className="block text-[12px] font-normal text-ink-3">{MEASURES[KPI_HEADLINE[b.key]].label}</span>
                    </TD>
                    <TD className="whitespace-nowrap text-[12px] text-ink-2">{formatKeySpan(b.range.startKey, b.range.endKey)}</TD>
                    <TD className="tabular-nums">{formatMeasure(b.value, unit)}</TD>
                    <TD className="tabular-nums">{b.sample}</TD>
                    <TD className="tabular-nums">{b.suggestedTarget === null ? "—" : formatMeasure(b.suggestedTarget, unit)}</TD>
                    <TD className="max-w-72 text-[12px] text-ink-3">{b.note ?? ""}</TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </Card>
      </Section>

      {admin && (
        <Section title="Add a target or benchmark" description="Adding a record for a measure and scope that already has one ends the earlier record the day before the new one starts.">
          <Card>
            <CardContent className="pt-4">
              <form action={addTargetAction} className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                <label className="block space-y-1 xl:col-span-2">
                  <span className="text-[12px] font-medium text-ink-2">Measure</span>
                  <NativeSelect name="measure" required defaultValue="">
                    <option value="" disabled>
                      Choose…
                    </option>
                    {targetable.map((m) => (
                      <option key={m} value={m}>
                        {MEASURES[m].label}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-ink-2">Type</span>
                  <NativeSelect name="kind" defaultValue="target">
                    <option value="target">Target (management goal)</option>
                    <option value="benchmark">Benchmark (historical reference)</option>
                  </NativeSelect>
                </label>
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-ink-2">Status</span>
                  <NativeSelect name="status" defaultValue="proposed">
                    <optgroup label="Targets">
                      <option value="proposed">Proposed</option>
                      <option value="provisional">Provisional</option>
                      <option value="approved">Approved</option>
                    </optgroup>
                    <optgroup label="Benchmarks">
                      <option value="unverified">Unverified</option>
                      <option value="verified">Verified</option>
                    </optgroup>
                  </NativeSelect>
                </label>
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-ink-2">Applies to</span>
                  <NativeSelect name="scope" defaultValue="company">
                    <option value="company">Whole company</option>
                    <option value="product_line">A product line</option>
                    <option value="rep">One rep</option>
                  </NativeSelect>
                </label>
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-ink-2">Product line (if chosen)</span>
                  <NativeSelect name="productLine" defaultValue="">
                    <option value="">—</option>
                    {PRODUCT_LINES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-ink-2">Rep (if chosen)</span>
                  <NativeSelect name="repId" defaultValue="">
                    <option value="">—</option>
                    {reps.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-ink-2">Value</span>
                  <Input name="value" required inputMode="decimal" placeholder="e.g. 25 (%), 415000 ($), 35 (per week)" />
                </label>
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-ink-2">Starts</span>
                  <Input type="date" name="effectiveFrom" defaultValue={today} />
                </label>
                <label className="block space-y-1 xl:col-span-2">
                  <span className="text-[12px] font-medium text-ink-2">Source</span>
                  <Input name="source" placeholder="e.g. Approved at the January sales meeting" />
                </label>
                <label className="block space-y-1 md:col-span-2 xl:col-span-4">
                  <span className="text-[12px] font-medium text-ink-2">Notes (optional)</span>
                  <Textarea name="notes" className="min-h-14" />
                </label>
                <div className="md:col-span-2 xl:col-span-4">
                  <Button type="submit">Add record</Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </Section>
      )}

      {admin && (
        <Section
          title="Reference figures from the project brief"
          description="Loads the historical benchmarks (David Miller and Denise Chesnet) and proposed targets from the specification, labelled unverified, provisional or proposed exactly as given. Already-loaded figures are skipped."
        >
          <form action={loadReferenceFiguresAction}>
            <Button type="submit" variant="outline">
              Load reference figures
            </Button>
          </form>
        </Section>
      )}

      <Section title="Full history" description="Every target and benchmark ever recorded, newest first.">
        <details>
          <summary className="cursor-pointer text-[13px] font-medium text-series-1">Show {history.length} records</summary>
          <Card className="mt-3">
            <Table>
              <THead>
                <TR>
                  <TH>Measure</TH>
                  <TH>Applies to</TH>
                  <TH>Type and status</TH>
                  <TH>Value</TH>
                  <TH>Effective</TH>
                  <TH>Source</TH>
                </TR>
              </THead>
              <TBody>{history.map((t) => recordRow(t, false))}</TBody>
            </Table>
          </Card>
        </details>
      </Section>
    </div>
  );
}
