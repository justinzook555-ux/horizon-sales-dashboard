import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Viewer } from "@/lib/auth/permissions";
import type { Activity, Dataset, Lead, Opportunity, Quote } from "@/lib/domain/types";
import { REPS, REP_A, REP_B, call, email, et, lead, opp, quote } from "./helpers";

/**
 * The Action Center checklist, end to end against the sample-data store:
 * the twelve-point specification's fifteen test scenarios. Records are
 * synthetic and the clock is fixed at Wednesday 16 December 2026, 10:00 AM
 * Eastern, so every deadline is predictable.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void fn() }));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));

const { getRepository } = await import("@/lib/data");
const { resetDemoState } = await import("@/lib/data/demo/demo-repository");
const { ForbiddenError } = await import("@/lib/auth/permissions");
const svc = await import("@/lib/services/checklist");
const { loadWorld } = await import("@/lib/services/world");
const { computeScorecard } = await import("@/lib/metrics/scorecard");
const { buildChecklist, describeTouch, findTask, taskKey } = await import("@/lib/metrics/checklist");
const { rangeFromKeys } = await import("@/lib/time/ranges");

const admin: Viewer = { userId: "admin", email: null, name: "Administrator", role: "admin", repId: null };
const team: Viewer = { userId: "team", email: null, name: "Sales team", role: "management", repId: null };
const repA: Viewer = { userId: `rep:${REP_A}`, email: null, name: "Rep A", role: "management", repId: REP_A };
const repB: Viewer = { userId: `rep:${REP_B}`, email: null, name: "Rep B", role: "management", repId: REP_B };

const GOOD = "Spoke with the customer at the lot this morning; they're comparing two sizes and I'll call Friday with prices.";

// --- The records -------------------------------------------------------------

let L1: Lead; // Rep A, new today: a call will arrive for it
let L2: Lead; // Rep A, new today: no evidence
let L3: Lead; // Rep A, new today
let L4: Lead; // Rep A, new today
let LB: Lead; // Rep B, new today
let O1: Opportunity; // Rep A, quoted Wed 9 Dec: day-2 window done, day-7 window open
let O3D: Opportunity; // Rep A, 3-D quote on Mon 14 Dec: phone call required
let data: Dataset;

function build(): Dataset {
  L1 = lead({ ownerId: REP_A, createdAt: et("2026-12-16", "08:30"), name: "Lead One" });
  L2 = lead({ ownerId: REP_A, createdAt: et("2026-12-16", "08:40"), name: "Lead Two" });
  L3 = lead({ ownerId: REP_A, createdAt: et("2026-12-16", "08:50"), name: "Lead Three" });
  L4 = lead({ ownerId: REP_A, createdAt: et("2026-12-16", "09:00"), name: "Lead Four" });
  LB = lead({ ownerId: REP_B, createdAt: et("2026-12-16", "08:45"), name: "Lead Bee", productLine: "Kennels" });
  O1 = opp({ ownerId: REP_A, name: "Quote One", accountName: "Quote One", createdAt: et("2026-12-08", "10:00") });
  O3D = opp({ ownerId: REP_A, name: "Three D", accountName: "Three D", createdAt: et("2026-12-14", "09:00"), is3d: true });
  const quotes: Quote[] = [quote(O1.id, et("2026-12-09", "10:00"), 12000, { sentAt: et("2026-12-09", "10:00") }), quote(O3D.id, et("2026-12-14", "10:00"), 9000, { sentAt: et("2026-12-14", "10:00") })];
  const activities: Activity[] = [
    // Day-2 follow-up on Quote One, Thursday 10 December.
    call({ ownerId: REP_A, occurredAt: et("2026-12-10", "11:00"), direction: "outbound", opportunityId: O1.id }),
  ];
  return { leads: [L1, L2, L3, L4, LB], opportunities: [O1, O3D], quotes, activities, sales: [], salesSource: "quickbooks", isDemo: true };
}

type DemoGlobal = { __horizonDemo?: { dataset: Dataset; reps: typeof REPS } };

/** Puts the synthetic records in the sample-data store (again after the clock moves to a new day). */
async function install() {
  await getRepository().getReps(); // creates or refreshes the store for today
  const g = globalThis as DemoGlobal;
  g.__horizonDemo!.dataset = data;
  g.__horizonDemo!.reps = REPS.map((r) => ({ ...r, productLines: [...r.productLines] }));
}

function at(iso: string) {
  vi.setSystemTime(new Date(iso));
}

async function add(a: Activity) {
  data.activities.push(a);
  await install();
}

const K = {
  lead: (l: Lead) => taskKey({ kind: "lead", id: l.id, action: "first_contact", milestone: null }),
  fu: (o: Opportunity, m: string) => taskKey({ kind: "opp", id: o.id, action: "follow_up", milestone: m }),
};

const page = (v: Viewer, sp: Record<string, string> = {}) => svc.getChecklistPage(v, sp);
const stored = async (key: string) => (await getRepository().getChecklistTasks({ keys: [key] }))[0];
const events = async (key: string) => (await getRepository().getChecklistEvents({ taskKey: key, limit: 100 })).map((e) => e.type).reverse();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("2026-12-16T15:00:00Z"); // Wed 10:00 AM Eastern
  resetDemoState();
  data = build();
  await install();
});

afterAll(() => {
  vi.useRealTimers();
});

