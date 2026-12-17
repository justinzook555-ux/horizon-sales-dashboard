import type { BusinessRules } from "@/lib/config/business-rules";
import type { MeasureKey } from "@/lib/config/metrics";
import type { Dataset, Role, SalesRep } from "@/lib/domain/types";
import type { TargetKind, TargetRecord, TargetScope, TargetStatus } from "@/lib/metrics/targets";
import type { ChecklistOutcome, EventQuery, NewTaskEvent, RepPasscode, StoredTask, TaskEvent, TaskQuery } from "./checklist-types";
import type { ActivitySummary, SummaryClaim } from "./summary-types";

export type SyncSource = "salesforce" | "quickbooks" | "reconcile";
export type SyncRunStatus = "running" | "success" | "partial" | "failed" | "blocked";

export interface SyncRun {
  id: string;
  source: SyncSource;
  job: string;
  status: SyncRunStatus;
  startedAt: string;
  finishedAt: string | null;
  recordsRead: number;
  recordsWritten: number;
  message: string | null;
}

export interface SourceFreshness {
  source: SyncSource;
  label: string;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastStatus: SyncRunStatus | null;
  /** When this job is scheduled to run, in plain words. */
  schedule: string;
  state: "fresh" | "stale" | "failing" | "never" | "not_configured" | "demo";
  message: string | null;
}

export interface SyncStatus {
  sources: SourceFreshness[];
  /** Most recent successful sync of any source. */
  lastSuccessfulSync: string | null;
  anyStale: boolean;
}

export interface AppUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  repId: string | null;
  active: boolean;
}

export interface NewTargetInput {
  measure: MeasureKey;
  scope: TargetScope;
  scopeId: string | null;
  kind: TargetKind;
  status: TargetStatus;
  value: number;
  effectiveFrom: string;
  source: string;
  notes: string | null;
}

export interface SalesforceUser {
  id: string;
  name: string;
  email: string | null;
  active: boolean;
}

export interface DataCompleteness {
  label: string;
  value: string;
  ok: boolean;
  detail: string;
}

export interface AuditEntry {
  at: string;
  actor: string;
  action: string;
  detail: string;
}

/**
 * Everything the app reads and writes. Implemented by the demo store and by
 * the Supabase store; pages never talk to a database directly.
 */
export interface DataRepository {
  readonly mode: "demo" | "live";

  getReps(): Promise<SalesRep[]>;
  getRules(): Promise<BusinessRules>;
  getTargets(): Promise<TargetRecord[]>;
  /** Records needed for reporting from `since` to now. */
  getDataset(since: Date): Promise<Dataset>;
  getSyncStatus(): Promise<SyncStatus>;
  getSyncRuns(limit: number): Promise<SyncRun[]>;
  getAuditLog(limit: number): Promise<AuditEntry[]>;
  listSalesforceUsers(): Promise<SalesforceUser[]>;
  listUsers(): Promise<AppUser[]>;

  // --- Administrator changes (callers must check permissions first) ---
  saveRep(rep: SalesRep, actor: string): Promise<void>;
  deleteRep(repId: string, actor: string): Promise<void>;
  saveRules(rules: BusinessRules, actor: string): Promise<void>;
  /** Adds a target/benchmark; ends any active record for the same measure/scope/kind the day before. */
  addTarget(input: NewTargetInput, actor: string): Promise<void>;
  endTarget(id: string, effectiveTo: string, actor: string): Promise<void>;
  getIntegrationSetting(key: IntegrationSettingKey): Promise<boolean>;
  setIntegrationSetting(key: IntegrationSettingKey, value: boolean, actor: string): Promise<void>;
  /** A stored value kept by the app itself (the TV scoreboard's latest results, the TV link's version); null if never saved. */
  getStoredValue(key: StoredValueKey): Promise<unknown>;
  /** Saves it. `audit` false for routine saves nobody needs in the audit log (each TV update). */
  setStoredValue(key: StoredValueKey, value: unknown, actor: string, opts?: { audit?: boolean }): Promise<void>;
  /**
   * Claim a short job for this server alone (e.g. building the TV update):
   * true for exactly one caller until `holdMinutes` pass or it is released.
   */
  claimJob(name: string, now: Date, holdMinutes: number): Promise<boolean>;
  releaseJob(name: string): Promise<void>;

  // --- Action Center checklist (callers must check permissions first) ---
  getChecklistTasks(q: TaskQuery): Promise<StoredTask[]>;
  /** Stored items due or first seen from `since` on, reduced to what "Action items done" needs (lib/metrics/action-items.ts). */
  getChecklistOutcomes(since: Date): Promise<ChecklistOutcome[]>;
  /**
   * How many items wait in Needs My Review: explanations waiting for a
   * decision, plus open items postponed `flagAt` times or more that nobody
   * has looked at since. A count only, for the menu badge.
   */
  countChecklistReview(flagAt: number): Promise<number>;
  /** Adds tasks not stored yet; a key that is already stored is left as it is. */
  insertChecklistTasks(rows: StoredTask[]): Promise<void>;
  /** Saves a change only if the stored task is still at `expectedVersion`; false when someone changed it first. */
  updateChecklistTask(row: StoredTask, expectedVersion: number): Promise<boolean>;
  /** History is append-only: entries can never be changed or removed. */
  addChecklistEvents(events: NewTaskEvent[]): Promise<void>;
  getChecklistEvents(q: EventQuery): Promise<TaskEvent[]>;

  // --- Personal passcodes (administrator only) ---
  getRepPasscodes(): Promise<RepPasscode[]>;
  setRepPasscode(p: RepPasscode, actor: string): Promise<void>;
  removeRepPasscode(repId: string, actor: string): Promise<void>;
  /**
   * Personal-passcode sign-in tries in the current hour, team-wide. +1 takes
   * a try before a passcode is checked; -1 gives it back when it was right.
   * Returns the count after the change. Tries sent at the same moment are
   * each counted.
   */
  signInTry(delta: 1 | -1): Promise<number>;

  // --- Last-email summaries (Action Center) ---
  getActivitySummaries(ids: string[]): Promise<ActivitySummary[]>;
  /**
   * Claims activities to summarize: ones with no summary yet, and failed or
   * stuck ones last touched before `retryBefore` with fewer than `maxAttempts`
   * tries. Each id is claimed by one caller only, even when two ask at once.
   */
  claimActivitySummaries(ids: string[], retryBefore: Date, maxAttempts: number): Promise<SummaryClaim[]>;
  saveActivitySummaries(rows: ActivitySummary[]): Promise<void>;
}

/** Switches an administrator can flip in Settings → Integrations. */
export type IntegrationSettingKey = "quickbooks.use_for_sales";
export type StoredValueKey = "tv.scoreboard" | "tv.link";
