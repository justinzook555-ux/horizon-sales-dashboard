import "server-only";
import { getRepository } from "@/lib/data";
import { salesforceConfigured } from "@/lib/env";
import { supabaseAdmin, upsertChunks } from "@/lib/supabase/admin";
import { acquireJob, finishRun, getWatermark, loadSalesforceMapping, setWatermark, startRun, type RunHandle } from "../store";
import { ApiLimitError, SalesforceClient, soqlDateTime, soqlString, type SalesforceRecord } from "./client";
import { addDaysToKey, startOfDayInTz } from "@/lib/time/calendar";
import { blockingReason, enabledSections, type SalesforceMapping } from "./mapping";
import { fetchAllAfterId, fetchAllByTime } from "@/lib/supabase/paging";
import {
  SEQUENCE_SOURCE,
  conversionsFrom,
  leadFields,
  leadRow,
  linkToConversion,
  needsConversionLink,
  opportunityFields,
  opportunityRow,
  quoteFields,
  quoteFileFields,
  quoteFileRow,
  quoteRow,
  sequenceCounted,
  sequenceFields,
  sequenceRows,
  taskFields,
  taskRow,
  userFields,
  userRow,
  type EmailInfo,
  type RowOptions,
  type SequenceOwnerPaths,
} from "./normalize";
import type { ObjectDescribe } from "./client";

/**
 * Incremental Salesforce → Supabase sync (read-only on the Salesforce side).
 *
 * Each object is read in SystemModstamp order from its last high-water mark
 * (inclusive, so a record saved in the same second is never skipped) using
 * queryAll, which also returns deleted records so they can be removed from
 * the dashboard. Rows are upserted by Salesforce Id, so re-reading a record
 * is harmless. The mark is saved after every page: a run that hits its time
 * limit simply continues where it stopped on the next run.
 *
 * Calls come from RingCentral's Salesforce integration as Task records, so
 * this one job covers both Salesforce and RingCentral data.
 *
 * "quote_files" are the PDFs saved on opportunities (one per quote version
 * sent), read only when the Quotes mapping says so. They go into sf_quotes
 * next to the quote records. Reading them is never allowed to stop the rest
 * of the sync: a failure is reported and the run is marked partial.
 *
 * Phone numbers (used to match calls logged with no record attached) are
 * read with every call, lead and opportunity. Records imported before that
 * are read once more by a one-off pass per object, which runs after the
 * normal sync until it reaches the present and then never again. Lead and
 * opportunity numbers need the database update that adds their "phones"
 * column; until it has been run they are skipped and nothing else changes.
 *
 * "sequences" are the messages Horizon's sequences send (the lead's Sequence
 * History), read only once their mapping section is verified. Sent and
 * scheduled ones become automated outbound emails, plus one row per lead
 * marking when it was put on the sequence. They start a month before call
 * data begins, since nothing earlier is measured. Like the quote PDFs, a
 * failure here is reported without stopping the rest of the sync.
 */

export type SalesforceObject = "users" | "leads" | "opportunities" | "quotes" | "tasks" | "quote_files" | "sequences";
export const SALESFORCE_OBJECTS: SalesforceObject[] = ["users", "leads", "opportunities", "quotes", "tasks", "quote_files", "sequences"];

export interface SyncResult {
  status: "success" | "partial" | "failed" | "blocked" | "skipped";
  message: string;
  read: number;
  written: number;
  /** Stopped at its time limit with more to read: running it again continues. */
  more?: boolean;
  /** Skipped because another run of the same job was still going. */
  busy?: boolean;
}

export interface SalesforceSyncOptions {
  job?: "scheduled" | "manual" | "backfill";
  /** Stop starting new pages after this time (epoch ms). */
  deadline?: number;
  client?: SalesforceClient;
}

/** First run without a mark: load from 1 January two years back (enough for year-over-year views). */
export function initialWatermark(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear() - 2, 0, 1));
}

class OutOfTime extends Error {}

/**
 * Runs one part of a step, naming that part in any error it raises (e.g.
 * "Linking messages of converted leads: canceling statement due to statement
 * timeout"), so the run log says which part failed. Time-limit and API-limit
 * stops pass through unchanged.
 */
