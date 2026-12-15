import { PRODUCT_LINES } from "@/lib/config/roster";
import { normalizePhone, phonesFrom } from "@/lib/phone";
import { startOfDayInTz } from "@/lib/time/calendar";
import { readField, type SalesforceRecord } from "./soql";
import type { SalesforceMapping } from "./mapping";

/**
 * Pure conversion of Salesforce records into dashboard database rows.
 * No network or database access here, so every rule is unit-tested.
 */

type Row = Record<string, unknown>;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Parse a Salesforce date or datetime. Date-only values mean the start of that local day. */
export function parseSfDate(v: unknown, tz: string): Date | null {
  if (v === null || v === undefined || v === "") return null;
  const s = String(v);
  if (DATE_ONLY.test(s)) return startOfDayInTz(s, tz);
  // Salesforce sends "+0000"; make it ISO-8601 ("+00:00") for every runtime.
  const iso = s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function iso(d: Date | null): string | null {
  return d ? d.toISOString() : null;
}

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const lower = (xs: string[]) => new Set(xs.map((x) => x.trim().toLowerCase()));

/**
 * Match a Salesforce product line value to a dashboard product line.
 * Exact (case-insensitive) names match; other values use the admin's alias
 * table; anything else is kept as-is so it shows up in the data-quality
 * report instead of being silently guessed.
 */
export function normalizeProductLine(v: unknown, m: SalesforceMapping): string | null {
  const raw = str(v);
  if (!raw) return null;
  const direct = PRODUCT_LINES.find((p) => p.toLowerCase() === raw.toLowerCase());
  if (direct) return direct;
  for (const [from, to] of Object.entries(m.productLines.aliases)) {
    if (from.trim().toLowerCase() === raw.toLowerCase()) return to;
  }
  return raw;
}

export function isKnownProductLine(v: string | null): boolean {
  return v === null || (PRODUCT_LINES as readonly string[]).includes(v);
}

/** "Field__c" or "Field__c = Value 1, Value 2" → the field and the values that count. */
export function parseFlagField(entry: string): { field: string; values: string[] } {
  const i = entry.indexOf("=");
  if (i < 0) return { field: entry.trim(), values: [] };
  return {
    field: entry.slice(0, i).trim(),
    values: entry
      .slice(i + 1)
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean),
  };
}

/**
 * Whether any of the flag fields marks this record: a ticked checkbox or a
 * filled-in field, or, when values are listed, one of those values.
 */
export function flaggedBy(r: SalesforceRecord, entries: string[]): boolean {
  return entries.some((entry) => {
    const { field, values } = parseFlagField(entry);
    const v = readField(r, field);
    if (values.length) {
      const s = str(v);
      return s !== null && lower(values).has(s.toLowerCase());
    }
    if (typeof v === "boolean") return v;
    const s = str(v);
    return s !== null && s.toLowerCase() !== "false";
  });
}

const flagFieldNames = (entries: string[]) => entries.map((e) => parseFlagField(e).field);

// --- Object field lists (for SOQL) ---------------------------------------

const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => Boolean(x)))];

export function userFields(): string[] {
  return ["Id", "Name", "Email", "IsActive", "SystemModstamp"];
}

export function leadFields(m: SalesforceMapping): string[] {
  return uniq([
    "Id", "OwnerId", "CreatedDate", "Name", "Status", "IsConverted",
    "ConvertedOpportunityId", "ConvertedContactId", "ConvertedAccountId",
    "IsDeleted", "SystemModstamp", m.leads.productLineField, ...flagFieldNames(m.leads.threeDFields), ...m.leads.phoneFields,
  ]);
}

export function opportunityFields(m: SalesforceMapping): string[] {
  const o = m.opportunities;
  return uniq([
    "Id", "OwnerId", "Name", "AccountId", "Account.Name", "StageName", "IsClosed", "IsWon",
    "CloseDate", "CreatedDate", "IsDeleted", "SystemModstamp",
    o.amountField, o.closedAtField, o.contactField, o.productLineField, ...flagFieldNames(o.threeDFields), ...o.phoneFields,
  ]);
}

