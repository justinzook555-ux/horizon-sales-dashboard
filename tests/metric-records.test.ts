import { describe, expect, it, vi } from "vitest";
import type { Viewer } from "@/lib/auth/permissions";
import type { SimpleTable } from "@/lib/services/metric-detail";
import { firstSortDir, sortRows } from "@/lib/table-sort";

/**
 * Clicking a scoreboard column opens a records list that lines up with the
 * dates picked on the dashboard, can be cut down to the records that need
 * attention, and sorts by any column.
 */
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void fn() }));

const admin: Viewer = { userId: "u1", email: null, name: "Admin", role: "admin", repId: null };
const { getMetricDetail } = await import("@/lib/services/metric-detail");

const sp = { range: "last_7_days" };
const col = (t: SimpleTable, key: string) => t.rows.map((r) => r.cells[key]);
/** The filtered count matches the full list (which shows at most 300 rows, so a long one can only bound it). */
const expectSameCount = (filtered: number, all: { recordCount: number; recordsTruncated: boolean }, shown: number) => {
  if (!all.recordsTruncated) return expect(filtered).toBe(shown);
  expect(filtered).toBeGreaterThanOrEqual(shown);
  expect(filtered).toBeLessThanOrEqual(all.recordCount);
};
const inDates = (ms: unknown, start: Date, end: Date) => typeof ms === "number" && ms >= start.getTime() && ms < end.getTime();

describe("records lists follow the selected dates", () => {
  it("follow-up lists the follow-ups due in the selected dates, not older quotes", async () => {
    const d = await getMetricDetail(admin, "follow_up", sp);
    const { start, end } = d.frame.filters.range;
    expect(d.recordsTitle).toMatch(/^Follow-ups due /);
    expect(d.records!.rows.length).toBeGreaterThan(0);
    for (const due of col(d.records!, "due")) expect(inDates(due?.sort, start, end)).toBe(true);
    // The quotes behind them can be older, but never after their own due date.
    for (const r of d.records!.rows) expect(Number(r.cells.sent?.sort)).toBeLessThanOrEqual(Number(r.cells.due?.sort));
    expect(d.judgedToggle).toMatchObject({ available: true, on: false });
  });

  it("follow-up 'only missed' keeps just the missed follow-ups", async () => {
    const all = await getMetricDetail(admin, "follow_up", sp);
    const d = await getMetricDetail(admin, "follow_up", sp, { onlyMissed: true });
    expect(d.missFilter.on).toBe(true);
    expect(col(d.records!, "status").every((s) => s?.text === "Missed")).toBe(true);
    expectSameCount(d.recordCount, all, col(all.records!, "status").filter((s) => s?.text === "Missed").length);
    // Each missed one says whether anyone followed up since.
    for (const s of col(d.records!, "since")) expect(s?.text).toMatch(/^(Followed up|Not yet|No follow-up)/);
  });

  it("follow-up can still show the quotes the score judged", async () => {
    const d = await getMetricDetail(admin, "follow_up", sp, { judged: true });
    expect(d.judgedToggle.on).toBe(true);
    expect(d.recordsTitle).toMatch(/^Quotes the score judged/);
  });

  it("win rate lists quotes first sent in the selected dates, with the judged quotes one click away", async () => {
    const d = await getMetricDetail(admin, "win_rate", sp);
    const { start, end } = d.frame.filters.range;
    expect(d.recordsTitle).toMatch(/^Quoted opportunities first quoted /);
    for (const sent of col(d.records!, "sent")) expect(inDates(sent?.sort, start, end)).toBe(true);
    // The last 7 days are too recent to judge, so the score looks further back.
    expect(d.judgedToggle.available).toBe(true);
    const judged = await getMetricDetail(admin, "win_rate", sp, { judged: true });
    expect(judged.judgedToggle.on).toBe(true);
    expect(judged.records!.rows.length).toBeGreaterThan(0);
    for (const sent of col(judged.records!, "sent")) expect(Number(sent?.sort)).toBeLessThan(start.getTime());
    const open = await getMetricDetail(admin, "win_rate", sp, { onlyMissed: true });
    for (const o of col(open.records!, "outcome")) expect(o?.text).not.toMatch(/^(Won|Lost)/);
  });

  it("calls list every call in the selected dates, and which missed calls nobody returned", async () => {
    const d = await getMetricDetail(admin, "calls", sp);
    const { start, end } = d.frame.filters.range;
    expect(d.recordsTitle).toMatch(/^Calls /);
    expect(d.records!.rows.length).toBeGreaterThan(0);
    for (const w of col(d.records!, "when")) expect(inDates(w?.sort, start, end)).toBe(true);
    expect(d.secondary?.title).toBe("Calls by day");
    const missed = await getMetricDetail(admin, "calls", sp, { onlyMissed: true });
    expect(col(missed.records!, "back").every((b) => b?.text === "No")).toBe(true);
    expectSameCount(missed.recordCount, d, col(d.records!, "back").filter((b) => b?.text === "No").length);
  });

  it("first contact and talk before quote list records from the selected dates", async () => {
    const stc = await getMetricDetail(admin, "speed_to_contact", sp);
    const { start, end } = stc.frame.filters.range;
    for (const x of col(stc.records!, "created")) expect(inDates(x?.sort, start, end)).toBe(true);
    const tbq = await getMetricDetail(admin, "talk_before_quote", sp);
    for (const x of col(tbq.records!, "sent")) expect(inDates(x?.sort, start, end)).toBe(true);
  });
});

