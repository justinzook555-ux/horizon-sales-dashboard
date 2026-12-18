import Link from "next/link";
import { Notice, Section } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input, NativeSelect } from "@/components/ui/input";
import { canManageGoals, type Viewer } from "@/lib/auth/permissions";
import { PRODUCT_LINES } from "@/lib/config/roster";
import { SCORE_METRICS, SCORE_METRIC_DEFS, type ScoreMetricKey } from "@/lib/config/scorecard";
import { isEffective, resolveTarget, type TargetRecord } from "@/lib/metrics/targets";
import { scoreValue } from "@/lib/scorecard-format";
import { scorecardSettingsData } from "@/lib/services/settings";
import { dateKeyInTz } from "@/lib/time/calendar";
import { formatKeySpan } from "@/lib/time/ranges";
import { applyRecommendedTargetsAction, approveScorecardTargetsAction, saveScorecardSettingsAction, saveScorecardTargetsAction } from "./actions";

const UNIT_HINT: Record<ScoreMetricKey, string> = {
  quotes_created: "quotes per rep per month",
  win_rate: "%",
  first_contact: "% contacted on time",
  follow_up: "%",
  action_items: "% of the period's list done",
  talk_before_quote: "%",
  outbound_calls: "calls per rep per week",
  talk_time: "hours per rep per week",
};

/** Value as typed into a form: talk time in hours, everything else as stored. */
function inputValue(key: ScoreMetricKey, v: number | null | undefined): string {
  if (v === null || v === undefined) return "";
  return SCORE_METRIC_DEFS[key].unit === "hours_per_week" ? String(Math.round((v / 60) * 100) / 100) : String(v);
}

function exact(targets: TargetRecord[], key: ScoreMetricKey, scope: TargetRecord["scope"], scopeId: string | null, today: string): TargetRecord | null {
  const m = SCORE_METRIC_DEFS[key].measure;
  return (
    targets
      .filter((t) => t.kind === "target" && t.measure === m && t.scope === scope && (t.scopeId ?? null) === scopeId && isEffective(t, today))
      .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0] ?? null
  );
}

const field = (key: ScoreMetricKey, scope: string, scopeId: string | null) => `t|${SCORE_METRIC_DEFS[key].measure}|${scope}|${scopeId ?? ""}`;

function SaveRow({ today, admin, label = "Save targets" }: { today: string; admin: boolean; label?: string }) {
  if (!admin) return null;
  return (
    <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-line pt-4">
      <label className="block space-y-1">
        <span className="text-[12px] font-medium text-ink-2">Status of new values</span>
        <NativeSelect name="status" defaultValue="proposed" className="w-40">
          <option value="proposed">Proposed</option>
          <option value="provisional">Provisional</option>
          <option value="approved">Approved</option>
        </NativeSelect>
      </label>
      <label className="block space-y-1">
        <span className="text-[12px] font-medium text-ink-2">Starts</span>
        <Input type="date" name="effectiveFrom" defaultValue={today} className="w-40" />
      </label>
      <label className="block min-w-64 flex-1 space-y-1">
        <span className="text-[12px] font-medium text-ink-2">Source</span>
        <Input name="source" placeholder="e.g. Agreed at the December sales meeting" />
      </label>
      <Button type="submit">{label}</Button>
    </div>
  );
}

function Cell({ name, value, placeholder, admin, wide, status }: { name: string; value: string; placeholder?: string; admin: boolean; wide?: boolean; status?: string | null }) {
  return (
    <span className="inline-flex flex-col items-end">
      <Input
        name={name}
        defaultValue={value}
        placeholder={placeholder}
        inputMode="decimal"
        disabled={!admin}
        className={`h-8 text-right tabular-nums ${wide ? "w-32" : "w-24"}`}
        aria-label={name}
      />
      {status && status !== "approved" && <span className="text-[10px] font-medium text-warn-ink">{status}, not approved</span>}
    </span>
  );
}

/** Button that approves every target in effect for one scope. */
function ApproveButton({ scope, admin }: { scope: "company" | "product_line" | "rep"; admin: boolean }) {
  if (!admin) return null;
  return (
    <form action={approveScorecardTargetsAction}>
      <input type="hidden" name="scope" value={scope} />
      <Button type="submit" variant="outline" size="sm">
        Approve targets shown
      </Button>
    </form>
  );
}

