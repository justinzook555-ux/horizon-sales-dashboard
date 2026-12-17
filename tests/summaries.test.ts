import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Activity } from "@/lib/domain/types";
import { REP_A, call, email } from "./helpers";

/**
 * The Action Center's "Last email" summaries: which last touches get one,
 * how an email is trimmed to its newest message, and how summaries are
 * claimed, saved and retried. Claude and Salesforce are replaced by stand-ins;
 * nothing here goes over the network.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void fn() }));

const { latestMessage, MAX_MESSAGE_CHARS } = await import("@/lib/summaries/latest-message");
const { cleanSummary, SummariesUnavailable } = await import("@/lib/integrations/anthropic/summarize");
const { summaryJobFor, summarizeJobs } = await import("@/lib/services/summaries");
const { DemoRepository, resetDemoState } = await import("@/lib/data/demo/demo-repository");
const { SUMMARY_MAX_ATTEMPTS } = await import("@/lib/data/summary-types");
type Deps = NonNullable<Parameters<typeof summarizeJobs>[2]["deps"]>;
type Input = Parameters<Deps["summarize"]>[0];

describe("the newest message in an email", () => {
  it("drops the quoted reply chain (Gmail and Apple Mail)", () => {
    const text = "Hi Pat,\nAttached is the updated layout with the 12' lean-to.\n\nThanks,\nDavid\n\nOn Tue, Dec 1, 2026 at 9:14 AM Pat Morgan <pat@example.com>\nwrote:\n> Can you add a lean-to?\n> Thanks";
    expect(latestMessage(text)).toBe("Hi Pat,\nAttached is the updated layout with the 12' lean-to.\n\nThanks,\nDavid");
  });

  it("drops Outlook's quoted header and separator", () => {
    const outlook = "Sounds good, let's do March.\r\n\r\nFrom: Chris Bauer <chris@example.com>\r\nSent: Thursday, December 3, 2026 6:03 AM\r\nTo: Pat\r\nSubject: RE: Horse Barn\r\n\r\nOld text";
    expect(latestMessage(outlook)).toBe("Sounds good, let's do March.");
    expect(latestMessage("Yes please.\n________________________________\nFrom: x\nOld")).toBe("Yes please.");
    expect(latestMessage("See below.\n-----Original Message-----\nOld")).toBe("See below.");
  });

  it("keeps only the body of an email logged from Outlook, without image placeholders", () => {
    const logged = "To: pat@example.com\nCC: \nAttachment: layout.pdf\n\nSubject: RE: Horse Barn\nBody:\nPrice is held until Jan 15. [cid:image001.png@01DB]\n\n\n\nDavid";
    expect(latestMessage(logged)).toBe("Price is held until Jan 15.\n\nDavid");
  });

  it("has nothing to summarize when there is no text, and caps a very long message", () => {
    expect(latestMessage(null)).toBe("");
    expect(latestMessage("   \n  ")).toBe("");
    expect(latestMessage("> only quoted\n> text")).toBe("");
    expect(latestMessage("x".repeat(MAX_MESSAGE_CHARS + 50))).toHaveLength(MAX_MESSAGE_CHARS);
  });
});

describe("the summary sentence", () => {
  it("comes back as one tidy line", () => {
    expect(cleanSummary('  "Pat asked whether the price\nholds until March."  ')).toBe("Pat asked whether the price holds until March.");
    expect(cleanSummary("NO_CONTENT")).toBeNull();
    expect(cleanSummary("")).toBeNull();
    expect(cleanSummary("a".repeat(400))).toHaveLength(298);
  });
});

describe("which last touches get a summary", () => {
  const sf = (a: Activity, source: Activity["source"]): Activity => ({ ...a, source, id: "00T00000000000A" });

  it("personal emails and logged calls from Salesforce do; phone-system calls, sequences and mass emails don't", () => {
    const sent = sf(email({ ownerId: REP_A, occurredAt: new Date("2026-12-03T11:03:00Z"), kind: "email_outbound" }), "salesforce_email");
    expect(summaryJobFor(sent, "Chris Bauer", "Pat Morgan")).toMatchObject({ from: "email", kind: "email_outbound", repName: "Chris Bauer", customerName: "Pat Morgan" });
    const got = sf(email({ ownerId: REP_A, occurredAt: new Date(), kind: "email_inbound" }), "salesforce_email");
    expect(summaryJobFor(got, "Chris", "Pat")).toMatchObject({ from: "email", kind: "email_inbound" });
    const logged = sf(call({ ownerId: REP_A, occurredAt: new Date(), direction: "outbound", result: "unknown", durationSeconds: null }), "salesforce_task");
    expect(summaryJobFor(logged, "Chris", "Pat")).toMatchObject({ from: "task", kind: "call_notes" });

    const phoneSystem = sf(call({ ownerId: REP_A, occurredAt: new Date(), direction: "outbound", result: "connected", durationSeconds: 120 }), "ringcentral");
    expect(summaryJobFor(phoneSystem, "Chris", "Pat")).toBeNull();
    expect(summaryJobFor({ ...sent, source: "salesforce_sequence" }, "Chris", "Pat")).toBeNull();
    expect(summaryJobFor({ ...sent, isAutomated: true }, "Chris", "Pat")).toBeNull();
  });
});

describe("writing summaries", () => {
  const repo = new DemoRepository();
  const tz = "America/New_York";
  const job = (id: string, from: "email" | "task" = "email") => ({
    activityId: id,
    from,
    kind: from === "email" ? ("email_inbound" as const) : ("call_notes" as const),
    repName: "Chris Bauer",
    customerName: "Pat Morgan",
    occurredAt: new Date("2026-12-03T11:03:00Z"),
  });
  const run = (jobs: ReturnType<typeof job>[], deps: Deps) => summarizeJobs(repo, jobs, { limit: 50, deadline: Date.now() + 10_000, tz, deps });

  let sent: Input[];
  let reads: { emailIds: string[]; taskIds: string[] }[];
  const texts: Record<string, string> = {
    E1: "Can you hold the price until March? We want to pour the pad first.\n\nOn Tue, Dec 1, 2026 at 9:14 AM Chris wrote:\n> Here is the quote",
    E2: "Thanks",
    T1: "Spoke with Pat, they want a 12x24 instead.",
  };
  const fetchTexts: Deps["fetchTexts"] = async (emailIds, taskIds) => {
    reads.push({ emailIds, taskIds });
    return new Map([...emailIds, ...taskIds].filter((id) => texts[id]).map((id) => [id, { subject: "Email: RE: Horse Barn", text: texts[id] }]));
  };
  const summarize: Deps["summarize"] = async (input) => {
    sent.push(input);
    return input.text === "Thanks" ? { status: "no_text" } : { status: "done", summary: `Summary of ${input.text.slice(0, 12)}`, model: "claude-opus-5-5" };
  };

  beforeEach(() => {
    resetDemoState();
    sent = [];
    reads = [];
  });

  it("summarizes each email once, from its newest message only, and keeps only the sentence", async () => {
    const r = await run([job("E1"), job("E2"), job("T1", "task"), job("E3")], { summarize, fetchTexts });
    expect(r).toEqual({ done: 2, noText: 2, failed: 0, stopped: null });
    expect(reads).toEqual([{ emailIds: ["E1", "E2", "E3"], taskIds: ["T1"] }]);
    const e1 = sent.find((s) => s.text.startsWith("Can you"))!;
    expect(e1).toMatchObject({ kind: "email_inbound", repName: "Chris Bauer", customerName: "Pat Morgan", date: "Dec 3, 2026", subject: "RE: Horse Barn" });
    expect(e1.text).toBe("Can you hold the price until March? We want to pour the pad first.");
    const saved = await repo.getActivitySummaries(["E1", "E2", "T1", "E3"]);
    expect(Object.fromEntries(saved.map((s) => [s.activityId, [s.status, s.summary]]))).toEqual({
      E1: ["done", "Summary of Can you hold"],
      E2: ["no_text", null],
      T1: ["done", "Summary of Spoke with P"],
      E3: ["no_text", null],
    });
    expect(JSON.stringify(saved)).not.toContain("pour the pad");

    // Already done: nothing is read or sent again.
    await run([job("E1"), job("T1", "task")], { summarize, fetchTexts });
    expect(reads).toHaveLength(1);
    expect(sent).toHaveLength(3); // E1, E2 and T1 from the first run (E3 had no text)
  });

  it("stops without using up tries when the key is missing or refused", async () => {
    const refused: Deps["summarize"] = async () => {
      throw new SummariesUnavailable("The Anthropic API key was refused.");
    };
    const r = await run([job("E1"), job("T1", "task")], { summarize: refused, fetchTexts });
    expect(r.stopped).toBe("The Anthropic API key was refused.");
    const saved = await repo.getActivitySummaries(["E1", "T1"]);
    expect(saved.map((s) => [s.status, s.attempts])).toEqual([
      ["failed", 0],
      ["failed", 0],
    ]);
  });

  it("tries a failed email again later, a few times at most", async () => {
    const failing: Deps["summarize"] = async () => ({ status: "failed", reason: "Anthropic API error 500" });
    await run([job("E1")], { summarize: failing, fetchTexts });
    // Too soon: not tried again.
    await run([job("E1")], { summarize: failing, fetchTexts });
    expect(reads).toHaveLength(1);
    // Later: tried again until the limit.
    vi.useFakeTimers({ now: Date.now() + 2 * 60 * 60 * 1000, toFake: ["Date"] });
    try {
      for (let i = 0; i < SUMMARY_MAX_ATTEMPTS + 2; i++) {
        vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000);
        await run([job("E1")], { summarize: failing, fetchTexts });
      }
    } finally {
      vi.useRealTimers();
    }
    expect(reads).toHaveLength(SUMMARY_MAX_ATTEMPTS);
    const [s] = await repo.getActivitySummaries(["E1"]);
    expect(s).toMatchObject({ status: "failed", attempts: SUMMARY_MAX_ATTEMPTS });
  });

  it("marks the batch failed and stops when Salesforce can't be read", async () => {
    const broken: Deps["fetchTexts"] = async () => {
      throw new Error("INVALID_FIELD: TextBody");
    };
    const r = await run([job("E1")], { summarize, fetchTexts: broken });
    expect(r).toMatchObject({ failed: 1, stopped: "Couldn't read email text from Salesforce: INVALID_FIELD: TextBody" });
    expect(sent).toHaveLength(0);
  });
});
