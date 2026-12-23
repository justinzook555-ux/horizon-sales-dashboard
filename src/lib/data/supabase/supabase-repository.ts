import "server-only";
import { DEFAULT_BUSINESS_RULES, businessRulesSchema, type BusinessRules } from "@/lib/config/business-rules";
import type { MeasureKey } from "@/lib/config/metrics";
import type { Activity, Dataset, Lead, Opportunity, Quote, SaleTransaction, SalesRep } from "@/lib/domain/types";
import type { TargetRecord } from "@/lib/metrics/targets";
import { quickbooksConfigured, salesforceConfigured } from "@/lib/env";
import { SYNC_SCHEDULE, isBehindSchedule } from "@/lib/integrations/schedule";
import { fetchAll, supabaseAdmin } from "@/lib/supabase/admin";
import { createLimiter, fetchAllAfterId, fetchAllByTime, timeSlices } from "@/lib/supabase/paging";
import { TABLES, emptyTables, isDeletedRow, mergeChanged, onOrAfter, planRead, rawStore, sequenceActivityFilter, type RawTables, type Row, type TableName } from "./dataset-store";
import { addDaysToKey, startOfDayInTz } from "@/lib/time/calendar";
import { isQuoteFileId } from "@/lib/integrations/salesforce/normalize";
import type {
  AppUser,
  AuditEntry,
  DataRepository,
  IntegrationSettingKey,
  StoredValueKey,
  NewTargetInput,
  SalesforceUser,
  SourceFreshness,
  SyncRun,
  SyncSource,
  SyncStatus,
} from "../repository";
import { AWAITING_REVIEW, type ChecklistOutcome, type EventQuery, type NewTaskEvent, type RepPasscode, type StoredTask, type TaskEvent, type TaskQuery } from "../checklist-types";
import type { ActivitySummary, SummaryClaim } from "../summary-types";

// --- Action Center checklist rows ---

function taskToRow(t: StoredTask) {
  return {
    key: t.key,
    rep_id: t.repId,
    action: t.action,
    milestone: t.milestone,
    record_type: t.recordType,
    record_id: t.recordId,
    customer_name: t.customerName,
    title: t.title,
    detail: t.detail,
    due_at: t.dueAt,
    first_seen_at: t.firstSeenAt,
    state: t.state,
    verification: t.verification,
    auto_detected: t.autoDetected,
    review: t.review,
    evidence: t.evidence,
    completed_at: t.completedAt,
    completed_by: t.completedBy,
    completed_by_name: t.completedByName,
    reason: t.reason,
    explanation: t.explanation,
    snooze_until: t.snoozeUntil,
    snooze_count: t.snoozeCount,
    snooze_reason: t.snoozeReason,
    verify_note: t.verifyNote,
    snooze_acknowledged: t.snoozeAcknowledged,
    manager_note: t.managerNote,
    closed_reason: t.closedReason,
  };
}

function rowToTask(r: Row): StoredTask {
  return {
    key: String(r.key),
    repId: String(r.rep_id),
    action: String(r.action) as StoredTask["action"],
    milestone: s(r.milestone),
    recordType: String(r.record_type),
    recordId: String(r.record_id),
    customerName: String(r.customer_name),
    title: String(r.title),
    detail: String(r.detail ?? ""),
    dueAt: s(r.due_at),
    firstSeenAt: String(r.first_seen_at),
    state: String(r.state) as StoredTask["state"],
    verification: (s(r.verification) as StoredTask["verification"]) ?? null,
    autoDetected: Boolean(r.auto_detected),
    review: (s(r.review) as StoredTask["review"]) ?? null,
    evidence: (r.evidence as StoredTask["evidence"]) ?? null,
    completedAt: s(r.completed_at),
    completedBy: s(r.completed_by),
    completedByName: s(r.completed_by_name),
    reason: s(r.reason),
    explanation: s(r.explanation),
    snoozeUntil: s(r.snooze_until),
    snoozeCount: Number(r.snooze_count ?? 0),
    snoozeReason: s(r.snooze_reason),
    verifyNote: s(r.verify_note),
    snoozeAcknowledged: Number(r.snooze_acknowledged ?? 0),
    managerNote: s(r.manager_note),
    closedReason: s(r.closed_reason),
    version: Number(r.version ?? 1),
    updatedAt: String(r.updated_at),
  };
}

function rowToEvent(r: Row): TaskEvent {
  return {
    id: String(r.id),
    taskKey: String(r.task_key),
    repId: String(r.rep_id),
    at: String(r.at),
    actorId: String(r.actor_id),
    actorName: String(r.actor_name),
    actorRole: String(r.actor_role),
    type: String(r.type) as TaskEvent["type"],
    reason: s(r.reason),
    body: s(r.body),
    snoozeUntil: s(r.snooze_until),
    evidence: (r.evidence as TaskEvent["evidence"]) ?? null,
  };
}

