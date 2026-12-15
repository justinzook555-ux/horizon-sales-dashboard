import { describe, expect, it } from "vitest";
import { computeEngagement } from "@/lib/metrics/engagement";
import { computeTalkBeforeQuote } from "@/lib/metrics/talk-before-quote";
import { ONLY_A, REP_A, activity, call, ctx, email, et, lead, opp, quote, range } from "./helpers";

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
  function run(acts: (ids: { opp: string; lead: string }) => ReturnType<typeof call>[], originAt = et("2026-10-01")) {
    const l = lead({ ownerId: REP_A, createdAt: originAt, isConverted: true });
    const o = opp({ ownerId: REP_A, leadId: l.id, createdAt: originAt });
    return computeTalkBeforeQuote(
      ctx({ leads: [l], opportunities: [o], quotes: [quote(o.id, Q)], activities: acts({ opp: o.id, lead: l.id }) }, asOf),
      ONLY_A,
      R,
    );
  }

  it("a connected call longer than 60 seconds before the quote counts (even if logged on the lead)", () => {
    const r = run(({ lead: id }) => [call({ ownerId: REP_A, occurredAt: et("2026-10-02"), direction: "outbound", durationSeconds: 61, leadId: id })]);
    expect(r.withConversation).toBe(1);
    expect(r.rate.value).toBe(100);
  });

  it("exactly 60 seconds does not count (must be greater than)", () => {
    expect(run(({ opp: id }) => [call({ ownerId: REP_A, occurredAt: et("2026-10-02"), direction: "inbound", durationSeconds: 60, opportunityId: id })]).withConversation).toBe(0);
  });

  it("a call after the first quote does not count", () => {
    expect(run(({ opp: id }) => [call({ ownerId: REP_A, occurredAt: et("2026-10-07"), direction: "inbound", durationSeconds: 600, opportunityId: id })]).withConversation).toBe(0);
  });

  it("voicemail or missed calls do not count regardless of length", () => {
    expect(
      run(({ opp: id }) => [call({ ownerId: REP_A, occurredAt: et("2026-10-02"), direction: "outbound", result: "voicemail", durationSeconds: 90, opportunityId: id })]).withConversation,
    ).toBe(0);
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