export function quoteFields(m: SalesforceMapping): string[] {
  const q = m.quotes;
  return uniq(["Id", "CreatedDate", "IsDeleted", "SystemModstamp", q.opportunityField, q.amountField, q.sentAtField, q.statusField, q.nameField]);
}

/**
 * A PDF saved on an opportunity is read through ContentDocumentLink (the
 * link between a file and a record). Salesforce gives those links Ids that
 * start with 06A in every org, which is how the dashboard tells PDF quote
 * versions apart from the quote records in the same table.
 */
export const QUOTE_FILE_ID_PREFIX = "06A";
export const isQuoteFileId = (id: string) => id.startsWith(QUOTE_FILE_ID_PREFIX);
const OPPORTUNITY_ID_PREFIX = "006";

export function quoteFileFields(): string[] {
  return ["Id", "LinkedEntityId", "ContentDocumentId", "ContentDocument.CreatedDate", "ContentDocument.FileExtension", "SystemModstamp"];
}

export function taskFields(m: SalesforceMapping): string[] {
  const c = m.calls;
  return uniq([
    "Id", "OwnerId", "CreatedById", "CreatedDate", "Subject", "Type", "TaskSubtype",
    "WhoId", "WhatId", "AccountId", "IsDeleted", "SystemModstamp",
    c.directionField, c.durationSecondsField, c.resultField, c.callKeyField, c.occurredAtField, c.toNumberField, c.fromNumberField,
  ]);
}

// --- Row builders -----------------------------------------------------------

/**
 * Options for rows whose newer columns may not exist yet: phone numbers are
 * only written once the database update that adds them has been run.
 */
export interface RowOptions {
  phones?: boolean;
}

const phoneColumn = (r: SalesforceRecord, fields: string[], opts: RowOptions) =>
  opts.phones ? { phones: phonesFrom(fields.map((f) => readField(r, f))) } : {};

export function userRow(r: SalesforceRecord): Row {
  return {
    id: r.Id,
    name: str(r.Name),
    email: str(r.Email),
    is_active: Boolean(r.IsActive),
    system_modstamp: str(r.SystemModstamp),
  };
}

export function leadRow(r: SalesforceRecord, m: SalesforceMapping, tz: string, opts: RowOptions = {}): Row | null {
  const created = parseSfDate(r.CreatedDate, tz);
  const owner = str(r.OwnerId);
  if (!created || !owner) return null;
  return {
    id: r.Id,
    owner_id: owner,
    created_at: iso(created),
    name: str(r.Name),
    product_line: normalizeProductLine(readField(r, m.leads.productLineField), m),
    status: str(r.Status),
    is_converted: Boolean(r.IsConverted),
    converted_opportunity_id: str(r.ConvertedOpportunityId),
    converted_contact_id: str(r.ConvertedContactId),
    converted_account_id: str(r.ConvertedAccountId),
    is_deleted: Boolean(r.IsDeleted),
    system_modstamp: str(r.SystemModstamp),
    // Only written once a 3-D field is chosen (the column comes with a later database update).
    ...(m.leads.threeDFields.length ? { is_3d: flaggedBy(r, m.leads.threeDFields) } : {}),
    ...phoneColumn(r, m.leads.phoneFields, opts),
  };
}

export function opportunityRow(r: SalesforceRecord, m: SalesforceMapping, tz: string, opts: RowOptions = {}): Row | null {
  const o = m.opportunities;
  const created = parseSfDate(r.CreatedDate, tz);
  const owner = str(r.OwnerId);
  if (!created || !owner) return null;
  // Stages the business counts as a sale (e.g. "Order") are won and closed
  // here even when Salesforce still has the opportunity open.
  const stage = str(r.StageName);
  const wonByStage = stage !== null && lower(o.wonStageValues).has(stage.toLowerCase());
  const isWon = Boolean(r.IsWon) || wonByStage;
  const isClosed = Boolean(r.IsClosed) || wonByStage;
  // CloseDate on an OPEN opportunity is only an expected date: never a close time.
  const closedAt = isClosed ? (parseSfDate(readField(r, o.closedAtField), tz) ?? parseSfDate(r.CloseDate, tz)) : null;
  const closeDate = str(r.CloseDate);
  return {
    id: r.Id,
    owner_id: owner,
    name: str(r.Name),
    account_id: str(r.AccountId),
    account_name: str(readField(r, "Account.Name")),
    contact_id: str(readField(r, o.contactField)),
    product_line: normalizeProductLine(readField(r, o.productLineField), m),
    stage,
    is_closed: isClosed,
    is_won: isWon,
    closed_at: iso(closedAt),
    close_date: closeDate && DATE_ONLY.test(closeDate) ? closeDate : null,
    created_at: iso(created),
    amount: num(readField(r, o.amountField)),
    is_deleted: Boolean(r.IsDeleted),
    system_modstamp: str(r.SystemModstamp),
    ...(o.threeDFields.length ? { is_3d: flaggedBy(r, o.threeDFields) } : {}),
    ...phoneColumn(r, o.phoneFields, opts),
  };
}

