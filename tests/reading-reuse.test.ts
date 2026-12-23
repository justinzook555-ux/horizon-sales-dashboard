import { describe, expect, it, vi } from "vitest";
import type { Activity } from "@/lib/domain/types";
import { customerOfKeys, dedupeActivities, type DedupeReading, type MetricContext } from "@/lib/metrics/context";
import { normalizePhone } from "@/lib/phone";
import { dateKeyInTz, minutesOfDayInTz } from "@/lib/time/calendar";
import { REP_A, REP_B, call, ctx, et, lead, opp, rep } from "./helpers";

vi.mock("server-only", () => ({}));

/**
 * Speed-ups that must not change any result. Each is checked against the
 * plain way of working the same thing out:
 * - the other readings of call logs (every log its own leg; nothing left out)
 *   are worked out again only for the calls the counted reading left a log
 *   out of, and every other call keeps the counted reading's logs;
 * - phone numbers, and the date and time of day of an instant, are worked out
 *   once and remembered.
 *
 * Every record here is made up.
 */

const ROSTER = [rep(REP_A, "Rep A"), rep(REP_B, "Rep B")];
const OUTSIDER = "005A0000000000OUTX";
const asOf = et("2026-12-18", "16:00");

/** The whole reading, worked out over every log (the way it was before). */
function wholeReading(c: MetricContext, reading: DedupeReading): Activity[] {
  const included = new Set(c.reps.map((r) => r.id));
  const customerOf = customerOfKeys(c.dataset.leads, c.dataset.opportunities);
  return dedupeActivities(c.dataset.activities, { ...reading, customerOf }).kept.filter((a) => a.kind === "call" && included.has(a.ownerId));
}

/** A made-up month of calls with every shape the readings treat differently, in shuffled order. */
function world(seed: number) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  const owners = [REP_A, REP_B, REP_A, REP_B, "", OUTSIDER];
  const leads = Array.from({ length: 30 }, (_, i) => lead({ id: `00Q0000000R${String(i).padStart(4, "0")}`, ownerId: pick([REP_A, REP_B]), createdAt: et("2026-11-02", "09:00"), phones: [`215555${String(1000 + i)}`] }));
  const opportunities = Array.from({ length: 10 }, (_, i) => opp({ id: `0060000000R${String(i).padStart(4, "0")}`, ownerId: pick([REP_A, REP_B]), leadId: leads[i].id }));
  const formats = [(p: string) => p, (p: string) => `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}`, (p: string) => `+1 ${p} x12`, () => "", () => "0005551234"];
  const acts: Activity[] = [];
  let n = 0;
  const id = () => `00T0000000R${String(n++).padStart(5, "0")}`;
  for (let d = 0; d < 20; d++) {
    for (let k = 0; k < 12; k++) {
      const li = Math.floor(rnd() * leads.length);
      const links = pick([{ leadId: leads[li].id }, { opportunityId: opportunities[li % 10].id }, {}, { leadId: leads[(li + 1) % 30].id }]);
      const phoneNumber = pick(formats)(`215555${String(1000 + li)}`);
      const at = new Date(et("2026-11-23", `${String(7 + Math.floor(rnd() * 12)).padStart(2, "0")}:${String(Math.floor(rnd() * 60)).padStart(2, "0")}`).getTime() + d * 86_400_000);
      const direction = rnd() < 0.5 ? "inbound" : "outbound";
      const callKey = rnd() < 0.85 ? `S-R-${seed}-${d}-${k}` : null;
      const legs = rnd() < 0.4 ? 2 + Math.floor(rnd() * 3) : 1;
      const answered = rnd() < 0.5 ? Math.floor(rnd() * legs) : -1;
      const voicemail = rnd() < 0.2 ? Math.floor(rnd() * legs) : -1;
      const made: Activity[] = [];
      for (let j = 0; j < legs; j++) {
        const result = j === answered ? "connected" : j === voicemail ? "voicemail" : legs > 1 || rnd() < 0.4 ? "missed" : "connected";
        made.push(call({ id: id(), ownerId: pick(owners), direction, occurredAt: new Date(at.getTime() + j * 2000), callKey, phoneNumber, result, durationSeconds: result === "connected" ? 60 + Math.floor(rnd() * 300) : 0, ...links }));
      }
      // Copies of a leg: the same session, person and direction, sometimes with another outcome or other links.
      for (const m of [...made]) {
        if (rnd() < 0.25) made.push({ ...m, id: id(), ...(rnd() < 0.5 ? { result: m.result === "missed" ? "connected" : "missed", durationSeconds: 90 } : { leadId: null, ...pick([{ leadId: leads[li].id }, {}]) }) });
      }
      acts.push(...made);
    }
  }
  for (let i = acts.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [acts[i], acts[j]] = [acts[j], acts[i]];
  }
  return { activities: acts, leads, opportunities };
}

