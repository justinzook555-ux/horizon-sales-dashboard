import { describe, expect, it } from "vitest";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { DEFAULT_BUSINESS_RULES } from "@/lib/config/business-rules";
import { generateDemoWorld } from "@/lib/data/demo/generator";
import { SNAPSHOT_VERSION, decodeSnapshot, encodeSnapshot, parseMeta, snapshotSig, type SnapshotMeta } from "@/lib/data/snapshot";
import { SHARED_GRACE_MS, sharedCopyUsable } from "@/lib/services/cache-plan";
import type { SyncStatus } from "@/lib/data/repository";
import { et } from "./helpers";

/** The shared copy of the records: one compressed file every server can start from. */

const meta = (over: Partial<SnapshotMeta> = {}): SnapshotMeta => ({ v: SNAPSHOT_VERSION, at: et("2026-12-15", "10:00").getTime(), since: "2025-01-01T05:00:00.000Z", sig: snapshotSig(DEFAULT_BUSINESS_RULES), ...over });

describe("the shared copy's format", () => {
  it("gives back exactly the records that went in, dates included", () => {
    const { dataset } = generateDemoWorld(et("2026-12-15", "10:00"));
    expect(dataset.activities.length).toBeGreaterThan(1000);
    const back = decodeSnapshot(encodeSnapshot(meta(), dataset));
    expect(back?.meta).toEqual(meta());
    expect(back?.data).toEqual(dataset);
    expect(back?.data.activities[0].occurredAt).toBeInstanceOf(Date);
    expect(back?.data.opportunities.some((o) => o.closedAt instanceof Date)).toBe(true);
  });

  it("is much smaller than the records it holds", () => {
    const { dataset } = generateDemoWorld(et("2026-12-15", "10:00"));
    expect(encodeSnapshot(meta(), dataset).length).toBeLessThan(JSON.stringify(dataset).length / 5);
  });

  it("keeps a missing field missing and an empty (null) field null, record by record", () => {
    const { dataset } = generateDemoWorld(et("2026-12-15", "10:00"));
    const [a, b, c] = dataset.leads;
    const leads = [
      { ...a, convertedOpportunityId: null },
      (({ convertedOpportunityId: _drop, ...rest }) => rest)(b),
      { ...c, convertedOpportunityId: "006X" },
    ] as typeof dataset.leads;
    const back = decodeSnapshot(encodeSnapshot(meta(), { ...dataset, leads }))!.data.leads;
    expect(back[0].convertedOpportunityId).toBeNull();
    expect("convertedOpportunityId" in back[1]).toBe(false);
    expect(back[2].convertedOpportunityId).toBe("006X");
    expect(Object.keys(back[1]).sort()).toEqual(Object.keys(leads[1]).sort());
  });

  it("refuses anything that isn't a copy in this format", () => {
    const br = (v: unknown) => brotliCompressSync(Buffer.from(JSON.stringify(v)));
    expect(decodeSnapshot(new Uint8Array([1, 2, 3]))).toBeNull();
    // The previous format (plain compressed JSON) isn't read: its file has another name anyway.
    expect(decodeSnapshot(gzipSync(JSON.stringify({ meta: meta(), data: { leads: [] } })))).toBeNull();
    expect(decodeSnapshot(br({ meta: meta({ v: SNAPSHOT_VERSION + 1 }), rest: {}, tables: {} }))).toBeNull();
    expect(decodeSnapshot(br({ meta: meta(), rest: {}, tables: { leads: { n: 1, fields: ["id"], cols: [[]] } } }))).toBeNull();
    expect(parseMeta(JSON.stringify(meta()))).toEqual(meta());
    expect(parseMeta("not json")).toBeNull();
    expect(parseMeta(JSON.stringify({ ...meta(), at: "yesterday" }))).toBeNull();
  });

  it("changes its rules signature only when the records read would change", () => {
    const sig = snapshotSig(DEFAULT_BUSINESS_RULES);
    const changed = (over: Partial<typeof DEFAULT_BUSINESS_RULES>) => snapshotSig({ ...DEFAULT_BUSINESS_RULES, ...over });
    expect(changed({ quoteCohortMaturityDays: 30 })).toBe(sig);
    expect(changed({ callDataAvailableFrom: "2026-10-01" })).not.toBe(sig);
  });
});

describe("when a shared copy can stand in for the database", () => {
  const want = { key: meta().since, sig: meta().sig };
  const synced = (attempt: string | null, success: string | null): SyncStatus =>
    ({
      sources: [{ source: "salesforce", label: "Salesforce", lastAttemptAt: attempt, lastSuccessAt: success, lastStatus: "success", schedule: "", state: "fresh", message: null }],
      lastSuccessfulSync: success,
      anyStale: false,
    }) as SyncStatus;
  const at = (t: string) => et("2026-12-15", t).toISOString();

  it("only for the same time window and rules", () => {
    const s = synced(null, null);
    expect(sharedCopyUsable(meta(), want, s)).toBe(true);
    expect(sharedCopyUsable(meta({ since: "2024-01-01T05:00:00.000Z" }), want, s)).toBe(false);
    expect(sharedCopyUsable(meta({ sig: "other" }), want, s)).toBe(false);
  });

  it("while a sync since it is still running or saving its own copy, but not once syncs have left it behind", () => {
    expect(sharedCopyUsable(meta(), want, synced(at("10:15"), at("10:05")))).toBe(true);
    expect(sharedCopyUsable(meta(), want, synced(at("10:25"), at("10:20")))).toBe(false);
    expect(SHARED_GRACE_MS).toBe(20 * 60_000);
  });

  it("for the Refresh button, only if at least as new as the latest successful sync", () => {
    expect(sharedCopyUsable(meta(), want, synced(at("10:02"), at("09:58")), true)).toBe(true);
    expect(sharedCopyUsable(meta(), want, synced(at("10:02"), at("10:01")), true)).toBe(false);
  });
});
