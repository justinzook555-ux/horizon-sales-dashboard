import "server-only";
import { after } from "next/server";
import type { DataRepository } from "@/lib/data/repository";
import { SUMMARY_MAX_ATTEMPTS, SUMMARY_RETRY_MS, type ActivitySummary, type SummaryClaim } from "@/lib/data/summary-types";
import type { Activity } from "@/lib/domain/types";
import { env, summariesConfigured } from "@/lib/env";
import { formatInTz } from "@/lib/format";
import { SummariesUnavailable, summarizeMessage } from "@/lib/integrations/anthropic/summarize";
import { SalesforceClient } from "@/lib/integrations/salesforce/client";
import { fetchMessageTexts, type MessageText } from "@/lib/integrations/salesforce/message-text";
import { isLoggedCall } from "@/lib/metrics/checklist";
import { excerptSummary } from "@/lib/summaries/excerpt";
import { latestMessage } from "@/lib/summaries/latest-message";
import type { SummaryInput, SummaryResult } from "@/lib/summaries/types";

/**
 * The Action Center's "Last email" line: what the last email (or the notes
 * of a logged call) actually said. By default (free) that is the sentence
 * or two carrying its point, in the writer's own words (see excerpt.ts);
 * if ANTHROPIC_API_KEY is ever set, Claude writes one sentence instead.
 *
 * Pages only read summaries that already exist; anything missing is written
 * in the background after the page is sent, so nobody waits for it. Each
 * activity is summarized once. The text is read from Salesforce (read-only)
 * and only the short summary is kept.
 */

/** A last touch that can be summarized, and what the summary needs to know. */
export interface SummaryJob {
  activityId: string;
  /** Where the text is: the email record, or the task's Comments. */
  from: "email" | "task";
  kind: SummaryInput["kind"];
  repName: string;
  customerName: string;
  occurredAt: Date;
}

/** Personal emails and logged calls or conversations from Salesforce; not phone-system calls, sequences or mass emails. */
export function summaryJobFor(a: Activity, repName: string, customerName: string): SummaryJob | null {
  if (a.isAutomated) return null;
  const base = { activityId: a.id, repName, customerName, occurredAt: a.occurredAt };
  if (a.source === "salesforce_email" && (a.kind === "email_inbound" || a.kind === "email_outbound")) return { ...base, from: "email", kind: a.kind };
  if (a.source === "salesforce_task" && (isLoggedCall(a) || a.kind === "conversation")) return { ...base, from: "task", kind: "call_notes" };
  return null;
}

/**
 * The finished summaries for these activities (activity id → sentence).
 * Never throws: before the summaries table exists, or if the database is
 * busy, lines simply show the subject line.
 */
