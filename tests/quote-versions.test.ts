import { describe, expect, it } from "vitest";
import { DEFAULT_SALESFORCE_MAPPING, parseStoredMapping } from "@/lib/integrations/salesforce/mapping";
import { isQuoteFileId, quoteFileRow } from "@/lib/integrations/salesforce/normalize";
import { computeFollowUp } from "@/lib/metrics/follow-up";
import { computeWinRate, countQuotesSent } from "@/lib/metrics/win-rate";
import { ONLY_A, REP_A, ctx, et, opp, quote, range, won } from "./helpers";

const TZ = "America/New_York";
let n = 0;
/** A PDF saved on the opportunity: one quote version sent. */
const pdf = (oppId: string, at: Date) => quote(oppId, at, null, { id: `06A00000000${String(++n).padStart(4, "0")}AAA`, status: "PDF file", isFile: true });

describe("quote versions from PDFs saved on the opportunity", () => {
  // Running-shed example: quoted Dec 14, revised Dec 16 and again Dec 18,
  // ordered Dec 18 (order date only, so the start of that day). A PDF saved
  // on Dec 19 is after the sale: paperwork, not a quote.
  const o = won(opp({ ownerId: REP_A, createdAt: et("2026-12-14", "09:00") }), et("2026-12-18", "00:00"));
  const quotes = [
    quote(o.id, et("2026-12-14", "09:00"), 11200),
    pdf(o.id, et("2026-12-14", "09:20")),
    pdf(o.id, et("2026-12-16", "10:00")),
    pdf(o.id, et("2026-12-18", "15:00")),
    pdf(o.id, et("2026-12-19", "11:00")),
  ];
  const c = ctx({ opportunities: [o], quotes }, et("2026-12-21", "12:00"));

  it("counts each PDF up to the sale day as one quote sent, dated from the quote record", () => {
    const q = c.quotedOpps[0];
    expect(q.quotes).toHaveLength(3);
    expect(q.sentTimes).toEqual([et("2026-12-14", "09:00"), et("2026-12-16", "10:00"), et("2026-12-18", "15:00")]);
    expect(q.firstQuoteAt).toEqual(et("2026-12-14", "09:00"));
    expect(q.amount).toBe(11200); // the amount still comes from the quote record
    expect(c.dataQuality.quoteRevisionsGrouped).toBe(2);
  });

  it("still counts the opportunity once for win rate", () => {
    const r = computeWinRate(c, ONLY_A, range("2026-12-01", "2026-12-31"));
    expect(r.all.quoted).toBe(1);
    expect(r.all.won).toBe(1);
    expect(r.rows[0].revisions).toBe(3);
  });

  it("counts quotes sent in a date range, revisions included", () => {
    expect(countQuotesSent(c, ONLY_A, range("2026-12-01", "2026-12-31"))).toEqual({ quotes: 3, revisions: 2 });
    expect(countQuotesSent(c, ONLY_A, range("2026-12-15", "2026-12-31"))).toEqual({ quotes: 2, revisions: 2 });
    expect(countQuotesSent(c, { repIds: ["someone-else"], productLine: null }, range("2026-12-01", "2026-12-31"))).toEqual({ quotes: 0, revisions: 0 });
  });

  it("falls back to the quote record when the only PDFs came after the sale", () => {
    const sold = won(opp({ ownerId: REP_A }), et("2026-12-10", "00:00"));
    const c2 = ctx({ opportunities: [sold], quotes: [quote(sold.id, et("2026-12-01", "10:00")), pdf(sold.id, et("2026-12-12", "10:00"))] }, et("2026-12-21", "12:00"));
    expect(c2.quotedOpps[0].quotes.map((q) => q.isFile ?? false)).toEqual([false]);
    expect(c2.quotedOpps[0].sentTimes).toEqual([et("2026-12-01", "10:00")]);
  });

  it("works as before when PDFs are not read", () => {
    const open = opp({ ownerId: REP_A });
    const c3 = ctx({ opportunities: [open], quotes: [quote(open.id, et("2026-12-03", "10:00")), quote(open.id, et("2026-12-01", "10:00"))] }, et("2026-12-21", "12:00"));
    expect(c3.quotedOpps[0].firstQuoteAt).toEqual(et("2026-12-01", "10:00"));
    expect(c3.quotedOpps[0].sentTimes).toEqual([et("2026-12-01", "10:00"), et("2026-12-03", "10:00")]);
  });
});

