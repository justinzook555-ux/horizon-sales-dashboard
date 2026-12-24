import { beforeEach, describe, expect, it, vi } from "vitest";

// Made-up records only. The nightly check's one-by-one look at missing
// records, against an in-memory Salesforce and database.

vi.mock("server-only", () => ({}));

type Row = Record<string, unknown>;

// --- An in-memory database ---------------------------------------------------
const db = {
  tables: new Map<string, Row[]>(),
  writes: [] as { table: string; kind: "update" | "insert"; values: Row | Row[] }[],
};
const table = (name: string) => {
  if (!db.tables.has(name)) db.tables.set(name, []);
  return db.tables.get(name)!;
};
const cmp = (a: unknown, b: unknown) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);

function query(name: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let update: Row | null = null;
  let insert: Row | Row[] | null = null;
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
    neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), q),
    gte: (c: string, v: unknown) => (filters.push((r) => r[c] != null && cmp(r[c], v) >= 0), q),
    lt: (c: string, v: unknown) => (filters.push((r) => r[c] != null && cmp(r[c], v) < 0), q),
    in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), q),
    like: (c: string, p: string) => (filters.push((r) => String(r[c]).startsWith(p.replace(/%$/, ""))), q),
    not: (c: string, _op: string, p: string) => (filters.push((r) => !String(r[c]).startsWith(p.replace(/%$/, ""))), q),
    order: () => q,
    range: () => q,
    limit: () => q,
    update: (values: Row) => ((update = values), q),
    insert: (values: Row | Row[]) => ((insert = values), q),
    then: (resolve: (v: { data: Row[] | null; error: { message: string } | null }) => void) => {
      if (insert) {
        db.writes.push({ table: name, kind: "insert", values: insert });
        table(name).push(...(Array.isArray(insert) ? insert : [insert]));
        return resolve({ data: null, error: null });
      }
      const hit = table(name).filter((r) => filters.every((f) => f(r)));
      if (update) {
        db.writes.push({ table: name, kind: "update", values: update });
        for (const r of hit) Object.assign(r, update);
        return resolve({ data: null, error: null });
      }
      resolve({ data: hit.map((r) => ({ ...r })), error: null });
    },
  };
  return q;
}

vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => ({ from: (name: string) => query(name) }),
  fetchAll: async (build: (a: number, b: number) => PromiseLike<{ data: Row[] | null; error: { message: string } | null }>) => {
    const { data, error } = await build(0, 1_000_000);
    if (error) throw new Error(error.message);
    return data ?? [];
  },
}));

// --- A made-up Salesforce ----------------------------------------------------
const sf = {
  records: new Map<string, Row[]>(),
  /** Ids the comparison lists that have since been deleted (gone when looked up again). */
  vanished: new Set<string>(),
  soql: [] as string[],
  failLookup: null as string | null,
};
const idsIn = (q: string, field: string) => {
  const m = new RegExp(`\\b${field} IN \\(([^)]*)\\)`).exec(q);
  return m ? m[1].split(",").map((s) => s.trim().replace(/^'|'$/g, "")) : null;
};
async function answer(q: string): Promise<Row[]> {
  sf.soql.push(q);
  const obj = /FROM (\w+)/.exec(q)?.[1] ?? "";
  const all = sf.records.get(obj) ?? [];
  const byId = idsIn(q, "Id");
  if (byId) {
    if (sf.failLookup) throw new Error(sf.failLookup);
    return all.filter((r) => byId.includes(String(r.Id)) && !sf.vanished.has(String(r.Id)));
  }
  const byActivity = idsIn(q, "ActivityId");
  if (byActivity) return all.filter((r) => byActivity.includes(String(r.ActivityId)));
  // The comparison: every record of the object (all made-up records are recent), deleted ones included.
  return [...all.map((r) => ({ Id: r.Id })), ...[...sf.vanished].filter((id) => id.startsWith(obj === "Task" ? "00T" : obj === "Lead" ? "00Q" : "~")).map((Id) => ({ Id }))];
}

