import { SYNC_SCHEDULE } from "@/lib/integrations/schedule";
import { DEFAULT_BUSINESS_RULES, type BusinessRules } from "@/lib/config/business-rules";
import type { Dataset, SalesRep } from "@/lib/domain/types";
import type { TargetRecord } from "@/lib/metrics/targets";
import { addDaysToKey, dateKeyInTz } from "@/lib/time/calendar";
import { referenceTargetInputs } from "../reference-targets";
import { DEMO_SCORED, withDemoScorecardTargets } from "./demo-scorecard";
import type {
  AppUser,
  AuditEntry,
  DataRepository,
  IntegrationSettingKey,
  StoredValueKey,
  NewTargetInput,
  SalesforceUser,
  SyncRun,
  SyncStatus,
} from "../repository";
import { demoReps, generateDemoWorld } from "./generator";
import { AWAITING_REVIEW, isActiveStored, toOutcome, type ChecklistOutcome, type EventQuery, type NewTaskEvent, type RepPasscode, type StoredTask, type TaskEvent, type TaskQuery } from "../checklist-types";
import type { ActivitySummary, SummaryClaim } from "../summary-types";

/**
 * In-memory store for demonstration mode. Settings changes last until the
 * server restarts. Nothing here is real data.
 */

interface DemoState {
  dayKey: string;
  dataset: Dataset;
  reps: SalesRep[];
  rules: BusinessRules;
  targets: TargetRecord[];
  users: AppUser[];
  audit: AuditEntry[];
  settings: Record<string, boolean>;
  stored?: Record<string, unknown>;
  jobs?: Record<string, number>;
  bootedAt: string;
  tasks: Map<string, StoredTask>;
  events: TaskEvent[];
  passcodes: Map<string, RepPasscode>;
  summaries: Map<string, ActivitySummary>;
}

const g = globalThis as unknown as { __horizonDemo?: DemoState };
let targetSeq = 0;

function toRecord(input: NewTargetInput, actor: string | null): TargetRecord {
  return {
    id: `demo-target-${++targetSeq}`,
    ...input,
    effectiveTo: null,
    createdAt: new Date().toISOString(),
    createdBy: actor,
  };
}

function state(now: Date): DemoState {
  const dayKey = dateKeyInTz(now, DEFAULT_BUSINESS_RULES.timezone);
  if (!g.__horizonDemo) {
    const reps = demoReps();
    const { inputs: reference } = referenceTargetInputs(reps, "2026-01-01");
    const inputs = withDemoScorecardTargets(reference, reps, "2026-01-01");
    g.__horizonDemo = {
      dayKey,
      dataset: generateDemoWorld(now).dataset,
      reps,
      // Sample data: every scorecard category is marked verified so the demo shows scores.
      rules: { ...DEFAULT_BUSINESS_RULES, scorecard: { ...DEFAULT_BUSINESS_RULES.scorecard, scoredMetrics: [...DEMO_SCORED] } },
      targets: inputs.map((i) => toRecord(i, "seed")),
      users: [
        { id: "demo-admin", email: "admin@example.com", name: "Demo Administrator", role: "admin", repId: null, active: true },
        { id: "demo-manager", email: "manager@example.com", name: "Demo Manager", role: "management", repId: null, active: true },
        ...reps
          .filter((r) => !r.excluded)
          .map((r, i) => ({ id: `demo-rep-${i + 1}`, email: `rep${i + 1}@example.com`, name: r.name, role: "rep" as const, repId: r.id, active: true })),
      ],
      audit: [],
      settings: {},
      bootedAt: now.toISOString(),
      tasks: new Map(),
      events: [],
      passcodes: new Map(),
      summaries: new Map(),
    };
  } else if (g.__horizonDemo.dayKey !== dayKey) {
    // New day: extend the generated history; settings are kept.
    g.__horizonDemo.dataset = generateDemoWorld(now).dataset;
    g.__horizonDemo.dayKey = dayKey;
  }
  // State kept from an older version of the app may lack newer fields.
  g.__horizonDemo.settings ??= {};
  g.__horizonDemo.tasks ??= new Map();
  g.__horizonDemo.events ??= [];
  g.__horizonDemo.passcodes ??= new Map();
  return g.__horizonDemo;
}

function audit(s: DemoState, actor: string, action: string, detail: string) {
  s.audit.unshift({ at: new Date().toISOString(), actor, action, detail });
  s.audit = s.audit.slice(0, 200);
}

export class DemoRepository implements DataRepository {
  readonly mode = "demo" as const;
  private get s() {
    return state(new Date());
  }

