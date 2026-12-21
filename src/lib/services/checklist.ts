import "server-only";
import { ForbiddenError, isAdmin, isManager, type Viewer } from "@/lib/auth/permissions";
import {
  COMPLETION_REASONS,
  MAX_POSTPONE_DAYS,
  REPEAT_POSTPONE_FLAG,
  UNDO_MINUTES,
  explanationProblem,
  isCompletionReason,
  postponeProblem,
  reasonLabel,
} from "@/lib/checklist-text";
import {
  AWAITING_REVIEW,
  agedOutReason,
  EVENT_LABEL,
  REVIEW_LABEL,
  isActiveStored,
  type NewTaskEvent,
  type ReviewState,
  type StoredEvidence,
  type StoredTask,
  type StoredTaskState,
  type TaskEvent,
  type TaskEventType,
} from "@/lib/data/checklist-types";
import { getRepository } from "@/lib/data";
import { salesforceRecordUrl } from "@/lib/env";
import { formatInTz } from "@/lib/format";
import {
  buildChecklist,
  checklistWindowStart,
  describeActivity,
  describeTouch,
  findTask,
  isLoggedCall,
  removedCallReason,
  taskActivity,
  TASK_ACTION_LABEL,
  TASK_ACTIONS,
  type ChecklistTask,
  type Evidence,
  type TaskAction,
} from "@/lib/metrics/checklist";
import { addDaysToKey, dateKeyInTz, startOfDayInTz } from "@/lib/time/calendar";
import { frame } from "./dashboard";
import { parseFilterState, resolveFilters, type SearchParams } from "./filters";
import { readSummaries, summarizeLater, summaryJobFor, type SummaryJob } from "./summaries";
import { forgetChecklistOutcomes, loadWorld, noteChecklistReconciled, type World } from "./world";
import type { Activity } from "@/lib/domain/types";

/**
 * The Action Center as a daily checklist.
 *
 * The task list itself comes from the synchronized data (lib/metrics/
 * checklist.ts). This file keeps what people do with it: check-offs,
 * explanations, postponements and management decisions, in the
 * application's own database, with a permanent history.
 *
 * Nothing here feeds the scoreboard: scores are worked out from the
 * synchronized Salesforce and RingCentral activity alone, so checking a box,
 * writing an explanation, an approval or a postponement never changes one.
 */

// ---------------------------------------------------------------------------
// Who is acting
// ---------------------------------------------------------------------------

export interface Actor {
  id: string;
  name: string;
  role: "admin" | "salesperson";
  repId: string | null;
}

/** The person behind this visit, or null when the visit can't be tied to one person (the shared team passcode). */
export function actorFor(v: Viewer): Actor | null {
  if (isAdmin(v)) return { id: v.userId, name: v.name, role: "admin", repId: v.repId };
  if (v.repId) return { id: v.userId, name: v.name, role: "salesperson", repId: v.repId };
  return null;
}

/** Salespeople act only on their own tasks; the administrator on anyone's. */
export function mayAct(a: Actor, repId: string): boolean {
  return a.role === "admin" || a.repId === repId;
}

const SYSTEM = { actorId: "system", actorName: "Dashboard (automatic)", actorRole: "system" };

function eventBy(a: Actor) {
  return { actorId: a.id, actorName: a.name, actorRole: a.role };
}

// ---------------------------------------------------------------------------
// Keeping the stored state in step with the data
// ---------------------------------------------------------------------------

function storedEvidence(e: Evidence | null): StoredEvidence | null {
  return e ? { ...e, at: e.at?.toISOString() ?? null } : null;
}

export function newStored(t: ChecklistTask, now = new Date()): StoredTask {
  return {
    key: t.key,
    repId: t.repId,
    action: t.action,
    milestone: t.milestone,
    recordType: t.recordType,
    recordId: t.recordId,
    customerName: t.customerName,
    title: t.title,
    detail: t.detail,
    dueAt: t.due?.toISOString() ?? null,
    firstSeenAt: now.toISOString(),
    state: "open",
    verification: null,
    autoDetected: false,
    review: null,
    evidence: null,
    completedAt: null,
    completedBy: null,
    completedByName: null,
    reason: null,
    explanation: null,
    snoozeUntil: null,
    snoozeCount: 0,
    snoozeReason: null,
    snoozeAcknowledged: 0,
    verifyNote: null,
    managerNote: null,
    closedReason: null,
    version: 1,
    updatedAt: now.toISOString(),
  };
}

function cleared(s: StoredTask): StoredTask {
  return { ...s, verification: null, autoDetected: false, review: null, evidence: null, completedAt: null, completedBy: null, completedByName: null, reason: null, explanation: null, verifyNote: null };
}

export interface Checklist {
  /** Every task still to do per the data, including ones already on someone's list that fell outside the look-back. */
  tasks: ChecklistTask[];
  stored: Map<string, StoredTask>;
}

/**
 * Brings the stored checklist in step with the latest data: records tasks
 * the first time they appear; marks tasks the data now shows done as
 * Verified Complete (no check-off needed); upgrades explained completions
 * to Verified Complete when their activity arrives; closes follow-up
 * windows replaced by the next one. Every change is in the history.
 */
/** The stored rows behind a set of open tasks: everything still in play (one salesperson's, or everyone's), plus any open task not among them. */
async function loadStored(repo: World["repo"], open: ChecklistTask[], repId?: string): Promise<Map<string, StoredTask>> {
  // Everything on someone's list, then only the open tasks that aren't (new ones,
  // and ones already completed or closed): usually a handful instead of every key.
  const active = await repo.getChecklistTasks(repId ? { active: true, repId } : { active: true });
  const stored = new Map<string, StoredTask>();
  for (const s of active) stored.set(s.key, s);
  const unknown = open.map((t) => t.key).filter((k) => !stored.has(k));
  if (unknown.length) for (const s of await repo.getChecklistTasks({ keys: unknown })) stored.set(s.key, s);
  return stored;
}

interface ChecklistPlan {
  tasks: ChecklistTask[];
  /** Tasks seen for the first time (already added to `stored`). */
  fresh: StoredTask[];
  changes: { next: StoredTask; prev: StoredTask; event: NewTaskEvent | null }[];
}

