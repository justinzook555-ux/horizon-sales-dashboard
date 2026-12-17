/**
 * One-sentence summaries of a customer's last email (or logged call notes),
 * kept by activity id (the Salesforce Task Id). Only the sentence is stored,
 * never the email itself. See supabase/migrations/20261217000003_activity_summaries.sql.
 */
export type SummaryStatus = "pending" | "done" | "no_text" | "failed";

export interface ActivitySummary {
  activityId: string;
  status: SummaryStatus;
  /** The sentence to show (status "done" only). */
  summary: string | null;
  /** Which model wrote it. */
  model: string | null;
  attempts: number;
  /** ISO time of the last change. */
  updatedAt: string;
}

/** A claimed summary job: the activity and how many times it was tried before. */
export interface SummaryClaim {
  activityId: string;
  attempts: number;
}

/** Tries before giving up on an email that can't be summarized. */
export const SUMMARY_MAX_ATTEMPTS = 3;
/** A failed or stuck summary is tried again after this long. */
export const SUMMARY_RETRY_MS = 60 * 60 * 1000;