vi.mock("@/lib/integrations/salesforce/client", async (original) => ({
  ...(await original<object>()),
  SalesforceClient: class {
    queryAll(q: string) {
      return answer(q);
    }
  },
}));

// --- Bookmarks, runs and settings -------------------------------------------
const marks = new Map<string, Date>();
const finished: { status: string; message: string | null }[] = [];
let mapping: unknown;
vi.mock("@/lib/integrations/store", () => ({
  acquireJob: async () => true,
  loadSalesforceMapping: async () => mapping,
  loadQuickBooksMapping: async () => ({}),
  startRun: async () => ({ id: "run", read: 0, written: 0, details: {} }),
  finishRun: async (_run: unknown, status: string, message: string | null) => {
    finished.push({ status, message });
  },
  getWatermark: async (_s: string, object: string) => marks.get(object) ?? null,
  setWatermark: async (_s: string, object: string, at: Date) => {
    marks.set(object, at);
  },
}));
vi.mock("@/lib/env", async (original) => ({ ...(await original<object>()), salesforceConfigured: () => true, quickbooksConfigured: () => false }));

const { DEFAULT_BUSINESS_RULES } = await import("@/lib/config/business-rules");
vi.mock("@/lib/data", () => ({
  getRepository: () => ({ getRules: async () => DEFAULT_BUSINESS_RULES, getReps: async () => [] }),
}));

const { DEFAULT_SALESFORCE_MAPPING, enabledSections } = await import("@/lib/integrations/salesforce/mapping");
const { convertTask, taskRow } = await import("@/lib/integrations/salesforce/normalize");
const { classifyMissing, checkedSentence, summarizeCheck, MAX_CHECKED } = await import("@/lib/integrations/missing-records");
const { runReconcile } = await import("@/lib/integrations/reconcile");