export async function readSummaries(repo: DataRepository, ids: string[]): Promise<{ done: Map<string, string>; known: Set<string> }> {
  const done = new Map<string, string>();
  const known = new Set<string>();
  if (!ids.length) return { done, known };
  try {
    for (const s of await repo.getActivitySummaries(ids)) {
      if (s.status === "done" && s.summary) done.set(s.activityId, s.summary);
      if (s.status === "done" || s.status === "no_text") known.add(s.activityId);
    }
  } catch (e) {
    warnOnce(`Email summaries unavailable: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { done, known };
}

export interface SummaryDeps {
  summarize: (input: SummaryInput) => Promise<SummaryResult>;
  /** Emails handled per round; default 8 (Claude takes a few seconds each, an excerpt none). */
  batch?: number;
  fetchTexts: (emailIds: string[], taskIds: string[]) => Promise<Map<string, MessageText>>;
}

export interface SummaryRunResult {
  done: number;
  noText: number;
  failed: number;
  stopped: string | null;
}

/** Emails handled per round (claimed, read from Salesforce, summarized, saved), unless the deps say otherwise. */
const BATCH = 8;
/** Summaries written at the same time. */
const PARALLEL = 4;

/**
 * Writes the missing summaries for these jobs, until `limit` are handled or
 * `deadline` passes. Jobs another server is already doing are skipped.
 */
export async function summarizeJobs(
  repo: DataRepository,
  jobs: SummaryJob[],
  opts: { limit: number; deadline: number; tz: string; deps?: SummaryDeps },
): Promise<SummaryRunResult> {
  const result: SummaryRunResult = { done: 0, noText: 0, failed: 0, stopped: null };
  const deps = opts.deps ?? liveDeps();
  if (!deps) return { ...result, stopped: "Email summaries need the Salesforce settings." };
  const byId = new Map<string, SummaryJob>();
  for (const j of jobs) if (!byId.has(j.activityId)) byId.set(j.activityId, j);
  const queue = [...byId.values()];
  let handled = 0;

  while (queue.length && handled < opts.limit && Date.now() < opts.deadline) {
    const want = queue.splice(0, Math.min(deps.batch ?? BATCH, opts.limit - handled));
    const claims = await repo.claimActivitySummaries(
      want.map((j) => j.activityId),
      new Date(Date.now() - SUMMARY_RETRY_MS),
      SUMMARY_MAX_ATTEMPTS,
    );
    if (!claims.length) continue;
    handled += claims.length;
    const save = (c: SummaryClaim, r: Pick<ActivitySummary, "status" | "summary" | "model">, countTry = true): ActivitySummary => ({
      activityId: c.activityId,
      ...r,
      attempts: c.attempts + (countTry ? 1 : 0),
      updatedAt: new Date().toISOString(),
    });

    const claimed = claims.map((c) => ({ claim: c, job: byId.get(c.activityId)! }));
    let texts: Map<string, MessageText>;
    try {
      texts = await deps.fetchTexts(
        claimed.filter((x) => x.job.from === "email").map((x) => x.job.activityId),
        claimed.filter((x) => x.job.from === "task").map((x) => x.job.activityId),
      );
    } catch (e) {
      await repo.saveActivitySummaries(claims.map((c) => save(c, { status: "failed", summary: null, model: null })));
      result.failed += claims.length;
      result.stopped = `Couldn't read email text from Salesforce: ${e instanceof Error ? e.message : String(e)}`;
      break;
    }

    const rows: ActivitySummary[] = [];
    let stop: string | null = null;
    for (let i = 0; i < claimed.length; i += PARALLEL) {
      await Promise.all(
        claimed.slice(i, i + PARALLEL).map(async ({ claim, job }) => {
          if (stop) return void rows.push(save(claim, { status: "failed", summary: null, model: null }, false));
          const raw = texts.get(job.activityId);
          const text = latestMessage(raw?.text);
          if (!text) {
            result.noText++;
            return void rows.push(save(claim, { status: "no_text", summary: null, model: null }));
          }
          try {
            const r = await deps.summarize({
              kind: job.kind,
              repName: job.repName,
              customerName: job.customerName,
              date: formatInTz(job.occurredAt, opts.tz, { month: "short", day: "numeric", year: "numeric" }),
              subject: raw?.subject?.replace(/^Email:\s*/i, "") ?? null,
              text,
            });
            if (r.status === "done") {
              result.done++;
              rows.push(save(claim, { status: "done", summary: r.summary, model: r.model }));
            } else if (r.status === "no_text") {
              result.noText++;
              rows.push(save(claim, { status: "no_text", summary: null, model: null }));
            } else {
              result.failed++;
              rows.push(save(claim, { status: "failed", summary: null, model: null }));
            }
          } catch (e) {
            // A missing or refused key, or the account's limit: stop, and don't count it as a try.
            if (!(e instanceof SummariesUnavailable)) throw e;
            stop = e.message;
            rows.push(save(claim, { status: "failed", summary: null, model: null }, false));
          }
        }),
      );
    }
    await repo.saveActivitySummaries(rows);
    if (stop) {
      result.stopped = stop;
      break;
    }
  }
  return result;
}

function liveDeps(): SummaryDeps | null {
  if (!summariesConfigured()) return null;
  const client = new SalesforceClient({ maxApiUsageShare: 0.9 });
  const fetchTexts = (emailIds: string[], taskIds: string[]) => fetchMessageTexts(client, emailIds, taskIds);
  if (env.anthropicApiKey()) return { summarize: summarizeMessage, fetchTexts };
  return { summarize: async (input) => excerptSummary(input), fetchTexts, batch: 50 };
}

const g = globalThis as unknown as { __hzSummarizing?: boolean; __hzSummaryWarned?: Set<string> };

function warnOnce(message: string) {
  g.__hzSummaryWarned ??= new Set();
  if (g.__hzSummaryWarned.has(message)) return;
  g.__hzSummaryWarned.add(message);
  console.error(message);
}

/**
 * After the page is sent: summarize what the page showed without one. One
 * run at a time per server; the next page view picks up anything left.
 */
export function summarizeLater(repo: DataRepository, jobs: SummaryJob[], tz: string) {
  if (!jobs.length || !summariesConfigured() || g.__hzSummarizing) return;
  g.__hzSummarizing = true;
  const run = async () => {
    try {
      const r = await summarizeJobs(repo, jobs, { limit: 150, deadline: Date.now() + 60_000, tz });
      if (r.stopped) warnOnce(`Email summaries paused: ${r.stopped}`);
    } catch (e) {
      console.error("Email summaries failed:", e instanceof Error ? e.message : e);
    } finally {
      g.__hzSummarizing = false;
    }
  };
  try {
    after(run);
  } catch {
    void run();
  }
}