export async function inStage<T>(stage: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof OutOfTime || e instanceof ApiLimitError) throw e;
    throw new Error(`${stage}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export async function runSalesforceSync(opts: SalesforceSyncOptions = {}): Promise<SyncResult> {
  const job = opts.job ?? "scheduled";
  if (!salesforceConfigured()) {
    return { status: "skipped", message: "Salesforce credentials are not set.", read: 0, written: 0 };
  }
  if (!(await acquireJob("salesforce"))) {
    return { status: "skipped", message: "A Salesforce sync is already running.", read: 0, written: 0, busy: true };
  }

  const mapping = await loadSalesforceMapping();
  const rules = await getRepository().getRules();
  const run = await startRun("salesforce", job);
  const client = opts.client ?? new SalesforceClient();
  const deadline = opts.deadline ?? Number.POSITIVE_INFINITY;
  const blocked = blockingReason(mapping);
  const enabled = enabledSections(mapping);
  const notes: string[] = [];
  const phones = await phoneColumns();
  const ctx: SyncContext = {
    client,
    run,
    deadline,
    m: mapping,
    tz: rules.timezone,
    enabled,
    notes,
    phones,
    emailsWithoutMessage: 0,
    phonesOff: new Set(),
    phonesNarrowed: new Map(),
    sequenceOwners: { own: null, lead: null, contact: null },
  };

  try {
    // The user list needs no field mapping, and lets admins pick reps.
    await syncObject("users", ctx);
    if (blocked) {
      run.details = { ...run.details, blocked };
      await finishRun(run, "blocked", blocked);
      return { status: "blocked", message: blocked, read: run.read, written: run.written };
    }
    for (const obj of ["leads", "opportunities", "quotes", "tasks"] as const) {
      await syncObject(obj, ctx);
    }
    let filesFailed = false;
    try {
      await syncObject("quote_files", ctx);
    } catch (e) {
      if (e instanceof OutOfTime || e instanceof ApiLimitError) throw e;
      filesFailed = true;
      const why = e instanceof Error ? e.message : String(e);
      run.details = { ...run.details, quote_files: { error: why } };
      notes.push(`Quote PDFs could not be read, so revised quotes are not up to date (${why}).`);
    }
    let sequencesFailed = false;
    let messagesRead = false;
    try {
      await inStage("Reading sequence messages", () => syncSequences(ctx, rules.callDataAvailableFrom));
      messagesRead = true;
      await inStage("Linking messages of converted leads", () => linkConvertedLeads(ctx));
    } catch (e) {
      if (e instanceof OutOfTime || e instanceof ApiLimitError) throw e;
      sequencesFailed = true;
      const why = e instanceof Error ? e.message : String(e);
      run.details = { ...run.details, sequences: { error: why } };
      notes.push(
        messagesRead
          ? `Sequence messages were read, but linking those of converted leads to their opportunities didn't finish; it continues from where it stopped next run (${why}).`
          : `Sequence History could not be read, so sequences aren't counted yet (${why}).`,
      );
    }
    let phonesFailed = false;
    try {
      await backfillPhones(ctx, rules.callDataAvailableFrom);
    } catch (e) {
      if (e instanceof OutOfTime || e instanceof ApiLimitError) throw e;
      phonesFailed = true;
      const why = e instanceof Error ? e.message : String(e);
      run.details = { ...run.details, phones: { error: why } };
      notes.push(`Older phone numbers could not be read, so some calls can't be matched yet (${why}).`);
    }
    if (ctx.emailsWithoutMessage) {
      run.details = { ...run.details, emailsWithoutMessage: ctx.emailsWithoutMessage };
      notes.push(
        `${ctx.emailsWithoutMessage.toLocaleString("en-US")} email ${ctx.emailsWithoutMessage === 1 ? "activity" : "activities"} had no matching email and ${ctx.emailsWithoutMessage === 1 ? "was" : "were"} left out (Connections & data → Emails decides).`,
      );
    }
    if (!phones.leads || !phones.opportunities) {
      notes.push("Phone matching is waiting for its one-time database update (supabase/migrations/20261216000001_phone_matching.sql).");
    }
    run.details = { ...run.details, apiUsage: client.apiUsage, apiCalls: client.calls };
    const status = filesFailed || phonesFailed || sequencesFailed ? "partial" : "success";
    const msg = [filesFailed ? "Up to date except quote PDFs." : "Up to date.", ...notes].join(" ");
    await finishRun(run, status, msg);
    return { status, message: msg, read: run.read, written: run.written };
  } catch (e) {
    run.details = { ...run.details, apiUsage: client.apiUsage, apiCalls: client.calls };
    if (e instanceof OutOfTime) {
      const msg = "Time limit reached; the next run continues where this one stopped.";
      await finishRun(run, "partial", msg);
      return { status: "partial", message: msg, read: run.read, written: run.written, more: true };
    }
    if (e instanceof ApiLimitError) {
      await finishRun(run, "partial", e.message);
      return { status: "partial", message: e.message, read: run.read, written: run.written };
    }
    const msg = e instanceof Error ? e.message : String(e);
    await finishRun(run, "failed", msg);
    return { status: "failed", message: msg, read: run.read, written: run.written };
  }
}