function verifiedMapping() {
  const m = structuredClone(DEFAULT_SALESFORCE_MAPPING) as unknown as Record<string, Record<string, unknown>>;
  for (const k of Object.keys(m)) if (m[k] && typeof m[k] === "object" && "verified" in m[k]) m[k].verified = true;
  return m as unknown as typeof DEFAULT_SALESFORCE_MAPPING;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const sfDate = (msAgo: number) => iso(msAgo).replace("Z", "+0000");

function task(id: string, extra: Row = {}): Row {
  return {
    Id: id,
    OwnerId: "005REPA",
    CreatedById: "005REPA",
    CreatedDate: sfDate(3 * DAY),
    SystemModstamp: sfDate(3 * DAY),
    Subject: "Made-up",
    Type: null,
    TaskSubtype: "Call",
    CallType: "Outbound",
    CallDurationInSeconds: 60,
    ...extra,
  };
}
const email = (id: string, extra: Row = {}) => task(id, { TaskSubtype: "Email", CallType: null, CallDurationInSeconds: null, ...extra });
const lead = (id: string, extra: Row = {}): Row => ({ Id: id, OwnerId: "005REPA", CreatedDate: sfDate(3 * DAY), SystemModstamp: sfDate(3 * DAY), ...extra });

// ---------------------------------------------------------------------------

describe("the sync's task rule says why it leaves a task out", () => {
  const m = verifiedMapping();
  const ctx = (emails = new Map<string, { incoming: boolean; fromAddress: string | null }>()) => ({
    mapping: m,
    tz: "America/New_York",
    enabled: enabledSections(m),
    emailByActivityId: emails,
  });
  const cases: [string, Row, string | undefined][] = [
    ["an outbound call is stored", task("00T1"), undefined],
    ["an internal call is left out", task("00T2", { CallType: "Internal" }), "call_direction_not_mapped"],
    ["an email task with no email message is left out", email("00T3"), "email_without_message"],
    ["a task with no owner is left out", task("00T4", { OwnerId: null }), "no_owner"],
    ["a call with no date is left out", task("00T5", { CreatedDate: null }), "no_date"],
    ["a plain to-do is left out", task("00T6", { TaskSubtype: "Task", CallType: null }), "not_measured"],
  ];
  for (const [name, r, reason] of cases) {
    it(name, () => {
      const c = convertTask(r as never, ctx());
      expect(c.skipped).toBe(reason);
      // The sync stores exactly what the check judges by.
      expect(taskRow(r as never, ctx())).toEqual(c.row);
      expect(c.row === null).toBe(reason !== undefined);
    });
  }

  it("an email task with its email message is stored", () => {
    const c = convertTask(email("00T7") as never, ctx(new Map([["00T7", { incoming: false, fromAddress: null }]])));
    expect(c.skipped).toBeUndefined();
    expect(c.row).toMatchObject({ id: "00T7", kind: "email_outbound" });
  });

  it("with Calls unverified, calls are left out as unverified", () => {
    const off = structuredClone(m);
    off.calls.verified = false;
    const c = convertTask(task("00T8") as never, { ...ctx(), mapping: off, enabled: enabledSections(off) });
    expect(c.skipped).toBe("calls_off");
  });
});

describe("sorting missing records", () => {
  const bookmark = new Date(Date.now() - HOUR);
  const rec = (id: string, changedMsAgo: number) => ({ Id: id, SystemModstamp: iso(changedMsAgo) });
  const run = (records: Row[], inDashboard: string[], convert: (r: Row) => { row: unknown | null; skipped?: never } | { row: null; skipped: "email_without_message" }) =>
    classifyMissing({
      ids: ["A", "B", "C", "D", "E"],
      inDashboard: new Set(inDashboard),
      records: new Map(records.map((r) => [String(r.Id), r as never])),
      bookmark,
      convert: convert as never,
    });

  it("puts each id in exactly one group, in order", () => {
    const c = run(
      [rec("B", 3 * DAY), rec("C", 3 * DAY), rec("D", 10 * 60_000), rec("E", 3 * DAY)],
      ["A"],
      (r) => (r.Id === "C" ? { row: null, skipped: "email_without_message" } : { row: {} }),
    );
    // A: in the dashboard after all. B, E: the sync should have them. C: left out. D: changed after the bookmark.
    expect(c.inDashboard).toEqual(["A"]);
    expect(c.leftOut.get("email_without_message")).toEqual(["C"]);
    expect(c.notSyncedYet).toEqual(["D"]);
    expect(c.genuine).toEqual(["B", "E"]);
    expect(c.gone).toEqual([]);
  });

  it("an id Salesforce no longer returns is gone, not missing", () => {
    const c = run([rec("B", DAY)], [], () => ({ row: {} }));
    expect(c.gone).toEqual(["A", "C", "D", "E"]);
    expect(c.genuine).toEqual(["B"]);
  });

  it("a record changed exactly at the bookmark is read by the next sync", () => {
    const c = classifyMissing({ ids: ["A"], inDashboard: new Set(), records: new Map([["A", { Id: "A", SystemModstamp: bookmark.toISOString() } as never]]), bookmark, convert: () => ({ row: {} }) });
    expect(c.notSyncedYet).toEqual(["A"]);
  });

  it("an unreadable change time counts as truly missing (the safe side)", () => {
    const c = classifyMissing({ ids: ["A"], inDashboard: new Set(), records: new Map([["A", { Id: "A", SystemModstamp: "not a date" } as never]]), bookmark, convert: () => ({ row: {} }) });
    expect(c.genuine).toEqual(["A"]);
  });

  it("with no bookmark yet (first import), the sync will read it", () => {
    const c = classifyMissing({ ids: ["A"], inDashboard: new Set(), records: new Map([["A", { Id: "A", SystemModstamp: iso(DAY) } as never]]), bookmark: null, convert: () => ({ row: {} }) });
    expect(c.notSyncedYet).toEqual(["A"]);
  });

  it("the summary keeps every truly missing id and a sample of the rest, ids only", () => {
    const many = Array.from({ length: 40 }, (_, i) => `L${i}`);
    const s = summarizeCheck({ genuine: ["G1", "G2"], leftOut: new Map([["email_without_message", many]]), notSyncedYet: [], inDashboard: [], gone: [] });
    expect(s.genuine).toBe(2);
    expect(s.sampleIds.genuine).toEqual(["G1", "G2"]);
    expect(s.leftOut).toEqual([{ reason: "email_without_message", label: expect.stringContaining("no matching email message"), count: 40 }]);
    expect(s.sampleIds.leftOut.email_without_message).toHaveLength(25);
    expect(checkedSentence("tasks", 42, s)).toBe(
      "Of the 42 tasks missing from the dashboard, checked one by one: 40 left out on purpose (email tasks with no matching email message (Connections & data → Emails: ignored)), 2 truly missing.",
    );
  });
});

describe("nightly check: missing records looked up one by one (observe only)", () => {
  beforeEach(() => {
    db.tables.clear();
    db.writes.length = 0;
    sf.records.clear();
    sf.vanished.clear();
    sf.soql.length = 0;
    sf.failLookup = null;
    marks.clear();
    finished.length = 0;
    mapping = verifiedMapping();
    marks.set("tasks", new Date(Date.now() - HOUR));
    marks.set("leads", new Date(Date.now() - HOUR));
    marks.set("opportunities", new Date(Date.now() - HOUR));
    marks.set("quotes", new Date(Date.now() - HOUR));

    sf.records.set("Task", [
      email("00TEMAILNOMSG"), // left out by the Emails setting
      email("00TEMAILLOST"), // has an email message: the sync should have it
      task("00TSTORED"),
      task("00TINTERNAL", { CallType: "Internal" }),
      task("00TNEW", { CreatedDate: sfDate(10 * 60_000), SystemModstamp: sfDate(10 * 60_000) }),
      task("00TOLDDATE"),
    ]);
    sf.vanished.add("00TDELETED");
    sf.records.set("EmailMessage", [{ ActivityId: "00TEMAILLOST", Incoming: false, FromAddress: "rep@example.com" }]);
    sf.records.set("Lead", [lead("00QSTORED"), lead("00QOVERNIGHT", { SystemModstamp: sfDate(10 * 60_000) }), lead("00QLOST")]);

    table("activities").push(
      { id: "00TSTORED", source: "salesforce_task", occurred_at: iso(3 * DAY), is_deleted: false },
      // In the dashboard, but dated before the compared window (e.g. a call logged by hand for an old day).
      { id: "00TOLDDATE", source: "salesforce_task", occurred_at: iso(120 * DAY), is_deleted: false },
    );
    table("sf_leads").push({ id: "00QSTORED", created_at: iso(3 * DAY), is_deleted: false });
  });

  const report = () => (table("data_quality_reports")[0]?.report ?? null) as {
    salesforce: Record<string, { missing: number; checked?: ReturnType<typeof summarizeCheck>; checkFailed?: string }>;
    checks: { label: string; ok: boolean; detail: string }[];
    notes: string[];
  } | null;

  it("sorts every missing task and lead, and says so in the report", async () => {
    await runReconcile();
    const r = report()!;
    const t = r.salesforce.tasks;
    expect(t.missing).toBe(6);
    expect(t.checked).toMatchObject({ genuine: 1, notSyncedYet: 1, inDashboard: 1, gone: 1 });
    expect(Object.fromEntries(t.checked!.leftOut.map((g) => [g.reason, g.count]))).toEqual({ email_without_message: 1, call_direction_not_mapped: 1 });
    expect(t.checked!.sampleIds.genuine).toEqual(["00TEMAILLOST"]);
    expect(t.checked!.sampleIds.leftOut.email_without_message).toEqual(["00TEMAILNOMSG"]);
    expect(t.checked!.sampleIds.notSyncedYet).toEqual(["00TNEW"]);

    const l = r.salesforce.leads;
    expect(l.missing).toBe(2);
    expect(l.checked).toMatchObject({ genuine: 1, notSyncedYet: 1, leftOut: [] });

    expect(r.notes).toContain(
      "Of the 6 tasks missing from the dashboard, checked one by one: 1 left out on purpose (calls whose call type isn't mapped as inbound or outbound), 1 left out on purpose (email tasks with no matching email message (Connections & data → Emails: ignored)), 1 added or changed after the last sync (the next sync brings them in), 1 already in the dashboard under a date outside the window, 1 since deleted in Salesforce, 1 truly missing.",
    );
    const check = r.checks.find((c) => c.label === "Salesforce tasks (last 90 days)")!;
    expect(check.detail).toContain("checked one by one");
  });

  it("looks the missing tasks up by id, and their email messages, with the sync's own fields", async () => {
    await runReconcile();
    const lookups = sf.soql.filter((q) => q.includes("FROM Task WHERE Id IN"));
    expect(lookups).toHaveLength(1);
    for (const id of ["00TEMAILNOMSG", "00TEMAILLOST", "00TINTERNAL", "00TNEW", "00TDELETED"]) expect(lookups[0]).toContain(`'${id}'`);
    // Already in the dashboard: not looked up in Salesforce.
    expect(lookups[0]).not.toContain("00TOLDDATE");
    expect(lookups[0]).not.toContain("rcsfl__");
    const emails = sf.soql.filter((q) => q.includes("FROM EmailMessage"));
    expect(emails).toHaveLength(1);
    expect(emails[0]).toContain("'00TEMAILNOMSG'");
    expect(emails[0]).toContain("'00TEMAILLOST'");
    expect(emails[0]).not.toContain("00TINTERNAL");
  });

  it("observe only: still re-reads 90 days whenever anything is missing, as before", async () => {
    const before = Date.now();
    await runReconcile();
    for (const obj of ["tasks", "leads"]) {
      const at = marks.get(obj)!.getTime();
      expect(Math.abs(at - (before - 90 * DAY))).toBeLessThan(60_000);
    }
    const r = report()!;
    expect(r.checks.find((c) => c.label === "Salesforce tasks (last 90 days)")!.ok).toBe(false);
    expect(r.notes).toContain("6 tasks were missing from the dashboard; the next sync re-reads the last 90 days.");
  });

  it("writes nothing but the report (no record is changed by the lookups)", async () => {
    await runReconcile();
    expect(db.writes.map((w) => `${w.kind} ${w.table}`)).toEqual(["insert data_quality_reports"]);
  });

  it("a failed lookup leaves the old behaviour: all count as missing, and the report says why", async () => {
    sf.failLookup = "Salesforce didn't answer";
    await runReconcile();
    const r = report()!;
    expect(r.salesforce.tasks.checked).toBeUndefined();
    expect(r.salesforce.tasks.checkFailed).toBe("Salesforce didn't answer");
    expect(r.notes).toContain("The 6 missing tasks couldn't be checked one by one (Salesforce didn't answer), so all count as missing.");
    expect(Math.abs(marks.get("tasks")!.getTime() - (Date.now() - 90 * DAY))).toBeLessThan(60_000);
  });

  it(`more than ${MAX_CHECKED} missing: not looked up at all, all count as missing`, async () => {
    for (let i = 0; i <= MAX_CHECKED; i++) sf.vanished.add(`00TMANY${i}`);
    await runReconcile();
    const r = report()!;
    expect(r.salesforce.tasks.checkFailed).toContain("too many to look up one by one");
    expect(sf.soql.some((q) => q.includes("FROM Task WHERE Id IN"))).toBe(false);
  });

  it("nothing missing: nothing looked up", async () => {
    sf.records.set("Task", [task("00TSTORED")]);
    sf.vanished.clear();
    sf.records.set("Lead", [lead("00QSTORED")]);
    await runReconcile();
    expect(sf.soql.some((q) => q.includes("WHERE Id IN") || q.includes("EmailMessage"))).toBe(false);
    expect(report()!.salesforce.tasks.checked).toBeUndefined();
  });
});