describe("the other readings of call logs, worked out only for the calls they change", () => {
  it("match the whole readings, log for log and in the same order, in many made-up months", () => {
    let readAgain = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const c = ctx(world(seed), asOf, {}, ROSTER);
      expect(c.removedCallLegs.size).toBeGreaterThan(0);
      if (c.dataQuality.ambiguousCallCopies > 0) {
        readAgain++;
        expect(c.callsAsSeparateLegs).not.toBe(c.calls);
        expect(c.callsAsSeparateLegs).toEqual(wholeReading(c, { separateLegs: true }));
      } else {
        expect(c.callsAsSeparateLegs).toBe(c.calls);
      }
      if (c.callsHigh !== c.calls) expect(c.callsHigh).toEqual(wholeReading(c, { separateLegs: true, keepAllLegs: true }));
      else expect(wholeReading(c, { separateLegs: true, keepAllLegs: true })).toEqual(c.calls);
    }
    // The made-up months do exercise the shortcut.
    expect(readAgain).toBeGreaterThan(30);
  });

  it("keep the same arrays when no reading differs", () => {
    const calls = [
      call({ id: "00T0000000R90001", ownerId: REP_A, direction: "outbound", occurredAt: et("2026-12-15", "10:00"), callKey: "S-R-1", result: "connected", phoneNumber: "2155551001" }),
      call({ id: "00T0000000R90002", ownerId: REP_B, direction: "inbound", occurredAt: et("2026-12-15", "11:00"), callKey: "S-R-2", result: "missed", phoneNumber: "2155551002" }),
    ];
    const c = ctx({ activities: calls }, asOf, {}, ROSTER);
    expect(c.removedCallLegs.size).toBe(0);
    expect(c.callsAsSeparateLegs).toBe(c.calls);
    expect(c.callsHigh).toBe(c.calls);
  });

  it("give the same result as the whole reading even if two stored logs share an id", () => {
    for (let seed = 41; seed <= 50; seed++) {
      const w = world(seed);
      // Give one copy-bearing log's id to a log of another call (the database's key forbids this; the result must still be right).
      const a = w.activities.find((x) => x.callKey && w.activities.some((y) => y !== x && y.callKey === x.callKey && y.ownerId === x.ownerId && y.direction === x.direction))!;
      const b = w.activities.find((x) => x.kind === "call" && x.callKey && x.callKey !== a.callKey)!;
      w.activities[w.activities.indexOf(b)] = { ...b, id: a.id };
      const c = ctx(w, asOf, {}, ROSTER);
      if (c.callsAsSeparateLegs !== c.calls) expect(c.callsAsSeparateLegs).toEqual(wholeReading(c, { separateLegs: true }));
      if (c.callsHigh !== c.calls) expect(c.callsHigh).toEqual(wholeReading(c, { separateLegs: true, keepAllLegs: true }));
    }
  });
});

describe("phone numbers cleaned up once and remembered", () => {
  const cases: [unknown, string | null][] = [
    ["(215) 555-1234", "2155551234"],
    ["+1 215.555.1234 ext. 12", "2155551234"],
    ["1-215-555-1234 x9", "2155551234"],
    ["215 555 1234 #44", "2155551234"],
    ["0005551234", null],
    ["5555555555", null],
    ["", null],
    ["   ", null],
    [null, null],
    [undefined, null],
    [2155551234, "2155551234"],
  ];

  it("give the same answers the first time, again, and after the remembered list empties itself", () => {
    for (const [v, want] of cases) expect(normalizePhone(v)).toBe(want);
    for (const [v, want] of cases) expect(normalizePhone(v)).toBe(want);
    // More distinct numbers than are remembered at once.
    for (let i = 0; i < 100_050; i++) normalizePhone(`(610) 555-${String(i).padStart(6, "0")}`);
    for (const [v, want] of cases) expect(normalizePhone(v)).toBe(want);
  }, 60_000);
});

describe("an instant's date and time of day worked out once and remembered", () => {
  const plainKey = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const plainMinutes = (d: Date, tz: string) => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
    return (Number(parts.find((p) => p.type === "hour")!.value) % 24) * 60 + Number(parts.find((p) => p.type === "minute")!.value);
  };
  // Midnight edges and both clock changes of 2026 in New York.
  const instants = [
    "2026-12-15T04:59:59.999Z", "2026-12-15T05:00:00.000Z", "2026-11-01T05:30:00.000Z", "2026-11-01T06:30:00.000Z",
    "2026-11-01T04:59:00.000Z", "2026-03-08T06:59:00.000Z", "2026-03-08T07:00:00.000Z", "2026-12-31T23:59:59.000Z",
  ].map((s) => new Date(s));

  it("match the plain conversion in each timezone, again, and after the remembered list empties itself", () => {
    const check = () => {
      for (const d of instants) {
        for (const tz of ["America/New_York", "America/Los_Angeles", "UTC"]) {
          expect(dateKeyInTz(d, tz)).toBe(plainKey(d, tz));
          expect(minutesOfDayInTz(d, tz)).toBe(plainMinutes(d, tz));
        }
      }
    };
    check();
    check();
    // More distinct instants than are remembered at once.
    const start = Date.UTC(2025, 0, 1);
    for (let i = 0; i < 200_050; i++) {
      const d = new Date(start + i * 61_000);
      dateKeyInTz(d, "America/New_York");
      minutesOfDayInTz(d, "America/New_York");
    }
    check();
  }, 120_000);

  it("keeps refusing an invalid date rather than remembering anything for it", () => {
    const bad = new Date(Number.NaN);
    for (let i = 0; i < 2; i++) {
      expect(() => dateKeyInTz(bad, "America/New_York")).toThrow(RangeError);
      expect(() => minutesOfDayInTz(bad, "America/New_York")).toThrow(RangeError);
    }
  });
});
