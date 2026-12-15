import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANGE_OVERLAP_MS, FULL_READ_EVERY_MS, mergeChanged, planRead, rawStore, type RawStore, type Row } from "@/lib/data/supabase/dataset-store";

/**
 * The dashboard keeps a copy of the database rows and, after the first load,
 * reads only rows saved since (synced_at). These tests check that refreshing
 * that way ends up exactly where a full reload would.
 */

vi.mock("server-only", () => ({}));

// ---------------------------------------------------------------------------
// A tiny in-memory stand-in for the Supabase query builder: just the calls
// the dashboard's loader makes.
// ---------------------------------------------------------------------------
const db: Record<string, Row[]> = {};
const queries: { table: string; changesOnly: boolean }[] = [];

const cmp = (a: unknown, b: unknown) => {
  const as = String(a);
  const bs = String(b);
  const ta = Date.parse(as);
  const tb = Date.parse(bs);
  // Timestamps compare as instants; ids and date keys as text.
  if (/T\d\d:/.test(as) && /T\d\d:/.test(bs) && !Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
  return as < bs ? -1 : as > bs ? 1 : 0;
};

type Result = { data: unknown; error: { message: string } | null };

class FakeQuery {
  private tests: ((r: Row) => boolean)[] = [];
  private columns = "*";
  private max = Infinity;
  private single = false;
  private changesOnly = false;
  constructor(private table: string) {}
  select(columns: string) {
    this.columns = columns;
    return this;
  }
  eq(c: string, v: unknown) {
    this.tests.push((r) => r[c] === v);
    return this;
  }
  gte(c: string, v: unknown) {
    if (c === "synced_at") this.changesOnly = true;
    this.tests.push((r) => r[c] !== null && r[c] !== undefined && cmp(r[c], v) >= 0);
    return this;
  }
  lt(c: string, v: unknown) {
    this.tests.push((r) => r[c] !== null && r[c] !== undefined && cmp(r[c], v) < 0);
    return this;
  }
  gt(c: string, v: unknown) {
    this.tests.push((r) => cmp(r[c], v) > 0);
    return this;
  }
  not(c: string, op: string, v: unknown) {
    if (op !== "is" || v !== null) throw new Error("unsupported not()");
    this.tests.push((r) => r[c] !== null && r[c] !== undefined);
    return this;
  }
  or(expr: string) {
    // Only the form the loader uses: created_at.gte."<iso>",is_converted.eq.true
    const m = /^(\w+)\.gte\."([^"]+)",(\w+)\.eq\.true$/.exec(expr);
    if (!m) throw new Error(`unsupported or(): ${expr}`);
    const [, col, from, flag] = m;
    this.tests.push((r) => cmp(r[col], from) >= 0 || r[flag] === true);
    return this;
  }
  order() {
    return this;
  }
  limit(n: number) {
    this.max = n;
    return this;
  }
  returns() {
    return this;
  }
  maybeSingle() {
    this.single = true;
    return this;
  }
  // Awaiting the builder runs the query, as with Supabase.
  then<A = Result, B = never>(ok?: ((v: Result) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null): Promise<A | B> {
    return Promise.resolve(this.run()).then(ok, bad);
  }
  private run(): Result {
    if (this.columns === "is_3d") return { data: null, error: { message: "column does not exist" } };
    if (this.table === "business_rules") return { data: { rules: {} }, error: null }; // defaults
    if (this.table === "integration_settings") return { data: { value: useQuickBooks }, error: null };
    const rows = (db[this.table] ?? []).filter((r) => this.tests.every((t) => t(r))).sort((a, b) => cmp(a.id, b.id));
    if (["sf_leads", "sf_opportunities", "sf_quotes", "activities", "sales_transactions"].includes(this.table) && this.max > 1) {
      queries.push({ table: this.table, changesOnly: this.changesOnly });
    }
    const pick = (r: Row): Row => {
      if (this.columns === "*") return { ...r };
      const out: Row = {};
      for (const c of this.columns.split(",").map((x) => x.trim())) out[c] = r[c];
      return out;
    };
    const page = rows.slice(0, this.max).map(pick);
    return { data: this.single ? (page[0] ?? null) : page, error: null };
  }
}

const fakeClient = {
  from: (table: string) => new FakeQuery(table),
};
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => fakeClient, fetchAll: async () => [] }));

let useQuickBooks = false;
const { SupabaseRepository } = await import("@/lib/data/supabase/supabase-repository");

