import { describe, expect, it } from "vitest";
import { DEFAULT_BUSINESS_RULES, RULE_GROUPS, businessRulesSchema, type BusinessRules } from "@/lib/config/business-rules";
import { RULE_FIELDS } from "@/lib/config/rule-fields";
import { computeEngagement } from "@/lib/metrics/engagement";
import { computeTalkBeforeQuote } from "@/lib/metrics/talk-before-quote";
import { ONLY_A, REP_A, REP_B, activity, call, ctx, email, et, lead, opp, quote, range } from "./helpers";

const asOf = et("2026-12-11", "12:00");
const Q = et("2026-10-06", "10:00");
const R = range("2026-10-01", "2026-10-31");

describe("talk after quote", () => {
  function run(acts: (id: string) => ReturnType<typeof call>[], rules = {}) {
    const o = opp({ ownerId: REP_A });
    return computeEngagement(ctx({ opportunities: [o], quotes: [quote(o.id, Q)], activities: acts(o.id) }, asOf, rules), ONLY_A, R);
  }

  it("a connected call within 14 days counts (either direction)", () => {
    expect(run((id) => [call({ ownerId: REP_A, occurredAt: et("2026-10-10"), direction: "inbound", opportunityId: id })]).engaged).toBe(1);
    expect(run((id) => [call({ ownerId: REP_A, occurredAt: et("2026-10-10"), direction: "outbound", opportunityId: id })]).withConnectedConversation).toBe(1);
  });

  it("a customer email reply counts", () => {
    const r = run((id) => [email({ ownerId: REP_A, occurredAt: et("2026-10-12"), kind: "email_inbound", opportunityId: id })]);
    expect(r.engaged).toBe(1);
    expect(r.withEmailReply).toBe(1);
  });

  it("an unanswered outbound email or call does not count", () => {
    const r = run((id) => [
      email({ ownerId: REP_A, occurredAt: et("2026-10-07"), kind: "email_outbound", opportunityId: id }),
      call({ ownerId: REP_A, occurredAt: et("2026-10-08"), direction: "outbound", result: "missed", durationSeconds: 0, opportunityId: id }),
      call({ ownerId: REP_A, occurredAt: et("2026-10-09"), direction: "outbound", result: "voicemail", durationSeconds: 40, opportunityId: id }),
    ]);
    expect(r.engaged).toBe(0);
    expect(r.unengaged).toBe(1);
    expect(r.rate.value).toBe(0);
  });

  it("an automated email (e.g. auto-reply) does not count", () => {
    expect(run((id) => [email({ ownerId: REP_A, occurredAt: et("2026-10-07"), kind: "email_inbound", isAutomated: true, opportunityId: id })]).engaged).toBe(0);
  });

  it("contact after the 14-day window does not count", () => {
    expect(run((id) => [call({ ownerId: REP_A, occurredAt: et("2026-10-21"), direction: "inbound", opportunityId: id })]).engaged).toBe(0);
  });

  it("the historical call-only measure counts unanswered calls too, and is reported separately", () => {
    const r = run((id) => [call({ ownerId: REP_A, occurredAt: et("2026-10-08"), direction: "outbound", result: "missed", durationSeconds: 0, opportunityId: id })]);
    expect(r.rate.value).toBe(0);
    expect(r.legacyCallWithin14.value).toBe(100);
  });

  it("quotes whose window has not closed are 'in progress', not unengaged", () => {
    const o = opp({ ownerId: REP_A });
    const r = computeEngagement(ctx({ opportunities: [o], quotes: [quote(o.id, et("2026-12-04"))] }, asOf), ONLY_A, range("2026-12-01", "2026-12-11"));
    expect(r.inProgress).toBe(1);
    expect(r.rate.value).toBeNull();
  });

  it("a connected call must be longer than 60 seconds, like talk before quote", () => {
    const at = (durationSeconds: number) => (id: string) => [call({ ownerId: REP_A, occurredAt: et("2026-10-10"), direction: "outbound", durationSeconds, opportunityId: id })];
    expect(run(at(20)).engaged).toBe(0);
    expect(run(at(60)).engaged).toBe(0);
    expect(run(at(61)).engaged).toBe(1);
    expect(run(at(61)).withConnectedConversation).toBe(1);
  });

  it("an email conversation counts just as well as a call", () => {
    const r = run((id) => [
      call({ ownerId: REP_A, occurredAt: et("2026-10-08"), direction: "outbound", durationSeconds: 25, opportunityId: id }),
      email({ ownerId: REP_A, occurredAt: et("2026-10-09"), kind: "email_inbound", opportunityId: id }),
    ]);
    expect(r.engaged).toBe(1);
    expect(r.withConnectedConversation).toBe(0);
    expect(r.withEmailReply).toBe(1);
  });

  it("a logged in-person conversation counts", () => {
    const r = run((id) => [activity({ ownerId: REP_A, occurredAt: et("2026-10-12"), kind: "conversation", opportunityId: id })]);
    expect(r.engaged).toBe(1);
  });

  it("respects a configured call length", () => {
    const acts = (id: string) => [call({ ownerId: REP_A, occurredAt: et("2026-10-10"), direction: "outbound", durationSeconds: 45, opportunityId: id })];
    expect(run(acts).engaged).toBe(0);
    expect(run(acts, { talkAfterQuoteMinSeconds: 30 }).engaged).toBe(1);
  });
});