export async function ScorecardTab({ viewer }: { viewer: Viewer }) {
  const { w, team, range } = await scorecardSettingsData(viewer);
  const admin = canManageGoals(viewer);
  const today = dateKeyInTz(w.asOf, w.rules.timezone);
  const sc = w.rules.scorecard;
  const enabled = new Set(sc.scoredMetrics);
  const reps = w.allReps.filter((r) => !r.excluded && r.active);
  const lineMetrics: ScoreMetricKey[] = ["win_rate", "quotes_created"];
  const repMetrics: ScoreMetricKey[] = ["quotes_created"];
  /** Reps whose target in effect today is approved, per category. */
  const approvedReps = (k: ScoreMetricKey) =>
    reps.filter((r) => resolveTarget(w.targets, SCORE_METRIC_DEFS[k].measure, { repId: r.id, repProductLines: r.productLines }, today)?.status === "approved").length;

  return (
    <div className="space-y-8">
      <Notice>
        Each sales rep earns 1 point for every category where they meet their target. A category only counts when its data is marked
        verified below <strong>and</strong> the rep has an <strong>approved</strong> target and enough records. Otherwise the scorecard
        shows gray with the reason (not verified, no target, target not approved, missing data) and the point is left out, never counted as
        a miss. Targets are never changed automatically. A rep&apos;s own target wins over their product line&apos;s, which wins over the
        company&apos;s. Monthly quote goals are prorated by working days for partial months.
      </Notice>

      <Section
        title="Verified categories"
        description={
          <>
            Tick a category only once its numbers have been checked against Salesforce (see{" "}
            <Link href="/settings?tab=data" className="underline hover:text-ink">
              Data checks
            </Link>
            ). The last 90 days ({formatKeySpan(range.startKey, range.endKey)}) are shown to help spot figures that look wrong.
          </>
        }
      >
        <Card>
          <CardContent className="pt-4">
            <form action={saveScorecardSettingsAction}>
              <label className="block space-y-1">
                <span className="text-[12px] font-medium text-ink-2">Team score goal (%)</span>
                <Input name="teamScoreTarget" defaultValue={sc.teamScoreTarget} inputMode="numeric" disabled={!admin} className="w-28 text-right" />
              </label>
              <table className="mt-4 w-full border-collapse text-[13px]">
                <thead className="border-b border-line text-[11px] font-semibold text-ink-3">
                  <tr>
                    <th className="py-2 pr-3 text-left">Category</th>
                    <th className="px-3 py-2 text-left">Data verified</th>
                    <th className="px-3 py-2 text-right">Team, last 90 days</th>
                    <th className="px-3 py-2 text-right">Records</th>
                    <th className="px-3 py-2 text-right">Reps with an approved target</th>
                    <th className="px-3 py-2 text-left">Recommended start</th>
                  </tr>
                </thead>
                <tbody>
                  {SCORE_METRICS.map((k) => {
                    const def = SCORE_METRIC_DEFS[k];
                    const m = team[k];
                    const approved = approvedReps(k);
                    const value = def.basis === "monthly_volume" && m.value !== null ? m.value / Math.max(1, reps.length) / 3 : m.value;
                    return (
                      <tr key={k} className="border-b border-line last:border-0">
                        <td className="py-2 pr-3 font-medium">{def.label}</td>
                        <td className="px-3 py-2">
                          <input
                            type="checkbox"
                            name={`score:${k}`}
                            defaultChecked={enabled.has(k)}
                            disabled={!admin}
                            aria-label={`${def.label}: data verified, count toward scores`}
                            className="size-4 accent-navy"
                          />
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {m.available ? scoreValue(k, value) : "No data"}
                          {def.basis === "monthly_volume" && m.available && <span className="block text-[10px] text-ink-3">per rep per month</span>}
                          {(m.judgedLabel ?? m.cohortLabel) && <span className="block text-[10px] text-ink-3">{m.judgedLabel ?? m.cohortLabel}</span>}
                        </td>
                        <td className="px-3 py-2 text-right text-ink-2 tabular-nums">
                          {m.sample.toLocaleString("en-US")} {def.sampleNoun}
                        </td>
                        <td className={`px-3 py-2 text-right tabular-nums ${approved < reps.length ? "text-warn-ink" : "text-good-ink"}`}>
                          {approved} of {reps.length}
                        </td>
                        <td className="px-3 py-2 text-ink-2">{def.recommendation.text}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {admin && (
                <div className="mt-4 border-t border-line pt-4">
                  <Button type="submit">Save</Button>
                </div>
              )}
            </form>
          </CardContent>
        </Card>
      </Section>

      <Section
        title="Company-wide targets"
        description="Apply to every rep unless a product line or the rep has their own. Leave a box empty to keep what is there; end a target under Goals & benchmarks."
        actions={
          admin ? (
            <div className="flex gap-2">
              <form action={applyRecommendedTargetsAction}>
                <Button type="submit" variant="outline" size="sm">
                  Use recommended starting targets
                </Button>
              </form>
              <ApproveButton scope="company" admin={admin} />
            </div>
          ) : undefined
        }
      >
        <Card>
          <CardContent className="pt-4">
            <form action={saveScorecardTargetsAction}>
              <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-4">
                {SCORE_METRICS.map((k) => {
                  const def = SCORE_METRIC_DEFS[k];
                  const t = exact(w.targets, k, "company", null, today);
                  return (
                    <label key={k} className="block space-y-1">
                      <span className="block text-[12px] font-medium text-ink-2">{def.label}</span>
                      <Cell name={field(k, "company", null)} value={inputValue(k, t?.value)} admin={admin} wide status={t?.status} />
                      <span className="block text-[11px] text-ink-3">{UNIT_HINT[k]}</span>
                    </label>
                  );
                })}
              </div>
              <p className="mt-3 text-[12px] text-ink-3">
                Recommended start: same-day contact 95%, follow-up 90%, action items done 85%, conversation before quote 75%, 50 outbound calls
                and 5 hours of talk time per week. Quote win rate is set per product line and quotes created per rep, below. New values are saved
                with the status you choose; nothing counts toward scores until it is approved.
              </p>
              <SaveRow today={today} admin={admin} />
            </form>
          </CardContent>
        </Card>
      </Section>

      <Section
        title="Product-line targets"
        description="Used for reps without their own target, by their first product line (or the line chosen in the filter). Quotes are per rep per month."
        actions={<ApproveButton scope="product_line" admin={admin} />}
      >
        <Card>
          <CardContent className="pt-4">
            <form action={saveScorecardTargetsAction}>
              <table className="w-full border-collapse text-[13px]">
                <thead className="border-b border-line text-[11px] font-semibold text-ink-3">
                  <tr>
                    <th className="py-2 pr-3 text-left">Product line</th>
                    {lineMetrics.map((k) => (
                      <th key={k} className="px-3 py-2 text-right">
                        {SCORE_METRIC_DEFS[k].label}
                        <span className="block font-normal">{UNIT_HINT[k]}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {PRODUCT_LINES.map((pl) => (
                    <tr key={pl} className="border-b border-line last:border-0">
                      <td className="py-1.5 pr-3 font-medium">{pl}</td>
                      {lineMetrics.map((k) => (
                        <td key={k} className="px-3 py-1.5 text-right">
                          <div className="flex justify-end">
                            <Cell
                              name={field(k, "product_line", pl)}
                              value={inputValue(k, exact(w.targets, k, "product_line", pl, today)?.value)}
                              status={exact(w.targets, k, "product_line", pl, today)?.status}
                              admin={admin}
                              wide
                            />
                          </div>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <SaveRow today={today} admin={admin} />
            </form>
          </CardContent>
        </Card>
      </Section>

      <Section
        title="Rep goals"
        description="Each rep's own monthly quote goal. Gray figures show what applies now when the box is empty (from their product line or the company)."
        actions={<ApproveButton scope="rep" admin={admin} />}
      >
        <Card>
          <CardContent className="pt-4">
            <form action={saveScorecardTargetsAction}>
              <table className="w-full border-collapse text-[13px]">
                <thead className="border-b border-line text-[11px] font-semibold text-ink-3">
                  <tr>
                    <th className="py-2 pr-3 text-left">Rep</th>
                    {repMetrics.map((k) => (
                      <th key={k} className="px-3 py-2 text-right">
                        {SCORE_METRIC_DEFS[k].label}
                        <span className="block font-normal">per month</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {reps.map((r) => (
                    <tr key={r.id} className="border-b border-line last:border-0">
                      <td className="py-1.5 pr-3">
                        <span className="font-medium">{r.name}</span>
                        <span className="block text-[11px] text-ink-3">{r.productLines.join(", ")}</span>
                      </td>
                      {repMetrics.map((k) => {
                        const own = exact(w.targets, k, "rep", r.id, today);
                        const inherited = own ? null : resolveTarget(w.targets, SCORE_METRIC_DEFS[k].measure, { repId: null, repProductLines: r.productLines }, today);
                        return (
                          <td key={k} className="px-3 py-1.5 text-right">
                            <div className="flex justify-end">
                              <Cell
                                name={field(k, "rep", r.id)}
                                value={inputValue(k, own?.value)}
                                placeholder={inherited ? inputValue(k, inherited.value) : "—"}
                                status={own?.status}
                                admin={admin}
                                wide
                              />
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
              <SaveRow today={today} admin={admin} />
            </form>
          </CardContent>
        </Card>
      </Section>

      <p className="text-[12px] text-ink-3">
        Other overrides (for example a different same-day contact target for one rep) can be added under Goals &amp; benchmarks, which also
        keeps the full history. Dollars sold and average deal size are not scored; their goals are under Goals &amp; benchmarks and they
        appear in Reports.
      </p>
    </div>
  );
}
