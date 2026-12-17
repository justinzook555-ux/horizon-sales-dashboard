import "server-only";
import { ApiLimitError, SalesforceClient, soqlString } from "./client";

/**
 * The text behind a few activities, for the Action Center's "Last email"
 * summary. Read-only: two SELECT queries, nothing is changed in Salesforce.
 *
 * - An email: the email's text (EmailMessage.TextBody, linked by its Task Id);
 *   if Salesforce has no email record for it, the Task's Comments.
 * - A logged call or conversation: the Task's Comments (Description).
 *
 * Ids are Salesforce Task Ids (activity ids). Ids with no text are left out.
 */
export interface MessageText {
  subject: string | null;
  text: string;
}

export async function fetchMessageTexts(client: SalesforceClient, emailIds: string[], taskIds: string[]): Promise<Map<string, MessageText>> {
  const out = new Map<string, MessageText>();
  const valid = (ids: string[]) => [...new Set(ids.filter((id) => /^[a-zA-Z0-9]{15,18}$/.test(id)))];

  for (const part of chunks(valid(emailIds), 100)) {
    const recs = await client.queryAll(
      `SELECT ActivityId, Subject, TextBody, MessageDate FROM EmailMessage WHERE ActivityId IN (${part.map(soqlString).join(", ")}) ORDER BY MessageDate ASC`,
    );
    // Normally one email per task; if there are more, the newest wins.
    for (const r of recs) {
      const text = typeof r.TextBody === "string" ? r.TextBody : "";
      if (r.ActivityId && text.trim()) out.set(String(r.ActivityId), { subject: typeof r.Subject === "string" ? r.Subject : null, text });
    }
  }

  const fromTasks = [...valid(taskIds), ...valid(emailIds).filter((id) => !out.has(id))];
  for (const part of chunks(fromTasks, 100)) {
    const recs = await client.queryAll(`SELECT Id, Subject, Description FROM Task WHERE Id IN (${part.map(soqlString).join(", ")})`, true);
    for (const r of recs) {
      const text = typeof r.Description === "string" ? r.Description : "";
      if (r.Id && text.trim()) out.set(String(r.Id), { subject: typeof r.Subject === "string" ? r.Subject : null, text });
    }
  }
  return out;
}

export { ApiLimitError };

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
