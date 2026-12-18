import type { Metadata } from "next";
import Link from "next/link";
import { ExternalLink, Flag } from "lucide-react";
import { ChecklistRows, ClarificationCard, DecisionButtons, UndoButton, type RowGroup } from "@/components/action-center/checklist";
import { PageHeader } from "@/components/shell/page-header";
import { Filters, Toolbar, frameQuery } from "@/components/shell/toolbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";
import { canExport } from "@/lib/auth/permissions";
import { LINES_SHOWN, MORE_STEP, dayLabel } from "@/lib/checklist-text";
import { requireViewer } from "@/lib/auth/session";
import { getChecklistPage, lineSummaries, toLineView, type CompletedView, type CustomerRowView, type RowView, type Tab } from "@/lib/services/checklist";
import type { SearchParams } from "@/lib/services/filters";
import { cn } from "@/lib/utils";

// Reading every record can take a while on a cold start; same allowance as Settings.
export const maxDuration = 300;

export const metadata: Metadata = { title: "Action Center" };

const GROUP_NOTE: Record<RowView["group"], string> = {
  today: "Due today, plus anything postponed to today. One line per customer.",
  overdue: "Past the deadline. Still worth doing now.",
  upcoming: "Can be done now; the deadline is a later day.",
};
const GROUP_TITLE: Record<RowView["group"], string> = { today: "Today's tasks", overdue: "Overdue", upcoming: "Coming up" };

const COMPLETED_KINDS = [
  { id: null, label: "Everything" },
  { id: "verified", label: "Verified automatically" },
  { id: "manual", label: "Explained" },
  { id: "pending", label: "Pending review" },
  { id: "approved", label: "Management-approved" },
] as const;

/** How many lines each section shows (the "n" in the address, raised by "Show more"). */
function linesShown(v: unknown): number {
  const n = Number(Array.isArray(v) ? v[0] : v);
  return Number.isInteger(n) && n > LINES_SHOWN ? Math.min(n, 5000) : LINES_SHOWN;
}

/** The first `shown` lines of a section; the rest stay on the server until asked for. */
function section(key: string, rows: CustomerRowView[], shown: number, more: (n: number) => string, summaries: Map<string, string>) {
  return { key, rows: rows.slice(0, shown).map((r) => toLineView(r, summaries)), hidden: Math.max(0, rows.length - shown), moreHref: more(shown + MORE_STEP) };
}

const GROUPS = ["today", "overdue", "upcoming"] as const;

function groupRows(rows: CustomerRowView[], shown: number, more: (n: number) => string, summaries: Map<string, string>): RowGroup[] {
  // Today's tasks always lead the list, even when there are none.
  return GROUPS.map((g) => ({
    ...section(
      g,
      rows.filter((r) => r.group === g),
      shown,
      more,
      summaries,
    ),
    title: GROUP_TITLE[g],
    actions: rows.filter((r) => r.group === g).reduce((n, r) => n + r.items.length, 0),
    note: GROUP_NOTE[g],
    emptyNote: g === "today" ? "Nothing due today." : undefined,
  }));
}

function StatusChip({ tone, children }: { tone: CompletedView["tone"]; children: React.ReactNode }) {
  return <Badge variant={tone === "good" ? "good" : tone === "warn" ? "warning" : "neutral"}>{children}</Badge>;
}

function EvidenceLink({ e }: { e: { label: string; at?: string | null; url: string | null } }) {
  const text = `${e.label}${e.at ? `, ${e.at}` : ""}`;
  return e.url ? (
    <a href={e.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-series-1 hover:underline">
      {text} <ExternalLink className="size-3.5" aria-hidden />
    </a>
  ) : (
    <span>{text}</span>
  );
}

/** Keeps the page's filters when a small form below them is submitted. */
function KeepFilters({ frame, tab }: { frame: { filters: { preset: string; from: string | null; to: string | null; repId: string | null; productLine: string | null } }; tab: string }) {
  const f = frame.filters;
  const keep = Object.entries({ range: f.preset, from: f.preset === "custom" ? f.from : null, to: f.preset === "custom" ? f.to : null, rep: f.repId, pl: f.productLine }).filter(([, v]) => v);
  return (
    <>
      <input type="hidden" name="tab" value={tab} />
      {keep.map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v!} />
      ))}
    </>
  );
}

