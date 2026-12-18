import { describe, expect, it } from "vitest";
import { DEFAULT_BUSINESS_RULES, RULE_GROUPS, businessRulesSchema } from "@/lib/config/business-rules";
import { RULE_FIELDS } from "@/lib/config/rule-fields";
import { buildActionItems } from "@/lib/metrics/action-center";
import { leadTask } from "@/lib/metrics/checklist";
import { computeSpeedToContact } from "@/lib/metrics/speed-to-contact";
import { calendarFromRules, sameDayContactDeadline } from "@/lib/time/calendar";
import { ONLY_A, REP_A, call, ctx, et, lead, range } from "./helpers";

// The maintainer's decision (18 December 2026): a lead that comes in before
// lunchtime (12:00 noon) is due the same day; after lunchtime, within 24 hours
// (the same time the next business day). Only for leads from 19 December 2026.
const rules = DEFAULT_BUSINESS_RULES;
const cal = calendarFromRules(rules); // Mon–Fri 8:00–17:00 ET, US holidays (25 Dec 2026 included)
const due = (at: Date, r = rules) => sameDayContactDeadline(at, cal, r);

describe("Same-Day Contact deadline: the lunchtime rule", () => {
  it("is set to 12:00 noon for leads from 19 December 2026, as decided", () => {
    expect(rules.sameDayCutoff).toBe("12:00");
    expect(rules.sameDayCutoffFrom).toBe("2026-12-19");
  });

  it("a lead before lunchtime is due by the end of that business day", () => {
    expect(due(et("2026-12-21", "08:30"))).toEqual(et("2026-12-21", "17:00")); // Monday
    expect(due(et("2026-12-21", "11:59"))).toEqual(et("2026-12-21", "17:00"));
  });

  it("a lead at or after lunchtime is due at the same time the next business day", () => {
    expect(due(et("2026-12-21", "12:00"))).toEqual(et("2026-12-22", "12:00")); // exactly noon counts as after lunch
    expect(due(et("2026-12-21", "14:00"))).toEqual(et("2026-12-22", "14:00"));
    expect(due(et("2026-12-21", "16:59"))).toEqual(et("2026-12-22", "16:59"));
    // Seconds are kept: 24 hours to the second.
    const at = new Date(et("2026-12-22", "14:05").getTime() + 42_000);
    expect(due(at)).toEqual(new Date(et("2026-12-23", "14:05").getTime() + 42_000));
  });

  it("days off don't use up the 24 hours: weekends and company holidays are skipped", () => {
    expect(due(et("2027-01-08", "14:00"))).toEqual(et("2027-01-11", "14:00")); // Friday 2 PM -> Monday 2 PM
    expect(due(et("2026-12-24", "13:30"))).toEqual(et("2026-12-28", "13:30")); // Thursday; Friday 25 Dec is a holiday
  });

  it("keeps the local clock time across a daylight-saving change", () => {
    expect(due(et("2027-03-12", "14:00"))).toEqual(et("2027-03-15", "14:00")); // Friday EST -> Monday EDT
  });

  it("a lead outside business hours counts as arriving when the office next opens (as before)", () => {
    expect(due(et("2026-12-21", "07:00"))).toEqual(et("2026-12-21", "17:00")); // before opening
    expect(due(et("2026-12-21", "17:00"))).toEqual(et("2026-12-22", "17:00")); // at closing time
    expect(due(et("2026-12-21", "21:00"))).toEqual(et("2026-12-22", "17:00")); // evening
    expect(due(et("2027-01-09", "10:00"))).toEqual(et("2027-01-11", "17:00")); // Saturday morning
    expect(due(et("2027-01-09", "15:00"))).toEqual(et("2027-01-11", "17:00")); // Saturday afternoon
  });

  it("leads from before the start date keep the old end-of-day rule, so past weeks don't change", () => {
    expect(due(et("2026-12-18", "14:00"))).toEqual(et("2026-12-18", "17:00")); // the day it was built: old rule
    expect(due(et("2026-12-18", "20:00"))).toEqual(et("2026-12-21", "17:00")); // Friday evening: old rule, due Monday close
    expect(due(et("2026-12-19", "10:00"))).toEqual(et("2026-12-21", "17:00")); // Saturday: new rule, same answer
  });

  it("Settings can change the cutoff; setting it to closing time makes every lead due the same day", () => {
    const later = { ...rules, sameDayCutoff: "13:00" };
    expect(due(et("2026-12-21", "12:30"), later)).toEqual(et("2026-12-21", "17:00"));
    expect(due(et("2026-12-21", "13:00"), later)).toEqual(et("2026-12-22", "13:00"));
    const off = { ...rules, sameDayCutoff: rules.dayEnd };
    expect(due(et("2026-12-21", "16:30"), off)).toEqual(et("2026-12-21", "17:00"));
  });
});