/** What reconciling would do, without saving anything. Adds the new tasks to `stored`. */
/** Exported for tests only. */
export function planChecklist(ctx: World["ctx"], open: ChecklistTask[], stored: Map<string, StoredTask>): ChecklistPlan {
  const openByKey = new Map(open.map((t) => [t.key, t]));
  const fresh = open.filter((t) => !stored.has(t.key)).map((t) => newStored(t));
  for (const f of fresh) stored.set(f.key, f);

  const tasks = [...open];
  const changes: ChecklistPlan["changes"] = [];
  const nowIso = new Date().toISOString();
  const tz = ctx.cal.timezone;
  const windowStart = checklistWindowStart(ctx.rules, dateKeyInTz(ctx.asOf, tz));
  /** The day an item's age counts from: its due date, or later if it was postponed or reopened. */
  const ageKey = (s: StoredTask, t: ChecklistTask): string => {
    let k = dateKeyInTz(t.due ?? t.openedAt, tz);
    if (s.snoozeUntil && s.snoozeUntil > k) k = s.snoozeUntil;
    if (s.state === "reopened") {
      const r = dateKeyInTz(new Date(s.updatedAt), tz);
      if (r > k) k = r;
    }
    return k;
  };
  for (const s of stored.values()) {
    const live = openByKey.get(s.key);
    if (live) {
      // Reassigned in Salesforce: the task follows the record's owner.
      if (live.repId !== s.repId && s.state !== "done" && s.state !== "closed") changes.push({ prev: s, next: { ...s, repId: live.repId }, event: null });
      continue;
    }
    const waiting = s.state === "open" || s.state === "snoozed" || s.state === "reopened";
    const explained = (s.state === "done" && s.review !== null && AWAITING_REVIEW.includes(s.review)) || s.state === "clarification";
    if (!waiting && !explained) continue;
    const t = findTask(ctx, s.key);
    const proved = t && (t.status === "done" || t.status === "closed");
    if (explained) {
      if (proved) {
        changes.push({
          prev: s,
          next: { ...s, state: "done", verification: "verified", review: "verified_later", evidence: storedEvidence(t.evidence) },
          event: { ...SYSTEM, taskKey: s.key, repId: s.repId, type: "evidence_arrived", reason: null, body: t.evidence?.label ?? null, snoozeUntil: null, evidence: storedEvidence(t.evidence) },
        });
      } else if (t && t.status === "open") tasks.push(t);
      continue;
    }
    if (!t || !ctx.repById.has(t.repId)) {
      const why = t ? "The salesperson is no longer on the roster." : (removedCallReason(ctx, s.key) ?? "The customer record is no longer in the data.");
      changes.push({ prev: s, next: { ...s, state: "closed", closedReason: why }, event: { ...SYSTEM, taskKey: s.key, repId: s.repId, type: "dropped", reason: null, body: why, snoozeUntil: null, evidence: null } });
    } else if (proved) {
      const ev = storedEvidence(t.evidence);
      changes.push({
        prev: s,
        next: { ...cleared(s), managerNote: s.managerNote, state: "done", verification: "verified", autoDetected: true, evidence: ev, completedAt: ev?.at ?? nowIso, completedBy: SYSTEM.actorId, completedByName: SYSTEM.actorName },
        event: { ...SYSTEM, taskKey: s.key, repId: s.repId, type: t.status === "closed" ? "auto_closed" : "auto_verified", reason: null, body: t.evidence?.label ?? null, snoozeUntil: null, evidence: ev },
      });
    } else if (t.status === "superseded") {
      const why = "Replaced by the next follow-up window.";
      changes.push({ prev: s, next: { ...s, state: "closed", closedReason: why }, event: { ...SYSTEM, taskKey: s.key, repId: s.repId, type: "superseded", reason: null, body: why, snoozeUntil: null, evidence: null } });
    } else if (ageKey(s, t) < windowStart) {
      // Too old: off the list, so nobody is buried in old work. The history keeps it.
      const why = agedOutReason(ctx.rules.actionChecklistDays);
      changes.push({ prev: s, next: { ...s, state: "closed", closedReason: why }, event: { ...SYSTEM, taskKey: s.key, repId: s.repId, type: "aged_out", reason: null, body: why, snoozeUntil: null, evidence: null } });
    } else {
      // Already on someone's list: it stays until done, even past the look-back.
      tasks.push(t);
    }
  }

  return { tasks, fresh, changes };
}

/**
 * Brings the stored checklist in step with the latest data: records tasks
 * the first time they appear; marks tasks the data now shows done as
 * Verified Complete (no check-off needed); upgrades explained completions
 * to Verified Complete when their activity arrives; closes follow-up
 * windows replaced by the next one. Every change is in the history.
 */
export async function reconcileChecklist(w: World): Promise<Checklist> {
  const repo = w.repo;
  const ctx = w.ctx;
  const open = buildChecklist(ctx, { repIds: ctx.reps.map((r) => r.id), productLine: null });
  const stored = await loadStored(repo, open);
  const known = new Set(stored.keys());
  const { tasks, fresh, changes } = planChecklist(ctx, open, stored);
  if (fresh.length) {
    try {
      await repo.insertChecklistTasks(fresh);
    } catch (e) {
      for (const f of fresh) if (!known.has(f.key)) stored.delete(f.key);
      throw e;
    }
  }

  const events: NewTaskEvent[] = [];
  for (let i = 0; i < changes.length; i += 10) {
    const done = await Promise.all(changes.slice(i, i + 10).map((c) => repo.updateChecklistTask(c.next, c.prev.version)));
    done.forEach((ok, j) => {
      const c = changes[i + j];
      if (!ok) return;
      stored.set(c.next.key, { ...c.next, version: c.prev.version + 1 });
      if (c.event) events.push(c.event);
    });
  }
  if (events.length) await repo.addChecklistEvents(events);
  noteChecklistReconciled();
  // The score's "Action items done" reads these items: re-read them on the next view.
  if (fresh.length || events.length) forgetChecklistOutcomes();
  return { tasks, stored };
}

/**
 * The checklist as the Action Center would show it right now, for some
 * salespeople, without saving anything: the same tasks and states as
 * reconcileChecklist, so pages that only count or list work (a
 * salesperson's page) agree with the Action Center to the item.
 */
export async function readChecklist(w: World, repId?: string): Promise<Checklist> {
  const open = buildChecklist(w.ctx, { repIds: repId ? [repId] : w.ctx.reps.map((r) => r.id), productLine: null });
  const stored = await loadStored(w.repo, open, repId);
  const { tasks, changes } = planChecklist(w.ctx, open, stored);
  for (const c of changes) stored.set(c.next.key, c.next);
  return { tasks, stored };
}

// ---------------------------------------------------------------------------
// What the pages show
// ---------------------------------------------------------------------------

export type Tab = "actions" | "scheduled" | "completed" | "review" | "history";

export interface RowView {
  key: string;
  repId: string;
  repName: string;
  customerName: string;
  recordLabel: string;
  title: string;
  detail: string;
  proof: string;
  group: "overdue" | "today" | "upcoming";
  dueLabel: string;
  daysOverdue: number | null;
  lastActivity: string;
  /** The latest contact with the customer on this item's records, or the quote going out. */
  lastTouch: TouchView | null;
  /** Where it stands in Salesforce ("Stage: Quote Sent", "Status: Working"), or null. */
  stage: string | null;
  url: string | null;
  state: StoredTaskState;
  managerNote: string | null;
  snoozeCount: number;
  snoozeUntil: string | null;
  snoozeReason: string | null;
  /** Postponed and now back on the list. */
  returned: boolean;
  canAct: boolean;
  /** The salesperson's explanation, when management asked about it. */
  explanation: string | null;
  reason: string | null;
  verifiable: boolean;
}

export interface TouchView {
  /** What it was ("You called · no answer", "Customer emailed: “Re: your quote”"). */
  text: string;
  /** When ("Dec 12, 2:15 PM"). */
  when: string;
  /** "Today", "Yesterday", "5 days ago". */
  ago: string;
  /** For picking the latest across a customer's items. */
  at: number;
  /** "Last email", "Last call", "Last note", "Last touch". */
  label: string;
  /** The email or call notes behind it, when they can be summarized in one sentence. */
  job: SummaryJob | null;
}

/**
 * A customer's line on the checklist: everything open for that customer,
 * shown once (the maintainer's decision, 17 December 2026: one name per
 * customer, not one line per task). One check-off, one Follow Up Later and
 * one explanation cover every item on the line; each item is still verified,
 * recorded and reviewed on its own.
 */
