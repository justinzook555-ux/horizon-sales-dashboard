/** What a "Last email" summary is written from, and what comes back. */

export interface SummaryInput {
  /** "email_outbound" (a salesperson wrote it), "email_inbound" (the customer wrote it) or "call_notes". */
  kind: "email_outbound" | "email_inbound" | "call_notes";
  /** The salesperson's full name. */
  repName: string;
  /** The customer's name as the dashboard shows it. */
  customerName: string;
  /** "Dec 3, 2026". */
  date: string;
  subject: string | null;
  /** The newest message only (see latestMessage). */
  text: string;
}

export type SummaryResult = { status: "done"; summary: string; model: string } | { status: "no_text" } | { status: "failed"; reason: string };
