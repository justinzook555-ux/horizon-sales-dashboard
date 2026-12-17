/**
 * Wording and checks for the Action Center checklist, shared by the page and
 * the server (the server always checks again).
 */

export const COMPLETION_REASONS = [
  { id: "in_person", label: "Spoke with the customer in person." },
  { id: "other_phone", label: "Contacted the customer using another phone." },
  { id: "untracked_email", label: "Emailed the customer outside the tracked system." },
  { id: "customer_contacted", label: "Customer contacted me directly." },
  { id: "follow_up_later", label: "Customer requested that I follow up later." },
  { id: "not_interested", label: "Customer is no longer interested." },
  { id: "duplicate", label: "Duplicate lead or opportunity." },
  { id: "not_needed", label: "Action is no longer necessary." },
  { id: "not_synced", label: "Activity has not synchronized yet." },
  { id: "other", label: "Other." },
] as const;

export type CompletionReason = (typeof COMPLETION_REASONS)[number]["id"];

export function isCompletionReason(id: string): id is CompletionReason {
  return COMPLETION_REASONS.some((r) => r.id === id);
}

export function reasonLabel(id: string | null): string {
  return COMPLETION_REASONS.find((r) => r.id === id)?.label.replace(/\.$/, "") ?? id ?? "";
}

/** Entries that say nothing about what happened. */
const GENERIC = new Set([
  "done",
  "completed",
  "complete",
  "taken care of",
  "took care of it",
  "handled",
  "handled it",
  "finished",
  "ok",
  "okay",
  "yes",
  "called",
  "emailed",
  "called them",
  "emailed them",
  "n a",
  "na",
  "none",
  "see notes",
  "see above",
  "as above",
  "did it",
  "all set",
  "good",
  "fine",
  "resolved",
  "closed",
  "contacted",
  "followed up",
  "spoke with customer",
  "talked to customer",
]);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, " ")
    .split(/\s+/)
    .filter((w) => /[a-z]/.test(w));
}

/**
 * Why a written explanation isn't enough, or null when it is: it must say
 * what actually happened, in at least a short sentence.
 */
export function explanationProblem(text: string): string | null {
  const t = text.trim();
  if (!t) return "Please explain how this was taken care of.";
  const w = words(t);
  if (GENERIC.has(w.join(" "))) return `"${t}" doesn't say what happened. Please describe who you spoke with, how, and what happens next.`;
  if (t.length < 25 || w.length < 5 || new Set(w).size < 4) {
    return "Please add more detail: who you spoke with, how (phone, in person, email), and what happens next.";
  }
  return null;
}

/** Why a postponement reason isn't enough, or null. */
export function postponeProblem(text: string): string | null {
  const t = text.trim();
  if (!t) return "Please give a reason for postponing.";
  const w = words(t);
  if (GENERIC.has(w.join(" ")) || t.length < 15 || w.length < 4 || new Set(w).size < 3) {
    return "Please say why it needs to wait, for example what the customer asked for.";
  }
  return null;
}

/** The Action Center shows this many lines per section at first, so the page stays quick; "Show more" adds MORE_STEP. */
export const LINES_SHOWN = 50;
export const MORE_STEP = 100;

/** Choices for "Follow Up Later" (days from today). */
export const POSTPONE_CHOICES = [
  { id: "1", label: "Tomorrow", days: 1 },
  { id: "3", label: "In 3 days", days: 3 },
  { id: "7", label: "In 1 week", days: 7 },
  { id: "14", label: "In 2 weeks", days: 14 },
  { id: "30", label: "In 30 days", days: 30 },
] as const;

/** The furthest a task can be postponed. */
export const MAX_POSTPONE_DAYS = 90;

/** Postponing the same task this many times flags it for management (the maintainer's decision, 16 December 2026). */
export const REPEAT_POSTPONE_FLAG = 3;

/** How long a check-off can be undone. */
export const UNDO_MINUTES = 10;

/** A calendar day (YYYY-MM-DD) plus some days. */
export function addDaysToDay(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** "Thu, Dec 17" for a calendar day (YYYY-MM-DD). */
export function dayLabel(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
}