export interface CustomerRowView {
  key: string;
  repId: string;
  repName: string;
  customerName: string;
  recordLabel: string;
  stage: string | null;
  url: string | null;
  /** The most pressing of the customer's items. */
  group: RowView["group"];
  dueLabel: string;
  daysOverdue: number | null;
  /** Most pressing first. */
  items: RowView[];
  lastTouch: TouchView | null;
  canAct: boolean;
  returned: boolean;
  reopened: boolean;
  managerNotes: string[];
  snoozeCount: number;
  snoozeUntil: string | null;
  snoozeReason: string | null;
}

/** One item on a line, as the browser gets it (for the explanation dialog). */
export interface LineItemView {
  key: string;
  title: string;
  detail: string;
}

/**
 * A customer's line as the browser gets it. Kept small on purpose: the
 * Action Center can list hundreds of lines, and everything here is sent to
 * the browser twice (as the page and as the data behind it). The line says
 * what to do and what was last said (the maintainer's request, 17 December
 * 2026: "just say what to do and then summarize the last email").
 */
export interface LineView {
  key: string;
  repName: string;
  customerName: string;
  url: string | null;
  group: RowView["group"];
  dueLabel: string;
  daysOverdue: number | null;
  /** What to do, in plain words: one line per record (usually one). */
  todo: string[];
  items: LineItemView[];
  lastTouch: { label: string; when: string; ago: string; text: string; summarized: boolean } | null;
  canAct: boolean;
  returned: boolean;
  reopened: boolean;
  managerNotes: string[];
  snoozeCount: number;
  snoozeUntil: string | null;
  snoozeReason: string | null;
}

const TOUCH_LABEL: Partial<Record<Activity["kind"], string>> = {
  call: "Last call",
  email_outbound: "Last email",
  email_inbound: "Last email",
  conversation: "Last note",
};

/**
 * An item's task, naming its quote or lead: "Follow up on this quote" on
 * "Quote · High Profile Barn · $179,730" reads "Follow up on the $179,730
 * High Profile Barn quote".
 */
export function instruction(item: Pick<RowView, "title" | "recordLabel">): string {
  const [kind, ...rest] = item.recordLabel.split(" · ");
  const amount = rest.find((p) => p.startsWith("$")) ?? null;
  const product = rest.find((p) => !p.startsWith("$")) ?? null;
  const what = [amount, product].filter(Boolean).join(" ");
  if (kind === "Quote" && what) {
    const named = item.title.replace(/\bthis high-value quote\b|\bthis quote\b|\bthe quote\b/, `the ${what} quote`);
    if (named !== item.title) return named;
  }
  if (kind === "Lead" && product && item.title === "Contact this new lead") return `Contact this new ${product} lead`;
  return item.title;
}

/** One instruction per record on the line: a follow-up and a check-in on the same quote are one job. */
function todoFor(c: CustomerRowView): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const i of c.items) {
    const record = `${i.url ?? ""}|${i.recordLabel}`;
    if (seen.has(record)) continue;
    seen.add(record);
    out.push(instruction(i));
  }
  return out;
}

export function toLineView(c: CustomerRowView, summaries: Map<string, string> = new Map()): LineView {
  const t = c.lastTouch;
  const summary = t?.job ? summaries.get(t.job.activityId) : undefined;
  return {
    key: c.key,
    repName: c.repName,
    customerName: c.customerName,
    url: c.url,
    group: c.group,
    dueLabel: c.dueLabel,
    daysOverdue: c.daysOverdue,
    todo: todoFor(c),
    items: c.items.map((i) => ({ key: i.key, title: i.title, detail: i.detail })),
    lastTouch: t ? { label: t.label, when: t.when, ago: t.ago, text: summary ?? t.text, summarized: summary !== undefined } : null,
    canAct: c.canAct,
    returned: c.returned,
    reopened: c.reopened,
    managerNotes: c.managerNotes,
    snoozeCount: c.snoozeCount,
    snoozeUntil: c.snoozeUntil,
    snoozeReason: c.snoozeReason,
  };
}

/**
 * The "Last email" summaries for the lines a page is about to show. Missing
 * ones are written after the page is sent (see services/summaries.ts), so
 * they appear on the next view; until then the line shows the subject.
 */
export async function lineSummaries(lines: CustomerRowView[]): Promise<Map<string, string>> {
  const jobs = lines.map((l) => l.lastTouch?.job).filter((j): j is SummaryJob => !!j);
  if (!jobs.length) return new Map();
  const w = await loadWorld();
  if (w.isDemo) return new Map();
  const { done, known } = await readSummaries(w.repo, jobs.map((j) => j.activityId));
  summarizeLater(
    w.repo,
    jobs.filter((j) => !known.has(j.activityId)),
    w.rules.timezone,
  );
  return done;
}

/** Same person, same salesperson: the line a customer's items share. Callers we couldn't match stay on their own lines. */
function customerKey(r: RowView, extra = ""): string {
  const name = r.customerName.trim().toLowerCase().replace(/\s+/g, " ");
  const known = name && name !== "unknown caller";
  return `c|${r.repId}|${known ? name : r.key}${extra ? `|${extra}` : ""}`;
}

/** Puts each customer's items on one line, keeping the order of the first (most pressing) item. */
export function byCustomer(rows: RowView[], extra: (r: RowView) => string = () => ""): CustomerRowView[] {
  const lines = new Map<string, RowView[]>();
  for (const r of rows) {
    const k = customerKey(r, extra(r));
    lines.set(k, [...(lines.get(k) ?? []), r]);
  }
  return [...lines].map(([key, items]) => {
    const first = items[0];
    const touches = items.map((i) => i.lastTouch).filter((t): t is TouchView => t !== null);
    const lastTouch = touches.reduce<TouchView | null>((best, t) => (!best || t.at > best.at ? t : best), null);
    const backs = items.map((i) => i.snoozeUntil).filter((d): d is string => d !== null).sort();
    return {
      key,
      repId: first.repId,
      repName: first.repName,
      customerName: first.customerName,
      recordLabel: first.recordLabel,
      stage: first.stage,
      url: first.url,
      group: first.group,
      dueLabel: first.dueLabel,
      daysOverdue: first.daysOverdue,
      items,
      lastTouch,
      canAct: items.every((i) => i.canAct),
      returned: items.some((i) => i.returned),
      reopened: items.some((i) => i.state === "reopened"),
      managerNotes: [...new Set(items.filter((i) => i.state === "reopened" && i.managerNote).map((i) => i.managerNote!))],
      snoozeCount: Math.max(...items.map((i) => i.snoozeCount)),
      snoozeUntil: backs[0] ?? null,
      snoozeReason: items.find((i) => i.snoozeReason)?.snoozeReason ?? null,
    };
  });
}

export interface CompletedView {
  key: string;
  repName: string;
  customerName: string;
  title: string;
  detail: string;
  completedAt: string;
  completedBy: string;
  status: string;
  tone: "good" | "warn" | "neutral";
  evidence: { label: string; at: string | null; url: string | null } | null;
  reason: string | null;
  explanation: string | null;
  canUndo: boolean;
}

export interface ReviewView extends CompletedView {
  repId: string;
  action: TaskAction;
  recordLabel: string;
  url: string | null;
  dueAt: string | null;
  reviewState: ReviewState | "clarification" | "reopened" | null;
  verifyNote: string | null;
  lastActivity: string;
  later: { label: string; at: string }[];
  history: { at: string; who: string; what: string; text: string | null }[];
  managerNote: string | null;
}

export interface FlaggedView {
  key: string;
  repName: string;
  customerName: string;
  title: string;
  detail: string;
  snoozeCount: number;
  snoozeUntil: string | null;
  dueAt: string | null;
  url: string | null;
  postponements: { at: string; until: string | null; reason: string | null }[];
}