export function quoteRow(r: SalesforceRecord, m: SalesforceMapping, tz: string): Row | null {
  const q = m.quotes;
  const created = parseSfDate(r.CreatedDate, tz);
  const opp = str(readField(r, q.opportunityField));
  if (!created || !opp) return null;
  return {
    id: r.Id,
    opportunity_id: opp,
    created_at: iso(created),
    sent_at: iso(parseSfDate(readField(r, q.sentAtField), tz)),
    amount: num(readField(r, q.amountField)),
    status: str(readField(r, q.statusField)),
    name: str(readField(r, q.nameField)),
    is_deleted: Boolean(r.IsDeleted),
    system_modstamp: str(r.SystemModstamp),
  };
}

/** One PDF on an opportunity = one quote version sent, dated when the file was saved. */
export function quoteFileRow(r: SalesforceRecord, tz: string): Row | null {
  const opp = str(r.LinkedEntityId);
  const saved = parseSfDate(readField(r, "ContentDocument.CreatedDate"), tz);
  const ext = String(readField(r, "ContentDocument.FileExtension") ?? "").toLowerCase();
  if (!opp || !opp.startsWith(OPPORTUNITY_ID_PREFIX) || !saved || ext !== "pdf" || !isQuoteFileId(String(r.Id))) return null;
  return {
    id: r.Id,
    opportunity_id: opp,
    created_at: iso(saved),
    sent_at: null,
    amount: null,
    status: "PDF file",
    name: null,
    is_deleted: false,
    system_modstamp: str(r.SystemModstamp),
  };
}

export interface EmailInfo {
  incoming: boolean;
  fromAddress: string | null;
}

export interface TaskContext {
  mapping: SalesforceMapping;
  tz: string;
  /** Sections the admin has verified; others are not imported. */
  enabled: Set<string>;
  /** EmailMessage details by the Task (activity) id they belong to. */
  emailByActivityId: Map<string, EmailInfo>;
}

function idWithPrefix(v: unknown, prefix: string): string | null {
  const s = str(v);
  return s && s.startsWith(prefix) ? s : null;
}

/** Decide whether an email is automated (marketing, auto-reply, system). */
export function isAutomatedEmail(subject: string | null, fromAddress: string | null, m: SalesforceMapping): boolean {
  const subj = (subject ?? "").toLowerCase();
  if (m.emails.automatedSubjectContains.some((p) => p && subj.includes(p.toLowerCase()))) return true;
  const from = (fromAddress ?? "").toLowerCase();
  if (!from) return false;
  return m.emails.automatedFromAddresses.some((a) => {
    const x = a.toLowerCase();
    return x.startsWith("@") ? from.endsWith(x) : from === x;
  });
}

/** Call outcome from the mapped result field (and optional duration rule). */
export function callResult(r: SalesforceRecord, m: SalesforceMapping, durationSeconds: number | null): "connected" | "missed" | "voicemail" | "unknown" {
  const c = m.calls;
  const raw = str(readField(r, c.resultField))?.toLowerCase() ?? null;
  if (raw) {
    if (lower(c.connectedValues).has(raw)) return "connected";
    if (lower(c.voicemailValues).has(raw)) return "voicemail";
    if (lower(c.missedValues).has(raw)) return "missed";
  }
  if (c.connectedIfSecondsAtLeast !== null && durationSeconds !== null && durationSeconds >= c.connectedIfSecondsAtLeast) return "connected";
  return "unknown";
}

