import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { DEFAULT_SALESFORCE_MAPPING, enabledSections, parseStoredMapping, type SalesforceMapping } from "@/lib/integrations/salesforce/mapping";
import { leadFields, leadRow, opportunityFields, opportunityRow, taskFields, taskRow } from "@/lib/integrations/salesforce/normalize";
import { fieldErrorReason, isFieldError, manualCallPass, phonePasses, withoutPhones } from "@/lib/integrations/salesforce/sync";
import { computeDataChecks } from "@/lib/metrics/data-checks";
import { computeEngagement } from "@/lib/metrics/engagement";
import { computeFollowUp } from "@/lib/metrics/follow-up";
import { MAX_CUSTOMERS_PER_NUMBER, matchCallsByPhone } from "@/lib/metrics/phone-match";
import { computeSpeedToContact } from "@/lib/metrics/speed-to-contact";
import { formatPhone, normalizePhone, phonesFrom } from "@/lib/phone";
import { ONLY_A, REP_A, activity, call, ctx, et, lead, opp, quote, range } from "./helpers";

const TZ = "America/New_York";
const asOf = et("2026-12-11", "12:00"); // Friday noon

function verifiedMapping(): SalesforceMapping {
  const m = structuredClone(DEFAULT_SALESFORCE_MAPPING);
  for (const k of Object.keys(m) as (keyof SalesforceMapping)[]) m[k].verified = true;
  return m;
}

describe("phone numbers", () => {
  it("compares numbers as 10 digits whatever the formatting", () => {
    expect(normalizePhone("(717) 555-1234")).toBe("7175551234");
    expect(normalizePhone("+1 717.555.1234")).toBe("7175551234");
    expect(normalizePhone("17175551234")).toBe("7175551234");
    expect(normalizePhone("717-555-1234 x22")).toBe("7175551234");
    expect(normalizePhone("717 555 1234 ext. 9")).toBe("7175551234");
  });

  it("ignores numbers that aren't a usable North American number", () => {
    for (const bad of [null, undefined, "", "555-1234", "+44 20 7946 0958", "017-555-1234", "717-055-1234", "999-999-9999", "unknown"]) {
      expect(normalizePhone(bad)).toBeNull();
    }
  });

  it("keeps each lead's distinct numbers once, and formats for display", () => {
    expect(phonesFrom(["(717) 555-1234", "717.555.1234", null, "610-555-0000"])).toEqual(["7175551234", "6105550000"]);
    expect(formatPhone("7175551234")).toBe("(717) 555-1234");
  });
});