describe("Action Center checklist", () => {
  it("1. a qualifying call, then the check-off: Verified Complete with the evidence and a link", async () => {
    expect((await page(repA)).actions.map((r) => r.key)).toContain(K.lead(L1));
    await add(call({ ownerId: REP_A, occurredAt: et("2026-12-16", "09:45"), direction: "outbound", leadId: L1.id }));

    const r = await svc.checkOff(repA, K.lead(L1));
    expect(r.kind).toBe("verified");
    const s = await stored(K.lead(L1));
    expect(s).toMatchObject({ state: "done", verification: "verified", completedBy: repA.userId, completedByName: "Rep A", review: null });
    expect(s.evidence?.label).toMatch(/Outbound call/);
    expect(s.evidence?.link).toBeTruthy();
    expect(await events(K.lead(L1))).toEqual(["checked_verified"]);
    expect((await page(repA)).actions.map((x) => x.key)).not.toContain(K.lead(L1));
  });

  it("2. a check-off without evidence is not completed: the salesperson is asked to explain", async () => {
    await page(repA);
    const r = await svc.checkOff(repA, K.lead(L2));
    expect(r.kind).toBe("unverified");
    if (r.kind === "unverified") {
      expect(r.why).toMatch(/No call or email to the lead on or after Dec 16/);
      expect(r.proof).toMatch(/outbound call/);
    }
    expect((await stored(K.lead(L2))).state).toBe("open");
    expect((await page(repA)).actions.map((x) => x.key)).toContain(K.lead(L2));
  });

  it("3. a written explanation: blank and generic answers are refused; a real one goes to review, kept apart from verified items", async () => {
    await page(repA);
    expect(await svc.explainCompletion(repA, K.lead(L2), "in_person", "")).toMatchObject({ kind: "error" });
    expect(await svc.explainCompletion(repA, K.lead(L2), "in_person", "Done")).toMatchObject({ kind: "error" });
    expect(await svc.explainCompletion(repA, K.lead(L2), "in_person", "Taken care of")).toMatchObject({ kind: "error" });
    expect(await svc.explainCompletion(repA, K.lead(L2), "made_up", GOOD)).toMatchObject({ kind: "error" });

    const r = await svc.explainCompletion(repA, K.lead(L2), "in_person", GOOD);
    expect(r).toEqual({ kind: "explained", status: "Manually Completed — Pending Review" });
    const s = await stored(K.lead(L2));
    expect(s).toMatchObject({ state: "done", verification: "manual", review: "pending", reason: "in_person", explanation: GOOD, completedBy: repA.userId });
    expect(s.verifyNote).toMatch(/No call or email to the lead/);

    const mine = await page(repA);
    expect(mine.actions.map((x) => x.key)).not.toContain(K.lead(L2));
    const review = await page(admin, { tab: "review" });
    expect(review.counts.review).toBe(1);
    expect(review.review!.items.map((i) => i.key)).toEqual([K.lead(L2)]);
    expect(review.review!.items[0]).toMatchObject({ explanation: GOOD, reason: "Spoke with the customer in person", repName: "Rep A" });
    const done = await page(admin, { tab: "completed", kind: "verified" });
    expect(done.completed.map((c) => c.key)).not.toContain(K.lead(L2));
  });

  it("4. approve: leaves the review list, stays marked as management-approved, and only the administrator can do it", async () => {
    await page(repA);
    await svc.explainCompletion(repA, K.lead(L2), "other_phone", GOOD);
    await expect(svc.decide(repA, K.lead(L2), "approve", "")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(svc.decide(team, K.lead(L2), "approve", "")).rejects.toBeInstanceOf(ForbiddenError);

    expect(await svc.decide(admin, K.lead(L2), "approve", "Fine.")).toEqual({ ok: true });
    expect((await stored(K.lead(L2))).review).toBe("approved");
    expect((await page(admin, { tab: "review" })).counts.review).toBe(0);
    expect(await events(K.lead(L2))).toEqual(["explained", "approved"]);
    const approved = await page(admin, { tab: "review", status: "approved" });
    expect(approved.review!.items[0].history.map((h) => h.what)).toEqual(["Checked off with an explanation", "Approved by management"]);
  });

  it("5. reopen: back on the salesperson's list with management's note; the explanation stays in the history", async () => {
    await page(repA);
    await svc.explainCompletion(repA, K.lead(L3), "untracked_email", GOOD);
    expect(await svc.decide(admin, K.lead(L3), "reopen", "Please call them; email isn't enough for a new lead.")).toEqual({ ok: true });

    const row = (await page(repA)).actions.find((x) => x.key === K.lead(L3));
    expect(row).toMatchObject({ state: "reopened", managerNote: "Please call them; email isn't enough for a new lead." });
    const history = await getRepository().getChecklistEvents({ taskKey: K.lead(L3), limit: 10 });
    expect(history.find((e) => e.type === "explained")?.body).toBe(GOOD);
  });

  it("6. request clarification: shown in the salesperson's Action Center; their answer returns it for review", async () => {
    await page(repA);
    await svc.explainCompletion(repA, K.lead(L4), "customer_contacted", GOOD);
    expect(await svc.decide(admin, K.lead(L4), "clarify", "short")).toMatchObject({ ok: false });
    expect(await svc.decide(admin, K.lead(L4), "clarify", "Which number did they call you from?")).toEqual({ ok: true });

    const mine = await page(repA);
    expect(mine.clarifications.map((r) => r.key)).toEqual([K.lead(L4)]);
    expect(mine.clarifications[0]).toMatchObject({ managerNote: "Which number did they call you from?", explanation: GOOD });
    expect((await page(admin, { tab: "review" })).counts.review).toBe(0);

    expect(await svc.answerClarification(repA, K.lead(L4), "They called my cell, 555-0100, which isn't connected to RingCentral.")).toEqual({ ok: true });
    expect((await stored(K.lead(L4))).review).toBe("clarified");
    expect((await page(admin, { tab: "review" })).counts.review).toBe(1);
  });

  it("7. Follow Up Later: needs a reason, moves the item to Scheduled, keeps the original due date", async () => {
    await page(repA);
    const key = K.lead(L2);
    const due = (await stored(key)).dueAt;
    expect(await svc.postpone(repA, key, "2026-12-17", "")).toMatchObject({ ok: false });
    expect(await svc.postpone(repA, key, "2026-12-16", "Customer asked for a call tomorrow morning")).toMatchObject({ ok: false });
    expect(await svc.postpone(repA, key, "2027-06-01", "Customer asked for a call next summer please")).toMatchObject({ ok: false });
    expect(await svc.postpone(repA, key, "2026-12-17", "Customer asked for a call tomorrow morning")).toEqual({ ok: true, until: "2026-12-17" });

    const p = await page(repA);
    expect(p.actions.map((r) => r.key)).not.toContain(key);
    expect(p.scheduled.map((r) => r.key)).toEqual([key]);
    expect(p.scheduled[0]).toMatchObject({ snoozeUntil: "2026-12-17", snoozeCount: 1, snoozeReason: "Customer asked for a call tomorrow morning" });
    expect((await stored(key)).dueAt).toBe(due);
    expect((await stored(key)).state).toBe("snoozed");
  });

  it("8. a scheduled item comes back by itself on its date", async () => {
    await page(repA);
    const key = K.lead(L2);
    await svc.postpone(repA, key, "2026-12-17", "Customer asked for a call tomorrow morning");
    at("2026-12-17T14:00:00Z"); // Thu 9:00 AM Eastern
    await install();
    const p = await page(repA);
    const row = p.actions.find((r) => r.key === key);
    // Back on the day it was postponed to: it's one of today's tasks (changed 17 Dec 2026; it used to show as overdue).
    expect(row).toMatchObject({ returned: true, state: "open", group: "today", dueLabel: "Back today" });
    expect(p.scheduled.map((r) => r.key)).not.toContain(key);
  });

  it("9. a delayed sync: explained as not synchronized yet, then upgraded to Verified Complete when the call arrives", async () => {
    await page(repA);
    const key = K.lead(L2);
    expect(await svc.explainCompletion(repA, key, "not_synced", "Called from my desk phone at 9:20, it should come through RingCentral later today.")).toEqual({
      kind: "explained",
      status: "Pending Verification",
    });
    expect((await page(admin, { tab: "review" })).counts.review).toBe(1);

    await add(call({ ownerId: REP_A, occurredAt: et("2026-12-16", "09:20"), direction: "outbound", leadId: L2.id }));
    const after = await page(admin, { tab: "review" });
    expect(after.counts.review).toBe(0);
    const s = await stored(key);
    expect(s).toMatchObject({ state: "done", verification: "verified", review: "verified_later", reason: "not_synced" });
    expect(s.explanation).toMatch(/desk phone/);
    expect(s.evidence?.label).toMatch(/Outbound call/);
    expect(await events(key)).toEqual(["explained", "evidence_arrived"]);
    // No duplicate task.
    expect((await getRepository().getChecklistTasks({ keys: [key] })).length).toBe(1);
    // Still listed among explained items, marked as verified later.
    const manual = await page(admin, { tab: "completed", kind: "manual" });
    expect(manual.completed.find((c) => c.key === key)?.status).toBe("Verified Complete (after explanation)");
  });

  it("10. each follow-up window is its own item: a completed day-2 window doesn't complete day 7, and day 14 appears when it opens", async () => {
    const w = await loadWorld();
    expect(findTask(w.ctx, K.fu(O1, "day2"))?.status).toBe("done");
    const open = (await page(repA)).actions.map((r) => r.key);
    expect(open).toContain(K.fu(O1, "day7"));
    expect(open).not.toContain(K.fu(O1, "day2"));
    expect(open).not.toContain(K.fu(O1, "day14"));

    // The day-2 call can't be used again for day 7.
    expect((await svc.checkOff(repA, K.fu(O1, "day7"))).kind).toBe("unverified");
    await add(call({ ownerId: REP_A, occurredAt: et("2026-12-15", "14:00"), direction: "outbound", opportunityId: O1.id }));
    expect((await svc.checkOff(repA, K.fu(O1, "day7"))).kind).toBe("verified");

    at("2026-12-21T15:00:00Z"); // Monday: day 14 (Dec 21 – 25) is open
    await install();
    const later = (await page(repA)).actions.map((r) => r.key);
    expect(later).toContain(K.fu(O1, "day14"));
    expect(later).not.toContain(K.fu(O1, "day7"));
    expect((await svc.checkOff(repA, K.fu(O1, "day14"))).kind).toBe("unverified");
    // Each window has its own record and key.
    const keys = (await getRepository().getChecklistTasks({ keys: ["day2", "day7", "day14"].map((m) => K.fu(O1, m)) })).map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("11. a salesperson can't check off, explain or postpone another salesperson's item", async () => {
    await page(repA);
    await expect(svc.checkOff(repB, K.lead(L1))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(svc.explainCompletion(repB, K.lead(L1), "in_person", GOOD)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(svc.postpone(repB, K.lead(L1), "2026-12-18", "Customer asked for a call on Friday")).rejects.toBeInstanceOf(ForbiddenError);
    // The shared team passcode can't act at all.
    await expect(svc.checkOff(team, K.lead(L1))).rejects.toBeInstanceOf(ForbiddenError);
    // Rep B's own list has only Rep B's items; Rep A's rows aren't actionable for Rep B.
    const b = await page(repB);
    expect(b.actions.every((r) => r.repId === REP_B)).toBe(true);
    expect(b.actions.map((r) => r.key)).toEqual([K.lead(LB)]);
    expect((await stored(K.lead(L1))).state).toBe("open");
  });

  it("12. completions persist across refreshes and syncs, with no duplicates and no repeated history", async () => {
    await page(repA);
    await svc.explainCompletion(repA, K.lead(L2), "in_person", GOOD);
    const before = (await getRepository().getChecklistTasks({ active: true })).length;
    const evBefore = (await getRepository().getChecklistEvents({ limit: 1000 })).length;
    for (let i = 0; i < 3; i++) {
      await install(); // a sync replaces the records
      const p = await page(repA);
      expect(p.actions.map((r) => r.key)).not.toContain(K.lead(L2));
    }
    expect((await getRepository().getChecklistTasks({ active: true })).length).toBe(before);
    expect((await getRepository().getChecklistEvents({ limit: 1000 })).length).toBe(evBefore);
    expect((await stored(K.lead(L2))).explanation).toBe(GOOD);
  });

  it("13. the third postponement of the same item is flagged for management", async () => {
    await page(repA);
    const key = K.fu(O1, "day7");
    for (const [i, day] of (["2026-12-17", "2026-12-18", "2026-12-21"] as const).entries()) {
      expect(await svc.postpone(repA, key, day, `Customer asked to wait, attempt number ${i + 1} noted`)).toMatchObject({ ok: true });
      const r = await page(admin, { tab: "review" });
      expect(r.review!.flagged.map((f) => f.key)).toEqual(i < 2 ? [] : [key]);
    }
    const r = await page(admin, { tab: "review" });
    expect(r.counts.review).toBe(1);
    expect(r.review!.flagged[0].postponements).toHaveLength(3);
    expect(r.review!.summary.find((s) => s.repId === REP_A)).toMatchObject({ postponed: 1, repeated: 1 });

    expect(await svc.decide(admin, key, "acknowledge", "")).toEqual({ ok: true });
    expect((await page(admin, { tab: "review" })).review!.flagged).toEqual([]);
    // Snoozing never closes the follow-up: it is still open in the data.
    expect(findTask((await loadWorld()).ctx, key)?.status).toBe("open");
  });

  it("14. unrelated activity doesn't verify: another lead's call, or an email on a quote that needs a phone call", async () => {
    await page(repA);
    await add(call({ ownerId: REP_A, occurredAt: et("2026-12-16", "09:30"), direction: "outbound", leadId: L3.id }));
    expect((await svc.checkOff(repA, K.lead(L2))).kind).toBe("unverified");

    // The 3-D quote's day-2 window: a personal email doesn't count, a call does.
    await add(email({ ownerId: REP_A, occurredAt: et("2026-12-15", "10:00"), kind: "email_outbound", opportunityId: O3D.id, subject: "Your quote" }));
    const r = await svc.checkOff(repA, K.fu(O3D, "day2"));
    expect(r.kind).toBe("unverified");
    if (r.kind === "unverified") expect(r.why).toMatch(/phone call/);
    // An inbound call from the customer isn't a follow-up either.
    await add(call({ ownerId: REP_A, occurredAt: et("2026-12-15", "11:00"), direction: "inbound", opportunityId: O3D.id }));
    expect((await svc.checkOff(repA, K.fu(O3D, "day2"))).kind).toBe("unverified");
    await add(call({ ownerId: REP_A, occurredAt: et("2026-12-15", "15:00"), direction: "outbound", opportunityId: O3D.id }));
    expect((await svc.checkOff(repA, K.fu(O3D, "day2"))).kind).toBe("verified");
  });

  it("14b. a teammate's call follows the scoring setting \"Contact by any user counts\"", async () => {
    const rules = (globalThis as { __horizonDemo?: { rules: { customerActivityByAnyUser: boolean } } }).__horizonDemo!.rules;
    rules.customerActivityByAnyUser = false;
    await page(repA);
    await add(call({ ownerId: REP_B, occurredAt: et("2026-12-15", "11:00"), direction: "outbound", opportunityId: O3D.id }));
    expect((await svc.checkOff(repA, K.fu(O3D, "day2"))).kind).toBe("unverified");
    rules.customerActivityByAnyUser = true; // the current setting: anyone's call on the customer counts, as it does for the score
    expect((await svc.checkOff(repA, K.fu(O3D, "day2"))).kind).toBe("verified");
  });

  it("15. a manual completion changes no other category; once approved it counts toward Action items done only", async () => {
    // Management decision (17 December 2026): "Action items done" counts items proved by the data
    // or explained and approved. Every other category still reads only Salesforce and RingCentral.
    const card = async () => {
      const w = await loadWorld();
      return computeScorecard(w.ctx, w.targets, { repIds: [REP_A, REP_B], productLine: null, range: rangeFromKeys("2026-12-01", "2026-12-31", w.rules.timezone) });
    };
    type Card = Awaited<ReturnType<typeof card>>;
    const otherCategories = (c: Card) =>
      JSON.stringify({ ...c, reps: c.reps.map((r) => ({ ...r, metrics: { ...r.metrics, action_items: null } })), categories: { ...c.categories, action_items: null } });
    const doneItems = (c: Card) => {
      const d = c.reps.find((r) => r.repId === REP_A)!.metrics.action_items.detail;
      return d?.kind === "rate" ? d.num : null;
    };
    await page(repA);
    const before = await card();
    await svc.explainCompletion(repA, K.lead(L2), "in_person", GOOD);
    await page(repA);
    const explained = await card();
    expect(otherCategories(explained)).toBe(otherCategories(before));
    // Waiting for review: not done yet.
    expect(doneItems(explained)).toBe(doneItems(before));
    await svc.decide(admin, K.lead(L2), "approve", "");
    await svc.postpone(repA, K.fu(O1, "day7"), "2026-12-18", "Customer is away until Friday this week");
    await page(repA);
    const after = await card();
    expect(otherCategories(after)).toBe(otherCategories(before));
    expect(doneItems(after)).toBe(doneItems(before)! + 1);
    // And the task list itself still shows the lead as not contacted in the data.
    expect(findTask((await loadWorld()).ctx, K.lead(L2))?.status).toBe("open");
  });

  it("undo: an explained completion can be undone shortly after, and the history keeps both steps", async () => {
    await page(repA);
    await svc.explainCompletion(repA, K.lead(L2), "in_person", GOOD);
    expect(await svc.undoCompletion(repB, K.lead(L2))).toMatchObject({ ok: false });
    expect(await svc.undoCompletion(repA, K.lead(L2))).toEqual({ ok: true });
    expect((await stored(K.lead(L2))).state).toBe("open");
    expect(await events(K.lead(L2))).toEqual(["explained", "undone"]);
    // Too late after ten minutes.
    await svc.explainCompletion(repA, K.lead(L2), "in_person", GOOD);
    at("2026-12-16T15:11:00Z");
    expect(await svc.undoCompletion(repA, K.lead(L2))).toMatchObject({ ok: false });
  });

  it("activity arriving with a sync completes an item without a check-off", async () => {
    await page(repA);
    await add(call({ ownerId: REP_A, occurredAt: et("2026-12-16", "09:50"), direction: "outbound", leadId: L1.id }));
    const p = await page(repA);
    expect(p.actions.map((r) => r.key)).not.toContain(K.lead(L1));
    expect(await stored(K.lead(L1))).toMatchObject({ state: "done", verification: "verified", autoDetected: true, completedByName: "Dashboard (automatic)" });
    expect(await events(K.lead(L1))).toEqual(["auto_verified"]);
  });

  it("starts from the configured date: older work isn't loaded onto the checklist", async () => {
    data.leads.push(lead({ ownerId: REP_A, createdAt: et("2026-12-04", "09:00"), name: "Old Lead" }));
    await install();
    const w = await loadWorld();
    const keys = buildChecklist(w.ctx, { repIds: [REP_A], productLine: null }).map((t) => t.customerName);
    expect(keys).not.toContain("Old Lead");
    expect(keys).toContain("Lead Two");
  });

  it("today's tasks come first, then overdue, then coming up", async () => {
    data.leads.push(lead({ ownerId: REP_A, createdAt: et("2026-12-14", "09:00"), name: "Monday Lead" }));
    await install();
    const rows = (await page(repA)).actions;
    const groups = rows.map((r) => r.group);
    expect(groups).toContain("today");
    expect(groups).toContain("overdue");
    expect(groups.lastIndexOf("today")).toBeLessThan(groups.indexOf("overdue"));
    expect(rows.find((r) => r.customerName === "Monday Lead")?.group).toBe("overdue");
  });

  describe("only open work from the last 30 days", () => {
    async function widen() {
      // An early start date and a long lead look-back, so only the 30-day window decides.
      const repo = getRepository();
      await repo.saveRules({ ...(await repo.getRules()), actionChecklistStart: "2026-09-01", actionLeadLookbackDays: 120 }, "test");
      data.leads.push(lead({ ownerId: REP_A, createdAt: et("2026-11-10", "09:00"), name: "November Tenth" }));
      data.leads.push(lead({ ownerId: REP_A, createdAt: et("2026-11-20", "09:00"), name: "November Twentieth" }));
      await install();
    }
    const nov20 = async () => (await page(repA)).actions.find((r) => r.customerName === "November Twentieth");

    it("work due more than 30 days ago never joins the list", async () => {
      await widen();
      expect((await getRepository().getRules()).actionChecklistDays).toBe(30);
      const names = (await page(repA)).actions.map((r) => r.customerName);
      expect(names).toContain("November Twentieth");
      expect(names).not.toContain("November Tenth");
    });

    it("an open item comes off once it is older than 30 days; the history records it and management sees it counted", async () => {
      await widen();
      const row = await nov20();
      expect(row).toBeTruthy();
      at("2026-12-22T15:00:00Z"); // Tuesday: Nov 20 is now more than 30 days back
      await install();
      expect(await nov20()).toBeUndefined();
      expect(await stored(row!.key)).toMatchObject({ state: "closed", closedReason: "More than 30 days old, so it came off the checklist." });
      expect(await events(row!.key)).toEqual(["aged_out"]);
      const review = (await page(admin, { tab: "review", range: "last_30_days" })).review!;
      expect(review.summary.find((s) => s.repId === REP_A)?.agedOut).toBe(1);
    });

    it("a postponed item counts from the day it comes back, and shows under today's tasks that day", async () => {
      await widen();
      const row = await nov20();
      expect(await svc.postpone(repA, row!.key, "2026-12-22", "Customer is travelling and asked for a call next Tuesday")).toMatchObject({ ok: true });
      at("2026-12-22T15:00:00Z");
      await install();
      const back = await nov20();
      expect(back).toMatchObject({ group: "today", dueLabel: "Back today", returned: true });
      expect((await stored(row!.key)).state).not.toBe("closed");
    });
  });
});

describe("one line per customer, with the last touch point", () => {
  /** A second quote for the same customer (Quote One), sent Monday 14 December: its day-2 window is due today. */
  async function secondQuote(): Promise<Opportunity> {
    const O2 = opp({ ownerId: REP_A, name: "Quote One, second building", accountName: "Quote One", createdAt: et("2026-12-14", "08:00"), productLine: "Sheds" });
    data.opportunities.push(O2);
    data.quotes.push(quote(O2.id, et("2026-12-14", "11:00"), 6000, { sentAt: et("2026-12-14", "11:00") }));
    await install();
    return O2;
  }
  const line = async (v: Viewer, name: string) => (await page(v)).customers.filter((c) => c.customerName === name);

  it("each customer is listed once: all their open items sit on one line, most pressing first", async () => {
    const O2 = await secondQuote();
    const p = await page(repA);
    const names = p.customers.map((c) => c.customerName);
    expect(new Set(names).size).toBe(names.length);
    const lines = p.customers.filter((c) => c.customerName === "Quote One");
    expect(lines).toHaveLength(1);
    expect(lines[0].items.map((i) => i.key)).toEqual([K.fu(O2, "day2"), K.fu(O1, "day7")]);
    expect(lines[0]).toMatchObject({ group: "today", dueLabel: "By 5:00 PM today" });
    // Underneath, still two separate items, each with its own record.
    expect(p.actions.filter((r) => r.customerName === "Quote One")).toHaveLength(2);
    expect(lines[0].items[0].recordLabel).toBe("Quote · Sheds · $6,000");
    expect(p.counts.actions).toBe(p.customers.length);
  });

  it("callers we couldn't match to a customer keep a line each", async () => {
    // Two different minutes: the same minute would be read as one call logged twice.
    for (const [accountId, hm] of [["001000000000AAA", "08:15"], ["001000000000BBB", "08:40"]]) {
      data.activities.push(call({ ownerId: REP_A, occurredAt: et("2026-12-16", hm), direction: "inbound", result: "missed", durationSeconds: 0, accountId, phoneNumber: null }));
    }
    await install();
    expect(await line(repA, "Unknown caller")).toHaveLength(2);
  });

  it("one check-off covers the whole line: what the data proves is done, the rest is explained once", async () => {
    const O2 = await secondQuote();
    const [l] = await line(repA, "Quote One");
    // The rep calls about the first quote; the call reaches the dashboard before they tick the line.
    await add(call({ ownerId: REP_A, occurredAt: et("2026-12-16", "09:30"), direction: "outbound", opportunityId: O1.id }));
    const results = await svc.checkOffMany(repA, l.items.map((i) => i.key));
    expect(results.map((x) => [x.key, x.result.kind])).toEqual([
      [K.fu(O2, "day2"), "unverified"],
      [K.fu(O1, "day7"), "verified"],
    ]);
    expect(await line(repA, "Quote One")).toMatchObject([{ items: [{ key: K.fu(O2, "day2") }] }]);

    const explained = await svc.explainMany(repA, [K.fu(O2, "day2")], "other_phone", GOOD);
    expect(explained.map((x) => x.result.kind)).toEqual(["explained"]);
    expect(await line(repA, "Quote One")).toEqual([]);
    expect((await page(admin, { tab: "review" })).counts.review).toBe(1);
    // Each item keeps its own history.
    expect(await events(K.fu(O1, "day7"))).toEqual(["checked_verified"]);
    expect(await events(K.fu(O2, "day2"))).toEqual(["explained"]);
  });

  it("Follow Up Later moves the whole line to Scheduled, as one line", async () => {
    await secondQuote();
    const [l] = await line(repA, "Quote One");
    const keys = l.items.map((i) => i.key);
    expect(await svc.postponeMany(repA, keys, "2026-12-18", "Customer is away until Friday and asked for a call then")).toEqual({ ok: true, until: "2026-12-18" });
    const p = await page(repA);
    expect(p.customers.map((c) => c.customerName)).not.toContain("Quote One");
    const scheduled = p.scheduledCustomers.filter((c) => c.customerName === "Quote One");
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({ snoozeUntil: "2026-12-18", snoozeCount: 1 });
    expect(scheduled[0].items.map((i) => i.key).sort()).toEqual([...keys].sort());
  });

  it("a salesperson can't act on another salesperson's line", async () => {
    await secondQuote();
    const [l] = await line(repA, "Quote One");
    await expect(svc.checkOffMany(repB, l.items.map((i) => i.key))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(svc.postponeMany(repB, l.items.map((i) => i.key), "2026-12-18", "Customer is away until Friday and asked for a call then")).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("the last touch says what was last communicated, and who did it", async () => {
    // The day-2 call (Thursday 10 December) is the latest contact on Quote One.
    let [l] = await line(repA, "Quote One");
    expect(l.lastTouch).toMatchObject({ text: "You called · talked 2 min", when: "Dec 10, 11:00 AM", ago: "6 days ago" });
    expect(l.stage).toBe("Stage: Quoted");
    [l] = await line(admin, "Quote One");
    expect(l.lastTouch?.text).toBe("Rep A called · talked 2 min");

    // The customer writes back: their words in the subject line are the last touch.
    await add(email({ ownerId: REP_A, occurredAt: et("2026-12-15", "16:20"), kind: "email_inbound", opportunityId: O1.id, subject: "Re: your quote - can you do it in green?" }));
    [l] = await line(repA, "Quote One");
    expect(l.lastTouch).toMatchObject({ text: "Customer emailed: “Re: your quote - can you do it in green?”", ago: "Yesterday" });

    // A newer quote going out is the last touch on a quote with nothing since.
    const [three] = await line(repA, "Three D");
    expect(three.lastTouch).toMatchObject({ text: "Quote sent", when: "Dec 14, 10:00 AM" });

    // A new lead nobody has reached yet.
    const [two] = await line(repA, "Lead Two");
    expect(two.lastTouch).toBeNull();
  });

  it("describes each kind of contact in plain words", () => {
    const who = (id: string) => (id === REP_A ? "You" : "Rep B");
    const at = et("2026-12-15", "10:00");
    const base = { ownerId: REP_A, occurredAt: at };
    expect(describeTouch(call({ ...base, direction: "outbound", result: "voicemail", durationSeconds: 25 }), who)).toBe("You called · left a voicemail");
    expect(describeTouch(call({ ...base, direction: "outbound", result: "missed", durationSeconds: 0 }), who)).toBe("You called · no answer");
    expect(describeTouch(call({ ...base, ownerId: REP_B, direction: "outbound", result: "connected", durationSeconds: 40 }), who)).toBe("Rep B called · talked 40 sec");
    expect(describeTouch(call({ ...base, direction: "outbound", result: "unknown", durationSeconds: null, source: "salesforce_task", subject: "Call" }), who)).toBe("You logged a call");
    expect(describeTouch(call({ ...base, direction: "outbound", result: "unknown", durationSeconds: null, source: "salesforce_task", subject: "Wants delivery after New Year" }), who)).toBe("You logged a call: “Wants delivery after New Year”");
    expect(describeTouch(call({ ...base, direction: "inbound", result: "missed", durationSeconds: 0 }), who)).toBe("Customer called · missed");
    expect(describeTouch(email({ ...base, kind: "email_outbound", subject: "Your quote" }), who)).toBe("You emailed: “Your quote”");
    expect(describeTouch(email({ ...base, kind: "email_outbound", source: "salesforce_sequence", subject: "Checking in" } as never), who)).toBe("Sequence email sent: “Checking in”");
  });

  it("a window that ends at midnight is today's work on its last day, and says so", async () => {
    // Quote One's day-7 window covers Monday 14 to Friday 18 December (it closes at midnight).
    at("2026-12-18T15:00:00Z"); // Friday 10:00 AM Eastern
    await install();
    const [l] = await line(repA, "Quote One");
    const item = l.items.find((i) => i.key === K.fu(O1, "day7"))!;
    expect(item).toMatchObject({ group: "today", dueLabel: "By the end of today", detail: "Around day 7: Dec 14 – Dec 18" });
  });

  it("the browser gets a slim copy of each line: what to do and what was last said", async () => {
    const O2 = await secondQuote();
    const [l] = await line(repA, "Quote One");
    const v = svc.toLineView(l);
    expect(v).toMatchObject({ key: l.key, customerName: "Quote One", group: "today", dueLabel: "By 5:00 PM today", canAct: true });
    expect(v.items.map((i) => i.key)).toEqual([K.fu(O2, "day2"), K.fu(O1, "day7")]);
    // Two quotes: one instruction each, naming the quote.
    expect(v.todo).toEqual([svc.instruction(l.items[0]), svc.instruction(l.items[1])]);
    expect(v.todo[0]).toBe("Follow up on the $6,000 Sheds quote");
    // Working fields stay on the server.
    expect(Object.keys(v.items[0]).sort()).toEqual(["detail", "key", "title"]);
    expect(Object.keys(v.lastTouch!).sort()).toEqual(["ago", "label", "summarized", "text", "when"]);
    // The second quote went out after the last call, so that is the last touch.
    expect(v.lastTouch).toMatchObject({ label: "Last touch", text: "Quote sent", summarized: false });
  });

  it("a follow-up and a check-in on the same quote are one thing to do", () => {
    const item = (title: string) => ({ title, recordLabel: "Quote · High Profile Barn · $179,730", url: "u1" });
    const line = { items: [item("Follow up on this quote"), item("Check in on this high-value quote")], lastTouch: null } as unknown as Parameters<typeof svc.toLineView>[0];
    expect(svc.toLineView(line).todo).toEqual(["Follow up on the $179,730 High Profile Barn quote"]);
  });

  it("each kind of task reads as a plain instruction", () => {
    const say = (title: string, recordLabel: string) => svc.instruction({ title, recordLabel });
    expect(say("Check in on this high-value quote", "Quote · High Profile Barn · $179,730")).toBe("Check in on the $179,730 High Profile Barn quote");
    expect(say("Talk with this customer about the quote", "Quote · Sheds · $6,000")).toBe("Talk with this customer about the $6,000 Sheds quote");
    expect(say("Follow up on this quote", "Quote")).toBe("Follow up on this quote");
    expect(say("Contact this new lead", "Lead · Kennels")).toBe("Contact this new Kennels lead");
    expect(say("Contact this new lead", "Lead")).toBe("Contact this new lead");
    expect(say("Return this missed call", "Call")).toBe("Return this missed call");
  });

  it("the last email's summary replaces the subject line once it is written", async () => {
    const [l] = await line(repA, "Quote One");
    const touch = { ...l.lastTouch!, label: "Last email", text: "Rep A emailed: “Re: your quote”", job: { activityId: "00T000000000001", from: "email" as const, kind: "email_outbound" as const, repName: "Rep A", customerName: "Quote One", occurredAt: new Date() } };
    const withTouch = { ...l, lastTouch: touch };
    expect(svc.toLineView(withTouch).lastTouch).toMatchObject({ label: "Last email", text: "Rep A emailed: “Re: your quote”", summarized: false });
    const summaries = new Map([["00T000000000001", "Rep sent the revised layout and asked whether the customer wants to hold the price."]]);
    expect(svc.toLineView(withTouch, summaries).lastTouch).toMatchObject({ text: "Rep sent the revised layout and asked whether the customer wants to hold the price.", summarized: true });
  });
});


describe("dates on the Action Center", () => {
  it("reused formatters give the same text as before, and a bad date can't break the page", async () => {
    const { formatInTz } = await import("@/lib/format");
    const d = new Date("2026-12-16T15:04:00Z");
    const tz = "America/New_York";
    for (const o of [{ month: "short", day: "numeric" }, { weekday: "short", month: "short", day: "numeric" }, { hour: "numeric", minute: "2-digit" }] as const) {
      expect(formatInTz(d, tz, o)).toBe(d.toLocaleString("en-US", { timeZone: tz, ...o }));
    }
    expect(formatInTz(new Date(Number.NaN), tz, { month: "short", day: "numeric" })).toBe("Invalid Date");
    expect(formatInTz("not a date", tz, { hour: "numeric" })).toBe("Invalid Date");
  });
});

describe("a salesperson's page and their Action Center agree", () => {
  /** The Action Center's own split: one line per customer, in its most pressing part. */
  function acCounts(customers: { group: string; items: unknown[] }[]) {
    const out: Record<string, { customers: number; actions: number }> = { today: { customers: 0, actions: 0 }, overdue: { customers: 0, actions: 0 }, upcoming: { customers: 0, actions: 0 } };
    for (const c of customers) {
      out[c.group].customers++;
      out[c.group].actions += c.items.length;
    }
    return out;
  }

  async function busyDay() {
    // Overdue work and a second quote for an existing customer, so customers and actions differ.
    data.leads.push(lead({ ownerId: REP_A, createdAt: et("2026-12-14", "09:00"), name: "Monday Lead" }));
    const O2 = opp({ ownerId: REP_A, name: "Quote One, second building", accountName: "Quote One", createdAt: et("2026-12-14", "08:00") });
    data.opportunities.push(O2);
    data.quotes.push(quote(O2.id, et("2026-12-14", "11:00"), 6000, { sentAt: et("2026-12-14", "11:00") }));
    await install();
  }

  it("shows the same customers and the same counts, for every salesperson", async () => {
    await busyDay();
    for (const [repId, v] of [[REP_A, repA], [REP_B, repB]] as const) {
      const ac = await page(v);
      const mine = await svc.getRepWork(admin, repId, null);
      expect(mine.counts).toEqual(acCounts(ac.customers));
      expect(mine.lines.map((l) => l.key)).toEqual(ac.customers.map((c) => c.key));
      expect(mine.total.customers).toBe(ac.counts.actions);
      // And as the administrator sees that person in the Action Center.
      const forAdmin = await page(admin, { rep: repId });
      expect(mine.counts).toEqual(acCounts(forAdmin.customers));
    }
    const a = await svc.getRepWork(admin, REP_A, null);
    expect(a.total.actions).toBeGreaterThan(a.total.customers); // Quote One has two items on one line
  });

  it("reads without saving anything, and agrees before the Action Center has ever been opened", async () => {
    await busyDay();
    const before = await svc.getRepWork(admin, REP_A, null);
    expect(await getRepository().getChecklistTasks({})).toHaveLength(0);
    expect(before.counts).toEqual(acCounts((await page(repA)).customers));
  });

  it("an item postponed, explained or completed leaves both lists together", async () => {
    await busyDay();
    const first = (await page(repA)).customers;
    await svc.postpone(repA, K.lead(L2), "2026-12-17", "Customer asked for a call tomorrow morning");
    expect(await svc.explainCompletion(repA, K.lead(L3), "in_person", GOOD)).toMatchObject({ kind: "explained" });
    const after = await page(repA);
    const mine = await svc.getRepWork(admin, REP_A, null);
    expect(mine.counts).toEqual(acCounts(after.customers));
    expect(mine.total.actions).toBe(first.reduce((n, c) => n + c.items.length, 0) - 2);
  });

  it("follows the product line picked", async () => {
    await busyDay();
    const ac = await page(repB, { pl: "Kennels" });
    const mine = await svc.getRepWork(admin, REP_B, "Kennels");
    expect(mine.counts).toEqual(acCounts(ac.customers));
    expect((await svc.getRepWork(admin, REP_B, "Sheds")).total.customers).toBe(0);
  });

  it("says customers and actions apart", () => {
    expect(svc.workCountText({ customers: 29, actions: 40 })).toBe("29 customers • 40 actions");
    expect(svc.workCountText({ customers: 1, actions: 1 })).toBe("1 customer • 1 action");
  });
});

describe("the review count in the administrator's menu", () => {
  it("counts explanations waiting for a decision, for the administrator only, and drops when one is decided", async () => {
    await page(repA);
    expect(await svc.pendingReviewCount(admin)).toBe(0);
    await svc.explainCompletion(repA, K.lead(L2), "in_person", GOOD);
    await svc.explainCompletion(repA, K.lead(L3), "in_person", GOOD);
    expect(await svc.pendingReviewCount(admin)).toBe(2);
    expect(await svc.pendingReviewCount(team)).toBe(0);
    expect(await svc.pendingReviewCount(repA)).toBe(0);
    // The same number the Needs My Review tab shows.
    expect((await page(admin)).counts.review).toBe(2);
    await svc.decide(admin, K.lead(L2), "approve", "");
    expect(await svc.pendingReviewCount(admin)).toBe(1);
  });
});
