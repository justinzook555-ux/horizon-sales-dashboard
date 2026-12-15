import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SYNC_SCHEDULE, freshSince, inDaytimeWindow, isBehindSchedule } from "@/lib/integrations/schedule";

const sf = SYNC_SCHEDULE.salesforce;
const nightlyOnly = SYNC_SCHEDULE.reconcile;
const at = (iso: string) => new Date(iso);

describe("sync schedule freshness", () => {
  it("expects the latest daytime run that is at least an hour old (Thursday afternoon)", () => {
    // Thu Dec 10 2026, 15:10 UTC: the 14:00 run is due; 14:15 is still within its grace hour.
    expect(freshSince(sf, at("2026-12-10T15:10:00Z"))?.toISOString()).toBe("2026-12-10T14:00:00.000Z");
    expect(isBehindSchedule(sf, "2026-12-10T14:01:00Z", at("2026-12-10T15:10:00Z"))).toBe(false);
    expect(isBehindSchedule(sf, "2026-12-10T13:31:00Z", at("2026-12-10T15:10:00Z"))).toBe(true);
  });

  it("overnight, the last evening run is enough until the nightly run is due", () => {
    // Fri Dec 11 2026, 04:00 UTC: latest due run is Thursday 23:45 (due by 00:45).
    expect(freshSince(sf, at("2026-12-11T04:00:00Z"))?.toISOString()).toBe("2026-12-10T23:45:00.000Z");
    // After 08:00 UTC the nightly run (any time 06:00–07:00) is required.
    expect(freshSince(sf, at("2026-12-11T08:30:00Z"))?.toISOString()).toBe("2026-12-11T06:00:00.000Z");
    expect(isBehindSchedule(sf, "2026-12-11T06:05:00Z", at("2026-12-11T08:30:00Z"))).toBe(false);
  });

  it("at weekends only the nightly run is expected", () => {
    // Sun Dec 13 2026, 18:00 UTC: no daytime runs on Sunday.
    expect(freshSince(sf, at("2026-12-13T18:00:00Z"))?.toISOString()).toBe("2026-12-13T06:00:00.000Z");
    expect(isBehindSchedule(sf, "2026-12-13T06:40:00Z", at("2026-12-13T18:00:00Z"))).toBe(false);
    expect(isBehindSchedule(sf, "2026-12-12T23:59:00Z", at("2026-12-13T18:00:00Z"))).toBe(true);
  });

  it("a nightly-only job accepts a run anywhere within its hour", () => {
    expect(freshSince(nightlyOnly, at("2026-12-11T10:30:00Z"))?.toISOString()).toBe("2026-12-11T08:00:00.000Z");
    expect(isBehindSchedule(nightlyOnly, "2026-12-11T08:58:00Z", at("2026-12-11T12:00:00Z"))).toBe(false);
    // Before that day's run is due, yesterday's counts.
    expect(freshSince(nightlyOnly, at("2026-12-11T09:30:00Z"))?.toISOString()).toBe("2026-12-10T08:00:00.000Z");
  });

  it("never synced counts as behind", () => {
    expect(isBehindSchedule(sf, null, at("2026-12-10T15:10:00Z"))).toBe(true);
  });
});

describe("daytime refresh window", () => {
  it("is open on weekdays from 11:00 to 23:59 UTC", () => {
    expect(inDaytimeWindow(sf, at("2026-12-15T11:00:00Z"))).toBe(true); // Tuesday
    expect(inDaytimeWindow(sf, at("2026-12-15T23:59:00Z"))).toBe(true);
    expect(inDaytimeWindow(sf, at("2026-12-15T10:59:00Z"))).toBe(false);
    expect(inDaytimeWindow(sf, at("2026-12-16T00:05:00Z"))).toBe(false);
  });

  it("is closed at weekends and for nightly-only jobs", () => {
    expect(inDaytimeWindow(sf, at("2026-12-12T15:00:00Z"))).toBe(false); // Saturday
    expect(inDaytimeWindow(sf, at("2026-12-13T15:00:00Z"))).toBe(false); // Sunday
    expect(inDaytimeWindow(nightlyOnly, at("2026-12-15T15:00:00Z"))).toBe(false);
  });

  it("matches the Supabase job in supabase/daytime-sync.sql", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/daytime-sync.sql"), "utf8");
    const dt = sf.daytime!;
    expect(sql).toContain(`'*/${dt.everyMinutes} ${dt.firstHourUtc}-${dt.lastHourUtc} * * ${dt.weekdaysUtc[0]}-${dt.weekdaysUtc[dt.weekdaysUtc.length - 1]}'`);
    expect(sql).toContain("/api/cron/daytime?source=salesforce");
    expect(sql).toContain("/api/cron/daytime?source=quickbooks");
    expect(SYNC_SCHEDULE.quickbooks.daytime).toEqual(dt);
  });
});