describe("Same-day contact score uses each lead's deadline", () => {
  const asOf = et("2026-12-30", "12:00");
  const contacted = (createdAt: Date, at: Date) => {
    const l = lead({ ownerId: REP_A, createdAt });
    return { l, a: call({ ownerId: REP_A, occurredAt: at, direction: "outbound", leadId: l.id }) };
  };

  it("an afternoon lead contacted the next morning is on time; a morning lead contacted the next morning is not", () => {
    const pm = contacted(et("2026-12-21", "14:00"), et("2026-12-22", "10:00"));
    // A different minute: two identical calls by one rep in the same minute are one (duplicate) call.
    const am = contacted(et("2026-12-21", "10:00"), et("2026-12-22", "10:30"));
    const c = ctx({ leads: [pm.l, am.l], activities: [pm.a, am.a] }, asOf);
    const r = computeSpeedToContact(c, ONLY_A, range("2026-12-21", "2026-12-21"));
    const status = (id: string) => r.rows.find((x) => x.leadId === id)!.status;
    expect(status(pm.l.id)).toBe("same_day");
    expect(status(am.l.id)).toBe("next_day");
    expect(r.rows.find((x) => x.leadId === pm.l.id)!.sameDayDeadline).toEqual(et("2026-12-22", "14:00"));
    expect(r.sameDayRate).toEqual({ num: 1, den: 2, value: 50 });
  });

  it("an afternoon lead contacted after its deadline is up to a business day late, then later", () => {
    const a = contacted(et("2026-12-21", "14:00"), et("2026-12-22", "14:01")); // a minute late
    const b = contacted(et("2026-12-21", "14:00"), et("2026-12-23", "16:59")); // by close of the business day after the deadline's
    const d = contacted(et("2026-12-21", "14:00"), et("2026-12-24", "09:00"));
    const c = ctx({ leads: [a.l, b.l, d.l], activities: [a.a, b.a, d.a] }, asOf);
    const r = computeSpeedToContact(c, ONLY_A, range("2026-12-21", "2026-12-21"));
    expect(r.rows.map((x) => [x.leadId, x.status]).sort()).toEqual(
      [
        [a.l.id, "next_day"],
        [b.l.id, "next_day"],
        [d.l.id, "late"],
      ].sort(),
    );
    expect(r.sameDayRate.value).toBe(0);
  });

  it("an uncontacted afternoon lead is not overdue until the same time the next business day", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-21", "14:00") });
    const at = (key: string, hm: string) => computeSpeedToContact(ctx({ leads: [l] }, et(key, hm)), ONLY_A, range("2026-12-21", "2026-12-21"));
    expect(at("2026-12-21", "17:30").rows[0].status).toBe("pending"); // the old rule would say overdue
    expect(at("2026-12-22", "13:59").rows[0].status).toBe("pending");
    expect(at("2026-12-22", "14:01").rows[0].status).toBe("overdue");
  });

  it("a lead from before the start date is still scored on the old rule", () => {
    const old = contacted(et("2026-12-18", "14:00"), et("2026-12-21", "10:00")); // Friday 2 PM, contacted Monday 10 AM
    const r = computeSpeedToContact(ctx({ leads: [old.l], activities: [old.a] }, asOf), ONLY_A, range("2026-12-18", "2026-12-18"));
    expect(r.rows[0].sameDayDeadline).toEqual(et("2026-12-18", "17:00"));
    expect(r.rows[0].status).toBe("next_day");
  });
});

describe("the Action Center's new-lead items use the same deadline", () => {
  it("Contact this new lead: an afternoon lead is due at the same time the next business day", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-21", "14:00") });
    const c = ctx({ leads: [l] }, et("2026-12-21", "16:00"));
    const t = leadTask(c, l)!;
    expect(t.due).toEqual(et("2026-12-22", "14:00"));
    expect(t.late).toBe(false);
    expect(t.timing).toBe("upcoming");
  });

  it("Contact this new lead: a morning lead is still due by the end of the day", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-21", "10:00") });
    const t = leadTask(ctx({ leads: [l] }, et("2026-12-21", "16:00")), l)!;
    expect(t.due).toEqual(et("2026-12-21", "17:00"));
    expect(t.timing).toBe("today");
  });

  it("the older Action Center list marks an afternoon lead overdue only after its deadline", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-21", "14:00") });
    const before = buildActionItems(ctx({ leads: [l] }, et("2026-12-22", "13:00")), ONLY_A).find((i) => i.recordId === l.id)!;
    const after = buildActionItems(ctx({ leads: [l] }, et("2026-12-22", "15:00")), ONLY_A).find((i) => i.recordId === l.id)!;
    expect(before.due).toEqual(et("2026-12-22", "14:00"));
    expect(before.reasons[0].code).toBe("lead_not_contacted");
    expect(after.reasons[0].code).toBe("lead_overdue");
  });
});

describe("Settings", () => {
  it("shows both settings under their own rule group", () => {
    const g = RULE_GROUPS.find((x) => x.key === "same_day_contact")!;
    expect(g.fields).toEqual(["sameDayCutoff", "sameDayCutoffFrom"]);
    expect(g.origin).toBe("management");
    expect(RULE_FIELDS.sameDayCutoff.type).toBe("time");
    expect(RULE_FIELDS.sameDayCutoffFrom.type).toBe("date");
  });

  it("rules saved before this change load with the decided defaults", () => {
    const saved: Record<string, unknown> = { ...DEFAULT_BUSINESS_RULES, dayEnd: "17:30" };
    delete saved.sameDayCutoff;
    delete saved.sameDayCutoffFrom;
    // The same merge the database layer does when it reads the saved rules.
    const loaded = businessRulesSchema.parse({ ...DEFAULT_BUSINESS_RULES, ...saved });
    expect(loaded.sameDayCutoff).toBe("12:00");
    expect(loaded.sameDayCutoffFrom).toBe("2026-12-19");
    expect(loaded.dayEnd).toBe("17:30");
  });

  it("rejects a cutoff that isn't a time", () => {
    expect(businessRulesSchema.safeParse({ ...DEFAULT_BUSINESS_RULES, sameDayCutoff: "noon" }).success).toBe(false);
    expect(businessRulesSchema.safeParse({ ...DEFAULT_BUSINESS_RULES, sameDayCutoffFrom: "19/12/2026" }).success).toBe(false);
  });
});
