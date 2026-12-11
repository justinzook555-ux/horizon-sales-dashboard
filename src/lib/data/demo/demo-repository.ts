import { SYNC_SCHEDULE } from "@/lib/integrations/schedule";
import { DEFAULT_BUSINESS_RULES, type BusinessRules } from "@/lib/config/business-rules";
import type { Dataset, SalesRep } from "@/lib/domain/types";
import type { TargetRecord } from "@/lib/metrics/targets";
import { addDaysToKey, dateKeyInTz } from "@/lib/time/calendar";
import { referenceTargetInputs } from "../reference-targets";
import type {
  AppUser,
  AuditEntry,
  DataRepository,
  IntegrationSettingKey,
  NewTargetInput,
  SalesforceUser,
  SyncRun,
  SyncStatus,
} from "../repository";
import { demoReps, generateDemoWorld } from "./generator";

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
  bootedAt: string;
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
    const { inputs } = referenceTargetInputs(reps, "2026-01-01");
    g.__horizonDemo = {
      dayKey,
      dataset: generateDemoWorld(now).dataset,
      reps,
      rules: { ...DEFAULT_BUSINESS_RULES },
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
    };
  } else if (g.__horizonDemo.dayKey !== dayKey) {
    // New day: extend the generated history; settings are kept.
    g.__horizonDemo.dataset = generateDemoWorld(now).dataset;
    g.__horizonDemo.dayKey = dayKey;
  }
  // State kept from an older version of the app may lack newer fields.
  g.__horizonDemo.settings ??= {};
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
  async saveUser(user: AppUser, actor: string) {
    const s = this.s;
    const i = s.users.findIndex((u) => u.id === user.id);
    if (i >= 0) s.users[i] = user;
    else s.users.push(user);
    audit(s, actor, "save_user", `${user.email}: ${user.role}`);
  }
  async createUser(user: Omit<AppUser, "id">, actor: string): Promise<AppUser> {
    const s = this.s;
    if (s.users.some((u) => u.email.toLowerCase() === user.email.toLowerCase())) throw new Error("A user with that email already exists.");
    const created: AppUser = { ...user, id: `demo-user-${s.users.length + 1}` };
    s.users.push(created);
    audit(s, actor, "create_user", `${user.email}: ${user.role}`);
    return created;
  }
  async getIntegrationSetting(key: IntegrationSettingKey) {
    return this.s.settings[key] === true;
  }
  async setIntegrationSetting(key: IntegrationSettingKey, value: boolean, actor: string) {
    this.s.settings[key] = value;
    audit(this.s, actor, "integration_setting", `${key} = ${value}`);
  }
}

export function resetDemoState() {
  delete g.__horizonDemo;
}