function soqlFor(obj: SalesforceObject, m: SalesforceMapping, since: Date, enabled: Set<string>): string | null {
  const from = `SystemModstamp >= ${soqlDateTime(since)}`;
  const order = "ORDER BY SystemModstamp ASC, Id ASC";
  switch (obj) {
    case "users":
      return `SELECT ${userFields().join(", ")} FROM User WHERE UserType = 'Standard' AND ${from} ${order}`;
    case "leads":
      return `SELECT ${leadFields(m).join(", ")} FROM Lead WHERE ${from} ${order}`;
    case "opportunities":
      return `SELECT ${opportunityFields(m).join(", ")} FROM Opportunity WHERE ${from} ${order}`;
    case "quotes":
      return `SELECT ${quoteFields(m).join(", ")} FROM ${m.quotes.object} WHERE ${from} ${order}`;
    case "quote_files":
      if (!enabled.has("quotes") || !m.quotes.pdfFilesAreQuotes) return null;
      return quoteFilesSoql(`${from} ${order}`);
    case "sequences":
      return null; // needs the object's description first: see syncSequences
    case "tasks": {
      // Only fetch tasks the dashboard can use.
      const kinds: string[] = [];
      // Calls from the phone system, and calls logged by hand (Log a Call).
      if (enabled.has("calls")) kinds.push(`${m.calls.directionField} != null`, `TaskSubtype = 'Call'`);
      if (enabled.has("emails")) kinds.push(`TaskSubtype = 'Email'`);
      if (enabled.has("tasks") && m.tasks.conversationTypeValues.length) {
        kinds.push(`Type IN (${m.tasks.conversationTypeValues.map(soqlString).join(", ")})`);
      }
      if (!kinds.length) return null;
      return `SELECT ${taskFields(m).join(", ")} FROM Task WHERE ${from} AND (${kinds.join(" OR ")}) ${order}`;
    }
  }
}

/**
 * PDFs linked to opportunities in the dashboard's history window. Salesforce
 * only allows reading file links through the records they're linked to.
 */
export function quoteFilesSoql(where: string): string {
  return `SELECT ${quoteFileFields().join(", ")} FROM ContentDocumentLink WHERE LinkedEntityId IN (SELECT Id FROM Opportunity WHERE CreatedDate >= ${soqlDateTime(initialWatermark())}) AND ContentDocument.FileExtension = 'pdf' AND ${where}`;
}

interface SyncContext {
  client: SalesforceClient;
  run: RunHandle;
  deadline: number;
  m: SalesforceMapping;
  tz: string;
  enabled: Set<string>;
  notes: string[];
  /** Which tables have their "phones" column yet. */
  phones: { leads: boolean; opportunities: boolean };
  /** Email tasks read this run that had no email message and were left out. */
  emailsWithoutMessage: number;
  /** Objects whose phone fields Salesforce refused this run (read without them). */
  phonesOff: Set<SalesforceObject>;
  /** Objects read this run with only the phone fields Salesforce could read: the mapping used for each. */
  phonesNarrowed: Map<SalesforceObject, SalesforceMapping>;
  /** Where a sequence message's lead owner is read (found by syncSequences). */
  sequenceOwners: SequenceOwnerPaths;
}

/** Whether a column exists yet (a later database update may not have been run). */
async function columnExists(table: string, column: string): Promise<boolean> {
  const { error } = await supabaseAdmin().from(table).select(column).limit(1);
  return !error;
}

async function phoneColumns(): Promise<SyncContext["phones"]> {
  const [leads, opportunities] = await Promise.all([columnExists("sf_leads", "phones"), columnExists("sf_opportunities", "phones")]);
  return { leads, opportunities };
}

const rowOptions = (obj: SalesforceObject, ctx: SyncContext): RowOptions => ({
  // Phones refused this run: leave the stored numbers as they are rather than blanking them.
  phones: ctx.phonesOff.has(obj) ? false : obj === "leads" ? ctx.phones.leads : obj === "opportunities" ? ctx.phones.opportunities : false,
});

const TABLE: Record<SalesforceObject, string> = {
  users: "sf_users",
  leads: "sf_leads",
  opportunities: "sf_opportunities",
  quotes: "sf_quotes",
  tasks: "activities",
  quote_files: "sf_quotes",
  sequences: "activities",
};