describe("sorting a records list", () => {
  const t: SimpleTable = {
    columns: [
      { key: "name", label: "Opportunity" },
      { key: "due", label: "Due by" },
      { key: "amount", label: "Amount", numeric: true },
    ],
    rows: [
      { id: "a", cells: { name: { text: "Beta" }, due: { text: "3 Dec", sort: 3 }, amount: { text: "$1,200" } } },
      { id: "b", cells: { name: { text: "alpha" }, due: { text: "—", sort: null }, amount: { text: "$15,000" } } },
      { id: "c", cells: { name: { text: "Gamma" }, due: { text: "1 Dec", sort: 1 }, amount: { text: "—" } } },
    ],
  };
  const ids = (key: string, dir: "asc" | "desc") => sortRows(t, key, dir).map((r) => r.id);

  it("sorts dates by date, amounts by amount and names A to Z, with blanks last", () => {
    expect(ids("due", "asc")).toEqual(["c", "a", "b"]);
    expect(ids("due", "desc")).toEqual(["a", "c", "b"]);
    expect(ids("amount", "desc")).toEqual(["b", "a", "c"]);
    expect(ids("name", "asc")).toEqual(["b", "a", "c"]);
  });

  it("names start A to Z; dates and amounts start newest or largest first", () => {
    expect(firstSortDir("name")).toBe("asc");
    expect(firstSortDir("rep")).toBe("asc");
    expect(firstSortDir("due")).toBe("desc");
    expect(firstSortDir("amount")).toBe("desc");
  });
});

describe("scoreboard circles open the matching list", () => {
  it("a red circle opens just the records that need attention, for the same dates and rep", async () => {
    const { boardLinks } = await import("@/lib/services/scorecard");
    const { parseFilterState, resolveFilters } = await import("@/lib/services/filters");
    const { DEFAULT_BUSINESS_RULES } = await import("@/lib/config/business-rules");
    const links = boardLinks(resolveFilters(parseFilterState({ range: "custom", from: "2026-12-07", to: "2026-12-13" }), DEFAULT_BUSINESS_RULES, new Date("2026-12-17T15:00:00Z")));
    for (const key of ["win_rate", "first_contact", "follow_up", "talk_before_quote", "outbound_calls", "talk_time"] as const) {
      const red = links.cell(key, "R1", true);
      expect(red).toContain(`/metrics/${key}?`);
      expect(red).toContain("from=2026-12-07");
      expect(red).toContain("to=2026-12-13");
      expect(red).toContain("rep=R1");
      expect(red).toContain("missed=1");
      expect(links.cell(key, "R1", false)).not.toContain("missed=1");
    }
    expect(links.cell("action_items", "R1", true)).toContain("/action-center");
  });
});
