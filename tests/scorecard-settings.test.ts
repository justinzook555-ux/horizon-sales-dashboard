import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Viewer } from "@/lib/auth/permissions";

/**
 * The Scorecard & targets settings actions, run against the sample-data
 * repository. redirect() is replaced by a throw so each action's outcome
 * message can be read.
 */

const viewers: Record<string, Viewer> = {
  admin: { userId: "u1", email: "admin@example.com", name: "Admin", role: "admin", repId: null },
  manager: { userId: "u2", email: null, name: "Manager", role: "management", repId: null },
};
let current: Viewer = viewers.admin;

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/services/world", () => ({ clearDatasetCache: () => {} }));
vi.mock("@/lib/auth/session", () => ({ requireViewer: async () => current }));

class Redirect extends Error {
  constructor(public url: string) {
    super(url);
  }
  get outcome() {
    const q = new URL(this.url, "http://x").searchParams;
    return { ok: q.get("ok"), error: q.get("error"), tab: q.get("tab") };
  }
}

async function run(action: (f: FormData) => Promise<unknown>, fields: Record<string, string | string[]>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const x of Array.isArray(v) ? v : [v]) f.append(k, x);
  try {
    await action(f);
  } catch (e) {
    if (e instanceof Redirect) return e.outcome;
    throw e;
  }
  throw new Error("action did not redirect");
}

const { applyRecommendedTargetsAction, approveScorecardTargetsAction, saveScorecardSettingsAction, saveScorecardTargetsAction } = await import("@/app/(app)/settings/actions");
const { getRepository } = await import("@/lib/data");
const { resetDemoState } = await import("@/lib/data/demo/demo-repository");

const open = async (measure: string, scope: string, scopeId: string | null) =>
  (await getRepository().getTargets()).filter((t) => t.kind === "target" && t.measure === measure && t.scope === scope && (t.scopeId ?? null) === scopeId && t.effectiveTo === null);