  async getReps() {
    return this.s.reps.map((r) => ({ ...r, productLines: [...r.productLines] }));
  }
  async getRules() {
    return structuredClone(this.s.rules);
  }
  async getTargets() {
    return [...this.s.targets];
  }
  async getDataset(since: Date): Promise<Dataset> {
    const ds = this.s.dataset;
    const t = since.getTime();
    // Keep the shapes identical to live mode: records relevant on/after `since`.
    return {
      ...ds,
      leads: ds.leads.filter((l) => l.createdAt.getTime() >= t),
      opportunities: ds.opportunities.filter((o) => o.createdAt.getTime() >= t - 180 * 86_400_000),
      quotes: ds.quotes.filter((q) => q.createdAt.getTime() >= t - 180 * 86_400_000),
      activities: ds.activities.filter((a) => a.occurredAt.getTime() >= t - 180 * 86_400_000),
      sales: ds.sales.filter((x) => x.date.getTime() >= t),
    };
  }
  async getSyncStatus(): Promise<SyncStatus> {
    const at = this.s.bootedAt;
    const demo = (source: "salesforce" | "quickbooks" | "reconcile", label: string) => ({
      source,
      label,
      lastSuccessAt: at,
      lastAttemptAt: at,
      lastStatus: "success" as const,
      schedule: SYNC_SCHEDULE[source].label,
      state: "demo" as const,
      message: "Demonstration data generated in memory. No external system is connected.",
    });
    return {
      sources: [demo("salesforce", "Salesforce & RingCentral"), demo("quickbooks", "QuickBooks"), demo("reconcile", "Nightly reconciliation")],
      lastSuccessfulSync: at,
      anyStale: false,
    };
  }
  async getSyncRuns(): Promise<SyncRun[]> {
    return [];
  }
  async getAuditLog(limit: number) {
    return this.s.audit.slice(0, limit);
  }
  async listSalesforceUsers(): Promise<SalesforceUser[]> {
    return this.s.reps.map((r) => ({ id: r.id, name: r.name, email: null, active: true }));
  }
  async listUsers() {
    return [...this.s.users];
  }

  async saveRep(rep: SalesRep, actor: string) {
    const s = this.s;
    const i = s.reps.findIndex((r) => r.id === rep.id);
    if (i >= 0) s.reps[i] = rep;
    else s.reps.push(rep);
    audit(s, actor, i >= 0 ? "update_rep" : "add_rep", `${rep.name}: ${rep.productLines.join(", ")}; ${rep.active ? "active" : "inactive"}`);
  }
  async deleteRep(repId: string, actor: string) {
    const s = this.s;
    const rep = s.reps.find((r) => r.id === repId);
    s.reps = s.reps.filter((r) => r.id !== repId);
    audit(s, actor, "remove_rep", rep?.name ?? repId);
  }
  async saveRules(rules: BusinessRules, actor: string) {
    const s = this.s;
    s.rules = structuredClone(rules);
    audit(s, actor, "update_rules", "Business rules updated");
  }
  async addTarget(input: NewTargetInput, actor: string) {
    const s = this.s;
    const dayBefore = addDaysToKey(input.effectiveFrom, -1);
    for (const t of s.targets) {
      if (t.measure === input.measure && t.scope === input.scope && t.scopeId === input.scopeId && t.kind === input.kind && (t.effectiveTo === null || t.effectiveTo >= input.effectiveFrom)) {
        t.effectiveTo = dayBefore < t.effectiveFrom ? t.effectiveFrom : dayBefore;
      }
    }
    s.targets.push(toRecord(input, actor));
    audit(s, actor, "add_target", `${input.kind} ${input.measure} (${input.scope}${input.scopeId ? `: ${input.scopeId}` : ""}) = ${input.value}, ${input.status}, from ${input.effectiveFrom}`);
  }
  async endTarget(id: string, effectiveTo: string, actor: string) {
    const s = this.s;
    const t = s.targets.find((x) => x.id === id);
    if (t) {
      t.effectiveTo = effectiveTo < t.effectiveFrom ? t.effectiveFrom : effectiveTo;
      audit(s, actor, "end_target", `${t.measure} ended ${t.effectiveTo}`);
    }
  }
  async getIntegrationSetting(key: IntegrationSettingKey) {
    return this.s.settings[key] === true;
  }
  async setIntegrationSetting(key: IntegrationSettingKey, value: boolean, actor: string) {
    this.s.settings[key] = value;
    audit(this.s, actor, "integration_setting", `${key} = ${value}`);
  }

  async getStoredValue(key: StoredValueKey) {
    return structuredClone(this.s.stored?.[key] ?? null);
  }
  async setStoredValue(key: StoredValueKey, value: unknown, actor: string, opts: { audit?: boolean } = {}) {
    this.s.stored = { ...this.s.stored, [key]: structuredClone(value) };
    if (opts.audit !== false) audit(this.s, actor, "stored_value", key);
  }
  async claimJob(name: string, now: Date, holdMinutes: number) {
    const jobs = (this.s.jobs ??= {});
    if ((jobs[name] ?? 0) > now.getTime() - holdMinutes * 60_000) return false;
    jobs[name] = now.getTime();
    return true;
  }
  async releaseJob(name: string) {
    if (this.s.jobs) delete this.s.jobs[name];
  }