export default async function ActionCenterPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await requireViewer();
  const sp = await searchParams;
  const d = await getChecklistPage(viewer, sp);
  const { frame, tab, counts } = d;
  const showRep = !d.ownOnly;
  const href = (extra: Record<string, string | null>) => `/action-center${frameQuery(frame, extra)}`;
  const eventFilter = typeof sp.event === "string" ? sp.event : "";
  const shown = linesShown(sp.n);
  const more = (n: number) => href({ tab: tab === "actions" ? null : tab, n: String(n) });
  // "Last email" summaries for the lines on screen (missing ones are written after the page is sent).
  const summaries = await lineSummaries(
    tab === "actions" ? GROUPS.flatMap((g) => d.customers.filter((r) => r.group === g).slice(0, shown)) : tab === "scheduled" ? d.scheduledCustomers.slice(0, shown) : [],
  );

  const tabs: { key: Tab; label: string; count: number | null; alert?: boolean }[] = [
    { key: "actions", label: d.ownOnly ? "My Actions" : "Actions", count: counts.actions + counts.clarifications },
    { key: "scheduled", label: "Scheduled", count: counts.scheduled },
    { key: "completed", label: "Completed", count: null },
    ...(d.admin
      ? [
          { key: "review" as Tab, label: "Needs My Review", count: counts.review, alert: counts.review > 0 },
          { key: "history" as Tab, label: "Activity History", count: null },
        ]
      : []),
  ];
  const usesRange = tab === "completed" || tab === "review" || tab === "history";

  return (
    <>
      <PageHeader
        title="Action Center"
        description={
          d.ownOnly
            ? "Your checklist. Check items off as you do them: the dashboard confirms each one against Salesforce and RingCentral."
            : "Each salesperson's checklist. Items are confirmed against Salesforce and RingCentral; Salesforce itself is never changed."
        }
        actions={<Toolbar frame={frame} exportReport={canExport(viewer) ? "action_center" : null} />}
      >
        <Filters frame={frame} showRep={!d.ownOnly} showRange={usesRange} />
      </PageHeader>

      <nav aria-label="Action Center sections" className="no-print mb-5 flex flex-wrap gap-1 border-b border-line">
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={href({ tab: t.key === "actions" ? null : t.key })}
            aria-current={tab === t.key ? "page" : undefined}
            className={cn(
              "-mb-px inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-[14px] font-medium",
              tab === t.key ? "border-navy text-ink" : "border-transparent text-ink-2 hover:text-ink",
            )}
          >
            {t.label}
            {t.count !== null && (
              <span
                className={cn("min-w-6 rounded-full px-1.5 py-0.5 text-center text-[12px] leading-none font-semibold tabular-nums", t.alert ? "bg-bad text-white" : "bg-hover text-ink-2")}
                aria-label={t.alert ? `${t.count} need your review` : undefined}
              >
                {t.count.toLocaleString()}
              </span>
            )}
          </Link>
        ))}
      </nav>

      {!d.actor && (tab === "actions" || tab === "scheduled") && (
        <p className="mb-4 rounded-xl border border-line bg-surface px-4 py-3 text-[13px] text-ink-2">
          This screen is signed in with the shared team passcode, so items can&apos;t be checked off here. Each salesperson signs in with their own personal passcode to use their checklist.
        </p>
      )}
      {frame.isDemo && <p className="mb-3 text-[12px] text-ink-3">Demo records don&apos;t link to Salesforce. In live mode each customer name opens the Salesforce record in a new tab.</p>}

      {tab === "actions" && (
        <>
          {d.clarifications.length > 0 && (
            <section aria-label="Questions from management" className="mb-6 space-y-3">
              <h2 className="text-[15px] font-semibold text-ink">
                Questions from management <span className="font-normal text-ink-3">· {d.clarifications.length}</span>
              </h2>
              {d.clarifications.map((r) => (
                <ClarificationCard key={r.key} row={r} />
              ))}
            </section>
          )}
          <ChecklistRows
            groups={groupRows(d.customers, shown, more, summaries)}
            showRep={showRep}
            reasons={d.reasons}
            today={d.today}
            maxPostponeDays={d.maxPostponeDays}
            empty={d.ownOnly ? "All caught up. Nothing on your list right now." : "Nothing on anyone's list for these filters."}
          />
          {d.unverified.length > 0 && (
            <details className="mt-6 rounded-2xl border border-dashed border-line-strong bg-surface px-5 py-3.5">
              <summary className="cursor-pointer text-[14px] font-semibold text-ink">
                Resting on unverified data <span className="font-normal text-ink-3">· {d.unverified.length.toLocaleString()} (salespeople don&apos;t see these)</span>
              </summary>
              <p className="mt-2 mb-3 text-[12px] text-ink-3">
                These depend on data management hasn&apos;t verified yet, so the work may already have been done. They join salespeople&apos;s lists once that data is verified in Settings.
              </p>
              <ul className="divide-y divide-line text-[13px]">
                {d.unverified.slice(0, 100).map((r) => (
                  <li key={r.key} className="flex flex-wrap justify-between gap-2 py-2">
                    <span>
                      <span className="font-medium text-ink">{r.customerName}</span>{" "}
                      <span className="text-ink-2">
                        · {r.title}
                        {r.detail ? ` (${r.detail})` : ""} · {r.repName}
                      </span>
                    </span>
                    <span className="text-ink-3">{r.dueLabel}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {tab === "scheduled" && (
        <ChecklistRows
          mode="scheduled"
          groups={[{ ...section("scheduled", d.scheduledCustomers, shown, more, summaries), title: "Scheduled follow-ups", note: "Each comes back to the list by itself on the day shown. The original due date stays on record." }]}
          showRep={showRep}
          reasons={d.reasons}
          today={d.today}
          maxPostponeDays={d.maxPostponeDays}
          empty="Nothing scheduled. Use Follow Up Later on an item when the customer asks you to wait."
        />
      )}

      {tab === "completed" && (
        <section aria-label="Completed">
          <nav className="no-print mb-3 flex flex-wrap gap-1.5" aria-label="Show">
            {COMPLETED_KINDS.map((k) => (
              <Link
                key={k.label}
                href={href({ tab: "completed", kind: k.id })}
                className={cn("rounded-full border px-3 py-1 text-[13px]", d.kind === k.id ? "border-navy bg-navy text-white" : "border-line-strong bg-surface text-ink-2 hover:bg-hover")}
              >
                {k.label}
              </Link>
            ))}
          </nav>
          {d.completed.length === 0 ? (
            <p className="rounded-2xl border border-line bg-surface px-5 py-8 text-center text-[14px] text-ink-3">Nothing completed in this period yet.</p>
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
              {d.completed.map((c) => (
                <li key={c.key} className="grid gap-x-4 gap-y-1 px-4 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_11rem]">
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-semibold text-ink">{c.customerName}</p>
                    <p className="truncate text-[12px] text-ink-3">
                      {c.title}
                      {c.detail ? ` · ${c.detail}` : ""}
                      {showRep ? ` · ${c.repName}` : ""}
                    </p>
                  </div>
                  <div className="min-w-0 text-[13px] text-ink-2">
                    <StatusChip tone={c.tone}>{c.status}</StatusChip>
                    {c.evidence && (
                      <p className="mt-1">
                        <EvidenceLink e={c.evidence} />
                      </p>
                    )}
                    {c.explanation && (
                      <p className="mt-1">
                        <span className="font-medium">{c.reason}.</span> {c.explanation}
                      </p>
                    )}
                  </div>
                  <div className="text-[12px] text-ink-3 md:text-right">
                    <p>{c.completedAt}</p>
                    <p>{c.completedBy}</p>
                    {c.canUndo && <UndoButton taskKey={c.key} />}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === "review" && d.review && (
        <div className="space-y-8">
          <form method="get" action="/action-center" className="no-print flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-surface px-4 py-3">
            <KeepFilters frame={frame} tab="review" />
            <label className="space-y-1">
              <span className="block text-[12px] font-medium text-ink-2">Review status</span>
              <NativeSelect name="status" defaultValue={d.review.status} className="h-8 w-52">
                {d.reviewStatuses.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="space-y-1">
              <span className="block text-[12px] font-medium text-ink-2">Action type</span>
              <NativeSelect name="action" defaultValue={d.review.action ?? ""} className="h-8 w-48">
                <option value="">Every action</option>
                {d.actionTypes.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="space-y-1">
              <span className="block text-[12px] font-medium text-ink-2">Explanation reason</span>
              <NativeSelect name="reason" defaultValue={d.review.reason ?? ""} className="h-8 w-64">
                <option value="">Every reason</option>
                {d.reasons.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label.replace(/\.$/, "")}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <Button type="submit" size="sm" variant="outline">
              Apply
            </Button>
            <p className="w-full text-[12px] text-ink-3">Salesperson and dates use the filters at the top of the page.</p>
          </form>

          <section aria-label="Explanations to review" className="space-y-3">
            <h2 className="text-[15px] font-semibold text-ink">
              Explanations <span className="font-normal text-ink-3">· {d.review.items.length}</span>
            </h2>
            {d.review.items.length === 0 && <p className="rounded-2xl border border-line bg-surface px-5 py-8 text-center text-[14px] text-ink-3">Nothing to review for these filters.</p>}
            {d.review.items.map((r) => {
              const awaiting = r.reviewState === "pending" || r.reviewState === "pending_sync" || r.reviewState === "clarified";
              return (
                <article key={r.key} className="rounded-2xl border border-line bg-surface px-5 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">{r.repName}</p>
                      <p className="text-[16px] font-semibold text-ink">
                        {r.customerName} <span className="font-normal text-ink-2">· {r.recordLabel}</span>
                      </p>
                      <p className="text-[14px] text-ink">
                        {r.title}
                        {r.detail ? <span className="text-ink-2"> · {r.detail}</span> : null}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1.5">
                      <StatusChip tone={r.tone}>{r.reviewState === "clarification" ? "Waiting on the salesperson" : r.reviewState === "reopened" ? "Reopened" : r.status}</StatusChip>
                      {r.url && (
                        <a href={r.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[13px] text-series-1 hover:underline">
                          Open in Salesforce <ExternalLink className="size-3.5" aria-hidden />
                        </a>
                      )}
                    </div>
                  </div>

                  <dl className="mt-3 grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <dt className="text-ink-3">Originally due</dt>
                      <dd className="text-ink">{r.dueAt ?? "As soon as possible"}</dd>
                    </div>
                    <div>
                      <dt className="text-ink-3">Completed by hand</dt>
                      <dd className="text-ink">
                        {r.completedAt} · {r.completedBy}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ink-3">Most recent customer activity</dt>
                      <dd className="text-ink">{r.lastActivity}</dd>
                    </div>
                    <div>
                      <dt className="text-ink-3">Why it didn&apos;t verify</dt>
                      <dd className="text-ink">{r.verifyNote ?? "No qualifying activity was found."}</dd>
                    </div>
                  </dl>

                  <div className="mt-3 rounded-lg bg-hover/70 px-3.5 py-2.5 text-[14px]">
                    <p className="font-medium text-ink">{r.reason}</p>
                    <p className="mt-0.5 whitespace-pre-line text-ink">{r.explanation}</p>
                  </div>

                  {r.later.length > 0 && (
                    <div className="mt-3 text-[13px]">
                      <p className="font-medium text-good-ink">Activity since it was checked off</p>
                      <ul className="mt-1 space-y-0.5 text-ink-2">
                        {r.later.map((a, i) => (
                          <li key={i}>
                            {a.label} · {a.at}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {r.evidence && r.reviewState === "verified_later" && (
                    <p className="mt-2 text-[13px] text-good-ink">
                      Verified later: <EvidenceLink e={r.evidence} />
                    </p>
                  )}

                  <div className="mt-4 flex flex-wrap items-start justify-between gap-4 border-t border-line pt-3">
                    {awaiting ? <DecisionButtons taskKey={r.key} choices={["approve", "reopen", "clarify"]} /> : <span />}
                    <details className="text-[12px] text-ink-2">
                      <summary className="cursor-pointer text-ink-3">History ({r.history.length})</summary>
                      <ol className="mt-2 space-y-1">
                        {r.history.map((h, i) => (
                          <li key={i}>
                            <span className="text-ink-3">{h.at}</span> · {h.who}: <span className="font-medium">{h.what}</span>
                            {h.text ? ` — ${h.text}` : ""}
                          </li>
                        ))}
                      </ol>
                    </details>
                  </div>
                </article>
              );
            })}
          </section>

          {d.review.flagged.length > 0 && (
            <section id="flagged" aria-label="Repeated postponements" className="space-y-3">
              <h2 className="text-[15px] font-semibold text-ink">
                Postponed {d.flagAt} or more times <span className="font-normal text-ink-3">· {d.review.flagged.length}</span>
              </h2>
              {d.review.flagged.map((f) => (
                <article key={f.key} className="rounded-2xl border border-warn/60 bg-surface px-5 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">{f.repName}</p>
                      <p className="text-[15px] font-semibold text-ink">
                        {f.customerName}{" "}
                        <span className="font-normal text-ink-2">
                          · {f.title}
                          {f.detail ? ` (${f.detail})` : ""}
                        </span>
                      </p>
                      <p className="text-[13px] text-ink-2">
                        Originally due {f.dueAt ?? "as soon as possible"}
                        {f.snoozeUntil ? ` · now scheduled for ${dayLabel(f.snoozeUntil)}` : ""}
                      </p>
                    </div>
                    <Badge variant="warning">
                      <Flag className="size-3" aria-hidden /> Postponed {f.snoozeCount} times
                    </Badge>
                  </div>
                  <ol className="mt-2 space-y-0.5 text-[13px] text-ink-2">
                    {f.postponements.map((p, i) => (
                      <li key={i}>
                        <span className="text-ink-3">{p.at}</span>
                        {p.until ? ` → ${p.until}` : ""}: {p.reason}
                      </li>
                    ))}
                  </ol>
                  <div className="mt-3 border-t border-line pt-3">
                    <DecisionButtons taskKey={f.key} choices={["acknowledge", "reopen"]} />
                  </div>
                </article>
              ))}
            </section>
          )}

          <section aria-label="Accountability by salesperson">
            <h2 className="text-[15px] font-semibold text-ink">By salesperson</h2>
            <p className="mb-2 text-[12px] text-ink-3">
              For the dates above. Explanations are a normal part of the job (in-person visits, calls from another phone); these numbers help spot patterns, nothing more. Click a number to see the items.
            </p>
            <div className="overflow-x-auto rounded-2xl border border-line bg-surface">
              <table className="w-full min-w-[52rem] text-[13px]">
                <thead>
                  <tr className="border-b border-line text-left text-[12px] text-ink-3">
                    {["Salesperson", "Completed", "Verified automatically", "Explained", "% explained", "Pending review", "Approved", "Reopened", "Postponed", `Postponed ${d.flagAt}+ times`, `Left undone ${d.windowDays}+ days`].map((h) => (
                      <th key={h} scope="col" className="px-3 py-2 font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {d.review.summary.map((s) => {
                    const num = (n: number, to: string) =>
                      n > 0 ? (
                        <Link href={to} className="font-semibold text-series-1 tabular-nums hover:underline">
                          {n.toLocaleString()}
                        </Link>
                      ) : (
                        <span className="text-ink-3 tabular-nums">0</span>
                      );
                    const q = (extra: Record<string, string | null>) => `/action-center${frameQuery(frame, { rep: s.repId, ...extra }, false)}`;
                    return (
                      <tr key={s.repId}>
                        <th scope="row" className="px-3 py-2 text-left font-medium text-ink">
                          {s.repName}
                        </th>
                        <td className="px-3 py-2">{num(s.total, q({ tab: "completed" }))}</td>
                        <td className="px-3 py-2">{num(s.verified, q({ tab: "completed", kind: "verified" }))}</td>
                        <td className="px-3 py-2">{num(s.manual, q({ tab: "completed", kind: "manual" }))}</td>
                        <td className="px-3 py-2 text-ink-2 tabular-nums">{s.manualShare === null ? "–" : `${s.manualShare}%`}</td>
                        <td className="px-3 py-2">{num(s.pending, q({ tab: "review", status: "awaiting" }))}</td>
                        <td className="px-3 py-2">{num(s.approved, q({ tab: "review", status: "approved" }))}</td>
                        <td className="px-3 py-2">{num(s.reopened, q({ tab: "history", event: "reopened" }))}</td>
                        <td className="px-3 py-2">{num(s.postponed, q({ tab: "history", event: "snoozed" }))}</td>
                        <td className="px-3 py-2">{num(s.repeated, `${q({ tab: "review" })}#flagged`)}</td>
                        <td className="px-3 py-2">{num(s.agedOut, q({ tab: "history", event: "aged_out" }))}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {tab === "history" && (
        <section aria-label="Activity history" className="space-y-3">
          <form method="get" action="/action-center" className="no-print flex flex-wrap items-end gap-3">
            <KeepFilters frame={frame} tab="history" />
            <label className="space-y-1">
              <span className="block text-[12px] font-medium text-ink-2">What happened</span>
              <NativeSelect name="event" defaultValue={eventFilter} className="h-8 w-64">
                <option value="">Everything</option>
                {d.eventTypes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <Button type="submit" size="sm" variant="outline">
              Apply
            </Button>
          </form>
          {d.history.length === 0 ? (
            <p className="rounded-2xl border border-line bg-surface px-5 py-8 text-center text-[14px] text-ink-3">No activity in this period.</p>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-line bg-surface">
              <table className="w-full min-w-[60rem] text-[13px]">
                <thead>
                  <tr className="border-b border-line text-left text-[12px] text-ink-3">
                    {["When", "Who", "Salesperson", "Customer", "Item", "What happened", "Details"].map((h) => (
                      <th key={h} scope="col" className="px-3 py-2 font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line align-top">
                  {d.history.map((h) => (
                    <tr key={h.id}>
                      <td className="px-3 py-2 whitespace-nowrap text-ink-2">{h.at}</td>
                      <td className="px-3 py-2 text-ink">{h.who}</td>
                      <td className="px-3 py-2 text-ink">{h.repName}</td>
                      <td className="px-3 py-2 font-medium text-ink">{h.customerName}</td>
                      <td className="px-3 py-2 text-ink-2">{h.title}</td>
                      <td className="px-3 py-2 text-ink">{h.what}</td>
                      <td className="max-w-[28rem] px-3 py-2 text-ink-2">
                        {h.reason && <span className="font-medium">{h.reason}. </span>}
                        {h.text}
                        {h.evidence && (
                          <span className="block">
                            <EvidenceLink e={h.evidence} />
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <p className="mt-6 text-[11px] text-ink-3">
        How items count toward Action items done: for the dates chosen on the scoreboard, it is the share done of everything on the list, that is, the items due in those dates plus overdue items from before that were still open when they began. Open items count straight away as not done yet. An item counts as done once Salesforce or RingCentral shows the work (verified automatically) or management approves the explanation. Checking an item off without proof, waiting for approval or verification, a clarification request, a reopened item and Follow Up Later don&apos;t count as done. Approvals affect Action items done only; every other score comes from Salesforce and RingCentral activity. Explanations, approvals and Follow Up Later are kept as a permanent record and can&apos;t be edited or deleted.
      </p>
    </>
  );
}
