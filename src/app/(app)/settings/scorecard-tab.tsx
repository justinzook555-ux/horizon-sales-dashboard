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
import { applyRecommendedTargetsAction, saveScorecardSettingsAction, saveScorecardTargetsAction } from "./actions";

const UNIT_HINT: Record<ScoreMetricKey, string> = {
  quotes_created: "quotes per rep per month",
  win_rate: "%",
  first_contact: "% same business day",
  follow_up: "%",
  engagement: "%",
  talk_before_quote: "%",
  dollars_sold: "$ per rep per month",
  avg_deal_size: "$ per deal",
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

function Cell({ name, value, placeholder, admin, wide }: { name: string; value: string; placeholder?: string; admin: boolean; wide?: boolean }) {
  return (
    <Input
      name={name}
      defaultValue={value}
      placeholder={placeholder}
      inputMode="decimal"
      disabled={!admin}
      className={`h-8 text-right tabular-nums ${wide ? "w-32" : "w-24"}`}
      aria-label={name}
    />
  );
}

export async function ScorecardTab({ viewer }: { viewer: Viewer }) {
  const { w, team, range } = await scorecardSettingsData(viewer);
  const admin = canManageGoals(viewer);
  const today = dateKeyInTz(w.asOf, w.rules.timezone);
  const sc = w.rules.scorecard;
  const enabled = new Set(sc.scoredMetrics);
  const reps = w.allReps.filter((r) => !r.excluded && r.active);
  const lineMetrics: ScoreMetricKey[] = ["win_rate", "avg_deal_size", "quotes_created", "dollars_sold"];
  const repMetrics: ScoreMetricKey[] = ["quotes_created", "dollars_sold"];

  return (
    <div className="space-y-8">
      <Notice>
        Each rep earns 1 point for every metric at or above target (yellow means close, but still 0 points). A metric only counts once it
        is switched on below, has a target, and has enough records; otherwise it shows gray and is left out, never counted as a miss.
        Targets are never changed automatically. A rep&apos;s own target wins over their product line&apos;s, which wins over the
        company&apos;s. Quote and dollar goals are prorated by working days for partial months.
      </Notice>

      <Section
        title="Scoring"
        description={
          <>
            Switch a metric on once its data has been checked (see{" "}
            <Link href="/settings?tab=data" className="underline hover:text-ink">
              Data checks
            </Link>
            ) and it has targets. The last 90 days ({formatKeySpan(range.startKey, range.endKey)}) are shown to help spot figures that look wrong.
          </>
        }
      >
        <Card>
          <CardContent className="pt-4">
            <form action={saveScorecardSettingsAction}>
              <div className="flex flex-wrap gap-4">
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-ink-2">Team score goal (%)</span>
                  <Input name="teamScoreTarget" defaultValue={sc.teamScoreTarget} inputMode="numeric" disabled={!admin} className="w-28 text-right" />
                </label>
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-ink-2">Yellow starts at (% of target)</span>
                  <Input name="yellowFromPercent" defaultValue={sc.yellowFromPercent} inputMode="numeric" disabled={!admin} className="w-28 text-right" />
                </label>
              </div>
              <table className="mt-4 w-full border-collapse text-[13px]">
                <thead className="border-b border-line text-[11px] font-semibold text-ink-3">
                  <tr>
                    <th className="py-2 pr-3 text-left">Metric</th>
                    <th className="px-3 py-2 text-left">Counts toward scores</th>
                    <th className="px-3 py-2 text-right">Team, last 90 days</th>
                    <th className="px-3 py-2 text-right">Records</th>
                    <th className="px-3 py-2 text-right">Company target now</th>
                    <th className="px-3 py-2 text-left">Recommended start</th>
                  </tr>
                </thead>
                <tbody>
                  {SCORE_METRICS.map((k) => {
                    const def = SCORE_METRIC_DEFS[k];
                    const m = team[k];
                    const company = exact(w.targets, k, "company", null, today);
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
                            aria-label={`Count ${def.label.toLowerCase()} toward scores`}
                            className="size-4 accent-navy"
                          />
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {m.available ? scoreValue(k, value) : "No data"}
                          {def.basis === "monthly_volume" && m.available && <span className="block text-[10px] text-ink-3">per rep per month</span>}
                          {m.cohortLabel && <span className="block text-[10px] text-ink-3">{m.cohortLabel}</span>}
                        </td>
                        <td className="px-3 py-2 text-right text-ink-2 tabular-nums">
                          {m.sample.toLocaleString("en-US")} {def.sampleNoun}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{company ? scoreValue(k, company.value) : "—"}</td>
                        <td className="px-3 py-2 text-ink-2">{def.recommendation.text}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {admin && (
                <div className="mt-4 border-t border-line pt-4">
                  <Button type="submit">Save scoring settings</Button>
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
            <form action={applyRecommendedTargetsAction}>
              <Button type="submit" variant="outline" size="sm">
                Use recommended starting targets
              </Button>
            </form>
          ) : undefined
        }
      >
        <Card>
          <CardContent className="pt-4">
            <form action={saveScorecardTargetsAction}>
              <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-5">
                {SCORE_METRICS.map((k) => {
                  const def = SCORE_METRIC_DEFS[k];
                  const t = exact(w.targets, k, "company", null, today);
                  return (
                    <label key={k} className="block space-y-1">
                      <span className="block text-[12px] font-medium text-ink-2">{def.label}</span>
                      <Cell name={field(k, "company", null)} value={inputValue(k, t?.value)} admin={admin} wide />
                      <span className="block text-[11px] text-ink-3">
                        {UNIT_HINT[k]}
                        {t ? ` · ${t.status}` : ""}
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="mt-3 text-[12px] text-ink-3">
                Recommended start: first contact 95%, follow-up 90%, engagement 75%, talk before quote 75%, 50 outbound calls and 5 hours of
                talk time per week. Quotes, dollars, win rate and deal size are better set per product line or per rep below.
              </p>
              <SaveRow today={today} admin={admin} />
            </form>
          </CardContent>
        </Card>
      </Section>

      <Section title="Product-line targets" description="Used for reps without their own target, by their first product line (or the line chosen in the filter). Quote and dollar figures are per rep per month.">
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
                            <Cell name={field(k, "product_line", pl)} value={inputValue(k, exact(w.targets, k, "product_line", pl, today)?.value)} admin={admin} wide />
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

      <Section title="Rep goals" description="Each rep's own monthly goals. Gray figures show what applies now when the box is empty (from their product line or the company).">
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
        Other overrides (for example a different first-contact target for one rep) can be added under Goals &amp; benchmarks, which also
        keeps the full history.
      </p>
    </div>
  );
}