/**
 * A Salesforce Task → an activity row, or null when the task is not
 * something the dashboard measures (or its mapping is not verified yet).
 */
export function taskRow(r: SalesforceRecord, ctx: TaskContext): Row | null {
  const m = ctx.mapping;
  const owner = str(r.OwnerId);
  if (!owner) return null;
  const subject = str(r.Subject);
  const type = str(r.Type)?.toLowerCase() ?? null;
  const automatedUsers = lower(m.tasks.automatedUserIds);
  const byAutomation = ctx.enabled.has("tasks") && (automatedUsers.has(owner.toLowerCase()) || automatedUsers.has((str(r.CreatedById) ?? "").toLowerCase()));
  const isAdministrative = ctx.enabled.has("tasks") && type !== null && lower(m.tasks.administrativeTypeValues).has(type);

  const base = {
    id: r.Id,
    owner_id: owner,
    lead_id: idWithPrefix(r.WhoId, "00Q"),
    contact_id: idWithPrefix(r.WhoId, "003"),
    opportunity_id: idWithPrefix(r.WhatId, "006"),
    account_id: str(r.AccountId) ?? idWithPrefix(r.WhatId, "001"),
    subject,
    is_administrative: isAdministrative,
    is_deleted: Boolean(r.IsDeleted),
    system_modstamp: str(r.SystemModstamp),
    direction: null as string | null,
    result: null as string | null,
    duration_seconds: null as number | null,
    call_key: null as string | null,
    phone_number: null as string | null,
  };

  // 1. Calls: a task with a call direction value.
  const dirRaw = str(readField(r, m.calls.directionField));
  if (dirRaw) {
    if (!ctx.enabled.has("calls")) return null;
    const d = dirRaw.toLowerCase();
    const direction = lower(m.calls.inboundValues).has(d) ? "inbound" : lower(m.calls.outboundValues).has(d) ? "outbound" : null;
    if (!direction) return null; // e.g. internal calls between employees
    const occurred = parseSfDate(readField(r, m.calls.occurredAtField), ctx.tz) ?? parseSfDate(r.CreatedDate, ctx.tz);
    if (!occurred) return null;
    const duration = num(readField(r, m.calls.durationSecondsField));
    const seconds = duration === null ? null : Math.max(0, Math.round(duration));
    // The customer's end of the call: who was dialed, or who called in.
    const numberField = direction === "outbound" ? m.calls.toNumberField : m.calls.fromNumberField;
    return {
      ...base,
      source: "salesforce_task",
      kind: "call",
      occurred_at: occurred.toISOString(),
      direction,
      result: callResult(r, m, seconds),
      duration_seconds: seconds,
      call_key: str(readField(r, m.calls.callKeyField)),
      phone_number: numberField ? normalizePhone(readField(r, numberField)) : null,
      is_automated: byAutomation,
    };
  }

  const occurred = parseSfDate(r.CreatedDate, ctx.tz);
  if (!occurred) return null;

  // 2. Emails.
  if (str(r.TaskSubtype)?.toLowerCase() === "email") {
    if (!ctx.enabled.has("emails")) return null;
    const info = ctx.emailByActivityId.get(r.Id);
    let kind: "email_inbound" | "email_outbound";
    if (info) kind = info.incoming ? "email_inbound" : "email_outbound";
    else if (m.emails.taskWithoutMessage === "outbound") kind = "email_outbound";
    else return null;
    return {
      ...base,
      source: "salesforce_email",
      kind,
      occurred_at: occurred.toISOString(),
      is_automated: byAutomation || isAutomatedEmail(subject, info?.fromAddress ?? null, m),
    };
  }

  // 3. Manually logged conversations (e.g. in-person visits).
  if (ctx.enabled.has("tasks") && type !== null && lower(m.tasks.conversationTypeValues).has(type)) {
    return {
      ...base,
      source: "salesforce_task",
      kind: "conversation",
      occurred_at: occurred.toISOString(),
      is_automated: byAutomation,
    };
  }

  return null;
}