async function syncObject(obj: SalesforceObject, ctx: SyncContext) {
  const mark = (await getWatermark("salesforce", obj)) ?? (obj === "users" ? new Date(0) : initialWatermark());
  const soql = soqlFor(obj, ctx.m, mark, ctx.enabled);
  if (!soql) return;
  // File links can't be read with deleted records included; the nightly check removes deleted ones.
  const includeDeleted = obj !== "users" && obj !== "quote_files";
  try {
    await readInto(obj, obj, soql, includeDeleted, ctx);
  } catch (e) {
    // A phone field the dashboard's Salesforce user can't read must never stop the sync.
    if (!PHONE_OBJECTS.includes(obj) || !isFieldError(e) || ctx.phonesOff.has(obj) || ctx.phonesNarrowed.has(obj)) throw e;
    // First, keep the phone fields Salesforce says this user can read and leave out only the others.
    const kept = await readablePhoneMapping(obj, ctx.m, (name) => ctx.client.describe(name));
    if (kept) {
      const note = `Phone numbers for ${obj === "tasks" ? "calls" : obj} were read from ${kept.readable.join(", ")} only: Salesforce couldn't read ${kept.left.join(", ")} (${fieldErrorReason(e)}). Check those phone fields under Connections & data and the Salesforce user's field access.`;
      ctx.phonesNarrowed.set(obj, kept.mapping);
      ctx.notes.push(note);
      try {
        const narrowed = soqlFor(obj, kept.mapping, mark, ctx.enabled);
        if (narrowed) await readInto(obj, obj, narrowed, includeDeleted, ctx);
        return;
      } catch (e2) {
        if (!isFieldError(e2)) throw e2;
        // Still refused (the field at fault isn't one of the phone fields): read without any, as before.
        ctx.phonesNarrowed.delete(obj);
        ctx.notes.splice(ctx.notes.indexOf(note), 1);
      }
    }
    // Otherwise read the object again without phone numbers, and say so.
    ctx.phonesOff.add(obj);
    ctx.notes.push(`Phone numbers couldn't be read for ${obj === "tasks" ? "calls" : obj} (${fieldErrorReason(e)}), so those can't be matched by number. Check the phone fields under Connections & data and the Salesforce user's field access.`);
    const retry = soqlFor(obj, withoutPhones(ctx.m), mark, ctx.enabled);
    if (retry) await readInto(obj, obj, retry, includeDeleted, ctx);
  }
}

const PHONE_OBJECTS: SalesforceObject[] = ["leads", "opportunities", "tasks"];

/**
 * The part of a Salesforce field error that names the field, e.g. "No such
 * column 'Phone' on entity 'Contact'". Salesforce first repeats the query,
 * which says nothing.
 */