export interface SummaryRow {
  repId: string;
  repName: string;
  total: number;
  verified: number;
  manual: number;
  manualShare: number | null;
  pending: number;
  approved: number;
  reopened: number;
  postponed: number;
  /** Open items that came off the list after the checklist window without being handled. */
  agedOut: number;
  repeated: number;
}

export interface HistoryView {
  id: string;
  at: string;
  who: string;
  repName: string;
  customerName: string;
  title: string;
  what: string;
  reason: string | null;
  text: string | null;
  evidence: { label: string; url: string | null } | null;
}

function urlFor(recordType: string, id: string): string | null {
  return salesforceRecordUrl(recordType === "Task" ? "Task" : recordType, id);
}

function evidenceUrl(e: StoredEvidence | Evidence | null): string | null {
  return e?.link ? salesforceRecordUrl(e.link.object, e.link.id) : null;
}

function one(sp: SearchParams, k: string): string | null {
  const v = sp[k];
  const x = Array.isArray(v) ? v[0] : v;
  return x && x.trim() ? x.trim() : null;
}

function fmtDay(d: Date | string, tz: string, weekday = false): string {
  return formatInTz(d, tz, weekday ? { weekday: "short", month: "short", day: "numeric" } : { month: "short", day: "numeric" });
}

function fmtTime(d: Date | string, tz: string): string {
  return formatInTz(d, tz, { hour: "numeric", minute: "2-digit" });
}

function fmtWhen(d: Date | string, tz: string): string {
  return `${fmtDay(d, tz)}, ${fmtTime(d, tz)}`;
}

/** The last moment a deadline allows: a deadline at midnight ends the day before. */
function lastDay(d: Date): Date {
  return new Date(d.getTime() - 1);
}

