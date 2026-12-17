"use client";

import { AlertTriangle, CalendarClock, Check, ExternalLink, Loader2, MessageSquare, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { answerAction, checkOffAction, decideAction, explainAction, postponeAction, undoAction } from "@/app/(app)/action-center/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { POSTPONE_CHOICES, addDaysToDay as addDays, dayLabel, explanationProblem, postponeProblem } from "@/lib/checklist-text";
import type { RowView } from "@/lib/services/checklist";
import { cn } from "@/lib/utils";

/*
 * The checklist's moving parts. The server decides everything (verification,
 * permissions, what is saved); these only collect the input and show the
 * result. After each change the page reloads its data from the server.
 */

type Option = { id: string; label: string };

// ---------------------------------------------------------------------------
// Small shared pieces
// ---------------------------------------------------------------------------

function times(n: number): string {
  return n === 1 ? "once" : n === 2 ? "twice" : `${n} times`;
}

/** A modal popup using the browser's own dialog element (keyboard and screen-reader friendly). */
function Modal({ open, onClose, title, children, labelledBy }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; labelledBy: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="m-auto w-[min(34rem,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-navy/40"
    >
      {open && (
        <div className="p-6">
          <h2 id={labelledBy} className="text-[17px] leading-snug font-semibold text-ink">
            {title}
          </h2>
          {children}
        </div>
      )}
    </dialog>
  );
}

function Toast({ message, action, onDone }: { message: string; action?: { label: string; run: () => void }; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, action ? 10_000 : 5_000);
    return () => clearTimeout(t);
  }, [message, action, onDone]);
  return (
    <div role="status" className="fixed inset-x-0 bottom-5 z-50 flex justify-center px-4">
      <div className="flex max-w-xl items-center gap-4 rounded-xl bg-navy px-4 py-3 text-[14px] text-white shadow-lg">
        <span>{message}</span>
        {action && (
          <button type="button" onClick={action.run} className="inline-flex items-center gap-1 font-semibold text-[#9cc8ff] hover:underline">
            <Undo2 className="size-4" aria-hidden />
            {action.label}
          </button>
        )}
      </div>
    </div>
  );
}

type ToastState = { message: string; action?: { label: string; run: () => void } } | null;

// ---------------------------------------------------------------------------
// The explanation popup
// ---------------------------------------------------------------------------