export function fieldErrorReason(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const named = /(No such column[^\n]*|Didn't understand relationship[^\n]*|[^\n]*is not supported[^\n]*)/i.exec(msg);
  const line = named?.[1] ?? msg.split("\n").map((x) => x.trim()).filter(Boolean).pop() ?? msg;
  return line.replace(/\s+/g, " ").trim().slice(0, 240);
}

/** Salesforce's answer when a query names a field that doesn't exist or can't be read. */
export function isFieldError(e: unknown): boolean {
  return /INVALID_FIELD|No such column|didn't understand relationship/i.test(e instanceof Error ? e.message : String(e));
}

/** Where each object's phone fields are, and how to keep only some of them. */
const PHONE_PATHS: Record<"leads" | "opportunities" | "tasks", { object: string; paths: (m: SalesforceMapping) => string[]; keep: (m: SalesforceMapping, ok: (p: string) => boolean) => SalesforceMapping }> = {
  leads: {
    object: "Lead",
    paths: (m) => m.leads.phoneFields,
    keep: (m, ok) => ({ ...m, leads: { ...m.leads, phoneFields: m.leads.phoneFields.filter(ok) } }),
  },
  opportunities: {
    object: "Opportunity",
    paths: (m) => m.opportunities.phoneFields,
    keep: (m, ok) => ({ ...m, opportunities: { ...m.opportunities, phoneFields: m.opportunities.phoneFields.filter(ok) } }),
  },
  tasks: {
    object: "Task",
    paths: (m) => [m.calls.toNumberField, m.calls.fromNumberField].filter((p): p is string => !!p),
    keep: (m, ok) => ({
      ...m,
      calls: { ...m.calls, toNumberField: m.calls.toNumberField && ok(m.calls.toNumberField) ? m.calls.toNumberField : null, fromNumberField: m.calls.fromNumberField && ok(m.calls.fromNumberField) ? m.calls.fromNumberField : null },
    }),
  },
};

/**
 * Which of these field paths on a Salesforce object the objects' descriptions
 * (which list only the fields this user can read) say can be read: a field
 * (Phone), or Link.Field through a lookup to one object (Contact.Phone,
 * checked on Contact). A path through a link to several kinds of object, or
 * one whose object can't be described, counts as not readable.
 */
export async function readablePaths(describe: (name: string) => Promise<ObjectDescribe>, objectName: string, paths: string[]): Promise<{ readable: string[]; left: string[] }> {
  const described = new Map<string, Promise<ObjectDescribe | null>>();
  const get = (name: string) => {
    const k = name.toLowerCase();
    if (!described.has(k))
      described.set(
        k,
        describe(name).catch((e) => {
          if (e instanceof ApiLimitError) throw e;
          return null;
        }),
      );
    return described.get(k)!;
  };
  const ok = async (on: string, parts: string[]): Promise<boolean> => {
    const d = await get(on);
    if (!d) return false;
    const [head, ...rest] = parts.map((x) => x.toLowerCase());
    if (!rest.length) return d.fields.some((f) => f.name.toLowerCase() === head);
    const link = d.fields.find((f) => f.relationshipName?.toLowerCase() === head);
    if (!link || link.referenceTo?.length !== 1) return false;
    return ok(link.referenceTo[0], parts.slice(1));
  };
  const readable: string[] = [];
  const left: string[] = [];
  for (const p of paths) ((await ok(objectName, p.split("."))) ? readable : left).push(p);
  return { readable, left };
}

/**
 * After Salesforce refused a phone field: the mapping with only the object's
 * readable phone fields, or null when that can't help (none readable, or
 * every one readable, so the field at fault is another).
 */
export async function readablePhoneMapping(obj: SalesforceObject, m: SalesforceMapping, describe: (name: string) => Promise<ObjectDescribe>) {
  const where = PHONE_PATHS[obj as keyof typeof PHONE_PATHS];
  if (!where) return null;
  let found: { readable: string[]; left: string[] };
  try {
    found = await readablePaths(describe, where.object, where.paths(m));
  } catch (e) {
    if (e instanceof ApiLimitError) throw e;
    return null;
  }
  if (!found.readable.length || !found.left.length) return null;
  const readable = new Set(found.readable);
  return { mapping: where.keep(m, (p) => readable.has(p)), ...found };
}

/** The mapping with every phone field left out (the sync's fallback). */
export function withoutPhones(m: SalesforceMapping): SalesforceMapping {
  return {
    ...m,
    leads: { ...m.leads, phoneFields: [] },
    opportunities: { ...m.opportunities, phoneFields: [] },
    calls: { ...m.calls, toNumberField: null, fromNumberField: null },
  };
}

/**
 * Read every page of `soql` into the object's table, saving the bookmark
 * `state` after each page and stopping (to continue next run) once the
 * run's time is up.
 */
async function readInto(obj: SalesforceObject, state: string, soql: string, includeDeleted: boolean, ctx: SyncContext) {
  const { client, run, deadline, tz, enabled, notes } = ctx;
  const m = ctx.phonesOff.has(obj) ? withoutPhones(ctx.m) : (ctx.phonesNarrowed.get(obj) ?? ctx.m);
  let read = 0;
  let written = 0;
  for await (const page of client.queryPages(soql, includeDeleted)) {
    if (!page.length) continue;
    let rows: Record<string, unknown>[];
    if (obj === "tasks") {
      const emailInfo = enabled.has("emails") ? await emailDetails(client, page, notes) : new Map<string, EmailInfo>();
      rows = page.map((r) => taskRow(r, { mapping: m, tz, enabled, emailByActivityId: emailInfo })).filter(isRow);
      // Email tasks with no email message are left out under the Emails setting; say how many,
      // because automated sequences can be logged that way and then never count as follow-up.
      if (enabled.has("emails") && m.emails.taskWithoutMessage === "ignore") {
        const skipped = page.filter((r) => String(r.TaskSubtype ?? "").toLowerCase() === "email" && r.IsDeleted !== true && !emailInfo.has(r.Id)).length;
        if (skipped) ctx.emailsWithoutMessage += skipped;
      }
      // Deleted tasks that no longer convert still need removing if imported earlier.
      const deletedIds = page.filter((r) => r.IsDeleted === true).map((r) => r.Id);
      if (deletedIds.length) await markDeleted("activities", deletedIds);
    } else if (obj === "sequences") {
      rows = earliestById(page.flatMap((r) => sequenceRows(r, m, tz, ctx.sequenceOwners)));
      // Messages on a lead that has converted belong with the opportunity it became.
      const leadIds = [...new Set(rows.filter(needsConversionLink).map((r) => String(r.lead_id)))];
      if (leadIds.length) {
        const conversions = await convertedLeads(leadIds);
        rows = rows.map((r) => linkToConversion(r, conversions));
      }
      // A message imported earlier and since cancelled (or deleted) no longer counts.
      const dropped = page.filter((r) => r.IsDeleted === true || !sequenceCounted(r, m)).map((r) => r.Id);
      if (dropped.length) await markDeleted("activities", dropped);
    } else {
      rows = page.map((r) => convert(obj, r, m, tz, rowOptions(obj, ctx))).filter(isRow);
    }
    const stamp = new Date(String(page[page.length - 1].SystemModstamp));
    written += await upsertChunks(TABLE[obj], rows.map((r) => ({ ...r, synced_at: new Date().toISOString() })));
    read += page.length;
    run.read += page.length;
    run.written += rows.length;
    if (!Number.isNaN(stamp.getTime())) await setWatermark("salesforce", state, stamp);
    if (Date.now() > deadline) {
      run.details = { ...run.details, [state]: { read, written, stoppedEarly: true } };
      throw new OutOfTime();
    }
  }
  run.details = { ...run.details, [state]: { read, written } };
}

/**
 * Fields a mapping names that the object doesn't have. A dotted name such as
 * c_sequence__r.Name is checked by its link (c_sequence__r).
 */
export function missingFields(d: ObjectDescribe, names: (string | null)[]): string[] {
  const fields = new Set(d.fields.map((f) => f.name.toLowerCase()));
  const links = new Set(d.fields.map((f) => f.relationshipName?.toLowerCase()).filter(Boolean));
  return names.filter((n): n is string => {
    if (!n) return false;
    const [head, ...rest] = n.toLowerCase().split(".");
    return rest.length ? !links.has(head) : !fields.has(head);
  });
}

/** Where a sequence message's owner is read: its own OwnerId, else its lead's (or contact's) through the link. */
export function sequenceOwnerPaths(d: ObjectDescribe, m: SalesforceMapping): SequenceOwnerPaths {
  const through = (field: string | null) => {
    if (!field) return null;
    const f = d.fields.find((x) => x.name.toLowerCase() === field.toLowerCase());
    return f?.relationshipName ? `${f.relationshipName}.OwnerId` : null;
  };
  return {
    own: d.fields.some((f) => f.name === "OwnerId") ? "OwnerId" : null,
    lead: through(m.sequences.leadField),
    contact: through(m.sequences.contactField),
  };
}

/**
 * The Sequences mapping checked against the object: a missing link, date or
 * status field stops the import (it would read wrongly); a missing optional
 * field (an extra link, the sequence or its name) is left out and reported.
 */
export function checkSequenceMapping(d: ObjectDescribe, m: SalesforceMapping): { mapping: SalesforceMapping; missing: string[]; dropped: string[] } {
  const q = m.sequences;
  const missing = missingFields(d, [q.leadField, q.dateField, q.statusField]);
  const optional = ["contactField", "opportunityField", "accountField", "sequenceField", "nameField"] as const;
  const dropped: string[] = [];
  const next = { ...q };
  for (const k of optional) {
    if (q[k] && missingFields(d, [q[k]]).length) {
      dropped.push(q[k] as string);
      next[k] = null;
    }
  }
  return { mapping: { ...m, sequences: next }, missing, dropped };
}

/** One row per id (the enrolment rows of one lead repeat), keeping the earliest. */
function earliestById(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    const id = String(r.id);
    const had = byId.get(id);
    if (!had || String(r.occurred_at) < String(had.occurred_at)) byId.set(id, r);
  }
  return [...byId.values()];
}