describe("scorecard settings", () => {
  beforeEach(() => {
    resetDemoState();
    current = viewers.admin;
  });

  it("saves the team goal and which categories are verified", async () => {
    const r = await run(saveScorecardSettingsAction, { teamScoreTarget: "85", "score:follow_up": "on", "score:win_rate": "on", "score:dollars_sold": "on" });
    expect(r.ok).toMatch(/2 of 8 categories/);
    const rules = await getRepository().getRules();
    expect(rules.scorecard).toEqual({ teamScoreTarget: 85, scoredMetrics: ["win_rate", "follow_up"] });
  });

  it("keeps the talk-after-quote data mark (no longer a category, but the Action Center still uses it)", async () => {
    const repo = getRepository();
    const rules = await repo.getRules();
    await repo.saveRules({ ...rules, scorecard: { ...rules.scorecard, scoredMetrics: ["engagement", "follow_up"] } }, "test");
    const r = await run(saveScorecardSettingsAction, { teamScoreTarget: "90", "score:follow_up": "on", "score:action_items": "on" });
    expect(r.ok).toMatch(/2 of 8 categories/);
    expect((await repo.getRules()).scorecard.scoredMetrics).toEqual(["engagement", "follow_up", "action_items"]);
    // Unticking a category removes it; the kept mark stays.
    await run(saveScorecardSettingsAction, { teamScoreTarget: "90", "score:action_items": "on" });
    expect((await repo.getRules()).scorecard.scoredMetrics).toEqual(["engagement", "action_items"]);
  });

  it("rejects an out-of-range team goal and leaves the rules alone", async () => {
    const before = (await getRepository().getRules()).scorecard;
    expect((await run(saveScorecardSettingsAction, { teamScoreTarget: "120" })).error).toMatch(/between 1% and 100%/);
    expect((await run(saveScorecardSettingsAction, { teamScoreTarget: "0" })).error).toMatch(/between 1% and 100%/);
    expect((await getRepository().getRules()).scorecard).toEqual(before);
  });

  it("management can look but not change", async () => {
    current = viewers.manager;
    expect((await run(saveScorecardSettingsAction, { teamScoreTarget: "80" })).error).toMatch(/Only administrators/);
    expect((await run(approveScorecardTargetsAction, { scope: "company" })).error).toMatch(/Only administrators/);
    expect((await run(saveScorecardTargetsAction, { status: "proposed", "t|same_day_contact_pct|company|": "50" })).error).toMatch(/Only administrators/);
  });

  it("adds changed targets, ends the earlier record, and stores talk time in minutes", async () => {
    const reps = await getRepository().getReps();
    const rep = reps.find((r) => !r.excluded)!;
    const r = await run(saveScorecardTargetsAction, {
      status: "approved",
      effectiveFrom: "2026-12-01",
      source: "Test",
      "t|same_day_contact_pct|company|": "60", // already 60 in the sample data: unchanged
      "t|talk_minutes_per_week|company|": "4.5",
      ["t|monthly_quotes_created|rep|" + rep.id]: "40",
      "t|win_rate_count|product_line|Barns": "",
    });
    expect(r.ok).toMatch(/Saved 2 targets from 2026-12-01/);
    const talk = await open("talk_minutes_per_week", "company", null);
    expect(talk.map((t) => [t.value, t.status, t.effectiveFrom])).toEqual([[270, "approved", "2026-12-01"]]);
    const quotes = await open("monthly_quotes_created", "rep", rep.id);
    expect(quotes.map((t) => t.value)).toEqual([40]);
    const all = (await getRepository().getTargets()).filter((t) => t.measure === "monthly_quotes_created" && t.scopeId === rep.id);
    expect(all.length).toBe(2); // the earlier goal is kept, now ended
    expect(all.find((t) => t.value !== 40)?.effectiveTo).toBe("2026-11-30");
  });

  it("refuses bad cells without saving anything", async () => {
    const before = (await getRepository().getTargets()).length;
    expect((await run(saveScorecardTargetsAction, { status: "proposed", "t|follow_up_all_pct|company|": "150" })).error).toMatch(/more than 100/);
    expect((await run(saveScorecardTargetsAction, { status: "proposed", "t|follow_up_all_pct|rep|NOPE": "50" })).error).toMatch(/not on the roster/);
    expect((await run(saveScorecardTargetsAction, { status: "proposed", "t|inbound_calls_per_week|company|": "5" })).error).toMatch(/Unknown measure/);
    // Dollars sold is no longer a scorecard category.
    expect((await run(saveScorecardTargetsAction, { status: "proposed", "t|monthly_sales_dollars|company|": "5000" })).error).toMatch(/Unknown measure/);
    expect((await run(saveScorecardTargetsAction, { status: "maybe", "t|follow_up_all_pct|company|": "50" })).error).toMatch(/proposed, provisional or approved/);
    expect((await getRepository().getTargets()).length).toBe(before);
  });

  it("applies the recommended company targets only where they differ", async () => {
    await run(saveScorecardTargetsAction, { status: "approved", "t|action_items_done_pct|company|": "60" });
    const r = await run(applyRecommendedTargetsAction, {});
    // The sample data uses the live targets (16 December 2026): calls, same-day, talk time and
    // talk before quote differ from the recommendations, plus action items done changed above.
    // Follow-up (90%) already matches, so it isn't added.
    expect(r.ok).toMatch(/Added 5 recommended company targets/);
    expect((await open("action_items_done_pct", "company", null)).map((t) => [t.value, t.status])).toEqual([[85, "proposed"]]);
    expect((await run(applyRecommendedTargetsAction, {})).ok).toMatch(/already in effect/);
  });

  it("approves the targets in effect for one scope, keeping their value and start date", async () => {
    await run(applyRecommendedTargetsAction, {});
    await run(saveScorecardTargetsAction, { status: "proposed", "t|action_items_done_pct|company|": "70" });
    const before = await open("action_items_done_pct", "company", null);
    expect(before.map((t) => [t.value, t.status])).toEqual([[70, "proposed"]]);
    const r = await run(approveScorecardTargetsAction, { scope: "company" });
    expect(r.ok).toMatch(/Approved \d+ company-wide target/);
    const after = await open("action_items_done_pct", "company", null);
    expect(after.map((t) => [t.value, t.status, t.effectiveFrom])).toEqual([[70, "approved", before[0].effectiveFrom]]);
    expect(after[0].notes).toMatch(/Approved by Admin/);
    // Product-line and rep targets are untouched; a second approval finds nothing to do.
    expect((await run(approveScorecardTargetsAction, { scope: "company" })).ok).toMatch(/already approved/);
    expect((await run(approveScorecardTargetsAction, { scope: "everyone" })).error).toMatch(/Unknown scope/);
  });
});