  // --- Action Center checklist (kept in memory; preview only) ---
  async getChecklistTasks(q: TaskQuery): Promise<StoredTask[]> {
    const keys = q.keys ? new Set(q.keys) : null;
    return [...this.s.tasks.values()]
      .filter((t) => (!keys || keys.has(t.key)) && (!q.repId || t.repId === q.repId))
      .filter((t) => !q.active || isActiveStored(t))
      .filter((t) => !q.completedFrom || (t.completedAt !== null && t.completedAt >= q.completedFrom))
      .filter((t) => !q.completedTo || (t.completedAt !== null && t.completedAt <= q.completedTo))
      .map((t) => structuredClone(t));
  }
  async countChecklistReview(flagAt: number): Promise<number> {
    let n = 0;
    for (const t of this.s.tasks.values()) {
      if (t.state === "done" && t.review !== null && AWAITING_REVIEW.includes(t.review)) n++;
      else if (t.state !== "done" && t.state !== "closed" && t.snoozeCount >= flagAt && t.snoozeCount > t.snoozeAcknowledged) n++;
    }
    return n;
  }
  async getChecklistOutcomes(since: Date): Promise<ChecklistOutcome[]> {
    const from = since.toISOString();
    return [...this.s.tasks.values()].filter((t) => (t.dueAt !== null && t.dueAt >= from) || t.firstSeenAt >= from).map(toOutcome);
  }
  async insertChecklistTasks(rows: StoredTask[]) {
    for (const r of rows) if (!this.s.tasks.has(r.key)) this.s.tasks.set(r.key, structuredClone(r));
  }
  async updateChecklistTask(row: StoredTask, expectedVersion: number) {
    const cur = this.s.tasks.get(row.key);
    if (!cur || cur.version !== expectedVersion) return false;
    this.s.tasks.set(row.key, { ...structuredClone(row), version: expectedVersion + 1, updatedAt: new Date().toISOString() });
    return true;
  }
  async addChecklistEvents(events: NewTaskEvent[]) {
    for (const e of events) this.s.events.push({ ...structuredClone(e), id: String(this.s.events.length + 1), at: e.at ?? new Date().toISOString() });
  }
  async getChecklistEvents(q: EventQuery): Promise<TaskEvent[]> {
    return this.s.events
      .filter((e) => (!q.from || e.at >= q.from) && (!q.to || e.at <= q.to) && (!q.repId || e.repId === q.repId) && (!q.taskKey || e.taskKey === q.taskKey))
      .sort((a, b) => b.at.localeCompare(a.at) || Number(b.id) - Number(a.id))
      .slice(0, q.limit)
      .map((e) => structuredClone(e));
  }
  async getRepPasscodes() {
    return [...this.s.passcodes.values()].map((p) => ({ ...p }));
  }
  async setRepPasscode(p: RepPasscode, actor: string) {
    this.s.passcodes.set(p.repId, { ...p });
    audit(this.s, actor, "set_rep_passcode", this.s.reps.find((r) => r.id === p.repId)?.name ?? p.repId);
  }
  async removeRepPasscode(repId: string, actor: string) {
    this.s.passcodes.delete(repId);
    audit(this.s, actor, "remove_rep_passcode", this.s.reps.find((r) => r.id === repId)?.name ?? repId);
  }
  async signInTry(delta: 1 | -1) {
    const now = Date.now();
    if (now - this.signInWindow.start >= 60 * 60 * 1000) this.signInWindow = { start: now, tries: 0 };
    this.signInWindow.tries = Math.max(0, this.signInWindow.tries + delta);
    return this.signInWindow.tries;
  }
  private signInWindow = { start: 0, tries: 0 };

  // --- Last-email summaries (kept in memory; preview and tests only) ---
  async getActivitySummaries(ids: string[]) {
    return ids.flatMap((id) => {
      const r = this.s.summaries.get(id);
      return r ? [{ ...r }] : [];
    });
  }
  async claimActivitySummaries(ids: string[], retryBefore: Date, maxAttempts: number): Promise<SummaryClaim[]> {
    const now = new Date().toISOString();
    const out: SummaryClaim[] = [];
    for (const id of new Set(ids)) {
      const r = this.s.summaries.get(id);
      const due = !r || ((r.status === "failed" || r.status === "pending") && Date.parse(r.updatedAt) < retryBefore.getTime() && r.attempts < maxAttempts);
      if (!due) continue;
      this.s.summaries.set(id, { activityId: id, status: "pending", summary: null, model: null, attempts: r?.attempts ?? 0, updatedAt: now });
      out.push({ activityId: id, attempts: r?.attempts ?? 0 });
    }
    return out;
  }
  async saveActivitySummaries(rows: ActivitySummary[]) {
    for (const r of rows) this.s.summaries.set(r.activityId, { ...r });
  }
}

export function resetDemoState() {
  delete g.__horizonDemo;
}