describe("reading phone numbers from Salesforce", () => {
  const base = { Id: "00T000000000001", OwnerId: "005000000000001", CreatedDate: "2026-11-03T14:22:11.000+0000", IsDeleted: false, SystemModstamp: "2026-11-03T14:22:12.000+0000" };
  const taskCtx = (m = verifiedMapping()) => ({ mapping: m, tz: TZ, enabled: enabledSections(m), emailByActivityId: new Map() });

  it("takes the number dialed on an outbound call and the caller's number on an inbound one", () => {
    const fields = { rcsfl__to_number__c: "(717) 555-1234", rcsfl__from_number__c: "(610) 555-9999" };
    expect(taskRow({ ...base, CallType: "Outbound", ...fields }, taskCtx())?.phone_number).toBe("7175551234");
    expect(taskRow({ ...base, CallType: "Inbound", ...fields }, taskCtx())?.phone_number).toBe("6105559999");
    expect(taskFields(verifiedMapping())).toEqual(expect.arrayContaining(["rcsfl__to_number__c", "rcsfl__from_number__c"]));
  });

  it("stores no number when the field is empty or matching is turned off", () => {
    expect(taskRow({ ...base, CallType: "Outbound" }, taskCtx())?.phone_number).toBeNull();
    const off = verifiedMapping();
    off.calls.toNumberField = null;
    expect(taskRow({ ...base, CallType: "Outbound", rcsfl__to_number__c: "7175551234" }, taskCtx(off))?.phone_number).toBeNull();
  });

  it("writes lead and opportunity numbers only once their column exists", () => {
    const m = verifiedMapping();
    const l = { Id: "00Q000000000001", OwnerId: "005000000000001", CreatedDate: "2026-11-03T14:22:11.000+0000", Phone: "717-555-1234", MobilePhone: "(610) 555-0000" };
    expect(leadRow(l, m, TZ)).not.toHaveProperty("phones");
    expect(leadRow(l, m, TZ, { phones: true })?.phones).toEqual(["7175551234", "6105550000"]);
    expect(leadFields(m)).toEqual(expect.arrayContaining(["Phone", "MobilePhone"]));

    const o = { Id: "006000000000001", OwnerId: "005000000000001", CreatedDate: "2026-11-03T14:22:11.000+0000", Account: { Phone: "717 555 4321" }, Contact: { Phone: null, MobilePhone: "7175554321" } };
    expect(opportunityRow(o, m, TZ, { phones: true })?.phones).toEqual(["7175554321"]);
    expect(opportunityFields(m)).toEqual(expect.arrayContaining(["Account.Phone", "Contact.Phone", "Contact.MobilePhone"]));
  });

  it("fills the new fields in for a mapping saved before phone matching existed", () => {
    const stored = { leads: { verified: true, productLineField: null, threeDFields: [] }, calls: { verified: true } };
    const m = parseStoredMapping(stored);
    expect(m.leads.phoneFields).toEqual(["Phone", "MobilePhone"]);
    expect(m.calls.toNumberField).toBe("rcsfl__to_number__c");
    expect(m.calls.fromNumberField).toBe("rcsfl__from_number__c");
  });

  it("re-reads older calls once, and leads and opportunities only after their column is added", () => {
    const m = verifiedMapping();
    const enabled = enabledSections(m);
    const before = phonePasses(m, enabled, { leads: false, opportunities: false }, "2026-09-16", TZ);
    expect(before.map((p) => p.state)).toEqual(["phones_calls"]);
    const after = phonePasses(m, enabled, { leads: true, opportunities: true }, "2026-09-16", TZ);
    expect(after.map((p) => p.state)).toEqual(["phones_calls", "phones_leads", "phones_opportunities"]);
    const soql = after[0].soql(new Date("2025-01-01T00:00:00Z"));
    expect(soql).toContain("CallType != null");
    expect(soql).toContain("rcsfl__to_number__c");
    expect(after[1].soql(new Date("2025-01-01T00:00:00Z"))).toContain("IsConverted = true");
  });

  it("names the refused field in the note, not the repeated query", () => {
    const err = new Error("Salesforce query failed (HTTP 400): INVALID_FIELD:\nc_quote_type__c, Account.Phone, Contact.Phone, Contact.MobilePhone\n ^\nERROR at Row:1:Column:180\nNo such column 'MobilePhone' on entity 'Contact'. If you are attempting to use a custom field, be sure to append the '__c'");
    expect(fieldErrorReason(err)).toBe("No such column 'MobilePhone' on entity 'Contact'. If you are attempting to use a custom field, be sure to append the '__c'");
    expect(fieldErrorReason(new Error("Salesforce query failed (HTTP 400): INVALID_FIELD:\nSELECT Id\nDidn't understand relationship 'Contact' in field path."))).toBe("Didn't understand relationship 'Contact' in field path.");
    expect(fieldErrorReason(new Error("first\nlast line"))).toBe("last line");
    expect(fieldErrorReason(new Error("x".repeat(500))).length).toBe(240);
  });

  it("reads calls logged by hand once, from 90 days before call data begins", () => {
    const m = verifiedMapping();
    const pass = manualCallPass(m, enabledSections(m), "2026-09-16", TZ);
    expect(pass?.state).toBe("manual_calls");
    const soql = pass!.soql(new Date("2025-01-01T00:00:00Z"));
    expect(soql).toContain("TaskSubtype = 'Call' AND CallType = null");
    expect(soql).toContain("CreatedDate >= 2026-06-18T04:00:00Z");
    // Without readable call phone fields, it reads the calls without them.
    expect(manualCallPass(withoutPhones(m), enabledSections(m), "2026-09-16", TZ)!.soql(new Date(0))).not.toMatch(/rcsfl__(to|from)_number__c/);
    const off = verifiedMapping();
    off.calls.verified = false;
    expect(manualCallPass(off, enabledSections(off), "2026-09-16", TZ)).toBeNull();
  });

  it("can read everything again without phone fields if Salesforce refuses one", () => {
    expect(isFieldError(new Error("Salesforce query failed (HTTP 400): INVALID_FIELD: No such column 'MobilePhone' on entity 'Lead'"))).toBe(true);
    expect(isFieldError(new Error("Salesforce query failed (HTTP 400): INVALID_FIELD: Didn't understand relationship 'Contact' in field path"))).toBe(true);
    expect(isFieldError(new Error("Salesforce query failed (HTTP 503): Service Unavailable"))).toBe(false);
    const plain = withoutPhones(verifiedMapping());
    for (const f of [...leadFields(plain), ...opportunityFields(plain), ...taskFields(plain)]) {
      expect(f).not.toMatch(/Phone|rcsfl__(to|from)_number__c/);
    }
    // The everyday settings are untouched.
    expect(plain.calls.directionField).toBe(verifiedMapping().calls.directionField);
    expect(phonePasses(plain, enabledSections(plain), { leads: true, opportunities: true }, "2026-09-16", TZ)).toEqual([]);
  });
});