function ago(d: Date | null, now: Date, tz: string): string {
  if (!d) return "No recorded contact";
  const days = Math.round((startOfDayInTz(dateKeyInTz(now, tz), tz).getTime() - startOfDayInTz(dateKeyInTz(d, tz), tz).getTime()) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return `${days} days ago`;
}

function statusOf(s: StoredTask): { status: string; tone: CompletedView["tone"] } {
  if (s.review) return { status: REVIEW_LABEL[s.review], tone: s.review === "verified_later" || s.review === "approved" ? "good" : "warn" };
  if (s.evidence?.kind === "status") return { status: "Closed in Salesforce", tone: "good" };
  if (s.verification === "verified") return { status: s.autoDetected ? "Verified Complete (automatic)" : "Verified Complete", tone: "good" };
  return { status: "Completed", tone: "neutral" };
}

/**
 * The open work lines for some salespeople, exactly as the Action Center
 * lists them: one row per item, then one line per customer. Pages that
 * count work (a salesperson's page) use this too, so the numbers agree.
 */
export function workLines(w: World, viewer: Viewer, checklist: Checklist, scope: { repIds: string[]; productLine: string | null }) {
  const ctx = w.ctx;
  const tz = w.rules.timezone;
  const { tasks, stored } = checklist;
  const admin = isAdmin(viewer);
  const actor = actorFor(viewer);
  const ownOnly = !admin && viewer.repId !== null;
  const repName = (id: string) => ctx.repById.get(id)?.name ?? w.allReps.find((r) => r.id === id)?.name ?? id;
  const verifiedData = new Set<string>(w.rules.scorecard.scoredMetrics);
  const today = dateKeyInTz(w.asOf, tz);
  const now = w.asOf;
  const who = (ownerId: string) =>
    viewer.repId && ownerId === viewer.repId ? "You" : (ctx.repById.get(ownerId)?.name ?? w.allReps.find((r) => r.id === ownerId)?.name ?? "A teammate");
  /** The latest contact, or the quote going out if that came after it. */
  const touchFor = (t: ChecklistTask): TouchView | null => {
    const a = t.lastTouch;
    if (t.lastQuoteAt && (!a || t.lastQuoteAt.getTime() > a.occurredAt.getTime())) {
      return { text: "Quote sent", when: fmtWhen(t.lastQuoteAt, tz), ago: ago(t.lastQuoteAt, now, tz), at: t.lastQuoteAt.getTime(), label: "Last touch", job: null };
    }
    if (!a) return null;
    // A call logged by hand has its day but no real time.
    return {
      text: describeTouch(a, who),
      when: isLoggedCall(a) ? fmtDay(a.occurredAt, tz) : fmtWhen(a.occurredAt, tz),
      ago: ago(a.occurredAt, now, tz),
      at: a.occurredAt.getTime(),
      label: TOUCH_LABEL[a.kind] ?? "Last touch",
      job: summaryJobFor(a, repName(a.ownerId) === a.ownerId ? "a Horizon salesperson" : repName(a.ownerId), t.customerName),
    };
  };

  const toRow = (t: ChecklistTask, s: StoredTask | undefined): RowView => {
    const due = t.due;
    // Back today from "Follow up later": it's today's work.
    const backToday = s?.state === "snoozed" && s.snoozeUntil === today;
    const group: RowView["group"] = backToday ? "today" : t.timing;
    const daysOverdue = due && due.getTime() < now.getTime() ? Math.floor((now.getTime() - due.getTime()) / 86_400_000) : null;
    const dueLabel = backToday
      ? "Back today"
      : !due
      ? dateKeyInTz(t.openedAt, tz) === today
        ? "As soon as possible"
        : `Since ${fmtDay(t.openedAt, tz)}`
      : group === "today"
        ? fmtTime(due, tz) === "12:00 AM"
          ? "By the end of today"
          : `By ${fmtTime(due, tz)} today`
        : group === "upcoming"
          ? `By ${fmtDay(lastDay(due), tz, true)}`
          : `Was due ${fmtDay(lastDay(due), tz)}`;
    const snoozedBack = s?.state === "snoozed" && s.snoozeUntil !== null && s.snoozeUntil <= today;
    return {
      key: t.key,
      repId: t.repId,
      repName: repName(t.repId),
      customerName: t.customerName,
      recordLabel: [t.recordType === "Opportunity" ? "Quote" : t.recordType === "Task" ? "Call" : "Lead", t.productLine, t.quoteValue !== null ? `$${Math.round(t.quoteValue).toLocaleString("en-US")}` : null]
        .filter(Boolean)
        .join(" · "),
      title: t.title,
      detail: t.detail,
      proof: t.proof,
      group,
      dueLabel,
      daysOverdue,
      lastActivity: ago(t.lastActivityAt, now, tz),
      lastTouch: touchFor(t),
      stage: t.stage ? `${t.recordType === "Lead" ? "Status" : "Stage"}: ${t.stage}` : null,
      url: urlFor(t.recordType, t.recordId),
      state: snoozedBack ? "open" : (s?.state ?? "open"),
      managerNote: s?.managerNote ?? null,
      snoozeCount: s?.snoozeCount ?? 0,
      snoozeUntil: s?.snoozeUntil ?? null,
      snoozeReason: s?.snoozeReason ?? null,
      returned: snoozedBack,
      canAct: actor !== null && mayAct(actor, t.repId),
      explanation: s?.explanation ?? null,
      reason: s?.reason ? reasonLabel(s.reason) : null,
      verifiable: verifiedData.has(t.dependsOn),
    };
  };

  const pl = scope.productLine;
  const repIds = scope.repIds;
  const mine = tasks.filter((t) => repIds.includes(t.repId) && (!pl || t.productLine === pl));
  const rows = mine.map((t) => toRow(t, stored.get(t.key)));
  // Today's tasks first, then anything overdue, then what's coming up.
  const order: Record<RowView["group"], number> = { today: 0, overdue: 1, upcoming: 2 };
  const when = new Map(mine.map((t) => [t.key, (t.due ?? t.openedAt).getTime()]));
  const byDue = (a: RowView, b: RowView) => order[a.group] - order[b.group] || when.get(a.key)! - when.get(b.key)!;
  const listed = rows.filter((r) => r.verifiable);
  const actions = listed.filter((r) => r.state === "open" || r.state === "reopened").sort(byDue);
  const clarifications = listed.filter((r) => r.state === "clarification");
  const scheduled = listed.filter((r) => r.state === "snoozed").sort((a, b) => (a.snoozeUntil ?? "").localeCompare(b.snoozeUntil ?? ""));
  // One line per customer (and, when scheduled, per day it comes back).
  const customers = byCustomer(actions);
  const scheduledCustomers = byCustomer(scheduled, (r) => r.snoozeUntil ?? "");
  // Tasks resting on data management hasn't verified: kept off salespeople's lists.
  const unverified = admin || (!ownOnly && isManager(viewer)) ? rows.filter((r) => !r.verifiable && (r.state === "open" || r.state === "reopened")).sort(byDue) : [];

  return { actions, customers, clarifications, scheduled, scheduledCustomers, unverified };
}

export async function getChecklistPage(viewer: Viewer, sp: SearchParams) {
  const w = await loadWorld();
  const ctx = w.ctx;
  const tz = w.rules.timezone;
  const filters = resolveFilters(parseFilterState(sp, "last_30_days"), w.rules, w.asOf);
  const admin = isAdmin(viewer);
  const actor = actorFor(viewer);
  const wanted = one(sp, "tab") as Tab | null;
  const tab: Tab = wanted && ["actions", "scheduled", "completed", "review", "history"].includes(wanted) && (admin || (wanted !== "review" && wanted !== "history")) ? wanted : "actions";
  const { tasks, stored } = await reconcileChecklist(w);
  const repName = (id: string) => ctx.repById.get(id)?.name ?? w.allReps.find((r) => r.id === id)?.name ?? id;

  // A salesperson sees their own checklist; the administrator and the team screen see everyone's (or one person's).
  const ownOnly = !admin && viewer.repId !== null;
  const scopeRep = ownOnly ? viewer.repId : filters.repId && ctx.repById.has(filters.repId) ? filters.repId : null;
  const repIds = scopeRep ? [scopeRep] : ctx.reps.map((r) => r.id);
  const today = dateKeyInTz(w.asOf, tz);
  const { actions, customers, clarifications, scheduled, scheduledCustomers, unverified } = workLines(w, viewer, { tasks, stored }, { repIds, productLine: filters.productLine });

  // Everything else reads stored rows: completions, reviews and the history.
  const from = filters.range.start.toISOString();
  const to = filters.range.end.toISOString();
  const needCompleted = tab === "completed" || tab === "review";
  const doneRows = needCompleted ? await w.repo.getChecklistTasks({ completedFrom: from, completedTo: to, ...(scopeRep ? { repId: scopeRep } : {}) }) : [];

  const completedView = (s: StoredTask): CompletedView => {
    const st = statusOf(s);
    const at = s.completedAt ? new Date(s.completedAt) : null;
    return {
      key: s.key,
      repName: repName(s.repId),
      customerName: s.customerName,
      title: s.title,
      detail: s.detail,
      completedAt: at ? fmtWhen(at, tz) : "",
      completedBy: s.completedByName ?? "",
      ...st,
      evidence: s.evidence ? { label: s.evidence.label, at: s.evidence.at ? fmtWhen(s.evidence.at, tz) : null, url: evidenceUrl(s.evidence) } : null,
      reason: s.reason ? reasonLabel(s.reason) : null,
      explanation: s.explanation,
      canUndo:
        actor !== null &&
        s.verification === "manual" &&
        s.completedBy === actor.id &&
        at !== null &&
        Date.now() - at.getTime() <= UNDO_MINUTES * 60_000 &&
        (s.review === null || s.review === "pending" || s.review === "pending_sync"),
    };
  };

  const kind = one(sp, "kind");
  const completed =
    tab === "completed"
      ? doneRows
          .filter((s) => s.state === "done")
          .filter((s) =>
            kind === "verified"
              ? s.verification === "verified" && s.review !== "verified_later"
              : kind === "manual"
                ? s.review !== null
                : kind === "pending"
                  ? s.review !== null && AWAITING_REVIEW.includes(s.review)
                  : kind === "approved"
                    ? s.review === "approved"
                    : true,
          )
          .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""))
          .slice(0, 300)
          .map(completedView)
      : [];

  // --- Needs My Review (administrator) ---
  const allStored = [...stored.values()];
  const awaiting = allStored.filter((s) => s.state === "done" && s.review !== null && AWAITING_REVIEW.includes(s.review));
  const flaggedRows = allStored.filter((s) => s.snoozeCount >= REPEAT_POSTPONE_FLAG && s.snoozeCount > s.snoozeAcknowledged && s.state !== "done" && s.state !== "closed");
  const reviewBadge = admin ? awaiting.length + flaggedRows.length : 0;

  let review: { items: ReviewView[]; flagged: FlaggedView[]; summary: SummaryRow[]; status: string; action: string | null; reason: string | null } | null = null;
  let history: HistoryView[] = [];

  if (admin && (tab === "review" || tab === "history")) {
    const events = await w.repo.getChecklistEvents({ from: tab === "review" ? new Date(filters.range.start.getTime() - 90 * 86_400_000).toISOString() : from, to: tab === "review" ? undefined : to, ...(scopeRep ? { repId: scopeRep } : {}), limit: 5000 });
    const byKey = new Map<string, TaskEvent[]>();
    for (const e of events) byKey.set(e.taskKey, [...(byKey.get(e.taskKey) ?? []), e]);

    if (tab === "review") {
      const status = one(sp, "status") ?? "awaiting";
      const action = one(sp, "action");
      const reason = one(sp, "reason");
      const pool = new Map<string, StoredTask>();
      for (const s of [...doneRows, ...allStored]) pool.set(s.key, s);
      const items = [...pool.values()]
        .filter((s) => !scopeRep || s.repId === scopeRep)
        .filter((s) => {
          if (status === "awaiting") return s.state === "done" && s.review !== null && AWAITING_REVIEW.includes(s.review);
          if (status === "clarification") return s.state === "clarification";
          if (status === "reopened") return s.state === "reopened";
          if (status === "all") return s.review !== null || s.state === "clarification" || s.state === "reopened";
          return s.state === "done" && s.review === status;
        })
        .filter((s) => !action || s.action === action)
        .filter((s) => !reason || s.reason === reason)
        .filter((s) => s.state !== "done" || !s.completedAt || (s.completedAt >= from && s.completedAt <= to))
        .sort((a, b) => (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt))
        .slice(0, 200)
        .map((s): ReviewView => {
          const acts = taskActivity(ctx, s.key);
          const last = acts.at(-1);
          const link = { object: s.recordType, id: s.recordId };
          const after = s.completedAt ? acts.filter((a) => a.occurredAt.toISOString() > s.completedAt!) : [];
          return {
            ...completedView(s),
            repId: s.repId,
            action: s.action,
            recordLabel: s.recordType === "Opportunity" ? "Quote" : s.recordType === "Task" ? "Call" : "Lead",
            url: urlFor(s.recordType, s.recordId),
            dueAt: s.dueAt ? fmtWhen(s.dueAt, tz) : null,
            reviewState: s.state === "clarification" ? "clarification" : s.state === "reopened" ? "reopened" : s.review,
            verifyNote: s.verifyNote,
            lastActivity: last ? `${describeActivity(last, link).label} · ${fmtWhen(last.occurredAt, tz)}` : "No recorded contact",
            later: after.slice(-5).map((a) => ({ label: describeActivity(a, link).label, at: fmtWhen(a.occurredAt, tz) })),
            history: (byKey.get(s.key) ?? [])
              .slice()
              .reverse()
              .map((e) => ({ at: fmtWhen(e.at, tz), who: e.actorName, what: EVENT_LABEL[e.type], text: [e.reason ? reasonLabel(e.reason) : null, e.body].filter(Boolean).join(" — ") || null })),
            managerNote: s.managerNote,
          };
        });

      const flagged = flaggedRows
        .filter((s) => !scopeRep || s.repId === scopeRep)
        .map((s): FlaggedView => ({
          key: s.key,
          repName: repName(s.repId),
          customerName: s.customerName,
          title: s.title,
          detail: s.detail,
          snoozeCount: s.snoozeCount,
          snoozeUntil: s.snoozeUntil,
          dueAt: s.dueAt ? fmtDay(s.dueAt, tz) : null,
          url: urlFor(s.recordType, s.recordId),
          postponements: (byKey.get(s.key) ?? [])
            .filter((e) => e.type === "snoozed")
            .reverse()
            .map((e) => ({ at: fmtWhen(e.at, tz), until: e.snoozeUntil ? fmtDay(startOfDayInTz(e.snoozeUntil, tz), tz) : null, reason: e.body })),
        }));

      // Accountability, per salesperson, for the chosen period.
      const inRange = (e: TaskEvent) => e.at >= from && e.at <= to;
      const summary = ctx.reps
        .filter((r) => !scopeRep || r.id === scopeRep)
        .map((r): SummaryRow => {
          const done = doneRows.filter((s) => s.repId === r.id && s.state === "done");
          const manual = done.filter((s) => s.review !== null).length;
          const evs = events.filter((e) => e.repId === r.id && inRange(e));
          const postponedKeys = new Set(evs.filter((e) => e.type === "snoozed").map((e) => e.taskKey));
          return {
            repId: r.id,
            repName: r.name,
            total: done.length,
            verified: done.filter((s) => s.verification === "verified" && s.review !== "verified_later").length,
            manual,
            manualShare: done.length ? Math.round((manual / done.length) * 100) : null,
            pending: allStored.filter((s) => s.repId === r.id && s.state === "done" && s.review !== null && AWAITING_REVIEW.includes(s.review)).length,
            approved: done.filter((s) => s.review === "approved").length,
            reopened: evs.filter((e) => e.type === "reopened").length,
            postponed: postponedKeys.size,
            agedOut: evs.filter((e) => e.type === "aged_out").length,
            repeated: [...postponedKeys].filter((k) => (stored.get(k)?.snoozeCount ?? 0) >= REPEAT_POSTPONE_FLAG).length,
          };
        });
      review = { items, flagged, summary, status, action, reason };
    } else {
      const type = one(sp, "event") as TaskEventType | null;
      const shown = events.filter((e) => !type || e.type === type).slice(0, 500);
      const missing = [...new Set(shown.map((e) => e.taskKey))].filter((k) => !stored.has(k));
      const extra = missing.length ? await w.repo.getChecklistTasks({ keys: missing }) : [];
      const info = new Map<string, StoredTask>([...stored, ...extra.map((s) => [s.key, s] as const)]);
      history = shown.map((e) => {
        const s = info.get(e.taskKey);
        return {
          id: e.id,
          at: fmtWhen(e.at, tz),
          who: e.actorName,
          repName: repName(e.repId),
          customerName: s?.customerName ?? "",
          title: s ? `${s.title}${s.detail ? ` (${s.detail})` : ""}` : e.taskKey,
          what: EVENT_LABEL[e.type],
          reason: e.reason ? reasonLabel(e.reason) : null,
          text: e.body,
          evidence: e.evidence ? { label: e.evidence.label, url: evidenceUrl(e.evidence) } : null,
        };
      });
    }
  }

  return {
    frame: frame(w, viewer, filters),
    tab,
    admin,
    actor,
    ownOnly,
    today,
    counts: { actions: customers.length, clarifications: clarifications.length, scheduled: scheduledCustomers.length, review: reviewBadge },
    actions,
    customers,
    clarifications,
    scheduled,
    scheduledCustomers,
    unverified,
    completed,
    kind,
    review,
    history,
    reasons: COMPLETION_REASONS.map((r) => ({ id: r.id, label: r.label })),
    actionTypes: TASK_ACTIONS.map((a) => ({ id: a, label: TASK_ACTION_LABEL[a] })),
    eventTypes: (Object.keys(EVENT_LABEL) as TaskEventType[]).map((t) => ({ id: t, label: EVENT_LABEL[t] })),
    reviewStatuses: [
      { id: "awaiting", label: "Awaiting review" },
      { id: "pending", label: REVIEW_LABEL.pending },
      { id: "pending_sync", label: REVIEW_LABEL.pending_sync },
      { id: "clarified", label: REVIEW_LABEL.clarified },
      { id: "clarification", label: "Waiting on the salesperson" },
      { id: "approved", label: REVIEW_LABEL.approved },
      { id: "reopened", label: "Reopened" },
      { id: "verified_later", label: REVIEW_LABEL.verified_later },
      { id: "all", label: "Every status" },
    ],
    flagAt: REPEAT_POSTPONE_FLAG,
    windowDays: w.rules.actionChecklistDays,
    maxPostponeDays: MAX_POSTPONE_DAYS,
    undoMinutes: UNDO_MINUTES,
  };
}

