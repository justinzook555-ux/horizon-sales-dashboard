import type { Evidence, TaskAction } from "@/lib/metrics/checklist";

/**
 * What the Action Center checklist keeps in the application's own database.
 * Nothing here is written to Salesforce. One score category reads it:
 * "Action items done" (lib/metrics/action-items.ts), through ChecklistOutcome.
 */

/**
 * open: on the salesperson's list. snoozed: postponed to a later day.
 * done: completed (proved by the data, or explained by the salesperson).
 * reopened: management sent it back to do. clarification: management asked
 * the salesperson for more information. closed: no longer needed without
 * being completed (replaced by the next follow-up window, or dropped off the
 * Action Center's look-back).
 */
export type StoredTaskState = "open" | "snoozed" | "done" | "reopened" | "clarification" | "closed";

/** How a done task was completed: proved by the data, or explained by the salesperson. */
export type Verification = "verified" | "manual";

/**
 * Management review of an explained completion. pending: waiting for review.
 * pending_sync: the salesperson says the activity hasn't reached the
 * dashboard yet; rechecked after each sync. clarified: the salesperson
 * answered a question and it waits for review again. approved: accepted.
 * verified_later: the data later proved it, so it left the review list.
 */
export type ReviewState = "pending" | "pending_sync" | "clarified" | "approved" | "verified_later";

export const REVIEW_LABEL: Record<ReviewState, string> = {
  pending: "Manually Completed — Pending Review",
  pending_sync: "Pending Verification",
  clarified: "Clarified — Pending Review",
  approved: "Management-approved",
  verified_later: "Verified Complete (after explanation)",
};

/** Waiting for the administrator. */
export const AWAITING_REVIEW: ReviewState[] = ["pending", "pending_sync", "clarified"];

export interface StoredEvidence extends Omit<Evidence, "at"> {
  at: string | null;
}

export interface StoredTask {
  key: string;
  repId: string;
  action: TaskAction;
  milestone: string | null;
  recordType: string;
  recordId: string;
  customerName: string;
  title: string;
  detail: string;
  /** The original deadline; postponing never changes it. */
  dueAt: string | null;
  firstSeenAt: string;
  state: StoredTaskState;
  verification: Verification | null;
  /** Completed by newly synchronized activity, without anyone checking it off. */
  autoDetected: boolean;
  review: ReviewState | null;
  evidence: StoredEvidence | null;
  completedAt: string | null;
  completedBy: string | null;
  completedByName: string | null;
  /** The salesperson's chosen reason and written explanation (also kept, unchangeable, in the history). */
  reason: string | null;
  explanation: string | null;
  /** Postponed to this day (YYYY-MM-DD); back on the list that morning. */
  snoozeUntil: string | null;
  snoozeCount: number;
  /** Why it was last postponed (every postponement is also in the history). */
  snoozeReason: string | null;
  /** Postponements the administrator has already looked at (repeat flags above this are new). */
  snoozeAcknowledged: number;
  /** Why the data didn't prove it when the salesperson explained it instead. */
  verifyNote: string | null;
  /** The latest note from management (reopen or clarification request). */
  managerNote: string | null;
  closedReason: string | null;
  /** Bumped on every change; a change based on an older version is refused. */
  version: number;
  updatedAt: string;
}

export type TaskEventType =
  | "checked_verified"
  | "explained"
  | "auto_verified"
  | "evidence_arrived"
  | "auto_closed"
  | "superseded"
  | "dropped"
  | "aged_out"
  | "snoozed"
  | "undone"
  | "approved"
  | "reopened"
  | "clarification_requested"
  | "clarified"
  | "postponements_reviewed";

export const EVENT_LABEL: Record<TaskEventType, string> = {
  checked_verified: "Checked off — Verified Complete",
  explained: "Checked off with an explanation",
  auto_verified: "Verified Complete automatically",
  evidence_arrived: "Activity arrived — Verified Complete",
  auto_closed: "Closed in Salesforce",
  superseded: "Replaced by the next follow-up",
  dropped: "Dropped off the Action Center",
  aged_out: "Taken off the list (too old)",
  snoozed: "Postponed",
  undone: "Check-off undone",
  approved: "Approved by management",
  reopened: "Reopened by management",
  clarification_requested: "Clarification requested",
  clarified: "Clarification answered",
  postponements_reviewed: "Postponements reviewed",
};

export interface TaskEvent {
  id: string;
  taskKey: string;
  repId: string;
  at: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  type: TaskEventType;
  reason: string | null;
  body: string | null;
  snoozeUntil: string | null;
  evidence: StoredEvidence | null;
}

export type NewTaskEvent = Omit<TaskEvent, "id" | "at"> & { at?: string };

export interface TaskQuery {
  /** Anything still in play: not done or closed, or done and waiting for review. */
  active?: boolean;
  keys?: string[];
  repId?: string;
  /** Done tasks completed in this period (inclusive ISO instants). */
  completedFrom?: string;
  completedTo?: string;
}

export interface EventQuery {
  from?: string;
  to?: string;
  repId?: string;
  taskKey?: string;
  limit: number;
}

/** A salesperson's personal passcode, stored only as a salted hash. */
export interface RepPasscode {
  repId: string;
  salt: string;
  hash: string;
  /** Bumped when the passcode is reset, which signs out devices using the old one. */
  version: number;
  setAt: string;
  setBy: string;
}

export function isActiveStored(t: StoredTask): boolean {
  if (t.state === "done") return t.review !== null && AWAITING_REVIEW.includes(t.review);
  return t.state !== "closed";
}

/** Why an item came off the list for being too old (it still counts as not done for "Action items done"). */
export function agedOutReason(days: number): string {
  return `More than ${days} days old, so it came off the checklist.`;
}

/**
 * What the scorecard's "Action items done" reads about each stored item
 * (lib/metrics/action-items.ts): only what decides whether it was done and
 * when it was due, never the explanations or notes.
 */
export interface ChecklistOutcome {
  key: string;
  repId: string;
  action: TaskAction;
  recordType: string;
  recordId: string;
  dueAt: string | null;
  firstSeenAt: string;
  state: StoredTaskState;
  verification: Verification | null;
  review: ReviewState | null;
  snoozeUntil: string | null;
  closedReason: string | null;
  /** The evidence's kind: "status" when Salesforce closed the record (the quote or lead was closed). */
  evidenceKind: string | null;
  /** When it was completed (checked off, explained, or proved by the data); null if not done. */
  completedAt: string | null;
  /** When it was taken off the list without being done (closed items: their last change); null otherwise. */
  closedAt: string | null;
}

export function toOutcome(t: StoredTask): ChecklistOutcome {
  return {
    key: t.key,
    repId: t.repId,
    action: t.action,
    recordType: t.recordType,
    recordId: t.recordId,
    dueAt: t.dueAt,
    firstSeenAt: t.firstSeenAt,
    state: t.state,
    verification: t.verification,
    review: t.review,
    snoozeUntil: t.snoozeUntil,
    closedReason: t.closedReason,
    evidenceKind: t.evidence?.kind ?? null,
    completedAt: t.completedAt,
    closedAt: t.state === "closed" ? t.updatedAt : null,
  };
}