describe("talk before quote", () => {
  function run(acts: (ids: { opp: string; lead: string }) => ReturnType<typeof call>[], originAt = et("2026-10-01"), rules: Partial<BusinessRules> = {}, is3d = false) {
    const l = lead({ ownerId: REP_A, createdAt: originAt, isConverted: true });
    const o = opp({ ownerId: REP_A, leadId: l.id, createdAt: originAt, is3d });
    return computeTalkBeforeQuote(
      ctx({ leads: [l], opportunities: [o], quotes: [quote(o.id, Q)], activities: acts({ opp: o.id, lead: l.id }) }, asOf, rules),
      ONLY_A,
      R,
    );
  }
  // The specification's rule: only connected calls over 60 seconds (and logged conversations).
  const SPEC_ONLY: Partial<BusinessRules> = {
    talkBeforeQuoteCountsOutboundCalls: false,
    talkBeforeQuoteCountsAnsweredInboundCalls: false,
    talkBeforeQuoteCountsRepEmails: false,
  };

  it("a connected call longer than 60 seconds before the quote counts (even if logged on the lead)", () => {
    const r = run(({ lead: id }) => [call({ ownerId: REP_A, occurredAt: et("2026-10-02"), direction: "outbound", durationSeconds: 61, leadId: id })]);
    expect(r.withConversation).toBe(1);
    expect(r.rate.value).toBe(100);
  });

  it("with only the specification's rule, exactly 60 seconds does not count (must be greater than)", () => {
    const call60 = ({ opp: id }: { opp: string }) => [call({ ownerId: REP_A, occurredAt: et("2026-10-02"), direction: "inbound", durationSeconds: 60, opportunityId: id })];
    expect(run(call60, et("2026-10-01"), SPEC_ONLY).withConversation).toBe(0);
    // Since 16 Dec 2026 an answered inbound call counts whatever its length.
    expect(run(call60).rows[0]).toMatchObject({ talked: true, conversationType: "inbound_call" });
  });

  it("a call after the first quote does not count", () => {
    expect(run(({ opp: id }) => [call({ ownerId: REP_A, occurredAt: et("2026-10-07"), direction: "inbound", durationSeconds: 600, opportunityId: id })]).withConversation).toBe(0);
  });

  it("any logged outbound call counts, voicemail and short calls included (16 Dec 2026)", () => {
    const vm = ({ opp: id }: { opp: string }) => [call({ ownerId: REP_A, occurredAt: et("2026-10-02"), direction: "outbound", result: "voicemail", durationSeconds: 20, opportunityId: id })];
    expect(run(vm).rows[0]).toMatchObject({ talked: true, conversationType: "outbound_call" });
    expect(run(vm, et("2026-10-01"), SPEC_ONLY).withConversation).toBe(0);
  });

  it("a missed or voicemail inbound call does not count", () => {
    for (const result of ["missed", "voicemail"] as const) {
      expect(run(({ opp: id }) => [call({ ownerId: REP_A, occurredAt: et("2026-10-02"), direction: "inbound", result, durationSeconds: 90, opportunityId: id })]).withConversation).toBe(0);
    }
  });

  it("a personal email from the rep counts, except on a 3-D builder quote", () => {
    const mail = ({ lead: id }: { lead: string }) => [email({ ownerId: REP_A, occurredAt: et("2026-10-03"), kind: "email_outbound", leadId: id })];
    expect(run(mail).rows[0]).toMatchObject({ talked: true, conversationType: "email", is3d: false });
    expect(run(mail, et("2026-10-01"), {}, true).rows[0]).toMatchObject({ talked: false, is3d: true });
    expect(run(mail, et("2026-10-01"), { talkBeforeQuoteCountsRepEmails: false }).withConversation).toBe(0);
  });

  it("a 3-D builder quote still passes with a call", () => {
    const r = run(({ opp: id }) => [call({ ownerId: REP_A, occurredAt: et("2026-10-02"), direction: "outbound", result: "voicemail", durationSeconds: 15, opportunityId: id })], et("2026-10-01"), {}, true);
    expect(r.withConversation).toBe(1);
  });

  it("automated emails and customer emails alone don't count", () => {
    const r = run(({ lead: id }) => [
      email({ ownerId: REP_A, occurredAt: et("2026-10-03"), kind: "email_outbound", isAutomated: true, leadId: id }),
      email({ ownerId: REP_A, occurredAt: et("2026-10-04"), kind: "email_inbound", leadId: id }),
    ]);
    expect(r.withConversation).toBe(0);
  });

  it("names the earliest thing that counted", () => {
    const r = run(({ opp: id, lead: lid }) => [
      call({ ownerId: REP_A, occurredAt: et("2026-10-04"), direction: "outbound", opportunityId: id }),
      email({ ownerId: REP_A, occurredAt: et("2026-10-02"), kind: "email_outbound", leadId: lid }),
    ]);
    expect(r.rows[0]).toMatchObject({ conversationType: "email", conversationAt: et("2026-10-02") });
  });

  it("a call logged by hand on the customer's account before the quote counts", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-10-01"), isConverted: true });
    const o = opp({ ownerId: REP_A, leadId: l.id, createdAt: et("2026-10-01"), accountId: "001X2" });
    const logged = call({ ownerId: REP_A, occurredAt: et("2026-10-06", "09:30"), direction: "outbound", result: "unknown", durationSeconds: null, accountId: "001X2" });
    const r = computeTalkBeforeQuote(ctx({ leads: [l], opportunities: [o], quotes: [quote(o.id, Q)], activities: [logged] }, asOf), ONLY_A, R);
    expect(r.rows[0]).toMatchObject({ talked: true, conversationType: "outbound_call", miss: null });
  });

  it("says what was found when there was no conversation first", () => {
    // Nothing at all.
    expect(run(() => []).rows[0].miss).toEqual({ kind: "nothing" });
    // Only something after the quote.
    const late = run(({ opp: id }) => [call({ ownerId: REP_A, occurredAt: et("2026-10-07"), direction: "outbound", opportunityId: id })]);
    expect(late.rows[0].miss).toEqual({ kind: "after", at: et("2026-10-07"), what: "Outbound call" });
    // Something before it that doesn't count, and why.
    const missed = run(({ opp: id }) => [call({ ownerId: REP_A, occurredAt: et("2026-10-02"), direction: "inbound", result: "missed", opportunityId: id })]);
    expect(missed.rows[0].miss).toEqual({ kind: "not_counted", at: et("2026-10-02"), what: "Inbound call, missed" });
    const on3d = run(({ lead: id }) => [email({ ownerId: REP_A, occurredAt: et("2026-10-03"), kind: "email_outbound", leadId: id })], et("2026-10-01"), {}, true);
    expect(on3d.rows[0].miss).toMatchObject({ kind: "not_counted", what: "Email (a 3-D builder quote needs a call)" });
  });

  it("a manually logged, verified conversation counts", () => {
    expect(run(({ opp: id }) => [activity({ ownerId: REP_A, occurredAt: et("2026-10-03"), kind: "conversation", opportunityId: id })]).withConversation).toBe(1);
  });

  it("excludes quotes whose customer relationship began before call data existed", () => {
    const r = run(() => [], et("2026-09-10"));
    expect(r.quotes).toBe(0);
    expect(r.excludedBeforeCoverage).toBe(1);
    expect(r.rate.value).toBeNull();
    expect(r.coverage.unavailable).toBe(true);
  });
});

