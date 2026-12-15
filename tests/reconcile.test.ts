import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { rewoundWatermark } = await import("@/lib/integrations/reconcile");

const since = new Date("2026-09-16T12:00:00Z"); // 90 days before the check

describe("nightly check: re-reading missing records", () => {
  it("moves an up-to-date bookmark back 90 days so the next sync re-reads them", () => {
    expect(rewoundWatermark(new Date("2026-12-15T08:00:00Z"), since)).toEqual(since);
  });

  it("never moves a bookmark forward: an import still working through older history keeps going", () => {
    // Emails switched on: the sync restarted from 1 January 2024 and has reached March 2025.
    expect(rewoundWatermark(new Date("2025-03-01T00:00:00Z"), since)).toBeNull();
    expect(rewoundWatermark(since, since)).toBeNull();
  });

  it("leaves a missing bookmark alone (the next sync starts from its first-import date, earlier still)", () => {
    expect(rewoundWatermark(null, since)).toBeNull();
  });
});
