import type { Activity, CallResult, Dataset, Lead, Opportunity, Quote, SaleTransaction, SalesRep } from "@/lib/domain/types";
import {
  addDaysToKey,
  businessDayDeadline,
  calendarFromRules,
  dateKeyInTz,
  isBusinessDay,
  minutesOfDayInTz,
  nextBusinessDayKey,
  zonedInstant,
  type BusinessCalendar,
} from "@/lib/time/calendar";
import { DEFAULT_BUSINESS_RULES, type BusinessRules } from "@/lib/config/business-rules";
import { INITIAL_ROSTER, PERMANENTLY_EXCLUDED_NAMES } from "@/lib/config/roster";

/**
 * DEMONSTRATION DATA ONLY.
 *
 * Generates a realistic-looking but entirely fictional year of sales
 * activity so the dashboard can be developed and reviewed before any real
 * system is connected. Every rep id contains "DEMO" and every record id
 * contains "DEMO"; the UI shows a banner whenever this data is in use.
 *
 * Generation is deterministic: each rep-day has its own seeded random
 * stream, so past days never change as new days are added.
 */

const START_KEY = "2025-11-01";

export const DEMO_REP_ID_PREFIX = "005DEMO";

export function demoRepId(i: number): string {
  return `${DEMO_REP_ID_PREFIX}0000000${String(i + 1).padStart(4, "0")}`;
}

interface Profile {
  leadsPerDay: number;
  sameDay: number;
  followUp: [number, number, number];
  talk: number;
  engage: number;
  win: number;
  extraOutboundPerDay: number;
  inboundPerDay: number;
}

// Deliberately varied so the demo shows strong and weak performers.
const PROFILES: Record<string, Profile> = {
  "David Miller": { leadsPerDay: 3.6, sameDay: 0.74, followUp: [0.5, 0.38, 0.3], talk: 0.44, engage: 0.2, win: 0.09, extraOutboundPerDay: 2.2, inboundPerDay: 2.8 },
  "Denise Chesnet": { leadsPerDay: 3.4, sameDay: 0.86, followUp: [0.64, 0.5, 0.4], talk: 0.55, engage: 0.27, win: 0.15, extraOutboundPerDay: 3.0, inboundPerDay: 2.9 },
  "Nate Zook": { leadsPerDay: 3.0, sameDay: 0.93, followUp: [0.74, 0.6, 0.48], talk: 0.6, engage: 0.3, win: 0.12, extraOutboundPerDay: 4.0, inboundPerDay: 2.4 },
  "Linford Hochstetler": { leadsPerDay: 3.2, sameDay: 0.58, followUp: [0.32, 0.22, 0.15], talk: 0.33, engage: 0.15, win: 0.07, extraOutboundPerDay: 1.2, inboundPerDay: 2.6 },
  "Chris Quattrocchi": { leadsPerDay: 2.8, sameDay: 0.8, followUp: [0.55, 0.42, 0.32], talk: 0.5, engage: 0.24, win: 0.11, extraOutboundPerDay: 2.6, inboundPerDay: 2.2 },
  "Daniela Sanchez": { leadsPerDay: 2.4, sameDay: 0.89, followUp: [0.6, 0.52, 0.42], talk: 0.52, engage: 0.27, win: 0.16, extraOutboundPerDay: 3.2, inboundPerDay: 2.0 },
  "Joni Nolt": { leadsPerDay: 2.8, sameDay: 0.7, followUp: [0.42, 0.3, 0.22], talk: 0.4, engage: 0.2, win: 0.13, extraOutboundPerDay: 1.8, inboundPerDay: 2.3 },
  "Ashley Zook": { leadsPerDay: 2.6, sameDay: 0.95, followUp: [0.78, 0.64, 0.54], talk: 0.66, engage: 0.33, win: 0.17, extraOutboundPerDay: 4.4, inboundPerDay: 2.4 },
  "Mark Zook": { leadsPerDay: 1.5, sameDay: 0.6, followUp: [0.4, 0.3, 0.2], talk: 0.4, engage: 0.2, win: 0.2, extraOutboundPerDay: 2, inboundPerDay: 3 },
  "Nicole Bucala": { leadsPerDay: 1.2, sameDay: 0.6, followUp: [0.4, 0.3, 0.2], talk: 0.4, engage: 0.2, win: 0.2, extraOutboundPerDay: 2, inboundPerDay: 3 },
};

const PRICE: Record<string, [number, number]> = {
  Barns: [24000, 92000],
  Sheds: [7000, 26000],
  Kennels: [3500, 16000],
  Greenhouses: [6000, 32000],
  Coops: [1800, 8500],
};

