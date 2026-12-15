import { describe, expect, it, vi } from "vitest";
import type { Viewer } from "@/lib/auth/permissions";

/**
 * The dashboard, rep pages, leaderboard and exports all read the one
 * scoring function. This checks they report identical scores on the
 * sample data.
 */
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void fn() }));

const admin: Viewer = { userId: "u1", email: null, name: "Admin", role: "admin", repId: null };

const { getTeamScorecard, getRepScorecard, getScoreLeaderboard, getMetricScores } = await import("@/lib/services/scorecard");
const { buildReport, reportToCsv } = await import("@/lib/services/reports");

describe("one set of scores everywhere", () => {
  const sp = { range: "last_month" };

  it("team page, rep pages, leaderboard and export agree", async () => {
    const team = await getTeamScorecard(admin, sp);
    expect(team.rows.length).toBe(8);
    expect(team.rows.map((r) => r.name)).not.toContain("Mark Zook");
    expect(team.rows.map((r) => r.name)).not.toContain("Nicole Bucala");
    // 8 reps × 8 categories.
    expect(team.team.possible).toBe(64);

    const board = await getScoreLeaderboard(admin, { ...sp, board: "overall" });
    const byRep = new Map([...board.ranked, ...board.unranked].map((e) => [e.repId, e]));
    for (const r of team.rows) {
      expect(byRep.get(r.repId)?.display).toBe(r.eligible ? `${r.points}/${r.eligible}` : "—");
      const rep = await getRepScorecard(admin, r.repId, sp);
      expect(rep.score?.points).toBe(r.points);
      expect(rep.score?.eligible).toBe(r.eligible);
    }

    const report = await buildReport(admin, "scorecard", sp);
    const [teamRow] = report.sections.find((s) => s.title === "Team score")!.rows;
    expect(teamRow[0]).toBeCloseTo(team.team.percent ?? Number.NaN);
    expect(teamRow[1]).toBe(team.team.points);
    expect(teamRow[2]).toBe(team.team.eligible);
    const repRows = report.sections.find((s) => s.title === "Rep scorecard")!.rows;
    for (const r of team.rows) {
      const row = repRows.find((x) => x[0] === r.name)!;
      expect([row[2], row[3]]).toEqual([r.points, r.eligible]);
    }
    expect(reportToCsv(report)).toContain("DEMONSTRATION DATA");
  });

  it("a metric's drill-down matches the rep table cells", async () => {
    const team = await getTeamScorecard(admin, sp);
    const fu = await getMetricScores(admin, "follow_up", sp);
    for (const r of fu.reps) {
      const row = team.rows.find((x) => x.repId === r.repId)!;
      expect(r.cell).toEqual(row.cells.follow_up);
    }
    expect(fu.category.repsMet).toBe(team.categories.find((c) => c.key === "follow_up")!.repsMet);
  });
});
