import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The daytime refresh address needs no secret, so it must only ever start a
 * sync the schedule wants anyway: on weekdays in working hours, and at most
 * once per source every few minutes, even when calls arrive together.
 */

vi.mock("server-only", () => ({}));

type Row = { source: string; object: string; watermark: string | null; updated_at?: string };
const table: Row[] = [];

/** Just enough of the Supabase client for sync_state, with UPDATE … WHERE semantics. */
function fakeDb() {
  return {
    from(name: string) {
      if (name !== "sync_state") throw new Error(`unexpected table ${name}`);
      return {
        async upsert(row: Row, opts: { ignoreDuplicates?: boolean }) {
          const i = table.findIndex((r) => r.source === row.source && r.object === row.object);
          if (i === -1) table.push({ ...row });
          else if (!opts.ignoreDuplicates) table[i] = { ...row };
          return { error: null };
        },
        update(values: Partial<Row>) {
          const conds: ((r: Row) => boolean)[] = [];
          const q = {
            eq(col: keyof Row, v: string) {
              conds.push((r) => r[col] === v);
              return q;
            },
            lt(col: keyof Row, v: string) {
              conds.push((r) => r[col] !== null && new Date(String(r[col])).getTime() < new Date(v).getTime());
              return q;
            },
            async select() {
              const hit = table.filter((r) => conds.every((c) => c(r)));
              for (const r of hit) Object.assign(r, values);
              return { data: hit.map((r) => ({ object: r.object })), error: null };
            },
          };
          return q;
        },
        select() {
          return {
            async eq(col: keyof Row, v: string) {
              return { data: table.filter((r) => r[col] === v), error: null };
            },
          };
        },
      };
    },
  };
}

vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => fakeDb() }));

const runSalesforceSync = vi.fn(async (_opts?: unknown) => ({ status: "success", message: "Up to date.", read: 0, written: 0 }));
const runQuickBooksSync = vi.fn(async (_opts?: unknown) => ({ status: "success", message: "Up to date.", read: 0, written: 0 }));
vi.mock("@/lib/integrations/salesforce/sync", () => ({ runSalesforceSync: (o: unknown) => runSalesforceSync(o) }));
vi.mock("@/lib/integrations/quickbooks/sync", () => ({ runQuickBooksSync: (o: unknown) => runQuickBooksSync(o) }));
const warmDatasetCache = vi.fn(async () => {});
vi.mock("@/lib/services/world", () => ({ warmDatasetCache: () => warmDatasetCache() }));
const wakePageServer = vi.fn(async (_origin: string) => true);
vi.mock("@/lib/services/warm", () => ({ siteOrigin: (u: string) => new URL(u).origin, wakePageServer: (o: string) => wakePageServer(o) }));
const pending: Promise<unknown>[] = [];
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (fn: () => Promise<unknown>) => {
    pending.push(fn());
  },
}));

const { claimDaytimeRun, lastDaytimeStarts } = await import("@/lib/integrations/daytime");
const { GET } = await import("@/app/api/cron/daytime/route");

const tuesday = (hhmm: string) => new Date(`2026-12-15T${hhmm}:00Z`);

beforeEach(() => {
  table.length = 0;
  pending.length = 0;
  runSalesforceSync.mockClear();
  runQuickBooksSync.mockClear();
  warmDatasetCache.mockClear();
  wakePageServer.mockClear();
});

describe("daytime refresh: when a sync may start", () => {
  it("starts once, then not again for 10 minutes", async () => {
    expect(await claimDaytimeRun("salesforce", tuesday("15:00"))).toEqual({ ok: true });
    expect((await claimDaytimeRun("salesforce", tuesday("15:05"))).ok).toBe(false);
    expect((await claimDaytimeRun("salesforce", tuesday("15:09"))).ok).toBe(false);
    expect(await claimDaytimeRun("salesforce", tuesday("15:15"))).toEqual({ ok: true });
  });

  it("keeps Salesforce and QuickBooks separate", async () => {
    expect((await claimDaytimeRun("salesforce", tuesday("15:00"))).ok).toBe(true);
    expect((await claimDaytimeRun("quickbooks", tuesday("15:00"))).ok).toBe(true);
  });

  it("only one of several calls arriving together wins", async () => {
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => claimDaytimeRun("salesforce", tuesday("15:00"))));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it("never starts outside working hours or at weekends", async () => {
    expect((await claimDaytimeRun("salesforce", tuesday("04:00"))).ok).toBe(false);
    expect((await claimDaytimeRun("salesforce", new Date("2026-12-12T15:00:00Z"))).ok).toBe(false); // Saturday
    expect(table).toHaveLength(0);
  });

  it("reports when it last started each sync, and never before it has run", async () => {
    expect(await lastDaytimeStarts()).toEqual({ salesforce: null, quickbooks: null });
    await claimDaytimeRun("salesforce", tuesday("15:00"));
    expect(await lastDaytimeStarts()).toEqual({ salesforce: "2026-12-15T15:00:00.000Z", quickbooks: null });
  });
});

describe("daytime refresh address", () => {
  const before = process.env.DATA_MODE;
  beforeEach(() => {
    process.env.DATA_MODE = "live";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(tuesday("15:00"));
  });
  afterEach(() => {
    process.env.DATA_MODE = before;
    vi.useRealTimers();
  });

  const call = (q: string) => GET(new Request(`https://dashboard.example/api/cron/daytime${q}`));

  it("starts the sync after replying, and says nothing about the data", async () => {
    const res = await call("?source=salesforce");
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ status: "started" });
    await Promise.all(pending);
    expect(runSalesforceSync).toHaveBeenCalledTimes(1);
    expect(runSalesforceSync.mock.calls[0][0]).toMatchObject({ job: "scheduled" });
    expect(runQuickBooksSync).not.toHaveBeenCalled();
    // Then saves the new records for every server and wakes the page server
    // to load them, so the next page view doesn't wait.
    expect(warmDatasetCache).toHaveBeenCalledTimes(1);
    expect(wakePageServer).toHaveBeenCalledWith("https://dashboard.example");
  });

  it("does nothing when called again straight away", async () => {
    await call("?source=quickbooks");
    const res = await call("?source=quickbooks");
    expect(await res.json()).toMatchObject({ status: "not_due" });
    await Promise.all(pending);
    expect(runQuickBooksSync).toHaveBeenCalledTimes(1);
    // Only a sync that ran wakes the page server.
    expect(wakePageServer).toHaveBeenCalledTimes(1);
  });

  it("refuses unknown sources", async () => {
    expect((await call("?source=reconcile")).status).toBe(400);
    expect((await call("")).status).toBe(400);
    expect(runSalesforceSync).not.toHaveBeenCalled();
  });

  it("does nothing in demo mode", async () => {
    process.env.DATA_MODE = "demo";
    expect(await (await call("?source=salesforce")).json()).toMatchObject({ status: "skipped" });
    expect(table).toHaveLength(0);
  });
});