// ---------------------------------------------------------------------------
// Data: the call-data start date is 2026-09-16 (the default rule), so leads
// count from 15 September (plus converted ones) and activities from 90 days
// before the 16th.
// ---------------------------------------------------------------------------
const T0 = new Date("2026-12-15T15:00:00Z");
const since = new Date("2025-01-01T05:00:00Z");
let clock = T0.getTime();
const stamp = () => new Date(clock).toISOString();

function lead(id: string, created: string, extra: Row = {}): Row {
  return {
    id,
    owner_id: "005A",
    created_at: created,
    name: id,
    product_line: "Barns",
    status: "Open",
    is_converted: false,
    converted_opportunity_id: null,
    converted_contact_id: null,
    converted_account_id: null,
    is_deleted: false,
    synced_at: stamp(),
    ...extra,
  };
}
function opp(id: string, created: string, extra: Row = {}): Row {
  return {
    id,
    owner_id: "005A",
    name: id,
    account_id: null,
    account_name: null,
    contact_id: null,
    lead_id: null,
    product_line: "Barns",
    stage: "Quoted",
    is_closed: false,
    is_won: false,
    closed_at: null,
    created_at: created,
    amount: 9000,
    is_deleted: false,
    synced_at: stamp(),
    ...extra,
  };
}
function act(id: string, at: string, extra: Row = {}): Row {
  return {
    id,
    owner_id: "005A",
    occurred_at: at,
    kind: "email_outbound",
    source: "salesforce",
    lead_id: "00Q1",
    opportunity_id: null,
    contact_id: null,
    account_id: null,
    direction: "outbound",
    result: null,
    duration_seconds: null,
    call_key: null,
    phone_number: null,
    is_automated: true,
    is_administrative: false,
    subject: "Thanks",
    is_deleted: false,
    synced_at: stamp(),
    ...extra,
  };
}
function sale(id: string, date: string, repId: string | null, extra: Row = {}): Row {
  return { id, rep_id: repId, rep_key: "Chris", deal_key: id, txn_date: date, amount: 5000, customer_name: "C", product_line: "Barns", opportunity_id: null, is_deleted: false, synced_at: stamp(), ...extra };
}

function seed() {
  db.sf_leads = [
    lead("00Q1", "2026-11-02T14:00:00Z"),
    lead("00Q2", "2026-08-01T14:00:00Z"), // before the lead window, not converted: left out
    lead("00Q3", "2026-03-01T14:00:00Z", { is_converted: true, converted_opportunity_id: "0061" }), // converted: kept
    lead("00Q4", "2026-12-01T14:00:00Z", { is_deleted: true }),
  ];
  db.sf_opportunities = [opp("0061", "2026-03-02T14:00:00Z"), opp("0062", "2026-11-05T14:00:00Z")];
  db.sf_quotes = [{ id: "0Q01", opportunity_id: "0062", created_at: "2026-11-06T14:00:00Z", sent_at: null, amount: 9000, status: "Sent", name: "Q", is_deleted: false, synced_at: stamp() }];
  db.activities = [
    act("00T1", "2026-11-02T15:00:00Z"),
    act("00T2", "2025-03-01T15:00:00Z"), // an old email: before the activity window, left out
    act("00T3", "2026-07-01T15:00:00Z"), // inside the 90-day margin: kept
  ];
  db.sales_transactions = [sale("inv1", "2026-11-10", "rep1"), sale("inv2", "2026-11-11", null)];
}

const norm = (ds: Awaited<ReturnType<InstanceType<typeof SupabaseRepository>["getDataset"]>>) => ({
  leads: [...ds.leads].sort((a, b) => a.id.localeCompare(b.id)),
  opportunities: [...ds.opportunities].sort((a, b) => a.id.localeCompare(b.id)),
  quotes: [...ds.quotes].sort((a, b) => a.id.localeCompare(b.id)),
  activities: [...ds.activities].sort((a, b) => a.id.localeCompare(b.id)),
  sales: [...ds.sales].sort((a, b) => a.id.localeCompare(b.id)),
  salesSource: ds.salesSource,
});

beforeEach(() => {
  clock = T0.getTime();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(clock);
  rawStore.clear();
  queries.length = 0;
  useQuickBooks = false;
  seed();
});
afterEach(() => vi.useRealTimers());

const later = (minutes: number) => {
  clock += minutes * 60_000;
  vi.setSystemTime(clock);
};