/** Sequence messages, from a month before call data begins (deleted ones too, to remove them). */
async function syncSequences(ctx: SyncContext, callDataFrom: string) {
  if (!ctx.enabled.has("sequences") || !ctx.m.sequences.object) return;
  const q = ctx.m.sequences;
  const d = await ctx.client.describe(q.object as string);
  const checked = checkSequenceMapping(d, ctx.m);
  if (checked.missing.length) throw new Error(`${q.object} has no field ${checked.missing.join(", ")}; check Connections & data → Sequences`);
  if (checked.dropped.length) ctx.notes.push(`Sequences: ${q.object} has no field ${checked.dropped.join(", ")}, so it was left out.`);
  ctx.m = checked.mapping;
  ctx.sequenceOwners = sequenceOwnerPaths(d, ctx.m);
  // Nothing before then is measured, so a reset (which goes back two years) starts there too.
  const start = startOfDayInTz(addDaysToKey(callDataFrom, -30), ctx.tz);
  const stored = await getWatermark("salesforce", "sequences");
  const mark = stored && stored.getTime() > start.getTime() ? stored : start;
  const soql = `SELECT ${sequenceFields(ctx.m, ctx.sequenceOwners).join(", ")} FROM ${q.object} WHERE SystemModstamp >= ${soqlDateTime(mark)} ORDER BY SystemModstamp ASC, Id ASC`;
  await readInto("sequences", "sequences", soql, true, ctx);
}

/** Converted leads among these ids, read from sf_leads (saved earlier in the run). */
async function convertedLeads(ids: string[]) {
  const db = supabaseAdmin();
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await db
      .from("sf_leads")
      .select("id, converted_opportunity_id, converted_account_id, converted_contact_id")
      .in("id", ids.slice(i, i + 150))
      .eq("is_converted", true);
    if (error) throw new Error(`Reading converted leads failed: ${error.message}`);
    rows.push(...(data ?? []));
  }
  return conversionsFrom(rows);
}

/**
 * Sequence messages saved while their lead was still a lead: once it
 * converts, link them to the opportunity it became (linkToConversion), so
 * they reach its quotes and the dashboard reads them. Goes through the leads
 * saved since the last pass (every converted lead the first time); repeating
 * it changes nothing.
 */