const FIRST = ["Alex", "Brooke", "Carter", "Dana", "Elliot", "Faith", "Grant", "Hannah", "Isaac", "Jenna", "Kyle", "Laura", "Mason", "Nora", "Owen", "Paige", "Quinn", "Ruth", "Seth", "Tara", "Uriah", "Vera", "Wade", "Yvonne", "Zane", "Amos", "Beth", "Cole", "Dora", "Eli"];
const LAST = ["Abbott", "Barker", "Collins", "Dalton", "Easton", "Fowler", "Garner", "Hayes", "Ingram", "Jensen", "Keller", "Lawson", "Marsh", "Norris", "Oakley", "Porter", "Quill", "Rhodes", "Sutton", "Tanner", "Upton", "Vance", "Whitlock", "Yoder", "Zeller", "Archer", "Brennan", "Crane", "Dorsey", "Ellison"];

// --- Seeded randomness -----------------------------------------------------

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rng = () => number;
const between = (r: Rng, a: number, b: number) => a + r() * (b - a);
const int = (r: Rng, a: number, b: number) => Math.floor(between(r, a, b + 1));
const pick = <T>(r: Rng, xs: T[]): T => xs[Math.floor(r() * xs.length)];
function poisson(r: Rng, lambda: number): number {
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= r();
  } while (p > L && k < 50);
  return k - 1;
}

// --- Time helpers ------------------------------------------------------------

function atMinutes(cal: BusinessCalendar, key: string, minutes: number): Date {
  return zonedInstant(key, Math.round(minutes), cal.timezone);
}

/** A random business-hours moment on or after `after`, within `maxBusinessDays` business days. */
function businessMomentAfter(r: Rng, cal: BusinessCalendar, after: Date, minBusinessDays: number, maxBusinessDays: number): Date {
  let key = dateKeyInTz(after, cal.timezone);
  if (!isBusinessDay(key, cal)) key = nextBusinessDayKey(key, cal);
  const n = int(r, minBusinessDays, maxBusinessDays);
  for (let i = 0; i < n; i++) key = nextBusinessDayKey(key, cal);
  const t = atMinutes(cal, key, between(r, cal.startMinutes + 15, cal.endMinutes - 20));
  return t.getTime() > after.getTime() ? t : new Date(after.getTime() + int(r, 10, 90) * 60000);
}

function momentInWindow(r: Rng, cal: BusinessCalendar, start: Date, end: Date): Date {
  // Prefer business hours: try a few random picks.
  for (let i = 0; i < 6; i++) {
    const t = new Date(between(r, start.getTime(), end.getTime()));
    const key = dateKeyInTz(t, cal.timezone);
    const mins = minutesOfDayInTz(t, cal.timezone);
    if (isBusinessDay(key, cal) && mins >= cal.startMinutes && mins < cal.endMinutes - 30) return t;
  }
  return new Date(between(r, start.getTime(), end.getTime()));
}

const DAY = 86_400_000;

// --- Generator ---------------------------------------------------------------

export interface DemoWorld {
  reps: SalesRep[];
  dataset: Dataset;
}

export function demoReps(): SalesRep[] {
  const team = INITIAL_ROSTER.map((r, i) => ({
    id: demoRepId(i),
    name: r.name,
    email: null,
    productLines: r.productLines,
    active: true,
    excluded: false,
  }));
  const excluded = PERMANENTLY_EXCLUDED_NAMES.map((name, j) => ({
    id: demoRepId(INITIAL_ROSTER.length + j),
    name,
    email: null,
    productLines: ["Barns", "Sheds"],
    active: true,
    excluded: true,
  }));
  return [...team, ...excluded];
}