describe("talk before quote: each customer counts once", () => {
  const origin = et("2026-10-01");
  // A customer who asked twice and got two quotes (two opportunities on one account).
  function twoQuotes(acts: (o1: string, o2: string) => ReturnType<typeof call>[], rules: Partial<BusinessRules> = {}, link: "account" | "lead" = "account") {
    const l = lead({ ownerId: REP_A, createdAt: origin, isConverted: true });
    const o1 = opp({ ownerId: REP_A, createdAt: origin, accountId: "001X1", leadId: l.id });
    const o2 = opp({ ownerId: REP_A, createdAt: origin, accountId: link === "account" ? "001X1" : null, leadId: link === "lead" ? l.id : null });
    const quotes = [quote(o1.id, Q), quote(o2.id, et("2026-10-20", "10:00"))];
    return computeTalkBeforeQuote(ctx({ leads: [l], opportunities: [o1, o2], quotes, activities: acts(o1.id, o2.id) }, asOf, rules), ONLY_A, R);
  }
  const callOn = (oppId: string, at: Date) => call({ ownerId: REP_A, occurredAt: at, direction: "outbound", opportunityId: oppId });

  it("one conversation before the first quote covers both quotes", () => {
    const r = twoQuotes((o1) => [callOn(o1, et("2026-10-02"))]);
    expect(r.quotes).toBe(1);
    expect(r.withConversation).toBe(1);
    expect(r.rows[0].opportunityIds).toHaveLength(2);
    expect(r.rate.value).toBe(100);
  });

  it("is judged by the first quote, with the activity of both opportunities", () => {
    // Logged on the second opportunity, still before the first quote.
    expect(twoQuotes((_o1, o2) => [callOn(o2, et("2026-10-03"))]).withConversation).toBe(1);
    // Only between the two quotes: the customer was first quoted without a conversation.
    expect(twoQuotes((_o1, o2) => [callOn(o2, et("2026-10-10"))]).withConversation).toBe(0);
  });

  it("quotes sharing the lead they came from are one customer too", () => {
    expect(twoQuotes((o1) => [callOn(o1, et("2026-10-02"))], {}, "lead").quotes).toBe(1);
  });

  it("different customers stay separate", () => {
    const l1 = lead({ ownerId: REP_A, createdAt: origin, isConverted: true });
    const l2 = lead({ ownerId: REP_A, createdAt: origin, isConverted: true });
    const o1 = opp({ ownerId: REP_A, createdAt: origin, leadId: l1.id, accountId: "001A" });
    const o2 = opp({ ownerId: REP_A, createdAt: origin, leadId: l2.id, accountId: "001B" });
    const r = computeTalkBeforeQuote(
      ctx({ leads: [l1, l2], opportunities: [o1, o2], quotes: [quote(o1.id, Q), quote(o2.id, Q)], activities: [callOn(o1.id, et("2026-10-02"))] }, asOf),
      ONLY_A,
      R,
    );
    expect(r.quotes).toBe(2);
    expect(r.withConversation).toBe(1);
  });

  it("can count each quote separately again", () => {
    const r = twoQuotes((o1) => [callOn(o1, et("2026-10-02"))], { talkBeforeQuoteOncePerCustomer: false });
    expect(r.quotes).toBe(2);
    // The call was logged on the first opportunity only, so the second quote counts as a miss.
    expect(r.withConversation).toBe(1);
  });
});