export async function linkConvertedLeads(ctx: Pick<SyncContext, "enabled" | "m" | "deadline" | "run">) {
  if (!ctx.enabled.has("sequences") || !ctx.m.sequences.object) return;
  const db = supabaseAdmin();
  const started = Date.now();
  const mark = await getWatermark("salesforce", "sequence_links");
  // Converted leads saved since the last pass, oldest first. Read in sync-time order (not Id order),
  // so the database walks its index on converted leads by sync time (sf_leads_converted_synced)
  // instead of looking through every lead for each page.
  const leads = await fetchAllByTime<Record<string, unknown>>("synced_at", (step, size) => {
    let q = db.from("sf_leads").select("id, converted_opportunity_id, converted_account_id, converted_contact_id, synced_at").eq("is_converted", true);
    if (mark) q = q.gte("synced_at", mark.toISOString());
    if (step && "gte" in step) q = q.gte("synced_at", step.gte);
    if (step && "gt" in step) q = q.gt("synced_at", step.gt);
    if (step && "eq" in step) {
      q = q.eq("synced_at", step.eq);
      if (step.afterId) q = q.gt("id", step.afterId);
    }
    return q.order("synced_at").order("id").limit(size);
  });
  const syncedAt = new Map(leads.map((r) => [String(r.id), String(r.synced_at)]));
  const conversions = conversionsFrom(leads);
  const ids = [...conversions.keys()].sort((a, b) => (syncedAt.get(a)! < syncedAt.get(b)! ? -1 : syncedAt.get(a)! > syncedAt.get(b)! ? 1 : a < b ? -1 : a > b ? 1 : 0));
  let linked = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const rows = await fetchAllAfterId<Record<string, unknown>>((after, size) => {
      let q = db
        .from("activities")
        .select("*")
        .eq("source", SEQUENCE_SOURCE)
        .eq("kind", "email_outbound")
        .eq("is_deleted", false)
        .in("lead_id", chunk)
        .is("opportunity_id", null)
        .is("account_id", null)
        .is("contact_id", null);
      if (after) q = q.gt("id", after);
      return q.order("id").limit(size);
    });
    const changed = rows.map((r) => linkToConversion(r, conversions)).filter((r) => !needsConversionLink(r));
    if (changed.length) linked += await upsertChunks("activities", changed.map((r) => ({ ...r, synced_at: new Date().toISOString() })));
    // Progress: every lead saved before the next group's first lead is done, so a run that stops
    // (time limit or error) continues from there instead of starting over. Repeating a lead changes nothing.
    const next = ids[i + 100];
    if (next) await setWatermark("salesforce", "sequence_links", new Date(syncedAt.get(next)!));
    if (Date.now() > ctx.deadline) {
      ctx.run.details = { ...ctx.run.details, sequence_links: { leads: ids.length, linked, stoppedEarly: true } };
      throw new OutOfTime();
    }
  }
  // A little overlap, so a lead saved while this pass began is not missed.
  await setWatermark("salesforce", "sequence_links", new Date(started - 5 * 60_000));
  ctx.run.details = { ...ctx.run.details, sequence_links: { leads: ids.length, linked } };
}

/** Bookmark of a one-off pass that has finished. */
export const PASS_DONE = new Date(Date.UTC(2999, 11, 31));

/**
 * The one-off passes that read phone numbers for records imported before
 * phone matching: calls since shortly before call data begins, the leads the
 * dashboard reads (recent or converted) and every opportunity. Each keeps its
 * own bookmark so it continues where it stopped, and is marked done once it
 * reaches the present. Lead and opportunity passes wait for their column.
 */
export function phonePasses(m: SalesforceMapping, enabled: Set<string>, phones: SyncContext["phones"], callDataFrom: string, tz: string) {
  const callsFrom = soqlDateTime(startOfDayInTz(addDaysToKey(callDataFrom, -90), tz));
  const leadsFrom = soqlDateTime(startOfDayInTz(addDaysToKey(callDataFrom, -1), tz));
  const order = "ORDER BY SystemModstamp ASC, Id ASC";
  const passes: { obj: SalesforceObject; state: string; soql: (since: Date) => string }[] = [];
  // A pass with no phone field to read would re-read records for nothing.
  if (enabled.has("calls") && (m.calls.toNumberField || m.calls.fromNumberField)) {
    passes.push({
      obj: "tasks",
      state: "phones_calls",
      soql: (since) =>
        `SELECT ${taskFields(m).join(", ")} FROM Task WHERE SystemModstamp >= ${soqlDateTime(since)} AND ${m.calls.directionField} != null AND CreatedDate >= ${callsFrom} ${order}`,
    });
  }
  if (phones.leads && enabled.has("leads") && m.leads.phoneFields.length) {
    passes.push({
      obj: "leads",
      state: "phones_leads",
      soql: (since) =>
        `SELECT ${leadFields(m).join(", ")} FROM Lead WHERE SystemModstamp >= ${soqlDateTime(since)} AND (CreatedDate >= ${leadsFrom} OR IsConverted = true) ${order}`,
    });
  }
  if (phones.opportunities && enabled.has("opportunities") && m.opportunities.phoneFields.length) {
    passes.push({
      obj: "opportunities",
      state: "phones_opportunities",
      soql: (since) => `SELECT ${opportunityFields(m).join(", ")} FROM Opportunity WHERE SystemModstamp >= ${soqlDateTime(since)} ${order}`,
    });
  }
  return passes;
}