describe("a revised quote counts as follow-up", () => {
  // Quote sent Tue Oct 6 10:00; day-2 window runs to Thu Oct 8 17:00. No calls or emails.
  const o = opp({ ownerId: REP_A });
  const quotes = [quote(o.id, et("2026-10-06", "10:00")), pdf(o.id, et("2026-10-06", "10:05")), pdf(o.id, et("2026-10-07", "15:00"))];
  const R = range("2026-10-01", "2026-10-31");

  it("completes the 2-business-day follow-up when a revised quote goes out in time", () => {
    const r = computeFollowUp(ctx({ opportunities: [o], quotes }, et("2026-12-11", "12:00")), ONLY_A, R);
    expect(r.milestones.map((m) => [m.completed, m.missed])).toEqual([[1, 0], [0, 1], [0, 1]]);
  });

  it("doesn't when the rule is turned off", () => {
    const r = computeFollowUp(ctx({ opportunities: [o], quotes }, et("2026-12-11", "12:00"), { followUpCountsRevisedQuotes: false }), ONLY_A, R);
    expect(r.milestones[0].missed).toBe(1);
  });

  it("doesn't on a 3-D builder quote, which needs a phone call", () => {
    const o3 = { ...o, is3d: true };
    const q3 = quotes.map((q) => ({ ...q, opportunityId: o3.id }));
    const r = computeFollowUp(ctx({ opportunities: [o3], quotes: q3 }, et("2026-12-11", "12:00")), ONLY_A, R);
    expect(r.milestones[0].missed).toBe(1);
  });
});

describe("reading quote PDFs from Salesforce", () => {
  const link = {
    Id: "06A000000000001AAA",
    LinkedEntityId: "006000000000001AAA",
    ContentDocumentId: "069000000000001AAA",
    ContentDocument: { CreatedDate: "2026-12-16T15:00:00.000+0000", FileExtension: "pdf" },
    SystemModstamp: "2026-12-16T15:00:01.000+0000",
  };

  it("turns a PDF on an opportunity into a quote version dated when it was saved", () => {
    expect(quoteFileRow(link, TZ)).toMatchObject({
      id: "06A000000000001AAA",
      opportunity_id: "006000000000001AAA",
      created_at: "2026-12-16T15:00:00.000Z",
      sent_at: null,
      amount: null,
    });
    expect(isQuoteFileId("06A000000000001AAA")).toBe(true);
    expect(isQuoteFileId("006000000000001AAA")).toBe(false);
  });

  it("ignores files that aren't PDFs or aren't on an opportunity", () => {
    expect(quoteFileRow({ ...link, ContentDocument: { ...link.ContentDocument, FileExtension: "jpg" } }, TZ)).toBeNull();
    expect(quoteFileRow({ ...link, LinkedEntityId: "001000000000001AAA" }, TZ)).toBeNull();
  });

  it("stays off until an administrator turns it on, including for mappings saved before the setting existed", () => {
    expect(DEFAULT_SALESFORCE_MAPPING.quotes.pdfFilesAreQuotes).toBe(false);
    const old = structuredClone(DEFAULT_SALESFORCE_MAPPING) as Record<string, Record<string, unknown>>;
    delete old.quotes.pdfFilesAreQuotes;
    expect(parseStoredMapping(old).quotes.pdfFilesAreQuotes).toBe(false);
  });
});