export function generateDemoWorld(asOf: Date, rules: BusinessRules = DEFAULT_BUSINESS_RULES): DemoWorld {
  const cal = calendarFromRules(rules);
  const tz = cal.timezone;
  const reps = demoReps();
  const endKey = dateKeyInTz(asOf, tz);
  const callsFrom = zonedInstant(rules.callDataAvailableFrom, 0, tz).getTime();
  const now = asOf.getTime();

  const leads: Lead[] = [];
  const opps: Opportunity[] = [];
  const quotes: Quote[] = [];
  const acts: Activity[] = [];
  const sales: SaleTransaction[] = [];
  let seq = 0;
  const id = (prefix: string) => `${prefix}DEMO${String(++seq).padStart(11, "0")}`;

  const addCall = (
    r: Rng,
    ownerId: string,
    at: Date,
    direction: "inbound" | "outbound",
    result: CallResult,
    links: Partial<Pick<Activity, "leadId" | "opportunityId" | "contactId" | "accountId">>,
    duration?: number,
  ) => {
    const secs =
      duration ??
      (result === "connected" ? int(r, 20, 720) : result === "voicemail" ? int(r, 15, 60) : 0);
    const a: Activity = {
      id: id("00T"),
      ownerId,
      occurredAt: at,
      kind: "call",
      source: "demo",
      leadId: links.leadId ?? null,
      opportunityId: links.opportunityId ?? null,
      contactId: links.contactId ?? null,
      accountId: links.accountId ?? null,
      direction,
      result,
      durationSeconds: secs,
      callKey: `RCDEMO-${seq}`,
      phoneNumber: null,
      isAutomated: false,
      isAdministrative: false,
      subject: direction === "outbound" ? "Outbound call" : "Inbound call",
    };
    acts.push(a);
    // ~3% of call logs are synced twice (exercise de-duplication).
    if (r() < 0.03) acts.push({ ...a, id: id("00T") });
  };

  const addEmail = (ownerId: string, at: Date, kind: "email_outbound" | "email_inbound", links: Partial<Activity>, automated = false) => {
    acts.push({
      id: id("02s"),
      ownerId,
      occurredAt: at,
      kind,
      source: "demo",
      leadId: links.leadId ?? null,
      opportunityId: links.opportunityId ?? null,
      contactId: links.contactId ?? null,
      accountId: links.accountId ?? null,
      direction: null,
      result: null,
      durationSeconds: null,
      callKey: null,
      phoneNumber: null,
      isAutomated: automated,
      isAdministrative: false,
      subject: automated ? "Thanks for your interest!" : kind === "email_inbound" ? "Re: Your quote" : "Following up",
    });
  };

  const callResult = (r: Rng, connected = 0.38): CallResult => {
    const x = r();
    return x < connected ? "connected" : x < connected + 0.4 ? "voicemail" : "missed";
  };

  reps.forEach((rep, repIdx) => {
    const p = PROFILES[rep.name];
    const recent: { leadId: string | null; opportunityId: string | null; contactId: string | null; accountId: string | null }[] = [];

    for (let key = START_KEY; key <= endKey; key = addDaysToKey(key, 1)) {
      const r = mulberry32(hash(`${repIdx}|${key}`));
      const biz = isBusinessDay(key, cal);
      const nLeads = poisson(r, biz ? p.leadsPerDay : p.leadsPerDay * 0.2);

      for (let li = 0; li < nLeads; li++) {
        const createdAt = atMinutes(cal, key, biz ? between(r, 7 * 60, 19 * 60) : between(r, 9 * 60, 18 * 60));
        const pl = rep.productLines.length > 1 && r() > 0.68 ? rep.productLines[1] : rep.productLines[0];
        const name = `${pick(r, FIRST)} ${pick(r, LAST)}`;
        const lead: Lead = {
          id: id("00Q"),
          ownerId: rep.id,
          createdAt,
          name,
          productLine: pl,
          status: "Open",
          isConverted: false,
          convertedOpportunityId: null,
          convertedContactId: null,
          convertedAccountId: null,
        };
        leads.push(lead);
        const L = { leadId: lead.id };
        if (r() < 0.7) addEmail(rep.id, new Date(createdAt.getTime() + 60000), "email_outbound", L, true);

        // First contact
        const x = r();
        let contactAt: Date | null = null;
        const deadline = businessDayDeadline(createdAt, 0, cal);
        if (x < p.sameDay) {
          const startT = Math.max(createdAt.getTime(), zonedInstant(dateKeyInTz(deadline, tz), cal.startMinutes, tz).getTime());
          contactAt = new Date(between(r, startT + 3 * 60000, deadline.getTime() - 60000));
        } else if (x < p.sameDay + (1 - p.sameDay) * 0.55) {
          contactAt = businessMomentAfter(r, cal, deadline, 1, 1);
        } else if (x < 0.975) {
          contactAt = businessMomentAfter(r, cal, deadline, 2, 4);
        }
        if (contactAt) {
          if (r() < 0.65) addCall(r, rep.id, contactAt, "outbound", callResult(r), L);
          else addEmail(rep.id, contactAt, "email_outbound", L);
        }

        if (r() >= 0.56) {
          lead.status = r() < 0.45 ? "Unqualified" : "Working";
          if (recent.length > 60) recent.shift();
          recent.push({ leadId: lead.id, opportunityId: null, contactId: null, accountId: null });
          continue;
        }

        // Converted to an opportunity
        const oppCreated = businessMomentAfter(r, cal, contactAt ?? createdAt, 0, 3);
        const opp: Opportunity = {
          id: id("006"),
          ownerId: rep.id,
          name: `${name} – ${pl}`,
          accountId: id("001"),
          accountName: name,
          contactId: id("003"),
          leadId: lead.id,
          productLine: pl,
          stage: "Prospecting",
          isClosed: false,
          isWon: false,
          closedAt: null,
          createdAt: oppCreated,
          amount: null,
        };
        // About a quarter of barn and kennel quotes come from the 3-D builder
        // (picked from the id so the random sequence, and every other figure, is unchanged).
        opp.is3d = (pl === "Barns" || pl === "Kennels") && Number(opp.id.slice(-1)) % 4 === 0;
        lead.isConverted = true;
        lead.status = "Converted";
        lead.convertedOpportunityId = opp.id;
        lead.convertedContactId = opp.contactId;
        lead.convertedAccountId = opp.accountId;
        opps.push(opp);
        const O = { opportunityId: opp.id, contactId: opp.contactId, accountId: opp.accountId };
        if (recent.length > 60) recent.shift();
        recent.push({ leadId: lead.id, ...O });

        const firstQuote = businessMomentAfter(r, cal, oppCreated, 1, 8);
        // Pre-quote conversation
        const talked = r() < p.talk;
        if (talked) {
          const t = new Date(between(r, oppCreated.getTime(), firstQuote.getTime() - 30 * 60000));
          addCall(r, rep.id, t, r() < 0.7 ? "outbound" : "inbound", "connected", O, int(r, 75, 1100));
        } else if (r() < 0.25) {
          addCall(r, rep.id, new Date(between(r, oppCreated.getTime(), firstQuote.getTime() - 30 * 60000)), "outbound", "connected", O, int(r, 15, 55));
        }

        if (r() >= 0.86) {
          // Never quoted
          if (r() < 0.7) {
            opp.isClosed = true;
            opp.closedAt = new Date(oppCreated.getTime() + int(r, 10, 60) * DAY);
            opp.stage = "Closed Lost";
          }
          continue;
        }

        // Quote revisions
        const [lo, hi] = PRICE[pl] ?? [5000, 20000];
        let amount = Math.round(between(r, lo, hi) / 50) * 50;
        const revisions = r() < 0.55 ? 1 : r() < 0.67 ? 2 : 3;
        let qt = firstQuote;
        for (let qi = 0; qi < revisions; qi++) {
          quotes.push({ id: id("0Q0"), opportunityId: opp.id, createdAt: qt, sentAt: null, amount, status: "Presented", name: `Quote ${qi + 1}` });
          qt = businessMomentAfter(r, cal, qt, 1, 5);
          amount = Math.round((amount * between(r, 0.92, 1.06)) / 50) * 50;
        }
        opp.amount = amount;
        opp.stage = "Quoted";

        // Follow-up behaviour
        const fu = [
          [firstQuote.getTime() + 60 * 60000, businessDayDeadline(firstQuote, 2, cal).getTime()],
          [firstQuote.getTime() + 5 * DAY, firstQuote.getTime() + 9 * DAY],
          [firstQuote.getTime() + 12 * DAY, firstQuote.getTime() + 16 * DAY],
        ];
        // Follow-up habits are correlated: on some quotes the rep works the
        // whole sequence; otherwise each step is hit or missed on its own,
        // keeping each milestone's overall rate near the profile value.
        const diligent = r() < p.followUp[2] * 0.6;
        const d = p.followUp[2] * 0.6;
        fu.forEach(([s, e], i) => {
          const prob = diligent ? 1 : Math.max(0, (p.followUp[i] - d) / (1 - d));
          if (r() < prob) {
            const t = momentInWindow(r, cal, new Date(s), new Date(e));
            if (r() < 0.7) addCall(r, rep.id, t, "outbound", callResult(r, 0.16), O);
            else addEmail(rep.id, t, "email_outbound", O);
          } else if (r() < 0.25) {
            // Late follow-up, outside the window
            addCall(r, rep.id, new Date(e + int(r, 1, 3) * DAY), "outbound", callResult(r), O);
          }
        });

        // Customer engagement
        const engaged = r() < p.engage * 0.6 + (talked ? 0.06 : 0);
        if (engaged) {
          const t = new Date(between(r, firstQuote.getTime() + 2 * 3600000, firstQuote.getTime() + 13 * DAY));
          if (r() < 0.55) addCall(r, rep.id, t, r() < 0.6 ? "inbound" : "outbound", "connected", O, int(r, 60, 900));
          else addEmail(rep.id, t, "email_inbound", O);
        }

        // Outcome
        const winP = p.win * (talked ? 1.35 : 0.75) * (engaged ? 1.5 : 0.8);
        const y = r();
        if (y < winP) {
          opp.isClosed = true;
          opp.isWon = true;
          opp.stage = "Closed Won";
          opp.closedAt = businessMomentAfter(r, cal, firstQuote, 5, 55);
          const dealKey = `SO-${opp.id.slice(-6)}`;
          const closed = opp.closedAt;
          if (r() < 0.6) {
            const dep = Math.round(amount * between(r, 0.25, 0.35));
            sales.push({ id: id("qbINV"), repId: rep.id, dealKey, date: closed, amount: dep, customerName: name, productLine: pl, opportunityId: opp.id });
            sales.push({ id: id("qbINV"), repId: rep.id, dealKey, date: new Date(closed.getTime() + int(r, 14, 45) * DAY), amount: amount - dep, customerName: name, productLine: pl, opportunityId: opp.id });
          } else {
            sales.push({ id: id("qbINV"), repId: rep.id, dealKey, date: closed, amount, customerName: name, productLine: pl, opportunityId: opp.id });
          }
        } else if (y < winP + 0.55) {
          opp.isClosed = true;
          opp.stage = "Closed Lost";
          opp.closedAt = new Date(firstQuote.getTime() + int(r, 10, 100) * DAY);
        } else if (r() < 0.6) {
          opp.isClosed = true;
          opp.stage = "Closed Lost";
          opp.closedAt = new Date(firstQuote.getTime() + int(r, 120, 200) * DAY);
        }
      }

      // Background call activity on business days
      if (biz && recent.length) {
        const nOut = poisson(r, p.extraOutboundPerDay);
        // Many real call logs aren't linked to a lead/opportunity; link ~35%.
        const maybe = () => (r() < 0.2 ? pick(r, recent) : {});
        for (let i = 0; i < nOut; i++) {
          const target = maybe();
          addCall(r, rep.id, atMinutes(cal, key, between(r, cal.startMinutes + 10, cal.endMinutes - 10)), "outbound", callResult(r), target);
        }
        const nIn = poisson(r, p.inboundPerDay);
        for (let i = 0; i < nIn; i++) {
          const target = r() < 0.3 ? pick(r, recent) : {};
          const x = r();
          const res: CallResult = x < 0.6 ? "connected" : x < 0.8 ? "voicemail" : "missed";
          const at = atMinutes(cal, key, between(r, cal.startMinutes, cal.endMinutes));
          addCall(r, rep.id, at, "inbound", res, target);
          // Most missed calls are returned within a few hours.
          if (res !== "connected" && r() < 0.8) {
            addCall(r, rep.id, new Date(at.getTime() + int(r, 10, 240) * 60000), "outbound", callResult(r, 0.5), target);
          }
        }
      }
    }
  });

  // --- Clip everything to "now" and to call-data coverage ---
  const visibleOpps = opps
    .filter((o) => o.createdAt.getTime() <= now)
    .map((o) =>
      o.closedAt && o.closedAt.getTime() > now
        ? { ...o, isClosed: false, isWon: false, closedAt: null, stage: o.amount ? "Quoted" : "Prospecting" }
        : o,
    );
  const visibleOppIds = new Set(visibleOpps.map((o) => o.id));
  const dataset: Dataset = {
    leads: leads.filter((l) => l.createdAt.getTime() <= now).map((l) =>
      l.convertedOpportunityId && !visibleOppIds.has(l.convertedOpportunityId)
        ? { ...l, isConverted: false, status: "Working", convertedOpportunityId: null, convertedContactId: null, convertedAccountId: null }
        : l,
    ),
    opportunities: visibleOpps,
    quotes: quotes.filter((q) => q.createdAt.getTime() <= now),
    activities: acts.filter((a) => {
      const t = a.occurredAt.getTime();
      if (t > now) return false;
      // RingCentral sync only began on the coverage date.
      return a.kind !== "call" || t >= callsFrom;
    }),
    sales: sales.filter((s) => s.date.getTime() <= now),
    salesSource: "demo",
    isDemo: true,
  };
  return { reps, dataset };
}
