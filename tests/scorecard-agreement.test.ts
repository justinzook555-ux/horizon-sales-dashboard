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
    const { board } = await getTeamScorecard(admin, sp);
    expect(board.rows.length).toBe(8);
    expect(board.rows.map((r) => r.fullName)).not.toContain("Mark Zook");
    expect(board.rows.map((r) => r.fullName)).not.toContain("Nicole Bucala");
    // 8 reps × the categories counting toward the score.
    expect(board.team.possible).toBe(8 * board.columns.length);

    const lb = await getScoreLeaderboard(admin, { ...sp, board: "overall" });
    const byRep = new Map([...lb.ranked, ...lb.unranked].map((e) => [e.repId, e]));
    for (const r of board.rows) {
      expect(byRep.get(r.repId)?.display).toBe(r.eligible ? `${r.points}/${r.eligible}` : "—");
      const rep = await getRepScorecard(admin, r.repId, sp);
      expect(rep.score?.points).toBe(r.points);
      expect(rep.score?.eligible).toBe(r.eligible);
    }

    const report = await buildReport(admin, "scorecard", sp);
    const [teamRow] = report.sections.find((s) => s.title === "Team score")!.rows;
    expect(teamRow[0]).toBeCloseTo(board.team.percent ?? Number.NaN);
    expect(teamRow[1]).toBe(board.team.earned);
    expect(teamRow[2]).toBe(board.team.eligible);
    const repRows = report.sections.find((s) => s.title === "Rep scorecard")!.rows;
    for (const r of board.rows) {
      const row = repRows.find((x) => x[0] === r.fullName)!;
      expect([row[2], row[3]]).toEqual([r.points, r.eligible]);
    }
    expect(reportToCsv(report)).toContain("DEMONSTRATION DATA");
  });

  it("a metric's drill-down matches the scoreboard circles", async () => {
    const { board } = await getTeamScorecard(admin, sp);
    const fu = await getMetricScores(admin, "follow_up", sp);
    for (const r of fu.reps) {
      const cell = board.rows.find((x) => x.repId === r.repId)!.cells.follow_up!;
      expect(r.cell.color === "green" ? "green" : r.cell.color === "red" ? "red" : "gray").toBe(cell.color);
    }
    expect(fu.category.repsMet).toBe(board.columns.find((c) => c.key === "follow_up")!.met);
  });
});