describe("matching calls with nothing attached", () => {
  const NUMBER = "7175551234";

  it("links a call to the lead whose number it dialed", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-08", "09:00"), phones: [NUMBER] });
    const c = call({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), direction: "outbound", phoneNumber: "(717) 555-1234" });
    const m = matchCallsByPhone([c], [l], []);
    expect(m.keysByActivity.get(c.id)).toContain(`lead:${l.id}`);
    expect(m.stats).toEqual({ unattached: 1, matched: 1, shared: 0, noNumber: 0, noMatch: 0 });
  });

  it("leaves calls attached in Salesforce alone", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-08", "09:00"), phones: [NUMBER] });
    const other = lead({ ownerId: REP_A, createdAt: et("2026-12-08", "09:00") });
    const c = call({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), direction: "outbound", phoneNumber: NUMBER, leadId: other.id });
    const m = matchCallsByPhone([c], [l, other], []);
    expect(m.keysByActivity.size).toBe(0);
    expect(m.stats.unattached).toBe(0);
  });

  it("treats a lead and the account it became as one customer", () => {
    const o = opp({ ownerId: REP_A, accountId: "001A", contactId: "003A", phones: [NUMBER] });
    const l = lead({ ownerId: REP_A, createdAt: et("2026-11-01"), phones: [NUMBER], isConverted: true, convertedOpportunityId: o.id, convertedAccountId: "001A", convertedContactId: "003A" });
    const c = call({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), direction: "inbound", phoneNumber: NUMBER });
    const keys = matchCallsByPhone([c], [l], [o]).keysByActivity.get(c.id) ?? [];
    expect(keys).toEqual(expect.arrayContaining([`lead:${l.id}`, `opp:${o.id}`, "account:001A", "contact:003A"]));
  });

  it(`skips a number shared by more than ${MAX_CUSTOMERS_PER_NUMBER} customers`, () => {
    const leads = Array.from({ length: MAX_CUSTOMERS_PER_NUMBER + 1 }, (_, i) => lead({ ownerId: REP_A, createdAt: et("2026-12-0" + (i + 1)), phones: [NUMBER] }));
    const c = call({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), direction: "outbound", phoneNumber: NUMBER });
    const m = matchCallsByPhone([c], leads, []);
    expect(m.keysByActivity.size).toBe(0);
    expect(m.stats.shared).toBe(1);
    // Up to the limit (e.g. duplicate leads for one person), every one gets the call.
    const few = matchCallsByPhone([c], leads.slice(0, MAX_CUSTOMERS_PER_NUMBER), []);
    expect(few.keysByActivity.get(c.id)).toHaveLength(MAX_CUSTOMERS_PER_NUMBER);
  });

  it("counts calls with no number and numbers on no record", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-08", "09:00"), phones: [NUMBER] });
    const none = call({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), direction: "outbound", phoneNumber: null });
    const stranger = call({ ownerId: REP_A, occurredAt: et("2026-12-08", "11:00"), direction: "outbound", phoneNumber: "6105550000" });
    expect(matchCallsByPhone([none, stranger], [l], []).stats).toEqual({ unattached: 2, matched: 0, shared: 0, noNumber: 1, noMatch: 1 });
  });
});