// ---------------------------------------------------------------------------
// Changes (every one checks permission on the server and is recorded)
// ---------------------------------------------------------------------------

export type CheckResult =
  | { kind: "verified"; evidence: string; at: string | null }
  | { kind: "unverified"; why: string; proof: string }
  | { kind: "explained"; status: string }
  | { kind: "superseded" | "already" | "gone" }
  | { kind: "error"; message: string };

function requireActor(viewer: Viewer): Actor {
  const a = actorFor(viewer);
  if (!a) throw new ForbiddenError("Sign in with your personal passcode to check off or postpone items.");
  return a;
}

/** The task and its stored state, creating the stored row if this is its first change. */
async function load(w: World, a: Actor, key: string): Promise<{ t: ChecklistTask; s: StoredTask } | null> {
  const t = findTask(w.ctx, key);
  if (!t) return null;
  if (!mayAct(a, t.repId)) throw new ForbiddenError("You can only change your own Action Center items.");
  let s = (await w.repo.getChecklistTasks({ keys: [key] }))[0];
  if (!s) {
    await w.repo.insertChecklistTasks([newStored(t)]);
    s = (await w.repo.getChecklistTasks({ keys: [key] }))[0];
  }
  if (!mayAct(a, s.repId) && !mayAct(a, t.repId)) throw new ForbiddenError("You can only change your own Action Center items.");
  return { t, s };
}

async function save(w: World, prev: StoredTask, next: StoredTask, event: NewTaskEvent): Promise<boolean> {
  const ok = await w.repo.updateChecklistTask(next, prev.version);
  if (ok) {
    await w.repo.addChecklistEvents([event]);
    forgetChecklistOutcomes();
  }
  return ok;
}

