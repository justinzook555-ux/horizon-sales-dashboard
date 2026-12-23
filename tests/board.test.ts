import { describe, expect, it, vi } from "vitest";
import type { Viewer } from "@/lib/auth/permissions";
import { ACTION_TEXT } from "@/lib/metrics/action-center";
import { READINGS_DIFFER_NOTE } from "@/lib/metrics/score-advice";
import { percentText } from "@/lib/scoreboard";

/**
 * The scoreboard reconciles: every green circle is one point, each row's
 * points are its green circles, the team total is the sum of the rows and
 * of the columns, and gray circles are left out of every denominator.
 * Checked on the sample data over several periods and filters.
 */
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void fn() }));

const admin: Viewer = { userId: "u1", email: null, name: "Admin", role: "admin", repId: null };
const { getTeamScorecard, getRepScorecard } = await import("@/lib/services/scorecard");
const { getActionCenter } = await import("@/lib/services/dashboard");

const VIEWS = [{ range: "this_month" }, { range: "last_month" }, { range: "this_week" }, { range: "last_90_days" }, { range: "this_month", pl: "Barns" }, { range: "last_month", pl: "Sheds" }];

describe("the scoreboard adds up", () => {
  for (const sp of VIEWS) {
    it(`reconciles circles, rows, columns and the team (${JSON.stringify(sp)})`, async () => {
      const { board } = await getTeamScorecard(admin, sp);
      const { columns, rows, team } = board;
      let green = 0;
      let red = 0;
      let gray = 0;
      for (const r of rows) {
        const cells = columns.map((c) => r.cells[c.key]!);
        expect(cells.every(Boolean)).toBe(true);
        const g = cells.filter((c) => c.color === "green").length;
        const x = cells.filter((c) => c.color === "red").length;
        expect(r.points).toBe(g);
        expect(r.eligible).toBe(g + x);
        expect(r.percent).toBe(g + x ? (g / (g + x)) * 100 : null);
        expect(r.toPerfect).toBe(x);
        expect(r.perfect).toBe(g + x > 0 && x === 0);
        green += g;
        red += x;
        gray += cells.length - g - x;
      }
      // Rows, columns and the team total agree.
      expect(team.earned).toBe(green);
      expect(team.eligible).toBe(green + red);
      expect(columns.reduce((s, c) => s + c.met, 0)).toBe(green);
      expect(columns.reduce((s, c) => s + c.scored, 0)).toBe(green + red);
      expect(team.possible).toBe(rows.length * columns.length);
      expect(team.excluded).toBe(gray);
      expect(team.formula).toBe(`${rows.length} salespeople × ${columns.length} targets = ${rows.length * columns.length} possible points`);
      // The goal is judged on whole points, never on the rounded percentage.
      expect(team.required).toBe(Math.ceil((team.goal / 100) * team.eligible - 1e-9));
      expect(team.remaining).toBe(Math.max(0, team.required - team.earned));
      expect(team.achieved).toBe(team.eligible > 0 && team.earned >= team.required);
      expect(team.percentText).toBe(percentText(team.eligible ? (green / team.eligible) * 100 : null));
      if (gray) expect(team.exclusion).toMatch(new RegExp(`^${gray} excluded .*• ${team.eligible} counted$`));
      else expect(team.exclusion).toBeNull();
      // Highest score first; unscored last.
      const pcts = rows.map((r) => r.percent ?? -1);
      expect([...pcts].sort((a, b) => b - a)).toEqual(pcts);
    });
  }

  it("shows the same circles and numbers on the rep page as on the team page", async () => {
    const sp = { range: "this_month" };
    const { board } = await getTeamScorecard(admin, sp);
    for (const r of board.rows) {
      const rep = await getRepScorecard(admin, r.repId, sp);
      expect(rep.board.row?.points).toBe(r.points);
      expect(rep.board.row?.eligible).toBe(r.eligible);
      for (const c of board.columns) {
        expect(rep.board.row?.cells[c.key]?.color).toBe(r.cells[c.key]?.color);
        expect(rep.board.row?.cells[c.key]?.number).toBe(r.cells[c.key]?.number);
      }
      // Next points: only red circles that can still turn green, at most three, closest first.
      expect(rep.nextPoints.length).toBeLessThanOrEqual(3);
      for (const n of rep.nextPoints) {
        const cell = r.cells[n.key]!;
        expect(cell.color).toBe("red");
        expect(cell.advice.final).toBeNull();
        expect(n.action).toBe(cell.advice.action);
      }
      const att = rep.nextPoints.map((n) => r.cells[n.key]!.attainment ?? 0);
      expect([...att].sort((a, b) => b - a)).toEqual(att);
      for (const s of rep.settled) expect(r.cells[s.key]!.color).toBe("red");
    }
  });

  it("only gives an action on a red circle, and its number never contradicts the color", async () => {
    for (const sp of VIEWS) {
      const { board } = await getTeamScorecard(admin, sp);
      for (const r of board.rows)
        for (const c of board.columns) {
          const cell = r.cells[c.key]!;
          if (cell.color !== "red") expect(cell.advice.action).toBeNull();
          expect(cell.advice.state).toBe(cell.color === "green" ? "met" : cell.color === "red" ? "missed" : "excluded");
          if (cell.value === null) expect(cell.number).toBe("—");
        }
    }
  });

  it("flags 'Could earn a point' only for on-time work toward a red circle that can still turn green", async () => {
    // The sample data has such items over the last 30 days (this month has none).
    const sp = { range: "last_30_days" };
    const { board } = await getTeamScorecard(admin, sp);
    const ac = await getActionCenter(admin, sp);
    const label = new Map(board.columns.map((c) => [c.label, c.key]));
    expect(ac.items.filter((i) => i.couldEarn).length).toBeGreaterThan(0);
    for (const i of ac.items) {
      if (!i.couldEarn) continue;
      expect(i.verified).toBe(true);
      expect(i.timing).not.toBe("expired");
      // An overdue row can only still earn a point by returning a call.
      if (i.timing === "overdue") expect(i.category).toBe("Outbound Calls");
      const key = label.get(i.category ?? "");
      expect(key).toBeDefined();
      const cell = board.rows.find((r) => r.repId === i.repId)!.cells[key!]!;
      expect(cell.color).toBe("red");
      expect(cell.advice.final).toBeNull();
    }
    // Days overdue only for items past a real deadline.
    for (const i of ac.items) if (i.daysOverdue !== null) expect(i.timing).toBe("overdue");
  });

  it("keeps every category on the sample board when some records' call logs are unclear: every such cell is judged red or green on the number shown and says another reading would differ; none is gray for call logs (management decision, 23 Dec 2026)", async () => {
    const sp = { range: "last_30_days" };
    const { board } = await getTeamScorecard(admin, sp);
    const evidence = ["first_contact", "follow_up", "talk_before_quote"] as const;
    // Each evidence category is on the board, with scored (red or green) cells.
    expect(board.columns.map((c) => c.key)).toEqual(expect.arrayContaining([...evidence]));
    for (const key of evidence) expect(board.rows.some((r) => ["red", "green"].includes(r.cells[key]?.color ?? ""))).toBe(true);
    const cells = board.rows.flatMap((r) => Object.values(r.cells)).filter((c) => c !== undefined);
    // No circle is gray because of how call logs are read.
    expect(cells.filter((c) => c.color === "gray" && /call logs can be read more than one way/.test(c.advice.note ?? ""))).toEqual([]);
    expect(board.team.exclusion ?? "").not.toMatch(/call logs/);
    // Where the lowest and highest reading land on different sides of the target, the cell is judged on the number
    // shown, counts its point, and says another reading would give a different result.
    const unclear = cells.filter((c) => (c.advice.note ?? "").includes(READINGS_DIFFER_NOTE));
    expect(unclear.length).toBeGreaterThan(0);
    for (const c of unclear) {
      expect(["red", "green"]).toContain(c.color);
      expect(c.advice.lines.find((l) => l.label === "Points earned")?.value).toBe(c.color === "green" ? "1/1" : "0/1");
    }
    // Cells every reading agrees on carry no such note.
    expect(cells.filter((c) => c.color !== "gray" && !(c.advice.note ?? "").includes(READINGS_DIFFER_NOTE)).length).toBeGreaterThan(0);
  });

  it("puts each Action Center row in the group of the action it shows", async () => {
    const ac = await getActionCenter(admin, { range: "last_30_days" });
    expect(ac.items.length).toBeGreaterThan(0);
    for (const i of ac.items) {
      // The group and deadline are those of a reason whose action is the one shown.
      const own = i.reasons.filter((r) => ACTION_TEXT[r.code] === i.action && r.timing === i.timing && r.due === i.due);
      expect(own.length).toBeGreaterThan(0);
      // Work that can still be done is never filed under "Already missed".
      if (i.reasons.some((r) => r.verified && r.timing !== "expired")) expect(i.timing).not.toBe("expired");
    }
    // A quiet high-value quote whose follow-up window is still open is listed with that follow-up, not as overdue.
    const open = ac.items.filter((i) => i.reasons.some((r) => r.code === "high_value_stale") && i.reasons.some((r) => r.code === "follow_up_due" && r.verified));
    expect(open.length).toBeGreaterThan(0);
    for (const i of open) expect(i.timing).not.toBe("overdue");
  });
});