describe("phone-matched calls count like attached ones", () => {
  it("credits same-day contact for a call that was logged with nothing attached", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-08", "09:00"), phones: ["7175551234"] });
    const c = ctx(
      { leads: [l], activities: [call({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), direction: "outbound", result: "voicemail", phoneNumber: "7175551234" })] },
      asOf,
    );
    const r = computeSpeedToContact(c, ONLY_A, range("2026-12-01", "2026-12-11"));
    expect(r.rows[0].status).toBe("same_day");
    expect(r.sameDayRate.value).toBe(100);

    // Without the number on the lead, the same call counts for nobody.
    const unmatched = ctx({ leads: [{ ...l, phones: [] }], activities: c.dataset.activities }, asOf);
    expect(computeSpeedToContact(unmatched, ONLY_A, range("2026-12-01", "2026-12-11")).sameDayRate.value).toBe(0);
  });

  it("credits follow-up and engagement on a quote through the customer's number", () => {
    const o = opp({ ownerId: REP_A, accountId: "001A", phones: ["7175554321"] });
    const sent = et("2026-10-06", "10:00");
    const c = ctx(
      {
        opportunities: [o],
        quotes: [quote(o.id, sent)],
        activities: [
          call({ ownerId: REP_A, occurredAt: et("2026-10-07", "11:00"), direction: "outbound", result: "connected", durationSeconds: 300, phoneNumber: "717-555-4321" }),
        ],
      },
      asOf,
    );
    const fu = computeFollowUp(c, ONLY_A, range("2026-10-01", "2026-10-31"));
    expect(fu.rows[0].milestones[0].status).toBe("completed");
    const eng = computeEngagement(c, ONLY_A, range("2026-10-01", "2026-10-31"));
    expect(eng.rate.num).toBe(1);
  });

  it("shows calls matched by phone separately on Data checks", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-08", "09:00"), phones: ["7175551234"] });
    const c = ctx(
      {
        leads: [l],
        activities: [
          call({ ownerId: REP_A, occurredAt: et("2026-12-08", "10:00"), direction: "outbound", phoneNumber: "7175551234" }),
          call({ ownerId: REP_A, occurredAt: et("2026-12-08", "11:00"), direction: "outbound", leadId: l.id }),
          call({ ownerId: REP_A, occurredAt: et("2026-12-08", "12:00"), direction: "outbound", phoneNumber: "6105550000" }),
        ],
      },
      asOf,
    );
    const linking = computeDataChecks(c, range("2026-12-01", "2026-12-11")).checks.find((x) => x.key === "linking")!;
    expect(linking.figures).toEqual([
      { label: "Outbound calls", value: "3" },
      { label: "Attached in Salesforce", value: "1" },
      { label: "Matched by phone number", value: "1" },
      { label: "Not linked", value: "1" },
    ]);
    expect(linking.finding).toContain("1 attached in Salesforce and 1 matched by the number dialed");
  });
});

describe("sequence emails", () => {
  it("count as follow-up and Data checks says how many quotes they earned credit on", () => {
    const o = opp({ ownerId: REP_A, accountId: "001S" });
    const sent = et("2026-10-06", "10:00");
    const sequence = activity({ ownerId: REP_A, occurredAt: et("2026-10-13", "00:00"), kind: "email_outbound", source: "salesforce_sequence", isAutomated: true, opportunityId: o.id, subject: "Horse Barn" });
    const c = ctx({ opportunities: [o], quotes: [quote(o.id, sent)], activities: [sequence] }, asOf);
    const fu = computeFollowUp(c, ONLY_A, range("2026-10-01", "2026-10-31"));
    expect(fu.rows[0]).toMatchObject({ passed: true });
    const check = computeDataChecks(c, range("2026-10-01", "2026-10-31")).checks.find((x) => x.key === "sequences")!;
    expect(check.level).toBe("ok");
    expect(check.finding).toContain("1 sequence messages to leads that became opportunities (a lead's Sequence History) were due in this period.");
    expect(check.finding).toContain("earned the credit on 1 of 1 judged quotes, and were the only follow-up on 1");
  });

  it("other automated emails still count as follow-up, but the check warns until Sequence History is read", () => {
    const o = opp({ ownerId: REP_A });
    const other = activity({ ownerId: REP_A, occurredAt: et("2026-10-13", "06:00"), kind: "email_outbound", isAutomated: true, opportunityId: o.id });
    const c = ctx({ opportunities: [o], quotes: [quote(o.id, et("2026-10-06", "10:00"))], activities: [other] }, asOf);
    expect(computeFollowUp(c, ONLY_A, range("2026-10-01", "2026-10-31")).rows[0].passed).toBe(true);
    const check = computeDataChecks(c, range("2026-10-01", "2026-10-31")).checks.find((x) => x.key === "sequences")!;
    expect(check.level).toBe("warning");
    expect(check.finding).toContain("earned the credit on 1 of 1 judged quotes");
  });

  it("don't count on a 3-D builder quote, where a phone call is required", () => {
    const o = opp({ ownerId: REP_A, is3d: true });
    const sequence = activity({ ownerId: REP_A, occurredAt: et("2026-10-13", "06:00"), kind: "email_outbound", isAutomated: true, opportunityId: o.id });
    const c = ctx({ opportunities: [o], quotes: [quote(o.id, et("2026-10-06", "10:00"))], activities: [sequence] }, asOf);
    expect(computeFollowUp(c, ONLY_A, range("2026-10-01", "2026-10-31")).rows[0].passed).toBe(false);
  });

  it("warns when no sequence message reached the dashboard, and says where to turn them on", () => {
    const c = ctx({ opportunities: [], quotes: [], activities: [] }, asOf);
    const check = computeDataChecks(c, range("2026-12-01", "2026-12-11")).checks.find((x) => x.key === "sequences")!;
    expect(check.level).toBe("warning");
    expect(check.advice).toContain("Connections & data → Sequences");
  });
});