/**
 * Calls logged by hand (Log a Call) weren't read before 16 Dec 2026: a
 * one-off pass reads them from shortly before call data begins.
 */
export function manualCallPass(m: SalesforceMapping, enabled: Set<string>, callDataFrom: string, tz: string) {
  if (!enabled.has("calls")) return null;
  const callsFrom = soqlDateTime(startOfDayInTz(addDaysToKey(callDataFrom, -90), tz));
  return {
    obj: "tasks" as SalesforceObject,
    state: "manual_calls",
    soql: (since: Date) =>
      `SELECT ${taskFields(m).join(", ")} FROM Task WHERE SystemModstamp >= ${soqlDateTime(since)} AND TaskSubtype = 'Call' AND ${m.calls.directionField} = null AND CreatedDate >= ${callsFrom} ORDER BY SystemModstamp ASC, Id ASC`,
  };
}

async function backfillPhones(ctx: SyncContext, callDataFrom: string) {
  // If the call phone fields can't be read, the catch-up reads calls without them.
  const manual = manualCallPass(ctx.phonesOff.has("tasks") ? withoutPhones(ctx.m) : (ctx.phonesNarrowed.get("tasks") ?? ctx.m), ctx.enabled, callDataFrom, ctx.tz);
  const phones = phonePasses(ctx.m, ctx.enabled, ctx.phones, callDataFrom, ctx.tz)
    .filter((p) => !ctx.phonesOff.has(p.obj)) // phone fields refused: nothing to fill in
    .flatMap((p) => {
      const narrowed = ctx.phonesNarrowed.get(p.obj);
      if (!narrowed) return [p];
      // Only some phone fields readable: fill in those under a bookmark of their own, so the full
      // pass still runs once the others can be read.
      const q = phonePasses(narrowed, ctx.enabled, ctx.phones, callDataFrom, ctx.tz).find((x) => x.obj === p.obj);
      return q ? [{ ...q, state: `${q.state}_partial` }] : [];
    });
  for (const p of manual ? [manual, ...phones] : phones) {
    const mark = await getWatermark("salesforce", p.state);
    if (mark && mark.getTime() >= PASS_DONE.getTime()) continue;
    await readInto(p.obj, p.state, p.soql(mark ?? initialWatermark()), false, ctx);
    await setWatermark("salesforce", p.state, PASS_DONE);
  }
}

function convert(obj: SalesforceObject, r: SalesforceRecord, m: SalesforceMapping, tz: string, opts: RowOptions) {
  switch (obj) {
    case "users":
      return userRow(r);
    case "leads":
      return leadRow(r, m, tz, opts);
    case "opportunities":
      return opportunityRow(r, m, tz, opts);
    case "quotes":
      return quoteRow(r, m, tz);
    case "quote_files":
      return quoteFileRow(r, tz);
    default:
      return null;
  }
}

const isRow = (r: Record<string, unknown> | null): r is Record<string, unknown> => r !== null;

async function markDeleted(table: string, ids: string[]) {
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supabaseAdmin().from(table).update({ is_deleted: true, synced_at: new Date().toISOString() }).in("id", ids.slice(i, i + 200));
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}

/** Look up whether each email task was sent or received (EmailMessage.Incoming). */
async function emailDetails(client: SalesforceClient, tasks: SalesforceRecord[], notes: string[]): Promise<Map<string, EmailInfo>> {
  const ids = tasks.filter((t) => String(t.TaskSubtype ?? "").toLowerCase() === "email").map((t) => t.Id);
  const out = new Map<string, EmailInfo>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    try {
      const recs = await client.queryAll(`SELECT ActivityId, Incoming, FromAddress FROM EmailMessage WHERE ActivityId IN (${chunk.map(soqlString).join(", ")})`);
      for (const r of recs) {
        if (r.ActivityId) out.set(String(r.ActivityId), { incoming: r.Incoming === true, fromAddress: r.FromAddress ? String(r.FromAddress) : null });
      }
    } catch (e) {
      if (e instanceof ApiLimitError) throw e;
      const note = `Email details unavailable (${e instanceof Error ? e.message : String(e)}).`;
      if (!notes.includes(note)) notes.push(note);
      break;
    }
  }
  return out;
}

/** Move watermarks back so the next runs re-read history from `since` (used by the backfill script). */
export async function resetWatermarks(since: Date, objects: SalesforceObject[] = SALESFORCE_OBJECTS) {
  for (const obj of objects) await setWatermark("salesforce", obj, since);
}