const CHANGED = { kind: "error" as const, message: "Someone changed this item at the same moment. Refresh and try again." };

async function markVerified(w: World, a: Actor, t: ChecklistTask, s: StoredTask): Promise<CheckResult> {
  const ev = storedEvidence(t.evidence);
  const next: StoredTask = {
    ...cleared(s),
    managerNote: s.managerNote,
    state: "done",
    verification: "verified",
    evidence: ev,
    completedAt: new Date().toISOString(),
    completedBy: a.id,
    completedByName: a.name,
  };
  const ok = await save(w, s, next, { ...eventBy(a), taskKey: s.key, repId: s.repId, type: "checked_verified", reason: null, body: t.evidence?.label ?? null, snoozeUntil: null, evidence: ev });
  if (!ok) return CHANGED;
  return { kind: "verified", evidence: t.evidence?.label ?? "Activity on record", at: t.evidence?.at ? fmtWhen(t.evidence.at, w.rules.timezone) : null };
}

/** Checking the box: proved by the data straight away, or the salesperson is asked to explain. */
export async function checkOff(viewer: Viewer, key: string): Promise<CheckResult> {
  const a = requireActor(viewer);
  return checkOffIn(await loadWorld(), a, key);
}

/** Every item on a customer's line at once: each is still proved (or not) on its own. */
export async function checkOffMany(viewer: Viewer, keys: string[]): Promise<{ key: string; result: CheckResult }[]> {
  const a = requireActor(viewer);
  const w = await loadWorld();
  const out: { key: string; result: CheckResult }[] = [];
  for (const key of keys) out.push({ key, result: await checkOffIn(w, a, key) });
  return out;
}

async function checkOffIn(w: World, a: Actor, key: string): Promise<CheckResult> {
  const found = await load(w, a, key);
  if (!found) return { kind: "gone" };
  const { t, s } = found;
  if (s.state === "done") return { kind: "already" };
  if (s.state === "closed") return { kind: "gone" };
  if (s.state === "clarification") return { kind: "error", message: "Your manager asked a question about this item. Answer it below instead." };
  if (t.status === "done" || t.status === "closed") return markVerified(w, a, t, s);
  if (t.status === "superseded") {
    const why = "Replaced by the next follow-up window.";
    const ok = await save(w, s, { ...s, state: "closed", closedReason: why }, { ...eventBy(a), taskKey: s.key, repId: s.repId, type: "superseded", reason: null, body: why, snoozeUntil: null, evidence: null });
    return ok ? { kind: "superseded" } : CHANGED;
  }
  return { kind: "unverified", why: t.whyNot ?? "No qualifying activity has reached the dashboard yet.", proof: t.proof };
}

/** Completing with an explanation when the data can't prove it. Goes to the administrator's review list. */
export async function explainCompletion(viewer: Viewer, key: string, reason: string, text: string): Promise<CheckResult> {
  return (await explainMany(viewer, [key], reason, text))[0].result;
}

/** One explanation for the items on a customer's line the data couldn't prove. Each goes to review on its own. */
export async function explainMany(viewer: Viewer, keys: string[], reason: string, text: string): Promise<{ key: string; result: CheckResult }[]> {
  const a = requireActor(viewer);
  const refuse = (message: string) => keys.map((key) => ({ key, result: { kind: "error" as const, message } }));
  if (!isCompletionReason(reason)) return refuse("Choose a reason from the list.");
  const problem = explanationProblem(text);
  if (problem) return refuse(problem);
  const w = await loadWorld();
  const out: { key: string; result: CheckResult }[] = [];
  for (const key of keys) out.push({ key, result: await explainIn(w, a, key, reason, text) });
  return out;
}

async function explainIn(w: World, a: Actor, key: string, reason: string, text: string): Promise<CheckResult> {
  const found = await load(w, a, key);
  if (!found) return { kind: "gone" };
  const { t, s } = found;
  if (s.state === "done") return { kind: "already" };
  if (s.state === "closed") return { kind: "gone" };
  if (s.state === "clarification") return { kind: "error", message: "Answer your manager's question about this item instead." };
  // The activity may have arrived meanwhile.
  if (t.status === "done" || t.status === "closed") return markVerified(w, a, t, s);
  const review: ReviewState = reason === "not_synced" ? "pending_sync" : "pending";
  const next: StoredTask = {
    ...cleared(s),
    managerNote: s.managerNote,
    state: "done",
    verification: "manual",
    review,
    reason,
    explanation: text.trim(),
    verifyNote: t.whyNot,
    completedAt: new Date().toISOString(),
    completedBy: a.id,
    completedByName: a.name,
  };
  const ok = await save(w, s, next, { ...eventBy(a), taskKey: s.key, repId: s.repId, type: "explained", reason, body: text.trim(), snoozeUntil: null, evidence: null });
  return ok ? { kind: "explained", status: REVIEW_LABEL[review] } : CHANGED;
}

/** Follow Up Later: off today's list until the chosen day. Never changes the original deadline or any score. */
export async function postpone(viewer: Viewer, key: string, until: string, reason: string): Promise<{ ok: true; until: string } | { ok: false; message: string }> {
  return postponeMany(viewer, [key], until, reason);
}

/** Follow Up Later for every item on a customer's line. */
export async function postponeMany(viewer: Viewer, keys: string[], until: string, reason: string): Promise<{ ok: true; until: string } | { ok: false; message: string }> {
  const a = requireActor(viewer);
  const problem = postponeProblem(reason);
  if (problem) return { ok: false, message: problem };
  const w = await loadWorld();
  const today = dateKeyInTz(new Date(), w.rules.timezone);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || until <= today) return { ok: false, message: "Choose a day after today." };
  if (until > addDaysToKey(today, MAX_POSTPONE_DAYS)) return { ok: false, message: `Choose a day within ${MAX_POSTPONE_DAYS} days.` };
  for (const key of keys) {
    const r = await postponeIn(w, a, key, until, reason);
    if (!r.ok) return r;
  }
  return { ok: true, until };
}

async function postponeIn(w: World, a: Actor, key: string, until: string, reason: string): Promise<{ ok: true; until: string } | { ok: false; message: string }> {
  const found = await load(w, a, key);
  if (!found) return { ok: false, message: "This item is no longer on the Action Center." };
  const { s } = found;
  if (s.state !== "open" && s.state !== "reopened" && s.state !== "snoozed") return { ok: false, message: "Only items on the list can be postponed." };
  const next: StoredTask = { ...s, state: "snoozed", snoozeUntil: until, snoozeCount: s.snoozeCount + 1, snoozeReason: reason.trim() };
  const ok = await save(w, s, next, { ...eventBy(a), taskKey: s.key, repId: s.repId, type: "snoozed", reason: null, body: reason.trim(), snoozeUntil: until, evidence: null });
  return ok ? { ok: true, until } : { ok: false, message: CHANGED.message };
}

/** Undo an accidental check-off, shortly after. The history keeps both steps. */
export async function undoCompletion(viewer: Viewer, key: string): Promise<{ ok: boolean; message?: string }> {
  return undoMany(viewer, [key]);
}

/** Undo for a customer's line explained just now: every item on it. */
export async function undoMany(viewer: Viewer, keys: string[]): Promise<{ ok: boolean; message?: string }> {
  const a = requireActor(viewer);
  const w = await loadWorld();
  for (const key of keys) {
    const r = await undoIn(w, a, key);
    if (!r.ok) return r;
  }
  return { ok: true };
}

