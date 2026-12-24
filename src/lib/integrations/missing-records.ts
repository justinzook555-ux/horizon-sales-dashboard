import type { SalesforceMapping } from "./salesforce/mapping";
import {
  convertTask,
  leadRow,
  opportunityRow,
  quoteRow,
  taskFields,
  type EmailInfo,
  type TaskSkipReason,
} from "./salesforce/normalize";
import { soqlString, type SalesforceRecord } from "./salesforce/soql";

/**
 * The nightly check's second look at records missing from the dashboard.
 *
 * The comparison (reconcile.ts) finds Salesforce records of the last 90 days
 * that the dashboard has no copy of. Not all of them are lost: the sync
 * leaves some out on purpose (e.g. email tasks with no matching email
 * message, under Connections & data → Emails), and some were added after
 * the last sync. Each missing record is looked up again by its id and put
 * through the sync's own conversion (normalize.ts), so the check and the
 * sync can't disagree about what belongs in the dashboard. Only records the
 * sync should already have stored count as truly missing.
 *
 * It reads Salesforce and the dashboard only; it writes nothing.
 */

export type CheckedObject = "leads" | "opportunities" | "quotes" | "tasks";

/** Why the sync leaves a record out on purpose. */
export type LeftOutReason = TaskSkipReason | "no_owner_or_date" | "no_opportunity_or_date";

export const LEFT_OUT_LABEL: Record<LeftOutReason, string> = {
  email_without_message: "email tasks with no matching email message (Connections & data → Emails: ignored)",
  call_direction_not_mapped: "calls whose call type isn't mapped as inbound or outbound",
  calls_off: "calls, while the Calls section isn't verified",
  emails_off: "emails, while the Emails section isn't verified",
  no_owner: "tasks with no owner",
  no_date: "tasks with no usable date",
  not_measured: "tasks of a kind the dashboard doesn't measure",
  no_owner_or_date: "records with no owner or created date",
  no_opportunity_or_date: "quotes with no opportunity or created date",
};

/** Missing records sorted by what they turned out to be (ids only). */
export interface MissingCheck {
  /** The sync should have stored these and didn't: a re-read is needed. */
  genuine: string[];
  /** Left out on purpose by the sync's own rules, by reason. */
  leftOut: Map<LeftOutReason, string[]>;
  /** Added or changed in Salesforce at or after the sync's bookmark: the next ordinary sync reads them. */
  notSyncedYet: string[];
  /** In the dashboard after all, dated outside the compared window. */
  inDashboard: string[];
  /** No longer in Salesforce (deleted since the comparison). */
  gone: string[];
}

/** More missing records than this are not looked up one by one: they are all treated as missing. */
export const MAX_CHECKED = 2000;
/** Ids per Salesforce or database lookup. */
const CHUNK = 200;

type Conversion = { row: unknown | null; skipped?: LeftOutReason };

/**
 * Sorts missing ids. Order: in the dashboard after all, no longer in
 * Salesforce, left out on purpose, not synced yet; anything else is truly
 * missing. A record whose last change can't be read counts as truly missing
 * (the safe side: a re-read costs time, a lost record costs a score).
 */
export function classifyMissing(input: {
  ids: string[];
  inDashboard: Set<string>;
  /** What Salesforce returns now for the ids, by id (deleted records are absent). */
  records: Map<string, SalesforceRecord>;
  /** The object's sync bookmark: the next sync reads records changed at or after it. Null: the sync starts from its first-import date. */
  bookmark: Date | null;
  convert: (r: SalesforceRecord) => Conversion;
}): MissingCheck {
  const out: MissingCheck = { genuine: [], leftOut: new Map(), notSyncedYet: [], inDashboard: [], gone: [] };
  for (const id of input.ids) {
    if (input.inDashboard.has(id)) {
      out.inDashboard.push(id);
      continue;
    }
    const r = input.records.get(id);
    if (!r) {
      out.gone.push(id);
      continue;
    }
    const c = input.convert(r);
    if (c.row === null) {
      const reason = c.skipped ?? "not_measured";
      out.leftOut.set(reason, [...(out.leftOut.get(reason) ?? []), id]);
      continue;
    }
    const changed = Date.parse(String(r.SystemModstamp ?? ""));
    if (input.bookmark === null || (!Number.isNaN(changed) && changed >= input.bookmark.getTime())) {
      out.notSyncedYet.push(id);
      continue;
    }
    out.genuine.push(id);
  }
  return out;
}

/** The Salesforce object and fields to look a missing record up again with. */
export function lookupSoql(obj: CheckedObject, m: SalesforceMapping, ids: string[]): string {
  const list = ids.map(soqlString).join(", ");
  switch (obj) {
    case "tasks": {
      // Phone fields don't decide whether a task is stored; leaving them out avoids a refused field.
      const fields = taskFields({ ...m, calls: { ...m.calls, toNumberField: null, fromNumberField: null } });
      return `SELECT ${fields.join(", ")} FROM Task WHERE Id IN (${list})`;
    }
    case "leads":
      return `SELECT Id, OwnerId, CreatedDate, SystemModstamp FROM Lead WHERE Id IN (${list})`;
    case "opportunities":
      return `SELECT Id, OwnerId, CreatedDate, SystemModstamp FROM Opportunity WHERE Id IN (${list})`;
    case "quotes": {
      const fields = [...new Set(["Id", "CreatedDate", "SystemModstamp", m.quotes.opportunityField])];
      return `SELECT ${fields.join(", ")} FROM ${m.quotes.object} WHERE Id IN (${list})`;
    }
  }
}