function rowToSummary(r: Row): ActivitySummary {
  const status = String(r.status);
  return {
    activityId: String(r.activity_id),
    status: status === "done" || status === "no_text" || status === "failed" ? status : "pending",
    summary: r.summary === null || r.summary === undefined ? null : String(r.summary),
    model: r.model === null || r.model === undefined ? null : String(r.model),
    attempts: Number(r.attempts) || 0,
    updatedAt: String(r.updated_at),
  };
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Live data store backed by Supabase. Uses the service role: callers MUST
 * check the viewer's permissions before calling (see lib/services).
 */

const d = (v: unknown) => (v ? new Date(v as string) : null);
const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const s = (v: unknown) => (v === null || v === undefined ? null : String(v));

const DAY = 86_400_000;

const SOURCES: { source: SyncSource; label: string }[] = [
  { source: "salesforce", label: "Salesforce & RingCentral" },
  { source: "quickbooks", label: "QuickBooks" },
  { source: "reconcile", label: "Nightly reconciliation" },
];

/** Columns confirmed to exist (see hasColumn). */
const knownColumns = new Set<string>();

// Only the columns the dashboard reads (bookkeeping columns stay behind).
const LEAD_COLUMNS =
  "id, owner_id, created_at, name, product_line, status, is_converted, converted_opportunity_id, converted_contact_id, converted_account_id";
const OPPORTUNITY_COLUMNS =
  "id, owner_id, name, account_id, account_name, contact_id, lead_id, product_line, stage, is_closed, is_won, closed_at, created_at, amount";
const QUOTE_COLUMNS = "id, opportunity_id, created_at, sent_at, amount, status, name";
const ACTIVITY_COLUMNS =
  "id, owner_id, occurred_at, kind, source, lead_id, opportunity_id, contact_id, account_id, direction, result, duration_seconds, call_key, phone_number, is_automated, is_administrative, subject";

/** Days of activities read before the call-data start date. */
export const ACTIVITY_MARGIN_DAYS = 90;

/** A text[] column of phone numbers (absent before its database update). */
const phoneList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : []);
const laterIso = (a: string, b: string) => (Date.parse(a) >= Date.parse(b) ? a : b);
const SALES_COLUMNS = "*";

/** How one table is read into the dashboard's copy (see dataset-store.ts). */
interface TableSpec {
  table: string;
  columns: string;
  /** Null: read the whole table (QuickBooks sales, filtered by date key). */
  timeColumn: string | null;
  from: string;
  /** Extra PostgREST "or" filter for the full read. */
  extra?: string;
  /** Extra PostgREST "or" filter for reading changes (deleted rows must still come through). */
  changedExtra?: string;
  /** Months per piece of a full read (pieces are read in parallel). Default 3. */
  sliceMonths?: number;
  /**
   * The date column has no index of its own (opportunities): read in one
   * pass in Id order instead of date pieces, so the database walks the table
   * once rather than sorting it for every page.
   */
  oneIdPass?: true;
  /**
   * Read changes in saved-time order (synced_at, then id) instead of Id
   * order. In Id order, the database answered "rows saved since" for the
   * busiest table (activities) by going through the whole table, which hit
   * its time limit after syncs and left the dashboard's figures a sync
   * behind. In saved-time order it walks the activities_synced index from
   * the cutoff and reads only the rows saved since.
   */
  changesByTime?: true;
  /** The same filters as the full read, for one row. */
  keep: (r: Row) => boolean;
}

/** Database reads in flight at once while loading the dashboard's copy. */
const readLimiter = createLimiter(8);

export class SupabaseRepository implements DataRepository {
  readonly mode = "live" as const;
  private db = supabaseAdmin();

  private async audit(actor: string, action: string, detail: string) {
    await this.db.from("audit_log").insert({ actor, action, detail });
  }

  async getReps(): Promise<SalesRep[]> {
    const { data, error } = await this.db.from("sales_reps").select("*").order("name");
    if (error) throw new Error(error.message);
    return (data ?? []).map((r: Row) => ({
      id: String(r.id),
      name: String(r.name),
      email: s(r.email),
      productLines: (r.product_lines as string[]) ?? [],
      active: Boolean(r.active),
      excluded: Boolean(r.excluded),
    }));
  }