describe("talk before quote: only the quote rep's own contact counts (18 Dec 2026)", () => {
  const ACC = "001ACC000000001AAA";
  const OFFICE = "005Z00000000009AAA"; // a Salesforce user who isn't on the sales roster
  const before = et("2026-10-03", "11:00");
  // REP_A's quote on an account, and another deal on the same account owned by REP_B (never quoted).
  function run(acts: (ids: { opp: string; lead: string; otherOpp: string }) => ReturnType<typeof call>[], rules: Partial<BusinessRules> = {}) {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-10-01"), isConverted: true, convertedAccountId: ACC });
    const o = opp({ ownerId: REP_A, leadId: l.id, createdAt: et("2026-10-01"), accountId: ACC });
    const o2 = opp({ ownerId: REP_B, createdAt: et("2026-09-20"), accountId: ACC });
    const r = computeTalkBeforeQuote(
      ctx({ leads: [l], opportunities: [o, o2], quotes: [quote(o.id, Q)], activities: acts({ opp: o.id, lead: l.id, otherOpp: o2.id }) }, asOf, rules),
      ONLY_A,
      R,
    );
    return r.rows[0];
  }

  it("is the decided default; the other measures still count anyone's contact", () => {
    expect(DEFAULT_BUSINESS_RULES.talkBeforeQuoteRepOnly).toBe(true);
    expect(DEFAULT_BUSINESS_RULES.customerActivityByAnyUser).toBe(true);
    expect(RULE_GROUPS.find((g) => g.key === "talk_before_quote")!.fields).toContain("talkBeforeQuoteRepOnly");
    expect(RULE_FIELDS.talkBeforeQuoteRepOnly.type).toBe("bool");
  });

  it("another salesperson's email linked through the same account doesn't count", () => {
    const row = run(() => [email({ ownerId: REP_B, occurredAt: before, kind: "email_outbound", accountId: ACC })]);
    expect(row).toMatchObject({ talked: false, miss: { kind: "not_counted", what: "Email by someone other than the rep" } });
  });

  it("nor one on another deal of the same account, nor one by office staff", () => {
    expect(run(({ otherOpp }) => [email({ ownerId: REP_B, occurredAt: before, kind: "email_outbound", opportunityId: otherOpp, accountId: ACC })]).talked).toBe(false);
    expect(run(() => [email({ ownerId: OFFICE, occurredAt: before, kind: "email_outbound", accountId: ACC })]).talked).toBe(false);
  });

  it("another salesperson's call doesn't count either: a voicemail, or a long answered call", () => {
    const vm = run(() => [call({ ownerId: REP_B, occurredAt: before, direction: "outbound", result: "voicemail", durationSeconds: 20, accountId: ACC })]);
    expect(vm).toMatchObject({ talked: false, miss: { kind: "not_counted", what: "Outbound call by someone other than the rep" } });
    expect(run(({ opp: id }) => [call({ ownerId: REP_B, occurredAt: before, direction: "inbound", result: "connected", durationSeconds: 600, opportunityId: id })]).talked).toBe(false);
    expect(run(({ opp: id }) => [activity({ ownerId: REP_B, occurredAt: before, kind: "conversation", opportunityId: id })]).talked).toBe(false);
  });

  it("the rep's own email or voicemail still counts, on the account or on another deal of it", () => {
    expect(run(() => [email({ ownerId: REP_A, occurredAt: before, kind: "email_outbound", accountId: ACC })])).toMatchObject({ talked: true, conversationType: "email" });
    const vm = run(({ otherOpp }) => [call({ ownerId: REP_A, occurredAt: before, direction: "outbound", result: "voicemail", durationSeconds: 20, opportunityId: otherOpp, accountId: ACC })]);
    expect(vm).toMatchObject({ talked: true, conversationType: "outbound_call" });
  });

  it("a colleague's earlier contact is skipped: the rep's own later call before the quote is the one shown", () => {
    const row = run(({ opp: id }) => [
      email({ ownerId: REP_B, occurredAt: et("2026-10-02"), kind: "email_outbound", accountId: ACC }),
      call({ ownerId: REP_A, occurredAt: et("2026-10-04"), direction: "outbound", result: "voicemail", durationSeconds: 15, opportunityId: id }),
    ]);
    expect(row).toMatchObject({ talked: true, conversationType: "outbound_call", conversationAt: et("2026-10-04") });
  });

  it("with the setting off, \"Contact by any user counts\" decides", () => {
    const colleague = () => [email({ ownerId: REP_B, occurredAt: before, kind: "email_outbound", accountId: ACC })];
    expect(run(colleague, { talkBeforeQuoteRepOnly: false }).talked).toBe(true);
    expect(run(colleague, { talkBeforeQuoteRepOnly: false, customerActivityByAnyUser: false }).talked).toBe(false);
  });

  it("rules saved before this change load with the decided default", () => {
    const saved: Record<string, unknown> = { ...DEFAULT_BUSINESS_RULES, talkBeforeQuoteMinSeconds: 90 };
    delete saved.talkBeforeQuoteRepOnly;
    // The same merge the database layer does when it reads the saved rules.
    const loaded = businessRulesSchema.parse({ ...DEFAULT_BUSINESS_RULES, ...saved });
    expect(loaded.talkBeforeQuoteRepOnly).toBe(true);
    expect(loaded.talkBeforeQuoteMinSeconds).toBe(90);
  });
});