function ExplainDialog({
  row,
  why,
  proof,
  reasons,
  onClose,
  onSubmitted,
}: {
  row: RowView | null;
  why: string;
  proof: string;
  reasons: Option[];
  onClose: () => void;
  onSubmitted: (key: string, status: string, verified: boolean) => void;
}) {
  const [reason, setReason] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    setReason("");
    setText("");
    setError(null);
  }, [row?.key]);

  const submit = () => {
    if (!row) return;
    if (!reason) return setError("Choose a reason from the list.");
    const problem = explanationProblem(text);
    if (problem) return setError(problem);
    start(async () => {
      const r = await explainAction(row.key, reason, text);
      if (r.kind === "error") return setError(r.message);
      if (r.kind === "explained") onSubmitted(row.key, r.status, false);
      else if (r.kind === "verified") onSubmitted(row.key, "Verified Complete", true);
      else onSubmitted(row.key, r.kind === "already" ? "Already complete" : "No longer needed", true);
    });
  };

  return (
    <Modal open={row !== null} onClose={onClose} labelledBy="explain-title" title="We couldn't automatically verify this action.">
      <p className="mt-1 text-[15px] text-ink-2">Please explain how this was taken care of.</p>
      {row && (
        <div className="mt-4 rounded-lg bg-hover/70 px-3.5 py-2.5 text-[13px]">
          <p className="font-medium text-ink">
            {row.customerName} · {row.title}
            {row.detail ? ` (${row.detail})` : ""}
          </p>
          <p className="mt-1 text-ink-2">
            <span className="font-medium">What counts:</span> {proof}
          </p>
          <p className="mt-0.5 text-ink-2">
            <span className="font-medium">What we found:</span> {why}
          </p>
        </div>
      )}
      <form
        className="mt-4 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="block space-y-1">
          <span className="text-[13px] font-medium text-ink-2">Reason</span>
          <NativeSelect value={reason} onChange={(e) => setReason(e.target.value)} required>
            <option value="">Choose a reason…</option>
            {reasons.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label className="block space-y-1">
          <span className="text-[13px] font-medium text-ink-2">Explanation</span>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            required
            placeholder="Who you spoke with, how (phone, in person, email), and what happens next."
          />
        </label>
        {reason === "not_synced" && (
          <p className="text-[12px] text-ink-3">It will show as Pending Verification and turn into Verified Complete by itself if the activity arrives with a later sync.</p>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-bad-ink">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            {pending && <Loader2 className="animate-spin" aria-hidden />}
            Submit explanation
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// The Follow Up Later popup
// ---------------------------------------------------------------------------

function PostponeDialog({
  row,
  today,
  maxDays,
  onClose,
  onDone,
}: {
  row: RowView | null;
  today: string;
  maxDays: number;
  onClose: () => void;
  onDone: (key: string, until: string) => void;
}) {
  const [choice, setChoice] = useState<string>("1");
  const [custom, setCustom] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    setChoice("1");
    setCustom("");
    setReason("");
    setError(null);
  }, [row?.key]);

  const until = choice === "custom" ? custom : addDays(today, Number(choice));
  const submit = () => {
    if (!row) return;
    if (!until || until <= today) return setError("Choose a day after today.");
    if (until > addDays(today, maxDays)) return setError(`Choose a day within ${maxDays} days.`);
    const problem = postponeProblem(reason);
    if (problem) return setError(problem);
    start(async () => {
      const r = await postponeAction(row.key, until, reason);
      if (!r.ok) return setError(r.message ?? "That didn't save.");
      onDone(row.key, until);
    });
  };

  return (
    <Modal open={row !== null} onClose={onClose} labelledBy="later-title" title="Follow up later">
      {row && (
        <p className="mt-1 text-[14px] text-ink-2">
          {row.customerName} · {row.title}
          {row.detail ? ` (${row.detail})` : ""}
        </p>
      )}
      <form
        className="mt-4 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <fieldset>
          <legend className="mb-1.5 text-[13px] font-medium text-ink-2">Bring it back</legend>
          <div className="flex flex-wrap gap-1.5">
            {[...POSTPONE_CHOICES.map((c) => ({ id: c.id, label: c.label })), { id: "custom", label: "Custom date" }].map((c) => (
              <label
                key={c.id}
                className={cn(
                  "cursor-pointer rounded-full border px-3 py-1.5 text-[13px] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-series-1/40",
                  choice === c.id ? "border-navy bg-navy text-white" : "border-line-strong bg-surface text-ink-2 hover:bg-hover",
                )}
              >
                <input type="radio" name="when" value={c.id} checked={choice === c.id} onChange={() => setChoice(c.id)} className="sr-only" />
                {c.label}
              </label>
            ))}
          </div>
          {choice === "custom" ? (
            <Input
              type="date"
              aria-label="Custom date"
              className="mt-2 w-48"
              min={addDays(today, 1)}
              max={addDays(today, maxDays)}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
            />
          ) : (
            <p className="mt-2 text-[13px] text-ink-3">Back on your list {dayLabel(until)}.</p>
          )}
        </fieldset>
        <label className="block space-y-1">
          <span className="text-[13px] font-medium text-ink-2">Why later?</span>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} required placeholder="For example: customer asked me to call after they talk to their spouse on Friday." />
        </label>
        <p className="text-[12px] text-ink-3">
          The original due date stays on record. Postponing isn&apos;t the same as completing, and it doesn&apos;t change any score.
          {row && row.snoozeCount >= 2 ? " Postponing the same item a third time flags it for management." : ""}
        </p>
        {error && (
          <p role="alert" className="text-[13px] text-bad-ink">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            {pending && <Loader2 className="animate-spin" aria-hidden />}
            Schedule follow-up
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// The checklist rows
// ---------------------------------------------------------------------------

type RowPhase = { kind: "checking" } | { kind: "done"; tone: "good" | "warn"; note: string } | { kind: "leaving"; tone: "good" | "warn"; note: string };

export interface RowGroup {
  key: string;
  title: string;
  note?: string;
  /** Shown in place of the rows when this section is empty but others aren't (e.g. "Nothing due today."). */
  emptyNote?: string;
  rows: RowView[];
}

export function ChecklistRows({
  groups,
  showRep,
  reasons,
  today,
  maxPostponeDays,
  mode = "actions",
  empty,
}: {
  groups: RowGroup[];
  showRep: boolean;
  reasons: Option[];
  today: string;
  maxPostponeDays: number;
  mode?: "actions" | "scheduled";
  empty: string;
}) {
  const router = useRouter();
  const [phase, setPhase] = useState<Record<string, RowPhase>>({});
  const [gone, setGone] = useState<Set<string>>(new Set());
  // A just-completed row stays on screen for its check mark and strike-through,
  // even though the refreshed list from the server no longer has it.
  const [linger, setLinger] = useState<Record<string, { row: RowView; group: string; index: number }>>({});
  const [explain, setExplain] = useState<{ row: RowView; why: string; proof: string } | null>(null);
  const [later, setLater] = useState<RowView | null>(null);
  const [toast, setToast] = useState<ToastState>(null);
  const [, startRefresh] = useTransition();

  const rowsByKey = new Map(groups.flatMap((g) => g.rows).map((r) => [r.key, r]));
  const set = (key: string, p: RowPhase | null) =>
    setPhase((cur) => {
      const next = { ...cur };
      if (p) next[key] = p;
      else delete next[key];
      return next;
    });

  /** Green check and strike-through, then the row slides away. */
  const finish = (row: RowView, tone: "good" | "warn", note: string) => {
    const key = row.key;
    const g = groups.find((x) => x.rows.some((r) => r.key === key)) ?? groups[0];
    const index = Math.max(0, g?.rows.findIndex((r) => r.key === key) ?? 0);
    setLinger((cur) => ({ ...cur, [key]: { row, group: g?.key ?? "", index } }));
    set(key, { kind: "done", tone, note });
    setTimeout(() => set(key, { kind: "leaving", tone, note }), 1400);
    setTimeout(() => {
      setGone((x) => new Set(x).add(key));
      setLinger((cur) => {
        const next = { ...cur };
        delete next[key];
        return next;
      });
      set(key, null);
      startRefresh(() => router.refresh());
    }, 1800);
  };

  const undo = (key: string) => {
    setToast(null);
    startRefresh(async () => {
      const r = await undoAction(key);
      if (!r.ok) return setToast({ message: r.message ?? "Couldn't undo." });
      setGone((g) => {
        const n = new Set(g);
        n.delete(key);
        return n;
      });
      setToast({ message: "Undone. The item is back on your list, and the history keeps both steps." });
      router.refresh();
    });
  };

  const check = async (row: RowView) => {
    set(row.key, { kind: "checking" });
    const r = await checkOffAction(row.key);
    if (r.kind === "verified") {
      finish(row, "good", `Verified Complete: ${r.evidence}${r.at ? `, ${r.at}` : ""}`);
      setToast({ message: `${row.customerName}: Verified Complete.` });
    } else if (r.kind === "unverified") {
      set(row.key, null);
      setExplain({ row, why: r.why, proof: r.proof });
    } else if (r.kind === "superseded") {
      finish(row, "good", "Replaced by the next follow-up window.");
    } else if (r.kind === "already" || r.kind === "gone") {
      finish(row, "good", r.kind === "already" ? "Already complete." : "No longer needed.");
    } else if (r.kind === "explained") {
      finish(row, "warn", r.status);
    } else {
      set(row.key, null);
      setToast({ message: r.kind === "error" ? r.message : "Something went wrong. Refresh and try again." });
    }
  };

  const visible = groups
    .map((g) => {
      const rows = g.rows.filter((r) => !gone.has(r.key));
      for (const [key, l] of Object.entries(linger)) {
        if (l.group === g.key && !rows.some((r) => r.key === key)) rows.splice(Math.min(l.index, rows.length), 0, l.row);
      }
      return { ...g, rows };
    });
  const anyRows = visible.some((g) => g.rows.length > 0);
  if (!anyRows) {
    return (
      <>
        <p className="rounded-2xl border border-line bg-surface px-5 py-8 text-center text-[14px] text-ink-3">{empty}</p>
        {toast && <Toast {...toast} onDone={() => setToast(null)} />}
      </>
    );
  }

  return (
    <div className="space-y-6">
      {visible.filter((g) => g.rows.length > 0 || g.emptyNote).map((g) => (
        <section key={g.key} aria-label={g.title}>
          <div className="mb-2 flex flex-wrap items-baseline gap-x-2">
            <h2 className="text-[15px] font-semibold text-ink">
              {g.title} <span className="font-normal text-ink-3">· {g.rows.length.toLocaleString()}</span>
            </h2>
            {g.note && <p className="text-[12px] text-ink-3">{g.note}</p>}
          </div>
          {g.rows.length === 0 && <p className="rounded-2xl border border-dashed border-line-strong bg-surface px-5 py-4 text-[14px] text-ink-3">{g.emptyNote}</p>}
          <ul className={cn("divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface", g.rows.length === 0 && "hidden")}>
            {g.rows.map((r) => {
              const p = phase[r.key];
              const done = p?.kind === "done" || p?.kind === "leaving";
              return (
                <li
                  key={r.key}
                  className={cn(
                    "grid grid-cols-[2rem_1fr] gap-x-3 gap-y-2 px-4 py-3.5 transition-all duration-300 md:grid-cols-[2rem_minmax(0,1.1fr)_minmax(0,1.3fr)_9.5rem_7.5rem_auto] md:items-center",
                    p?.kind === "leaving" && "-translate-x-2 opacity-0",
                    done && (p.tone === "good" ? "bg-good-wash/60" : "bg-warn-wash/60"),
                  )}
                >
                  <div className="row-span-3 pt-0.5 md:row-span-1 md:pt-0">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={done}
                      aria-label={`Mark done: ${r.customerName}, ${r.title}`}
                      title={r.canAct ? "Check off" : "Sign in with your personal passcode to check items off."}
                      disabled={!r.canAct || p !== undefined}
                      onClick={() => check(r)}
                      className={cn(
                        "flex size-6 items-center justify-center rounded-md border-2 transition-colors focus-visible:ring-2 focus-visible:ring-series-1/40 focus-visible:outline-none",
                        done ? (p.tone === "good" ? "border-good bg-good text-white" : "border-warn bg-warn text-navy") : "border-line-strong bg-surface hover:border-navy",
                        !r.canAct && "cursor-not-allowed opacity-40",
                      )}
                    >
                      {p?.kind === "checking" ? <Loader2 className="size-4 animate-spin text-ink-3" aria-hidden /> : done ? <Check className="size-4 stroke-[3]" aria-hidden /> : null}
                    </button>
                  </div>

                  <div className={cn("min-w-0", done && "line-through decoration-2")}>
                    <p className="truncate text-[15px] font-semibold text-ink">
                      {r.url ? (
                        <a href={r.url} target="_blank" rel="noreferrer" className="hover:underline">
                          {r.customerName}
                        </a>
                      ) : (
                        r.customerName
                      )}
                    </p>
                    <p className="truncate text-[12px] text-ink-3">
                      {r.recordLabel}
                      {showRep ? ` · ${r.repName}` : ""}
                    </p>
                  </div>

                  <div className="col-start-2 min-w-0 md:col-start-auto">
                    <p className={cn("text-[14px] text-ink", done && "line-through decoration-2")}>
                      <span className="font-medium">{r.title}</span>
                      {r.detail && <span className="text-ink-2"> · {r.detail}</span>}
                    </p>
                    {done ? (
                      <p className={cn("mt-0.5 text-[12px] font-medium", p.tone === "good" ? "text-good-ink" : "text-warn-ink")}>{p.note}</p>
                    ) : (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {r.couldEarn && <Badge variant="good">Could earn a point</Badge>}
                        {r.lateNote && <Badge variant="neutral">{r.lateNote}</Badge>}
                        {r.state === "reopened" && <Badge variant="critical">Reopened by management</Badge>}
                        {r.returned && <Badge variant="info">Back from Follow Up Later</Badge>}
                        {mode === "scheduled" && r.snoozeCount > 0 && <Badge variant={r.snoozeCount >= 3 ? "warning" : "outline"}>Postponed {times(r.snoozeCount)}</Badge>}
                      </div>
                    )}
                    {r.state === "reopened" && r.managerNote && !done && <p className="mt-1 text-[12px] text-bad-ink">Management: {r.managerNote}</p>}
                    {mode === "scheduled" && r.snoozeReason && !done && <p className="mt-1 text-[12px] text-ink-2">Why later: {r.snoozeReason}</p>}
                  </div>

                  <div className="col-start-2 text-[13px] md:col-start-auto">
                    {mode === "scheduled" && r.snoozeUntil ? (
                      <>
                        <p className="font-medium text-ink">Back {dayLabel(r.snoozeUntil)}</p>
                        <p className="text-[12px] text-ink-3">Originally: {r.dueLabel.replace(/^Was due /, "")}</p>
                      </>
                    ) : (
                      <>
                        <p className={cn("font-medium", r.group === "overdue" ? "text-bad-ink" : "text-ink")}>{r.dueLabel}</p>
                        {r.group === "overdue" && r.daysOverdue !== null && r.daysOverdue > 0 && (
                          <p className="text-[12px] text-ink-3">{r.daysOverdue === 1 ? "1 day overdue" : `${r.daysOverdue} days overdue`}</p>
                        )}
                      </>
                    )}
                  </div>

                  <div className="col-start-2 text-[13px] md:col-start-auto">
                    <p className="text-[11px] tracking-wide text-ink-3 uppercase md:hidden">Last activity</p>
                    <p className="text-ink-2">{r.lastActivity}</p>
                  </div>

                  <div className="col-start-2 flex flex-wrap items-center gap-1.5 md:col-start-auto md:justify-end">
                    {r.canAct && !done && (
                      <Button size="xs" variant="outline" onClick={() => setLater(r)} disabled={p !== undefined}>
                        <CalendarClock aria-hidden />
                        {mode === "scheduled" ? "Change date" : "Follow Up Later"}
                      </Button>
                    )}
                    {r.url && (
                      <Button size="xs" variant="ghost" asChild>
                        <a href={r.url} target="_blank" rel="noreferrer" aria-label={`Open ${r.customerName} in Salesforce`}>
                          Salesforce
                          <ExternalLink aria-hidden />
                        </a>
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <ExplainDialog
        row={explain?.row ?? null}
        why={explain?.why ?? ""}
        proof={explain?.proof ?? ""}
        reasons={reasons}
        onClose={() => setExplain(null)}
        onSubmitted={(key, status, verified) => {
          const row = explain?.row;
          const name = row?.customerName ?? "";
          setExplain(null);
          if (row) finish(row, verified ? "good" : "warn", status);
          setToast(verified ? { message: `${name}: ${status}.` } : { message: `${name}: ${status}. Sent to management.`, action: { label: "Undo", run: () => undo(key) } });
        }}
      />
      <PostponeDialog
        row={later}
        today={today}
        maxDays={maxPostponeDays}
        onClose={() => setLater(null)}
        onDone={(key, until) => {
          const row = later ?? rowsByKey.get(key);
          setLater(null);
          if (row) finish(row, "good", `Scheduled for ${dayLabel(until)}`);
          setToast({ message: `${row?.customerName ?? "Item"}: moved to Scheduled until ${dayLabel(until)}.` });
        }}
      />
      {toast && <Toast {...toast} onDone={() => setToast(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Answering management's question
// ---------------------------------------------------------------------------

export function ClarificationCard({ row }: { row: RowView }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, start] = useTransition();
  return (
    <div className="rounded-2xl border border-warn/60 bg-warn-wash/50 px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[15px] font-semibold text-ink">
            {row.customerName} <span className="font-normal text-ink-2">· {row.title}</span>
          </p>
          <p className="mt-1 flex items-start gap-1.5 text-[14px] text-ink">
            <MessageSquare className="mt-0.5 size-4 shrink-0 text-warn-ink" aria-hidden />
            <span>
              <span className="font-medium">Management asked:</span> {row.managerNote}
            </span>
          </p>
          <p className="mt-1 text-[13px] text-ink-2">
            Your explanation: {row.reason ? `${row.reason}. ` : ""}
            {row.explanation}
          </p>
        </div>
        {row.url && (
          <a href={row.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[13px] text-series-1 hover:underline">
            Salesforce <ExternalLink className="size-3.5" aria-hidden />
          </a>
        )}
      </div>
      {sent ? (
        <p className="mt-3 text-[13px] font-medium text-good-ink">Answer sent. It&apos;s back with management for review.</p>
      ) : row.canAct ? (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            const problem = explanationProblem(text);
            if (problem) return setError(problem);
            start(async () => {
              const r = await answerAction(row.key, text);
              if (!r.ok) return setError(r.message ?? "That didn't save.");
              setSent(true);
              router.refresh();
            });
          }}
        >
          <Textarea aria-label="Your answer" value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="Answer management's question." />
          {error && (
            <p role="alert" className="text-[13px] text-bad-ink">
              {error}
            </p>
          )}
          <Button type="submit" size="sm" disabled={pending}>
            {pending && <Loader2 className="animate-spin" aria-hidden />}
            Send answer
          </Button>
        </form>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Management's decisions
// ---------------------------------------------------------------------------

type DecisionKind = "approve" | "reopen" | "clarify" | "acknowledge";

export function DecisionButtons({ taskKey, choices }: { taskKey: string; choices: DecisionKind[] }) {
  const router = useRouter();
  const [open, setOpen] = useState<DecisionKind | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const LABEL: Record<DecisionKind, string> = { approve: "Approve", reopen: "Reopen", clarify: "Request clarification", acknowledge: "Mark as reviewed" };
  const DONE: Record<DecisionKind, string> = {
    approve: "Approved.",
    reopen: "Reopened. It's back on the salesperson's list.",
    clarify: "Question sent. It shows in the salesperson's Action Center.",
    acknowledge: "Marked as reviewed.",
  };
  const run = (d: DecisionKind) =>
    start(async () => {
      const r = await decideAction(taskKey, d, note);
      if (!r.ok) return setError(r.message ?? "That didn't save.");
      setDoneMsg(DONE[d]);
      setOpen(null);
      router.refresh();
    });

  if (doneMsg) return <p className="text-[13px] font-medium text-good-ink">{doneMsg}</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {choices.map((d) => (
          <Button
            key={d}
            size="sm"
            variant={d === "approve" || d === "acknowledge" ? "default" : "outline"}
            disabled={pending}
            aria-expanded={d === "reopen" || d === "clarify" ? open === d : undefined}
            onClick={() => {
              setError(null);
              if (d === "reopen" || d === "clarify") setOpen(open === d ? null : d);
              else run(d);
            }}
          >
            {d === "approve" && <Check aria-hidden />}
            {LABEL[d]}
          </Button>
        ))}
      </div>
      {open && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (open === "clarify" && note.trim().length < 10) return setError("Write what you'd like the salesperson to clarify.");
            run(open);
          }}
        >
          <Textarea
            aria-label={open === "clarify" ? "Your question" : "Note for the salesperson (optional)"}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder={open === "clarify" ? "What would you like them to clarify?" : "Optional note for the salesperson."}
          />
          <Button type="submit" size="sm" disabled={pending}>
            {pending && <Loader2 className="animate-spin" aria-hidden />}
            {open === "clarify" ? "Send question" : "Reopen item"}
          </Button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-[13px] text-bad-ink">
          {error}
        </p>
      )}
    </div>
  );
}

export function UndoButton({ taskKey }: { taskKey: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  if (msg) return <span className="text-[12px] text-ink-3">{msg}</span>;
  return (
    <Button
      size="xs"
      variant="ghost"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await undoAction(taskKey);
          setMsg(r.ok ? "Undone" : (r.message ?? "Couldn't undo"));
          router.refresh();
        })
      }
    >
      <Undo2 aria-hidden />
      Undo
    </Button>
  );
}

export function WarningLine({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 text-[13px] text-warn-ink">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