describe("dashboard data: first load", () => {
  it("reads only what the measures use", async () => {
    const ds = await new SupabaseRepository().getDataset(since);
    expect(ds.leads.map((l) => l.id).sort()).toEqual(["00Q1", "00Q3"]);
    expect(ds.activities.map((a) => a.id).sort()).toEqual(["00T1", "00T3"]);
    expect(ds.opportunities).toHaveLength(2);
    expect(queries.every((q) => !q.changesOnly)).toBe(true);
  });
});

describe("dashboard data: refreshing only what changed", () => {
  it("ends up exactly where a full reload would", async () => {
    useQuickBooks = true;
    const repo = new SupabaseRepository();
    await repo.getDataset(since);

    later(15);
    // A sync and some settings changes since the first load:
    db.activities.push(act("00T9", "2026-12-15T15:05:00Z")); // a new email
    db.activities.push(act("00T8", "2025-02-01T00:00:00Z")); // an old one re-imported: outside the window
    Object.assign(db.activities[0], { is_deleted: true, synced_at: stamp() }); // removed in Salesforce
    Object.assign(db.sf_opportunities[1], { stage: "Order", is_won: true, is_closed: true, closed_at: "2026-12-15T15:04:00Z", synced_at: stamp() });
    Object.assign(db.sf_leads[1], { is_converted: true, converted_opportunity_id: "0062", synced_at: stamp() }); // now converted: comes in
    db.sf_leads.push(lead("00Q5", "2026-12-15T15:06:00Z"));
    Object.assign(db.sales_transactions[1], { rep_id: "rep2", synced_at: stamp() }); // matched to a rep in Settings
    Object.assign(db.sales_transactions[0], { is_deleted: true, synced_at: stamp() }); // voided in QuickBooks

    queries.length = 0;
    const refreshed = await repo.getDataset(since);
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.every((q) => q.changesOnly)).toBe(true);

    rawStore.clear();
    const full = await repo.getDataset(since);
    expect(norm(refreshed)).toEqual(norm(full));

    expect(refreshed.activities.map((a) => a.id).sort()).toEqual(["00T3", "00T9"]);
    expect(refreshed.leads.map((l) => l.id).sort()).toEqual(["00Q1", "00Q2", "00Q3", "00Q5"]);
    expect(refreshed.opportunities.find((o) => o.id === "0062")).toMatchObject({ isWon: true, stage: "Order" });
    expect(refreshed.sales.map((s) => [s.id, s.repId])).toEqual([["inv2", "rep2"]]);
  });

  it("does a full read again after six hours, and when QuickBooks is switched on", async () => {
    const repo = new SupabaseRepository();
    await repo.getDataset(since);

    later(60);
    queries.length = 0;
    await repo.getDataset(since);
    expect(queries.every((q) => q.changesOnly)).toBe(true);

    useQuickBooks = true;
    queries.length = 0;
    await repo.getDataset(since);
    expect(queries.some((q) => q.changesOnly)).toBe(false);

    later(6 * 60);
    queries.length = 0;
    await repo.getDataset(since);
    expect(queries.some((q) => q.changesOnly)).toBe(false);
  });
});

describe("refresh plan and merge rules", () => {
  const store = (over: Partial<RawStore> = {}): RawStore => ({
    key: "k",
    readAt: T0.getTime(),
    fullAt: T0.getTime(),
    tables: { leads: new Map(), opportunities: new Map(), quotes: new Map(), activities: new Map(), sales: new Map() },
    ...over,
  });

  it("reads changes from a little before the last read began", () => {
    expect(planRead(store(), "k", T0.getTime() + 15 * 60_000)).toEqual({ kind: "changes", since: new Date(T0.getTime() - CHANGE_OVERLAP_MS).toISOString() });
  });

  it("reads everything on first use, when the windows change, and every six hours", () => {
    expect(planRead(undefined, "k", T0.getTime())).toEqual({ kind: "full" });
    expect(planRead(store(), "other", T0.getTime())).toEqual({ kind: "full" });
    expect(planRead(store(), "k", T0.getTime() + FULL_READ_EVERY_MS)).toEqual({ kind: "full" });
  });

  it("replaces, adds and drops rows", () => {
    const t = new Map<string, Row>([
      ["a", { id: "a", v: 1 }],
      ["b", { id: "b", v: 1 }],
    ]);
    mergeChanged(t, [{ id: "a", v: 2 }, { id: "b", v: 2, is_deleted: true }, { id: "c", v: 1 }], (r) => r.is_deleted !== true);
    expect([...t.values()]).toEqual([
      { id: "a", v: 2 },
      { id: "c", v: 1 },
    ]);
  });
});