  async getRules(): Promise<BusinessRules> {
    const { data, error } = await this.db.from("business_rules").select("rules").eq("id", 1).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) {
      await this.db.from("business_rules").insert({ id: 1, rules: DEFAULT_BUSINESS_RULES, updated_by: "system (defaults)" });
      return structuredClone(DEFAULT_BUSINESS_RULES);
    }
    // Fill in any rule added since the row was saved, then validate.
    const parsed = businessRulesSchema.safeParse({ ...DEFAULT_BUSINESS_RULES, ...(data.rules as object) });
    if (!parsed.success) throw new Error(`Stored business rules are invalid: ${parsed.error.message}`);
    return parsed.data;
  }

  async getTargets(): Promise<TargetRecord[]> {
    const rows = await fetchAll<Row>((a, b) => this.db.from("metric_targets").select("*").order("effective_from").range(a, b));
    return rows.map((r) => ({
      id: String(r.id),
      measure: r.measure as MeasureKey,
      scope: r.scope as TargetRecord["scope"],
      scopeId: s(r.scope_id),
      kind: r.kind as TargetRecord["kind"],
      status: r.status as TargetRecord["status"],
      value: Number(r.value),
      effectiveFrom: String(r.effective_from),
      effectiveTo: s(r.effective_to),
      source: String(r.source),
      notes: s(r.notes),
      createdAt: String(r.created_at),
      createdBy: s(r.created_by),
    }));
  }

  /** Whether a column exists yet (a later database update may not have been run). Remembered once it does. */
  private async hasColumn(table: string, column: string): Promise<boolean> {
    const key = `${table}.${column}`;
    if (knownColumns.has(key)) return true;
    const { error } = await this.db.from(table).select(column).limit(1);
    if (error) return false;
    knownColumns.add(key);
    return true;
  }

  private async useQuickBooksForSales(): Promise<boolean> {
    return this.getIntegrationSetting("quickbooks.use_for_sales");
  }

  async getDataset(since: Date): Promise<Dataset> {
    const rules = await this.getRules();
    const wide = new Date(since.getTime() - 365 * DAY).toISOString();
    const recent = new Date(since.getTime() - 180 * DAY).toISOString();
    const db = this.db;

    // Leads only matter from the day before call data begins (speed to
    // contact and the Action Center can't judge earlier ones), plus converted
    // leads, which link quotes back to where the customer started. Reading
    // every lead since the window opened is ~170,000 rows at Horizon and made
    // pages time out.
    const leadsFrom = startOfDayInTz(addDaysToKey(rules.callDataAvailableFrom, -1), rules.timezone).toISOString();
    // Activities likewise: every measure that uses calls or emails starts at
    // the call-data date (earlier periods show N/A), so older ones are never
    // used. Two years of emails is ~200,000 rows and made every page slow.
    // The margin keeps conversations logged shortly before that date.
    const activitiesFrom = laterIso(recent, startOfDayInTz(addDaysToKey(rules.callDataAvailableFrom, -ACTIVITY_MARGIN_DAYS), rules.timezone).toISOString());
    const salesFrom = addDaysToKey(since.toISOString().slice(0, 10), -365);
    // Sequences: only enrolments and messages that can reach a quote (see sequenceActivityFilter).
    const sequences = sequenceActivityFilter(laterIso(leadsFrom, activitiesFrom));

    // The 3-D builder flag came with a later database update; read without
    // it (every record "not 3-D") until that update has been run.
    // Phone numbers likewise (they let calls with no record attached be matched).
    const [leads3d, opps3d, leadPhones, oppPhones, useQb] = await Promise.all([
      this.hasColumn("sf_leads", "is_3d"),
      this.hasColumn("sf_opportunities", "is_3d"),
      this.hasColumn("sf_leads", "phones"),
      this.hasColumn("sf_opportunities", "phones"),
      this.useQuickBooksForSales(),
    ]);
    const withColumns = (base: string, extra: [boolean, string][]) => [base, ...extra.filter(([on]) => on).map(([, c]) => c)].join(", ");

    // What each table contributes, as a database filter (full read) and as
    // the same test on one row (applying changes). Keep the two in step.
    const specs: Record<TableName, TableSpec | null> = {
      leads: {
        table: "sf_leads",
        columns: withColumns(LEAD_COLUMNS, [[leads3d, "is_3d"], [leadPhones, "phones"]]),
        timeColumn: "created_at",
        from: wide,
        extra: `created_at.gte."${leadsFrom}",is_converted.eq.true`,
        keep: (r) => !isDeletedRow(r) && onOrAfter(r, "created_at", wide) && (onOrAfter(r, "created_at", leadsFrom) || r.is_converted === true),
      },
      opportunities: {
        table: "sf_opportunities",
        columns: withColumns(OPPORTUNITY_COLUMNS, [[opps3d, "is_3d"], [oppPhones, "phones"]]),
        timeColumn: "created_at",
        from: wide,
        oneIdPass: true,
        keep: (r) => !isDeletedRow(r) && onOrAfter(r, "created_at", wide),
      },
      quotes: {
        table: "sf_quotes",
        columns: QUOTE_COLUMNS,
        timeColumn: "created_at",
        from: wide,
        keep: (r) => !isDeletedRow(r) && onOrAfter(r, "created_at", wide),
      },
      activities: {
        table: "activities",
        columns: ACTIVITY_COLUMNS,
        timeColumn: "occurred_at",
        from: activitiesFrom,
        extra: sequences.or,
        changedExtra: `is_deleted.eq.true,${sequences.or}`,
        // The busiest table: smaller pieces, read side by side.
        sliceMonths: 1,
        changesByTime: true,
        keep: (r) => !isDeletedRow(r) && onOrAfter(r, "occurred_at", activitiesFrom) && sequences.keep(r),
      },
      // QuickBooks dates have no time, so this one is read whole (it is small).
      sales: useQb
        ? {
            table: "sales_transactions",
            columns: SALES_COLUMNS,
            timeColumn: null,
            from: salesFrom,
            keep: (r) => !isDeletedRow(r) && r.rep_id !== null && r.rep_id !== undefined && String(r.txn_date) >= salesFrom,
          }
        : null,
    };
    const key = [wide, leadsFrom, activitiesFrom, salesFrom, leads3d, opps3d, leadPhones, oppPhones, useQb].join("|");

    const started = Date.now();
    const store = rawStore.get();
    const plan = planRead(store, key, started);
    let tables: RawTables;
    if (plan.kind === "full" || !store) {
      tables = emptyTables();
      await Promise.all(
        TABLES.map(async (t) => {
          const spec = specs[t];
          if (!spec) return;
          for (const r of await this.readWindow(db, spec)) tables[t].set(String(r.id), r);
        }),
      );
      rawStore.set({ key, readAt: started, fullAt: started, tables });
    } else {
      tables = store.tables;
      await Promise.all(
        TABLES.map(async (t) => {
          const spec = specs[t];
          if (!spec) return;
          mergeChanged(tables[t], await this.readChanged(db, spec, plan.since), spec.keep);
        }),
      );
      store.readAt = started;
    }

    const leadRows = [...tables.leads.values()];
    const oppRows = [...tables.opportunities.values()];
    const quoteRows = [...tables.quotes.values()];
    const actRows = [...tables.activities.values()];
    const salesRows = useQb ? [...tables.sales.values()] : null;

    const leads: Lead[] = leadRows.map((r) => ({
      id: String(r.id),
      ownerId: String(r.owner_id),
      createdAt: new Date(r.created_at as string),
      name: s(r.name) ?? "(no name)",
      productLine: s(r.product_line),
      status: s(r.status),
      isConverted: Boolean(r.is_converted),
      convertedOpportunityId: s(r.converted_opportunity_id),
      convertedContactId: s(r.converted_contact_id),
      convertedAccountId: s(r.converted_account_id),
      is3d: r.is_3d === true,
      phones: phoneList(r.phones),
    }));
    const opportunities: Opportunity[] = oppRows.map((r) => ({
      id: String(r.id),
      ownerId: String(r.owner_id),
      name: s(r.name) ?? "(no name)",
      accountId: s(r.account_id),
      accountName: s(r.account_name),
      contactId: s(r.contact_id),
      leadId: s(r.lead_id),
      productLine: s(r.product_line),
      stage: s(r.stage) ?? "",
      is3d: r.is_3d === true,
      isClosed: Boolean(r.is_closed),
      isWon: Boolean(r.is_won),
      closedAt: d(r.closed_at),
      createdAt: new Date(r.created_at as string),
      amount: n(r.amount),
      phones: phoneList(r.phones),
    }));
    // Salesforce records the conversion on the Lead; copy it onto the opportunity
    // so calls made while it was still a lead count toward its quote.
    const oppById = new Map(opportunities.map((o) => [o.id, o]));
    for (const l of leads) {
      const o = l.convertedOpportunityId ? oppById.get(l.convertedOpportunityId) : undefined;
      if (o && !o.leadId) o.leadId = l.id;
    }
    const quotes: Quote[] = quoteRows.map((r) => ({
      id: String(r.id),
      opportunityId: String(r.opportunity_id),
      createdAt: new Date(r.created_at as string),
      sentAt: d(r.sent_at),
      amount: n(r.amount),
      status: s(r.status),
      name: s(r.name),
      isFile: isQuoteFileId(String(r.id)),
    }));
    const activities: Activity[] = actRows.map((r) => ({
      id: String(r.id),
      ownerId: String(r.owner_id),
      occurredAt: new Date(r.occurred_at as string),
      kind: r.kind as Activity["kind"],
      source: r.source as Activity["source"],
      leadId: s(r.lead_id),
      opportunityId: s(r.opportunity_id),
      contactId: s(r.contact_id),
      accountId: s(r.account_id),
      direction: (r.direction as Activity["direction"]) ?? null,
      result: (r.result as Activity["result"]) ?? null,
      durationSeconds: n(r.duration_seconds),
      callKey: s(r.call_key),
      phoneNumber: s(r.phone_number),
      isAutomated: Boolean(r.is_automated),
      isAdministrative: Boolean(r.is_administrative),
      subject: s(r.subject),
    }));

    let sales: SaleTransaction[];
    let salesSource: Dataset["salesSource"];
    if (salesRows) {
      sales = salesRows.map((r) => ({
        id: String(r.id),
        repId: String(r.rep_id),
        dealKey: String(r.deal_key),
        // QuickBooks dates have no time: treat as the start of that local day.
        date: startOfDayInTz(String(r.txn_date), rules.timezone),
        amount: Number(r.amount),
        customerName: s(r.customer_name),
        productLine: s(r.product_line),
        opportunityId: s(r.opportunity_id),
      }));
      salesSource = "quickbooks";
    } else {
      // Provisional: Salesforce closed-won opportunities.
      sales = opportunities
        .filter((o) => o.isWon && o.closedAt && o.amount !== null)
        .map((o) => ({
          id: `sf:${o.id}`,
          repId: o.ownerId,
          dealKey: o.id,
          date: o.closedAt as Date,
          amount: o.amount as number,
          customerName: o.accountName ?? o.name,
          productLine: o.productLine,
          opportunityId: o.id,
        }));
      salesSource = "salesforce_provisional";
    }

    return { leads, opportunities, quotes, activities, sales, salesSource, isDemo: false };
  }

  /** Every row of a table inside its window (a full read), several three-month pieces at a time. */
  private async readWindow(db: ReturnType<typeof supabaseAdmin>, spec: TableSpec): Promise<Row[]> {
    if (!spec.timeColumn) {
      return fetchAllAfterId<Row>((after, size) => {
        let q = db.from(spec.table).select(spec.columns).eq("is_deleted", false).not("rep_id", "is", null).gte("txn_date", spec.from);
        if (after) q = q.gt("id", after);
        return q.order("id").limit(size).returns<Row[]>();
      });
    }
    const timeColumn = spec.timeColumn;
    if (spec.oneIdPass) {
      return readLimiter(() =>
        fetchAllAfterId<Row>((after, size) => {
          let q = db.from(spec.table).select(spec.columns).eq("is_deleted", false).gte(timeColumn, spec.from);
          if (spec.extra) q = q.or(spec.extra);
          if (after) q = q.gt("id", after);
          return q.order("id").limit(size).returns<Row[]>();
        }),
      );
    }
    // In date order, so each page is a short step along the date index
    // (see fetchAllByTime); Id order made pages time out at Horizon.
    const parts = await Promise.all(
      timeSlices(spec.from, spec.sliceMonths ?? 3).map((slice) =>
        readLimiter(() =>
          fetchAllByTime<Row>(timeColumn, (step, size) => {
            let q = db.from(spec.table).select(spec.columns).eq("is_deleted", false).gte(timeColumn, slice.from);
            if (slice.to) q = q.lt(timeColumn, slice.to);
            if (spec.extra) q = q.or(spec.extra);
            if (step && "gte" in step) q = q.gte(timeColumn, step.gte);
            if (step && "gt" in step) q = q.gt(timeColumn, step.gt);
            if (step && "eq" in step) {
              q = q.eq(timeColumn, step.eq);
              if (step.afterId) q = q.gt("id", step.afterId);
            }
            return q.order(timeColumn).order("id").limit(size).returns<Row[]>();
          }),
        ),
      ),
    );
    return parts.flat();
  }

  /** Rows saved since `sinceIso`, deleted ones included (so they can be dropped). */
  private async readChanged(db: ReturnType<typeof supabaseAdmin>, spec: TableSpec, sinceIso: string): Promise<Row[]> {
    const columns = spec.columns === "*" ? "*" : `${spec.columns}, is_deleted`;
    if (spec.changesByTime) {
      // Paging by saved time needs that column; it is dropped again so the
      // rows kept are the same as before.
      const extraTime = columns !== "*" && !columns.split(",").some((c) => c.trim() === "synced_at");
      const rows = await readLimiter(() =>
        fetchAllByTime<Row>("synced_at", (step, size) => {
          let q = db.from(spec.table).select(extraTime ? `${columns}, synced_at` : columns).gte("synced_at", sinceIso);
          if (spec.changedExtra) q = q.or(spec.changedExtra);
          if (step && "gte" in step) q = q.gte("synced_at", step.gte);
          if (step && "gt" in step) q = q.gt("synced_at", step.gt);
          if (step && "eq" in step) {
            q = q.eq("synced_at", step.eq);
            if (step.afterId) q = q.gt("id", step.afterId);
          }
          return q.order("synced_at").order("id").limit(size).returns<Row[]>();
        }),
      );
      if (extraTime) for (const r of rows) delete r.synced_at;
      return rows;
    }
    return readLimiter(() =>
      fetchAllAfterId<Row>((after, size) => {
        let q = db.from(spec.table).select(columns).gte("synced_at", sinceIso);
        if (spec.changedExtra) q = q.or(spec.changedExtra);
        if (after) q = q.gt("id", after);
        return q.order("id").limit(size).returns<Row[]>();
      }),
    );
  }

  async getSyncStatus(): Promise<SyncStatus> {
    const now = Date.now();
    const sources: SourceFreshness[] = [];
    let lastSuccess: string | null = null;
    const latest = await Promise.all(
      SOURCES.map((src) =>
        Promise.all([
          this.db.from("sync_runs").select("finished_at").eq("source", src.source).eq("status", "success").order("finished_at", { ascending: false }).limit(1).maybeSingle(),
          this.db.from("sync_runs").select("status, started_at, message").eq("source", src.source).order("started_at", { ascending: false }).limit(1).maybeSingle(),
        ]),
      ),
    );
    SOURCES.forEach((src, i) => {
      const [{ data: okRow }, { data: lastRow }] = latest[i];
      const lastSuccessAt = (okRow?.finished_at as string | undefined) ?? null;
      const lastStatus = (lastRow?.status as SyncRun["status"] | undefined) ?? null;
      let state: SourceFreshness["state"];
      if ((src.source === "salesforce" && !salesforceConfigured()) || (src.source === "quickbooks" && !quickbooksConfigured())) state = "not_configured";
      else if (!lastRow) state = "never";
      else if (lastStatus === "failed" || lastStatus === "blocked") state = "failing";
      else if (isBehindSchedule(SYNC_SCHEDULE[src.source], lastSuccessAt, new Date(now))) state = "stale";
      else state = "fresh";
      if (lastSuccessAt && (!lastSuccess || lastSuccessAt > lastSuccess) && src.source !== "reconcile") lastSuccess = lastSuccessAt;
      sources.push({
        source: src.source,
        label: src.label,
        lastSuccessAt,
        lastAttemptAt: (lastRow?.started_at as string | undefined) ?? null,
        lastStatus,
        schedule: SYNC_SCHEDULE[src.source].label,
        state,
        message: (lastRow?.message as string | undefined) ?? null,
      });
    });
    return {
      sources,
      lastSuccessfulSync: lastSuccess,
      anyStale: sources.some((x) => x.source !== "reconcile" && (x.state === "stale" || x.state === "failing")),
    };
  }

  async getSyncRuns(limit: number): Promise<SyncRun[]> {
    const { data, error } = await this.db.from("sync_runs").select("*").order("started_at", { ascending: false }).limit(limit);
    if (error) throw new Error(error.message);
    return (data ?? []).map((r: Row) => ({
      id: String(r.id),
      source: r.source as SyncSource,
      job: String(r.job),
      status: r.status as SyncRun["status"],
      startedAt: String(r.started_at),
      finishedAt: s(r.finished_at),
      recordsRead: Number(r.records_read),
      recordsWritten: Number(r.records_written),
      message: s(r.message),
    }));
  }

  async getAuditLog(limit: number): Promise<AuditEntry[]> {
    const { data } = await this.db.from("audit_log").select("*").order("at", { ascending: false }).limit(limit);
    return (data ?? []).map((r: Row) => ({ at: String(r.at), actor: String(r.actor), action: String(r.action), detail: String(r.detail) }));
  }

  async listSalesforceUsers(): Promise<SalesforceUser[]> {
    const rows = await fetchAll<Row>((a, b) => this.db.from("sf_users").select("*").order("name").range(a, b));
    return rows.map((r) => ({ id: String(r.id), name: s(r.name) ?? String(r.id), email: s(r.email), active: Boolean(r.is_active) }));
  }

  async listUsers(): Promise<AppUser[]> {
    const { data, error } = await this.db.from("app_users").select("*").order("name");
    if (error) throw new Error(error.message);
    return (data ?? []).map((r: Row) => ({
      id: String(r.id),
      email: String(r.email),
      name: String(r.name),
      role: r.role as AppUser["role"],
      repId: s(r.rep_id),
      active: Boolean(r.active),
    }));
  }

  async saveRep(rep: SalesRep, actor: string) {
    const { error } = await this.db.from("sales_reps").upsert({
      id: rep.id,
      name: rep.name,
      email: rep.email ?? null,
      product_lines: rep.productLines,
      active: rep.active,
      excluded: rep.excluded,
    });
    if (error) throw new Error(error.message);
    await this.audit(actor, "save_rep", `${rep.name} (${rep.id}): ${rep.productLines.join(", ")}; ${rep.active ? "active" : "inactive"}${rep.excluded ? "; excluded" : ""}`);
  }

  async deleteRep(repId: string, actor: string) {
    const { error } = await this.db.from("sales_reps").delete().eq("id", repId);
    if (error) throw new Error(error.message);
    await this.audit(actor, "remove_rep", repId);
  }

  async saveRules(rules: BusinessRules, actor: string) {
    const parsed = businessRulesSchema.parse(rules);
    const { error } = await this.db.from("business_rules").upsert({ id: 1, rules: parsed, updated_at: new Date().toISOString(), updated_by: actor });
    if (error) throw new Error(error.message);
    await this.audit(actor, "update_rules", "Business rules updated");
  }

  async addTarget(input: NewTargetInput, actor: string) {
    const dayBefore = addDaysToKey(input.effectiveFrom, -1);
    // End any record of the same kind still in effect on the new start date.
    let q = this.db
      .from("metric_targets")
      .select("id, effective_from, effective_to")
      .eq("measure", input.measure)
      .eq("scope", input.scope)
      .eq("kind", input.kind)
      .or(`effective_to.is.null,effective_to.gte.${input.effectiveFrom}`);
    q = input.scopeId === null ? q.is("scope_id", null) : q.eq("scope_id", input.scopeId);
    const { data: open, error: e1 } = await q;
    if (e1) throw new Error(e1.message);
    for (const row of open ?? []) {
      const end = dayBefore < (row.effective_from as string) ? (row.effective_from as string) : dayBefore;
      const { error } = await this.db.from("metric_targets").update({ effective_to: end }).eq("id", row.id);
      if (error) throw new Error(error.message);
    }
    const { error } = await this.db.from("metric_targets").insert({
      measure: input.measure,
      scope: input.scope,
      scope_id: input.scopeId,
      kind: input.kind,
      status: input.status,
      value: input.value,
      effective_from: input.effectiveFrom,
      source: input.source,
      notes: input.notes,
      created_by: actor,
    });
    if (error) throw new Error(error.message);
    await this.audit(actor, "add_target", `${input.kind} ${input.measure} (${input.scope}${input.scopeId ? `: ${input.scopeId}` : ""}) = ${input.value}, ${input.status}, from ${input.effectiveFrom}`);
  }

  async endTarget(id: string, effectiveTo: string, actor: string) {
    const { error } = await this.db.from("metric_targets").update({ effective_to: effectiveTo }).eq("id", id);
    if (error) throw new Error(error.message);
    await this.audit(actor, "end_target", `${id} ended ${effectiveTo}`);
  }

  async getIntegrationSetting(key: IntegrationSettingKey): Promise<boolean> {
    const { data } = await this.db.from("integration_settings").select("value").eq("key", key).maybeSingle();
    return data?.value === true;
  }

  async setIntegrationSetting(key: IntegrationSettingKey, value: boolean, actor: string) {
    const { error } = await this.db.from("integration_settings").upsert({ key, value, updated_at: new Date().toISOString(), updated_by: actor });
    if (error) throw new Error(error.message);
    await this.audit(actor, "integration_setting", `${key} = ${value}`);
  }

  async getStoredValue(key: StoredValueKey): Promise<unknown> {
    const { data, error } = await this.db.from("integration_settings").select("value").eq("key", key).maybeSingle();
    if (error) throw new Error(error.message);
    return data?.value ?? null;
  }

  async setStoredValue(key: StoredValueKey, value: unknown, actor: string, opts: { audit?: boolean } = {}) {
    const { error } = await this.db.from("integration_settings").upsert({ key, value, updated_at: new Date().toISOString(), updated_by: actor });
    if (error) throw new Error(error.message);
    if (opts.audit !== false) await this.audit(actor, "stored_value", key);
  }

  // One row per job in sync_state (source "job"); the claim is a single
  // conditional UPDATE, so when several servers ask at once only one wins.
  async claimJob(name: string, now: Date, holdMinutes: number): Promise<boolean> {
    const key = { source: "job", object: name };
    const created = await this.db.from("sync_state").upsert({ ...key, watermark: new Date(0).toISOString() }, { onConflict: "source,object", ignoreDuplicates: true });
    if (created.error) throw new Error(created.error.message);
    const before = new Date(now.getTime() - holdMinutes * 60_000).toISOString();
    const { data, error } = await this.db
      .from("sync_state")
      .update({ watermark: now.toISOString(), updated_at: now.toISOString() })
      .eq("source", key.source)
      .eq("object", key.object)
      .lt("watermark", before)
      .select("object");
    if (error) throw new Error(error.message);
    return Boolean(data && data.length > 0);
  }

  async releaseJob(name: string) {
    const { error } = await this.db.from("sync_state").update({ watermark: new Date(0).toISOString() }).eq("source", "job").eq("object", name);
    if (error) throw new Error(error.message);
  }

  // --- Action Center checklist ---
  async getChecklistTasks(q: TaskQuery): Promise<StoredTask[]> {
    const build = () => {
      let query = this.db.from("action_tasks").select("*");
      if (q.repId) query = query.eq("rep_id", q.repId);
      if (q.active) query = query.or("state.in.(open,snoozed,reopened,clarification),review.in.(pending,pending_sync,clarified)");
      if (q.completedFrom) query = query.gte("completed_at", q.completedFrom);
      if (q.completedTo) query = query.lte("completed_at", q.completedTo);
      return query;
    };
    if (q.keys) {
      // A few reads at a time rather than one after another: each is a round trip.
      const parts = chunks(q.keys, 100);
      const out: StoredTask[][] = new Array(parts.length);
      let next = 0;
      const worker = async () => {
        while (next < parts.length) {
          const i = next++;
          const { data, error } = await build().in("key", parts[i]);
          if (error) throw new Error(error.message);
          out[i] = (data ?? []).map(rowToTask);
        }
      };
      await Promise.all(Array.from({ length: Math.min(6, parts.length) }, worker));
      return out.flat();
    }
    const rows = await fetchAll<Row>((a, b) => build().order("key").range(a, b));
    return rows.map(rowToTask);
  }

  async countChecklistReview(flagAt: number): Promise<number> {
    const [awaiting, flagged] = await Promise.all([
      this.db.from("action_tasks").select("key", { count: "exact", head: true }).eq("state", "done").in("review", AWAITING_REVIEW),
      this.db.from("action_tasks").select("snooze_count, snooze_acknowledged").gte("snooze_count", flagAt).not("state", "in", "(done,closed)"),
    ]);
    if (awaiting.error) throw new Error(awaiting.error.message);
    if (flagged.error) throw new Error(flagged.error.message);
    const unseen = (flagged.data ?? []).filter((r) => Number(r.snooze_count ?? 0) > Number(r.snooze_acknowledged ?? 0)).length;
    return (awaiting.count ?? 0) + unseen;
  }

  async getChecklistOutcomes(since: Date): Promise<ChecklistOutcome[]> {
    const cols = "key, rep_id, action, record_type, record_id, due_at, first_seen_at, state, verification, review, snooze_until, closed_reason, evidence_kind:evidence->>kind, completed_at, updated_at";
    const from = since.toISOString();
    const rows = await fetchAll<Row>((a, b) =>
      this.db.from("action_tasks").select(cols).or(`due_at.gte.${from},first_seen_at.gte.${from}`).order("key").range(a, b),
    );
    return rows.map((r) => ({
      key: String(r.key),
      repId: String(r.rep_id),
      action: String(r.action) as ChecklistOutcome["action"],
      recordType: String(r.record_type),
      recordId: String(r.record_id),
      dueAt: s(r.due_at),
      firstSeenAt: String(r.first_seen_at),
      state: String(r.state) as ChecklistOutcome["state"],
      verification: (s(r.verification) as ChecklistOutcome["verification"]) ?? null,
      review: (s(r.review) as ChecklistOutcome["review"]) ?? null,
      snoozeUntil: s(r.snooze_until),
      closedReason: s(r.closed_reason),
      evidenceKind: s(r.evidence_kind),
      completedAt: s(r.completed_at),
      // A closed item isn't changed again, so its last change is when it came off the list.
      closedAt: String(r.state) === "closed" ? s(r.updated_at) : null,
    }));
  }

  async insertChecklistTasks(rows: StoredTask[]) {
    for (const part of chunks(rows, 500)) {
      const { error } = await this.db.from("action_tasks").upsert(part.map(taskToRow), { onConflict: "key", ignoreDuplicates: true });
      if (error) throw new Error(error.message);
    }
  }

  async updateChecklistTask(row: StoredTask, expectedVersion: number) {
    const { data, error } = await this.db
      .from("action_tasks")
      .update({ ...taskToRow(row), version: expectedVersion + 1, updated_at: new Date().toISOString() })
      .eq("key", row.key)
      .eq("version", expectedVersion)
      .select("key");
    if (error) throw new Error(error.message);
    return (data ?? []).length === 1;
  }

  async addChecklistEvents(events: NewTaskEvent[]) {
    for (const part of chunks(events, 500)) {
      const { error } = await this.db.from("action_task_events").insert(
        part.map((e) => ({
          task_key: e.taskKey,
          rep_id: e.repId,
          ...(e.at ? { at: e.at } : {}),
          actor_id: e.actorId,
          actor_name: e.actorName,
          actor_role: e.actorRole,
          type: e.type,
          reason: e.reason,
          body: e.body,
          snooze_until: e.snoozeUntil,
          evidence: e.evidence,
        })),
      );
      if (error) throw new Error(error.message);
    }
  }

  async getChecklistEvents(q: EventQuery): Promise<TaskEvent[]> {
    let query = this.db.from("action_task_events").select("*");
    if (q.from) query = query.gte("at", q.from);
    if (q.to) query = query.lte("at", q.to);
    if (q.repId) query = query.eq("rep_id", q.repId);
    if (q.taskKey) query = query.eq("task_key", q.taskKey);
    const { data, error } = await query.order("at", { ascending: false }).order("id", { ascending: false }).limit(q.limit);
    if (error) throw new Error(error.message);
    return (data ?? []).map(rowToEvent);
  }

  // --- Personal passcodes ---
  async getRepPasscodes(): Promise<RepPasscode[]> {
    const { data, error } = await this.db.from("rep_passcodes").select("*");
    if (error) throw new Error(error.message);
    return (data ?? []).map((r: Row) => ({
      repId: String(r.rep_id),
      salt: String(r.salt),
      hash: String(r.hash),
      version: Number(r.version),
      setAt: String(r.set_at),
      setBy: String(r.set_by),
    }));
  }

  async signInTry(delta: 1 | -1): Promise<number> {
    const { data, error } = await this.db.rpc("sign_in_try", { delta });
    if (error) throw new Error(error.message);
    const n = Number(data);
    if (!Number.isFinite(n)) throw new Error("Sign-in guard isn't set up.");
    return n;
  }

  // --- Last-email summaries ---
  async getActivitySummaries(ids: string[]): Promise<ActivitySummary[]> {
    const out: ActivitySummary[] = [];
    for (const part of chunks([...new Set(ids)], 100)) {
      const { data, error } = await this.db.from("activity_summaries").select("*").in("activity_id", part);
      if (error) throw new Error(error.message);
      out.push(...(data ?? []).map(rowToSummary));
    }
    return out;
  }

  async claimActivitySummaries(ids: string[], retryBefore: Date, maxAttempts: number): Promise<SummaryClaim[]> {
    const now = new Date().toISOString();
    const claimed: SummaryClaim[] = [];
    for (const part of chunks([...new Set(ids)], 100)) {
      // New ones: the insert only succeeds for ids nobody has stored yet.
      const fresh = await this.db
        .from("activity_summaries")
        .upsert(part.map((id) => ({ activity_id: id, status: "pending", attempts: 0, updated_at: now })), { onConflict: "activity_id", ignoreDuplicates: true })
        .select("activity_id");
      if (fresh.error) throw new Error(fresh.error.message);
      const got = new Set((fresh.data ?? []).map((r) => String(r.activity_id)));
      for (const id of got) claimed.push({ activityId: id, attempts: 0 });
      // Failed or stuck ones, due another try. The condition is checked again
      // by the database as each row is changed, so only one caller wins it.
      const rest = part.filter((id) => !got.has(id));
      if (!rest.length) continue;
      const before = retryBefore.toISOString();
      const retry = await this.db
        .from("activity_summaries")
        .update({ status: "pending", updated_at: now })
        .in("activity_id", rest)
        .in("status", ["failed", "pending"])
        .lt("updated_at", before)
        .lt("attempts", maxAttempts)
        .select("activity_id, attempts");
      if (retry.error) throw new Error(retry.error.message);
      for (const r of retry.data ?? []) claimed.push({ activityId: String(r.activity_id), attempts: Number(r.attempts) || 0 });
    }
    return claimed;
  }

  async saveActivitySummaries(rows: ActivitySummary[]) {
    for (const part of chunks(rows, 100)) {
      const { error } = await this.db.from("activity_summaries").upsert(
        part.map((r) => ({ activity_id: r.activityId, status: r.status, summary: r.summary, model: r.model, attempts: r.attempts, updated_at: r.updatedAt })),
        { onConflict: "activity_id" },
      );
      if (error) throw new Error(error.message);
    }
  }

  async setRepPasscode(p: RepPasscode, actor: string) {
    const { error } = await this.db
      .from("rep_passcodes")
      .upsert({ rep_id: p.repId, salt: p.salt, hash: p.hash, version: p.version, set_at: p.setAt, set_by: p.setBy });
    if (error) throw new Error(error.message);
    await this.audit(actor, "set_rep_passcode", p.repId);
  }

  async removeRepPasscode(repId: string, actor: string) {
    const { error } = await this.db.from("rep_passcodes").delete().eq("rep_id", repId);
    if (error) throw new Error(error.message);
    await this.audit(actor, "remove_rep_passcode", repId);
  }
}
