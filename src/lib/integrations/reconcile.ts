import "server-only";
import { getRepository } from "@/lib/data";
import type { DataCompleteness } from "@/lib/data/repository";
import { quickbooksConfigured, salesforceConfigured } from "@/lib/env";
import { fetchAll, supabaseAdmin } from "@/lib/supabase/admin";
import { addDaysToKey, calendarFromRules, dateKeyInTz, isBusinessDay, startOfDayInTz } from "@/lib/time/calendar";
import { num, pct } from "@/lib/format";
import { acquireJob, finishRun, getWatermark, loadQuickBooksMapping, loadSalesforceMapping, setWatermark, startRun } from "./store";
import { SalesforceClient, soqlDateTime, soqlString } from "./salesforce/client";
import { enabledSections, type SalesforceMapping } from "./salesforce/mapping";
import { QUOTE_FILE_ID_PREFIX, SEQUENCE_SOURCE, isKnownProductLine } from "./salesforce/normalize";
import { quickBooksMappingProblems } from "./quickbooks/mapping";
import { connectionStatus } from "./quickbooks/client";
import { quoteFilesSoql, type SyncResult } from "./salesforce/sync";
import { MAX_CHECKED, checkMissingRecords, checkedSentence, summarizeCheck, type CheckedObject, type CheckedSummary } from "./missing-records";

/**
 * Nightly reconciliation and data-quality report.
 *
 * 1. For the last 90 days, compares Salesforce record ids with the
 *    dashboard's copy. Records deleted in Salesforce (including ones purged
 *    from the recycle bin, which the incremental sync cannot see) are
 *    removed; records missing from the dashboard make the next sync re-read
 *    that object from 90 days back. Each missing record is first looked up
 *    again and put through the sync's own rules (missing-records.ts), and
 *    the report says which were left out on purpose, added after the last
 *    sync, or truly missing.
 * 2. Measures completeness: call outcome coverage, duplicates, product line
 *    matches, days with no call data, unmatched QuickBooks reps, etc.
 * 3. Saves the result in data_quality_reports (shown in Settings).
 */

type Row = Record<string, unknown>;
const DAY = 86_400_000;
const WINDOW_DAYS = 90;

export interface QualityReport {
  generatedAt: string;
  checks: DataCompleteness[];
  salesforce: Record<string, SalesforceComparison> | null;
  unmatchedProductLines: { value: string; count: number }[];
  unmappedQuickBooksReps: { key: string; transactions: number; amount: number }[];
  callGapDays: string[];
  notes: string[];
}

/** One object's comparison. `checked` and `checkFailed` are absent on reports before 24 Dec 2026 and for quote PDFs. */
export interface SalesforceComparison {
  inSalesforce: number;
  inDashboard: number;
  /** Salesforce records of the window the dashboard has no copy of, before the one-by-one check. */
  missing: number;
  removed: number;
  /** What the missing records turned out to be (missing-records.ts). */
  checked?: CheckedSummary;
  /** Why they couldn't be checked one by one (then all count as missing). */
  checkFailed?: string;
}

const CHECKED_OBJECTS: readonly string[] = ["leads", "opportunities", "quotes", "tasks"] satisfies CheckedObject[];