async function undoIn(w: World, a: Actor, key: string): Promise<{ ok: boolean; message?: string }> {
  const s = (await w.repo.getChecklistTasks({ keys: [key] }))[0];
  if (!s || s.state !== "done" || s.verification !== "manual") {
    return { ok: false, message: s?.verification === "verified" ? "The activity is in Salesforce, so this one stays complete." : "This item can't be undone." };
  }
  if (s.completedBy !== a.id) return { ok: false, message: "Only the person who checked it off can undo it." };
  if (!s.completedAt || Date.now() - new Date(s.completedAt).getTime() > UNDO_MINUTES * 60_000) return { ok: false, message: `Undo is only possible within ${UNDO_MINUTES} minutes.` };
  if (s.review !== null && s.review !== "pending" && s.review !== "pending_sync") return { ok: false, message: "Management has already acted on this item." };
  const next: StoredTask = { ...cleared(s), state: s.managerNote ? "reopened" : "open" };
  const ok = await save(w, s, next, { ...eventBy(a), taskKey: s.key, repId: s.repId, type: "undone", reason: s.reason, body: s.explanation, snoozeUntil: null, evidence: s.evidence });
  return ok ? { ok: true } : { ok: false, message: CHANGED.message };
}

/** The salesperson's answer to a clarification request: back on the review list. */
export async function answerClarification(viewer: Viewer, key: string, text: string): Promise<{ ok: boolean; message?: string }> {
  const a = requireActor(viewer);
  const problem = explanationProblem(text);
  if (problem) return { ok: false, message: problem };
  const w = await loadWorld();
  const s = (await w.repo.getChecklistTasks({ keys: [key] }))[0];
  if (!s || s.state !== "clarification") return { ok: false, message: "There's no open question on this item." };
  if (!mayAct(a, s.repId)) throw new ForbiddenError("You can only answer for your own items.");
  const ok = await save(w, s, { ...s, state: "done", review: "clarified" }, { ...eventBy(a), taskKey: s.key, repId: s.repId, type: "clarified", reason: null, body: text.trim(), snoozeUntil: null, evidence: null });
  return ok ? { ok: true } : { ok: false, message: CHANGED.message };
}

export type Decision = "approve" | "reopen" | "clarify" | "acknowledge";

/** The administrator's decisions on explained completions and repeated postponements. */
export async function decide(viewer: Viewer, key: string, decision: Decision, note: string): Promise<{ ok: boolean; message?: string }> {
  if (!isAdmin(viewer)) throw new ForbiddenError("Only the administrator can review explanations.");
  const a = actorFor(viewer)!;
  const w = await loadWorld();
  const s = (await w.repo.getChecklistTasks({ keys: [key] }))[0];
  if (!s) return { ok: false, message: "This item no longer exists." };
  const text = note.trim() || null;
  const base = { ...eventBy(a), taskKey: s.key, repId: s.repId, reason: null, snoozeUntil: null, evidence: null };
  const awaiting = s.state === "done" && s.review !== null && AWAITING_REVIEW.includes(s.review);
  let ok = false;
  if (decision === "approve") {
    if (!awaiting) return { ok: false, message: "Only explanations waiting for review can be approved." };
    ok = await save(w, s, { ...s, review: "approved" }, { ...base, type: "approved", body: text });
  } else if (decision === "clarify") {
    if (!awaiting) return { ok: false, message: "Only explanations waiting for review can be questioned." };
    if (!text || text.length < 10) return { ok: false, message: "Write what you'd like the salesperson to clarify." };
    ok = await save(w, s, { ...s, state: "clarification", review: null, managerNote: text }, { ...base, type: "clarification_requested", body: text });
  } else if (decision === "reopen") {
    const flagged = (s.state === "snoozed" || s.state === "open") && s.snoozeCount >= REPEAT_POSTPONE_FLAG;
    if (!awaiting && s.state !== "clarification" && !flagged) return { ok: false, message: "This item can't be reopened." };
    ok = await save(
      w,
      s,
      { ...cleared(s), state: "reopened", managerNote: text, snoozeUntil: null, snoozeAcknowledged: s.snoozeCount },
      { ...base, type: "reopened", body: text },
    );
  } else if (decision === "acknowledge") {
    ok = await save(w, s, { ...s, snoozeAcknowledged: s.snoozeCount }, { ...base, type: "postponements_reviewed", body: text });
  }
  return ok ? { ok: true } : { ok: false, message: CHANGED.message };
}

/** Items whose stored state is still active, for tests and checks. */
export function isStillActive(s: StoredTask): boolean {
  return isActiveStored(s);
}

/**
 * The number on the menu's Action Center link for the administrator: what
 * waits in Needs My Review (explanations waiting for a decision and items
 * postponed again and again). Zero for everyone else, and zero rather than
 * an error if the count can't be read, so the menu never fails to show.
 */
export async function pendingReviewCount(viewer: Viewer): Promise<number> {
  if (!isAdmin(viewer)) return 0;
  try {
    return await getRepository().countChecklistReview(REPEAT_POSTPONE_FLAG);
  } catch {
    return 0;
  }
}

export type WorkGroup = RowView["group"];
export interface WorkCount {
  /** Customer lines (one per customer, as the Action Center lists them). */
  customers: number;
  /** Individual items on those lines. */
  actions: number;
}

/**
 * How much open work there is in each part of the list. A customer counts
 * once, in their most pressing part (due today before overdue before
 * coming up), with all of their items: the same split the Action Center shows.
 */
export function workCounts(lines: CustomerRowView[]): Record<WorkGroup, WorkCount> {
  const out: Record<WorkGroup, WorkCount> = { today: { customers: 0, actions: 0 }, overdue: { customers: 0, actions: 0 }, upcoming: { customers: 0, actions: 0 } };
  for (const l of lines) {
    out[l.group].customers++;
    out[l.group].actions += l.items.length;
  }
  return out;
}

/** "29 customers • 40 actions" ("1 customer • 1 action"). */
export function workCountText(c: WorkCount): string {
  return `${c.customers.toLocaleString("en-US")} ${c.customers === 1 ? "customer" : "customers"} • ${c.actions.toLocaleString("en-US")} ${c.actions === 1 ? "action" : "actions"}`;
}

/** One line of a salesperson's open work, for their page (read-only). */
export interface RepWorkLine {
  key: string;
  customerName: string;
  recordLabel: string;
  url: string | null;
  group: WorkGroup;
  dueLabel: string;
  /** What to do, one entry per item on the line. */
  titles: string[];
}

/**
 * A salesperson's open work for their page: the same lines and counts as
 * their Action Center (same dates, product line and rules), read without
 * changing anything. Callers check the viewer may see this salesperson.
 */
export async function getRepWork(viewer: Viewer, repId: string, productLine: string | null) {
  const w = await loadWorld();
  const { customers, unverified } = workLines(w, viewer, await readChecklist(w, repId), { repIds: [repId], productLine });
  const counts = workCounts(customers);
  const line = (c: CustomerRowView): RepWorkLine => ({
    key: c.key,
    customerName: c.customerName,
    recordLabel: c.recordLabel,
    url: c.url,
    group: c.group,
    dueLabel: c.dueLabel,
    titles: c.items.map((i) => i.title),
  });
  return {
    counts,
    total: { customers: customers.length, actions: customers.reduce((n, c) => n + c.items.length, 0) } satisfies WorkCount,
    lines: customers.map(line),
    /** Items resting on unverified data (management only; empty for others). */
    unverified: unverified.length,
  };
}