function chunks<T>(xs: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += CHUNK) out.push(xs.slice(i, i + CHUNK));
  return out;
}

/**
 * Looks each missing id up again and sorts it (see classifyMissing). Any
 * failed lookup throws: the caller then treats every missing record as
 * missing, as before this check existed.
 */
export async function checkMissingRecords(opts: {
  obj: CheckedObject;
  ids: string[];
  mapping: SalesforceMapping;
  tz: string;
  enabled: Set<string>;
  bookmark: Date | null;
  /** Runs a read-only SOQL query (deleted records excluded); throws on failure. */
  query: (soql: string) => Promise<SalesforceRecord[]>;
  /** Of these ids, the ones the dashboard has under any date or state; throws on failure. */
  findInDashboard: (ids: string[]) => Promise<Set<string>>;
}): Promise<MissingCheck> {
  const { obj, ids, mapping: m, tz, enabled } = opts;
  const inDashboard = new Set<string>();
  for (const part of chunks(ids)) for (const id of await opts.findInDashboard(part)) inDashboard.add(id);

  const records = new Map<string, SalesforceRecord>();
  for (const part of chunks(ids.filter((id) => !inDashboard.has(id)))) {
    for (const r of await opts.query(lookupSoql(obj, m, part))) records.set(String(r.Id), r);
  }

  // Tasks: the same email-message lookup the sync makes, so an email task is judged exactly as the sync judged it.
  const emailByActivityId = new Map<string, EmailInfo>();
  if (obj === "tasks" && enabled.has("emails")) {
    const emailIds = [...records.values()].filter((r) => String(r.TaskSubtype ?? "").toLowerCase() === "email").map((r) => String(r.Id));
    for (const part of chunks(emailIds)) {
      const found = await opts.query(`SELECT ActivityId, Incoming, FromAddress FROM EmailMessage WHERE ActivityId IN (${part.map(soqlString).join(", ")})`);
      for (const r of found) {
        if (r.ActivityId) emailByActivityId.set(String(r.ActivityId), { incoming: r.Incoming === true, fromAddress: r.FromAddress ? String(r.FromAddress) : null });
      }
    }
  }

  const convert = (r: SalesforceRecord): Conversion => {
    switch (obj) {
      case "tasks": {
        const c = convertTask(r, { mapping: m, tz, enabled, emailByActivityId });
        return { row: c.row, skipped: c.skipped };
      }
      case "leads":
        return leadRow(r, m, tz) ? { row: true } : { row: null, skipped: "no_owner_or_date" };
      case "opportunities":
        return opportunityRow(r, m, tz) ? { row: true } : { row: null, skipped: "no_owner_or_date" };
      case "quotes":
        return quoteRow(r, m, tz) ? { row: true } : { row: null, skipped: "no_opportunity_or_date" };
    }
  };
  return classifyMissing({ ids, inDashboard, records, bookmark: opts.bookmark, convert });
}

/** How many missing records the check sorted into each group, for the report (ids: a sample, for looking up in Salesforce). */
export interface CheckedSummary {
  genuine: number;
  leftOut: { reason: LeftOutReason; label: string; count: number }[];
  notSyncedYet: number;
  inDashboard: number;
  gone: number;
  /** Ids only, no names: every truly missing id (up to 500), and up to 25 of each other group. */
  sampleIds: { genuine: string[]; leftOut: Partial<Record<LeftOutReason, string[]>>; notSyncedYet: string[] };
}

export const SAMPLE_IDS = 25;
export const GENUINE_IDS_KEPT = 500;

export function summarizeCheck(c: MissingCheck): CheckedSummary {
  const leftOut = [...c.leftOut.entries()]
    .map(([reason, ids]) => ({ reason, label: LEFT_OUT_LABEL[reason], count: ids.length }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
  return {
    genuine: c.genuine.length,
    leftOut,
    notSyncedYet: c.notSyncedYet.length,
    inDashboard: c.inDashboard.length,
    gone: c.gone.length,
    sampleIds: {
      genuine: c.genuine.slice(0, GENUINE_IDS_KEPT),
      leftOut: Object.fromEntries([...c.leftOut.entries()].map(([k, ids]) => [k, ids.slice(0, SAMPLE_IDS)])),
      notSyncedYet: c.notSyncedYet.slice(0, SAMPLE_IDS),
    },
  };
}

/** One sentence on what the check found, or "" when nothing was missing. */
export function checkedSentence(label: string, missing: number, s: CheckedSummary): string {
  if (!missing) return "";
  const parts: string[] = [];
  for (const g of s.leftOut) parts.push(`${g.count.toLocaleString("en-US")} left out on purpose (${g.label})`);
  if (s.notSyncedYet) parts.push(`${s.notSyncedYet.toLocaleString("en-US")} added or changed after the last sync (the next sync brings them in)`);
  if (s.inDashboard) parts.push(`${s.inDashboard.toLocaleString("en-US")} already in the dashboard under a date outside the window`);
  if (s.gone) parts.push(`${s.gone.toLocaleString("en-US")} since deleted in Salesforce`);
  parts.push(`${s.genuine.toLocaleString("en-US")} truly missing`);
  return `Of the ${missing.toLocaleString("en-US")} ${label} missing from the dashboard, checked one by one: ${parts.join(", ")}.`;
}