export async function runReconcile(): Promise<SyncResult> {
  if (!(await acquireJob("reconcile"))) return { status: "skipped", message: "Reconciliation is already running.", read: 0, written: 0, busy: true };
  const run = await startRun("reconcile", "nightly");
  const notes: string[] = [];
  try {
    const sfMapping = await loadSalesforceMapping();
    let sfResult: QualityReport["salesforce"] = null;
    if (salesforceConfigured()) {
      try {
        sfResult = await reconcileSalesforce(sfMapping, notes);
        for (const v of Object.values(sfResult)) {
          run.read += v.inSalesforce;
          run.written += v.removed;
        }
      } catch (e) {
        notes.push(`Salesforce comparison failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else {
      notes.push("Salesforce is not connected, so records could not be compared.");
    }
    const report = await buildQualityReport(sfMapping, sfResult, notes);
    await supabaseAdmin().from("data_quality_reports").insert({ report });
    run.details = { checks: report.checks.length, failing: report.checks.filter((c) => !c.ok).length };
    const failing = report.checks.filter((c) => !c.ok).length;
    const msg = failing ? `${failing} data-quality check${failing === 1 ? "" : "s"} need attention.` : "All data-quality checks passed.";
    const status = notes.some((n) => n.includes("failed")) ? "partial" : "success";
    await finishRun(run, status, [msg, ...notes].join(" "));
    return { status, message: msg, read: run.read, written: run.written };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await finishRun(run, "failed", msg);
    return { status: "failed", message: msg, read: run.read, written: run.written };
  }
}

/**
 * Where the sync should restart from when records are missing: never later
 * than its current bookmark. Moving it forward would skip everything between
 * the two dates (for example older history while a first import is still
 * under way). No bookmark means the next sync starts from its first-import
 * date, which is earlier still. Null means leave it as it is.
 */
export function rewoundWatermark(current: Date | null, since: Date): Date | null {
  return current === null || current.getTime() <= since.getTime() ? null : since;
}

async function reconcileSalesforce(m: SalesforceMapping, notes: string[]) {
  const enabled = enabledSections(m);
  const client = new SalesforceClient();
  const since = new Date(Date.now() - WINDOW_DAYS * DAY);
  const out: NonNullable<QualityReport["salesforce"]> = {};
  const db = supabaseAdmin();
  const tz = (await getRepository().getRules()).timezone;

  // sf_quotes holds both quote records and quote PDFs (Ids starting 06A):
  // each is compared only with its own kind. A failure reading the PDFs is
  // reported without stopping the other checks.
  // Sequence messages share the activities table with tasks but are not Tasks:
  // they are left out of the task comparison (else they'd look deleted).
  // Messages deleted or cancelled in Salesforce are removed by the sync itself.
  const targets: { obj: string; table: string; soql: string | null; dbFilter: string; files?: boolean; optional?: boolean; notSource?: string }[] = [
    { obj: "leads", table: "sf_leads", soql: enabled.has("leads") ? `SELECT Id FROM Lead WHERE CreatedDate >= ${soqlDateTime(since)}` : null, dbFilter: "created_at" },
    { obj: "opportunities", table: "sf_opportunities", soql: enabled.has("opportunities") ? `SELECT Id FROM Opportunity WHERE CreatedDate >= ${soqlDateTime(since)}` : null, dbFilter: "created_at" },
    { obj: "quotes", table: "sf_quotes", soql: enabled.has("quotes") ? `SELECT Id FROM ${m.quotes.object} WHERE CreatedDate >= ${soqlDateTime(since)}` : null, dbFilter: "created_at", files: false },
    {
      obj: "quote_files",
      table: "sf_quotes",
      soql: enabled.has("quotes") && m.quotes.pdfFilesAreQuotes ? quoteFilesSoql(`ContentDocument.CreatedDate >= ${soqlDateTime(since)}`) : null,
      dbFilter: "created_at",
      files: true,
      optional: true,
    },
  ];
  const kinds: string[] = [];
  if (enabled.has("calls")) kinds.push(`${m.calls.directionField} != null`, `TaskSubtype = 'Call'`);
  if (enabled.has("emails")) kinds.push(`TaskSubtype = 'Email'`);
  if (enabled.has("tasks") && m.tasks.conversationTypeValues.length) kinds.push(`Type IN (${m.tasks.conversationTypeValues.map(soqlString).join(", ")})`);
  targets.push({
    obj: "tasks",
    table: "activities",
    soql: kinds.length ? `SELECT Id FROM Task WHERE CreatedDate >= ${soqlDateTime(since)} AND (${kinds.join(" OR ")})` : null,
    dbFilter: "occurred_at",
    notSource: SEQUENCE_SOURCE,
  });

  for (const t of targets) {
    if (!t.soql) continue;
    let sfRecords;
    try {
      sfRecords = await client.queryAll(t.soql);
    } catch (e) {
      if (!t.optional) throw e;
      notes.push(`Quote PDFs could not be compared with Salesforce (${e instanceof Error ? e.message : String(e)}).`);
      continue;
    }
    const sfIds = new Set(sfRecords.map((r) => r.Id));
    const filePattern = `${QUOTE_FILE_ID_PREFIX}%`;
    const kindOnly = <Q extends { like: (c: string, p: string) => Q; not: (c: string, op: string, v: string) => Q }>(q: Q): Q =>
      t.files === undefined ? q : t.files ? q.like("id", filePattern) : q.not("id", "like", filePattern);
    const notSource = t.notSource;
    const onlyKind = <Q extends { like: (c: string, p: string) => Q; not: (c: string, op: string, v: string) => Q }>(q: Q): Q =>
      kindOnly(notSource ? (q as unknown as { neq: (c: string, v: string) => Q }).neq("source", notSource) : q);
    // One extra day of margin on the dashboard side (time zones, logging delays).
    const dbFrom = new Date(since.getTime() + DAY).toISOString();
    const dbRows = await fetchAll<Row>((a, b) => onlyKind(db.from(t.table).select("id").eq("is_deleted", false).gte(t.dbFilter, dbFrom)).order("id").range(a, b));
    const dbIds = new Set(dbRows.map((r) => String(r.id)));
    // Wider window (any state) when looking for records the dashboard lacks.
    const wideFrom = new Date(since.getTime() - (t.obj === "tasks" ? 7 * DAY : 0)).toISOString();
    const allDb = new Set((await fetchAll<Row>((a, b) => onlyKind(db.from(t.table).select("id").gte(t.dbFilter, wideFrom)).order("id").range(a, b))).map((r) => String(r.id)));
    const missing = [...sfIds].filter((id) => !allDb.has(id));
    const removed = [...dbIds].filter((id) => !sfIds.has(id));
    for (let i = 0; i < removed.length; i += 200) {
      // synced_at tells the dashboard's copy to drop it (see dataset-store.ts).
      await db.from(t.table).update({ is_deleted: true, synced_at: new Date().toISOString() }).in("id", removed.slice(i, i + 200));
    }
    // Look each missing record up again (read-only) before deciding anything.
    let checked: CheckedSummary | undefined;
    let checkFailed: string | undefined;
    if (missing.length && CHECKED_OBJECTS.includes(t.obj)) {
      if (missing.length > MAX_CHECKED) checkFailed = `more than ${num(MAX_CHECKED)}, too many to look up one by one`;
      else {
        try {
          const table = t.table;
          const found = await checkMissingRecords({
            obj: t.obj as CheckedObject,
            ids: missing,
            mapping: m,
            tz,
            enabled,
            bookmark: await getWatermark("salesforce", t.obj),
            query: (q) => client.queryAll(q),
            findInDashboard: async (ids) => {
              const { data, error } = await db.from(table).select("id").in("id", ids);
              if (error) throw new Error(error.message);
              return new Set((data ?? []).map((r: Row) => String(r.id)));
            },
          });
          checked = summarizeCheck(found);
        } catch (e) {
          checkFailed = e instanceof Error ? e.message : String(e);
        }
      }
    }
    if (missing.length) {
      const rewind = rewoundWatermark(await getWatermark("salesforce", t.obj), since);
      if (rewind) await setWatermark("salesforce", t.obj, rewind);
      notes.push(
        rewind
          ? `${missing.length} ${t.obj} were missing from the dashboard; the next sync re-reads the last ${WINDOW_DAYS} days.`
          : `${missing.length} ${t.obj} are not in the dashboard yet; the import already under way will bring them in.`,
      );
      if (checked) notes.push(checkedSentence(t.obj, missing.length, checked));
      if (checkFailed) notes.push(`The ${num(missing.length)} missing ${t.obj} couldn't be checked one by one (${checkFailed}), so all count as missing.`);
    }
    out[t.obj] = {
      inSalesforce: sfIds.size,
      inDashboard: dbIds.size,
      missing: missing.length,
      removed: removed.length,
      ...(checked ? { checked } : {}),
      ...(checkFailed ? { checkFailed } : {}),
    };
  }
  return out;
}

async function buildQualityReport(sfMapping: SalesforceMapping, sf: QualityReport["salesforce"], notes: string[]): Promise<QualityReport> {
  const repo = getRepository();
  const [rules, reps] = await Promise.all([repo.getRules(), repo.getReps()]);
  const db = supabaseAdmin();
  const checks: DataCompleteness[] = [];
  const roster = new Set(reps.filter((r) => r.active && !r.excluded).map((r) => r.id));
  const since = new Date(Date.now() - WINDOW_DAYS * DAY).toISOString();

  // --- Calls -------------------------------------------------------------------
  const callFrom = startOfDayInTz(rules.callDataAvailableFrom, rules.timezone).toISOString();
  const calls = await fetchAll<Row>((a, b) =>
    db.from("activities").select("id, owner_id, occurred_at, result, duration_seconds, call_key").eq("kind", "call").eq("is_deleted", false).gte("occurred_at", callFrom > since ? callFrom : since).order("id").range(a, b),
  );
  const rosterCalls = calls.filter((c) => roster.has(String(c.owner_id)));
  const unknown = rosterCalls.filter((c) => !c.result || c.result === "unknown").length;
  checks.push({
    label: "Call outcomes recognised",
    value: rosterCalls.length ? pct((1 - unknown / rosterCalls.length) * 100) : "No calls",
    ok: rosterCalls.length > 0 && unknown / rosterCalls.length <= 0.05,
    detail: rosterCalls.length
      ? `${num(unknown)} of ${num(rosterCalls.length)} rep calls in the last ${WINDOW_DAYS} days have no recognised outcome (connected / voicemail / missed). Connected-call metrics need this mapping.`
      : "No rep calls found in the last 90 days.",
  });
  const noDuration = rosterCalls.filter((c) => c.duration_seconds === null).length;
  checks.push({
    label: "Call durations present",
    value: rosterCalls.length ? pct((1 - noDuration / rosterCalls.length) * 100) : "No calls",
    ok: rosterCalls.length > 0 && noDuration / rosterCalls.length <= 0.05,
    detail: `${num(noDuration)} rep calls have no duration.`,
  });
  const keyCounts = new Map<string, number>();
  for (const c of calls) if (c.call_key) keyCounts.set(String(c.call_key), (keyCounts.get(String(c.call_key)) ?? 0) + 1);
  const dupes = [...keyCounts.values()].reduce((a, n) => a + (n > 1 ? n - 1 : 0), 0);
  checks.push({
    label: "Duplicate call logs",
    value: num(dupes),
    ok: true,
    detail: dupes
      ? `${num(dupes)} call logs share a telephony session id with another log: copies of the same leg (counted once) or other phones the same call reached (a leg answered on another phone isn't counted).`
      : "No call logs share a telephony session id.",
  });

  // Business days since call coverage began with no calls at all (possible sync gap).
  const cal = calendarFromRules(rules);
  const today = dateKeyInTz(new Date(), rules.timezone);
  const sinceKey = dateKeyInTz(new Date(since), rules.timezone);
  const startKey = rules.callDataAvailableFrom > sinceKey ? rules.callDataAvailableFrom : sinceKey;
  const daysWithCalls = new Set(calls.map((c) => dateKeyInTz(new Date(String(c.occurred_at)), rules.timezone)));
  const gapDays: string[] = [];
  for (let k = startKey; k < today; k = addDaysToKey(k, 1)) {
    if (isBusinessDay(k, cal) && !daysWithCalls.has(k)) gapDays.push(k);
  }
  checks.push({
    label: "Business days with call data",
    value: gapDays.length ? `${gapDays.length} missing` : "Complete",
    ok: gapDays.length === 0,
    detail: gapDays.length ? `No calls were logged on ${gapDays.slice(0, 10).join(", ")}${gapDays.length > 10 ? " …" : ""}. Check RingCentral's Salesforce logging for those days.` : "Every business day has call records.",
  });

  // --- Product lines -------------------------------------------------------------
  const [leadRows, oppRows] = await Promise.all([
    fetchAll<Row>((a, b) => db.from("sf_leads").select("product_line, owner_id").eq("is_deleted", false).gte("created_at", since).order("id").range(a, b)),
    fetchAll<Row>((a, b) => db.from("sf_opportunities").select("product_line, owner_id").eq("is_deleted", false).gte("created_at", since).order("id").range(a, b)),
  ]);
  const plRows = [...leadRows, ...oppRows].filter((r) => roster.has(String(r.owner_id)));
  const blank = plRows.filter((r) => !r.product_line).length;
  const unmatchedCounts = new Map<string, number>();
  for (const r of plRows) {
    const v = r.product_line ? String(r.product_line) : null;
    if (v && !isKnownProductLine(v)) unmatchedCounts.set(v, (unmatchedCounts.get(v) ?? 0) + 1);
  }
  const unmatched = [...unmatchedCounts.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
  checks.push({
    label: "Product line on leads and opportunities",
    value: plRows.length ? pct((1 - (blank + unmatched.reduce((a, u) => a + u.count, 0)) / plRows.length) * 100) : "No records",
    ok: plRows.length > 0 && blank === 0 && unmatched.length === 0,
    detail: !sfMapping.leads.productLineField && !sfMapping.opportunities.productLineField
      ? "No product line field is mapped; product line filters use each rep's assigned lines."
      : `${num(blank)} records have no product line${unmatched.length ? `; values not matched to a product line: ${unmatched.slice(0, 5).map((u) => `"${u.value}" (${u.count})`).join(", ")}` : ""}.`,
  });

  // --- Roster --------------------------------------------------------------------
  const { data: sfUsers } = await db.from("sf_users").select("id, is_active");
  const userActive = new Map((sfUsers ?? []).map((u) => [String(u.id), Boolean(u.is_active)]));
  const rosterProblems = reps
    .filter((r) => r.active && !r.excluded)
    .filter((r) => userActive.size > 0 && userActive.get(r.id) !== true)
    .map((r) => r.name);
  checks.push({
    label: "Roster matches Salesforce users",
    value: userActive.size ? (rosterProblems.length ? `${rosterProblems.length} issue(s)` : "OK") : "Not checked",
    ok: userActive.size > 0 && rosterProblems.length === 0,
    detail: !userActive.size
      ? "Salesforce users have not been synced yet."
      : rosterProblems.length
        ? `Not found or inactive in Salesforce: ${rosterProblems.join(", ")}.`
        : "Every active rep is an active Salesforce user.",
  });

  // --- QuickBooks ----------------------------------------------------------------
  let unmappedReps: QualityReport["unmappedQuickBooksReps"] = [];
  if (quickbooksConfigured() && (await connectionStatus()).connected) {
    const qbMapping = await loadQuickBooksMapping();
    const problems = quickBooksMappingProblems(qbMapping);
    const txns = await fetchAll<Row>((a, b) =>
      db.from("sales_transactions").select("rep_id, rep_key, amount, deal_key").eq("is_deleted", false).gte("txn_date", since.slice(0, 10)).order("id").range(a, b),
    );
    const byKey = new Map<string, { transactions: number; amount: number }>();
    for (const t of txns) {
      if (t.rep_id) continue;
      const k = t.rep_key ? String(t.rep_key) : "(blank)";
      const e = byKey.get(k) ?? { transactions: 0, amount: 0 };
      e.transactions++;
      e.amount += Number(t.amount);
      byKey.set(k, e);
    }
    unmappedReps = [...byKey.entries()].map(([key, v]) => ({ key, ...v })).sort((a, b) => b.amount - a.amount);
    const unmappedCount = unmappedReps.reduce((a, r) => a + r.transactions, 0);
    checks.push({
      label: "QuickBooks transactions matched to a rep",
      value: txns.length ? pct((1 - unmappedCount / txns.length) * 100) : "No transactions",
      ok: txns.length > 0 && unmappedCount === 0,
      detail: unmappedCount ? `${num(unmappedCount)} transactions in the last ${WINDOW_DAYS} days have no rep match. Match them in Settings → Integrations.` : "Every transaction is matched to a rep.",
    });
    checks.push({
      label: "QuickBooks mapping verified",
      value: problems.length ? "Not ready" : "Ready",
      ok: problems.length === 0,
      detail: problems.length ? problems.join(" ") : "QuickBooks can be used as the official sales source.",
    });
  }

  // --- Salesforce comparison -------------------------------------------------------
  if (sf) {
    for (const [obj, v] of Object.entries(sf)) {
      checks.push({
        label: `Salesforce ${obj === "quote_files" ? "quote PDFs" : obj} (last ${WINDOW_DAYS} days)`,
        value: `${num(v.inDashboard)} of ${num(v.inSalesforce)}`,
        ok: v.missing === 0,
        detail:
          `${num(v.missing)} missing (re-read on the next sync), ${num(v.removed)} removed because they were deleted in Salesforce.` +
          (v.checked ? ` ${checkedSentence(obj, v.missing, v.checked)}` : v.checkFailed ? ` They couldn't be checked one by one (${v.checkFailed}).` : ""),
      });
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    checks,
    salesforce: sf,
    unmatchedProductLines: unmatched,
    unmappedQuickBooksReps: unmappedReps,
    callGapDays: gapDays,
    notes,
  };
}

export async function latestQualityReport(): Promise<QualityReport | null> {
  const { data } = await supabaseAdmin().from("data_quality_reports").select("report").order("created_at", { ascending: false }).limit(1).maybeSingle();
  return (data?.report as QualityReport | undefined) ?? null;
}
