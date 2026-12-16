import { describe, expect, it, vi } from "vitest";
import { buildActionItems } from "@/lib/metrics/action-center";
import { computeFollowUp } from "@/lib/metrics/follow-up";
import { computeSpeedToContact } from "@/lib/metrics/speed-to-contact";
import { DEFAULT_SALESFORCE_MAPPING, enabledSections, sectionProblems, type SalesforceMapping } from "@/lib/integrations/salesforce/mapping";
import { SEQUENCE_SOURCE, conversionsFrom, linkToConversion, needsConversionLink, sequenceFields, sequenceRows } from "@/lib/integrations/salesforce/normalize";
import { SEQUENCE_ACTIVITY_SOURCE, sequenceActivityFilter } from "@/lib/data/supabase/dataset-store";
import { checkSequenceMapping, missingFields, sequenceOwnerPaths } from "@/lib/integrations/salesforce/sync";
import type { ObjectDescribe } from "@/lib/integrations/salesforce/client";
import type { Activity } from "@/lib/domain/types";
import { ONLY_A, REP_A, REP_B, activity, call, ctx, email, et, lead, opp, quote, range } from "./helpers";

// sync.ts is server-only; the parts tested here need no server.
vi.mock("server-only", () => ({}));

const TZ = "America/New_York";

// Horizon's Scheduled Sequence object, as suggested (still to be verified in Settings).
const mapping: SalesforceMapping = {
  ...DEFAULT_SALESFORCE_MAPPING,
  sequences: { ...DEFAULT_SALESFORCE_MAPPING.sequences, verified: true },
};
const owners = { own: "OwnerId", lead: "c_lead__r.OwnerId", contact: null };

function sfRecord(p: Record<string, unknown>) {
  return {
    Id: "a0X000000000001",
    IsDeleted: false,
    SystemModstamp: "2026-12-15T13:00:00.000+0000",
    CreatedDate: "2026-12-13T20:05:00.000+0000", // Sunday 3:05pm Eastern
    OwnerId: REP_A,
    c_lead__c: "00Q000000000001",
    c_lead__r: { OwnerId: REP_B },
    Opportunity__c: null,
    Account__c: null,
    c_sequence__c: "a0S000000000001",
    c_scheduled_date_time__c: "2026-12-15T14:00:00.000+0000", // Tuesday 9am Eastern
    c_status__c: "Sent",
    c_sequence__r: { Name: "Horse Barn" },
    ...p,
  };
}

const describeScheduledSequence: ObjectDescribe = {
  name: "c_sequence_scheduled__c",
  label: "Scheduled Sequence",
  fields: [
    { name: "Id", label: "Id", type: "id", custom: false },
    { name: "OwnerId", label: "Owner", type: "reference", custom: false, referenceTo: ["User", "Group"], relationshipName: "Owner" },
    { name: "Account__c", label: "Account", type: "reference", custom: true, referenceTo: ["Account"], relationshipName: "Account__r" },
    { name: "Opportunity__c", label: "Opportunity", type: "reference", custom: true, referenceTo: ["Opportunity"], relationshipName: "Opportunity__r" },
    { name: "c_lead__c", label: "Lead", type: "reference", custom: true, referenceTo: ["Lead"], relationshipName: "c_lead__r" },
    { name: "c_sequence__c", label: "Sequence", type: "reference", custom: true, referenceTo: ["c_sequence__c"], relationshipName: "c_sequence__r" },
    { name: "c_date_scheduled__c", label: "Date Scheduled", type: "date", custom: true },
    { name: "c_scheduled_date_time__c", label: "Scheduled Date (Time)", type: "datetime", custom: true },
    { name: "c_status__c", label: "Status", type: "picklist", custom: true },
  ],
};

/** A sequence message as the dashboard stores it. */
function seq(p: Partial<Activity> & { ownerId: string; occurredAt: Date }): Activity {
  return activity({ kind: "email_outbound", source: SEQUENCE_SOURCE, isAutomated: true, subject: "Horse Barn", ...p });
}
/** The moment a lead was put on a sequence, as the dashboard stores it. */
function enrolled(p: Partial<Activity> & { ownerId: string; occurredAt: Date }): Activity {
  return activity({ kind: "other", source: SEQUENCE_SOURCE, isAutomated: true, subject: "Horse Barn", ...p });
}

describe("reading Sequence History", () => {
  it("turns a record into the message and the moment the lead was put on the sequence", () => {
    const [message, start] = sequenceRows(sfRecord({}), mapping, TZ, owners);
    expect(message).toMatchObject({
      id: "a0X000000000001",
      source: SEQUENCE_SOURCE,
      kind: "email_outbound",
      lead_id: "00Q000000000001",
      owner_id: REP_A,
      is_automated: true,
      is_deleted: false,
      subject: "Horse Barn",
      occurred_at: et("2026-12-15", "09:00").toISOString(),
    });
    expect(start).toMatchObject({
      id: "seqstart:00Q000000000001:a0S000000000001:2026-12-13",
      kind: "other",
      lead_id: "00Q000000000001",
      occurred_at: et("2026-12-13", "15:05").toISOString(),
    });
  });

  it("counts scheduled messages as well as sent ones, and nothing else", () => {
    expect(sequenceRows(sfRecord({ c_status__c: "Scheduled" }), mapping, TZ, owners)).toHaveLength(2);
    expect(sequenceRows(sfRecord({ c_status__c: "Cancelled" }), mapping, TZ, owners)).toEqual([]);
    expect(sequenceRows(sfRecord({ c_lead__c: null }), mapping, TZ, owners)).toEqual([]);
    expect(sequenceRows(sfRecord({ c_scheduled_date_time__c: null }), mapping, TZ, owners)).toEqual([]);
  });

  it("links a message on an opportunity, and falls back to the lead's owner when a queue owns it", () => {
    const [message] = sequenceRows(sfRecord({ Opportunity__c: "006000000000001", Account__c: "001000000000001", OwnerId: "00G000000000001" }), mapping, TZ, owners);
    expect(message).toMatchObject({ opportunity_id: "006000000000001", account_id: "001000000000001", owner_id: REP_B });
  });

  it("marks a deleted message as deleted", () => {
    const rows = sequenceRows(sfRecord({ IsDeleted: true }), mapping, TZ, owners);
    expect(rows).toHaveLength(1);
    expect(rows[0].is_deleted).toBe(true);
  });

  it("dates a date-only field from the start of that day", () => {
    const m = { ...mapping, sequences: { ...mapping.sequences, dateField: "c_date_scheduled__c" } };
    expect(sequenceRows(sfRecord({ c_date_scheduled__c: "2026-12-15" }), m, TZ, owners)[0].occurred_at).toBe(et("2026-12-15", "00:00").toISOString());
  });

  it("asks only for the fields the mapping names", () => {
    expect(sequenceFields(mapping, owners)).toEqual([
      "Id",
      "IsDeleted",
      "SystemModstamp",
      "CreatedDate",
      "c_lead__c",
      "Opportunity__c",
      "Account__c",
      "c_sequence__c",
      "c_scheduled_date_time__c",
      "c_status__c",
      "c_sequence__r.Name",
      "OwnerId",
      "c_lead__r.OwnerId",
    ]);
  });

  it("checks the fields against Salesforce: a missing optional one is left out, a missing date stops the import", () => {
    expect(missingFields(describeScheduledSequence, ["c_lead__c", null, "c_status__c", "c_sequence__r.Name"])).toEqual([]);
    expect(missingFields(describeScheduledSequence, ["c_contact__c", "c_other__r.Name"])).toEqual(["c_contact__c", "c_other__r.Name"]);
    expect(sequenceOwnerPaths(describeScheduledSequence, mapping)).toEqual({ own: "OwnerId", lead: "c_lead__r.OwnerId", contact: null });

    const ok = checkSequenceMapping(describeScheduledSequence, mapping);
    expect(ok.missing).toEqual([]);
    expect(ok.dropped).toEqual([]);

    const noName = { ...describeScheduledSequence, fields: describeScheduledSequence.fields.filter((f) => f.name !== "c_sequence__c") };
    const dropped = checkSequenceMapping(noName, mapping);
    expect(dropped.missing).toEqual([]);
    expect(dropped.dropped).toEqual(["c_sequence__c", "c_sequence__r.Name"]);
    expect(dropped.mapping.sequences).toMatchObject({ sequenceField: null, nameField: null });

    const noDate = { ...describeScheduledSequence, fields: describeScheduledSequence.fields.filter((f) => f.name !== "c_scheduled_date_time__c") };
    expect(checkSequenceMapping(noDate, mapping).missing).toEqual(["c_scheduled_date_time__c"]);
  });

  it("is not imported until it is verified, and says what is missing", () => {
    expect(enabledSections(DEFAULT_SALESFORCE_MAPPING).has("sequences")).toBe(false);
    const empty = { ...DEFAULT_SALESFORCE_MAPPING.sequences, verified: true, object: null, leadField: null, opportunityField: null, dateField: null };
    expect(sectionProblems({ ...DEFAULT_SALESFORCE_MAPPING, sequences: empty }, "sequences")).toEqual([
      "Name the object that holds the sequence messages.",
      "Name the field that links a message to its lead.",
      "Name the field with the date the message is sent.",
    ]);
    expect(enabledSections(mapping).has("sequences")).toBe(true);
  });
});

describe("sequences count as first contact (management rule, 16 Dec 2026)", () => {
  const asOf = et("2026-12-16", "12:00");
  const R = range("2026-12-01", "2026-12-16");

  it("a message sent on the day the lead arrived is same-day contact, from the lead's arrival", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-15", "10:00") });
    const c = ctx({ leads: [l], activities: [seq({ ownerId: REP_A, occurredAt: et("2026-12-15", "00:00"), leadId: l.id })] }, asOf);
    const row = computeSpeedToContact(c, ONLY_A, R).rows[0];
    expect(row.status).toBe("same_day");
    expect(row.firstContactAt).toEqual(et("2026-12-15", "10:00"));
    expect(row.businessHours).toBe(0);
  });

  it("a lead put on a sequence when its form arrives on Sunday was contacted the same day, though the first message goes on Tuesday", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-13", "15:00") }); // Sunday: due Monday
    const c = ctx(
      {
        leads: [l],
        activities: [
          enrolled({ ownerId: REP_A, occurredAt: et("2026-12-13", "15:05"), leadId: l.id }),
          seq({ ownerId: REP_A, occurredAt: et("2026-12-15", "09:00"), leadId: l.id }),
        ],
      },
      asOf,
    );
    const row = computeSpeedToContact(c, ONLY_A, R).rows[0];
    expect(row.status).toBe("same_day");
    expect(row.firstContactAt).toEqual(et("2026-12-13", "15:05"));
  });

  it("being put on a sequence counts even while every message is still scheduled", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-16", "09:00") });
    const c = ctx(
      {
        leads: [l],
        activities: [
          enrolled({ ownerId: REP_A, occurredAt: et("2026-12-16", "09:02"), leadId: l.id }),
          seq({ ownerId: REP_A, occurredAt: et("2026-12-18", "09:00"), leadId: l.id }), // not yet due
        ],
      },
      asOf,
    );
    expect(computeSpeedToContact(c, ONLY_A, R).rows[0]).toMatchObject({ status: "same_day", firstContactAt: et("2026-12-16", "09:02") });
  });

  it("a lead that arrives on Sunday and gets its first message on Tuesday was contacted the next business day", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-13", "15:00") }); // Sunday: due Monday
    const c = ctx({ leads: [l], activities: [seq({ ownerId: REP_A, occurredAt: et("2026-12-15", "00:00"), leadId: l.id })] }, asOf);
    expect(computeSpeedToContact(c, ONLY_A, R).rows[0].status).toBe("next_day");
  });

  it("a message dated before the lead arrived doesn't count", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-15", "10:00") });
    const c = ctx({ leads: [l], activities: [seq({ ownerId: REP_A, occurredAt: et("2026-12-14", "00:00"), leadId: l.id })] }, asOf);
    expect(computeSpeedToContact(c, ONLY_A, R).rows[0].firstContactAt).toBeNull();
  });

  it("an earlier call still wins over a later message", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-14", "09:00") });
    const c = ctx(
      {
        leads: [l],
        activities: [
          activity({ ownerId: REP_A, occurredAt: et("2026-12-14", "09:30"), kind: "call", direction: "outbound", leadId: l.id }),
          seq({ ownerId: REP_A, occurredAt: et("2026-12-15", "00:00"), leadId: l.id }),
        ],
      },
      asOf,
    );
    expect(computeSpeedToContact(c, ONLY_A, R).rows[0].firstContactAt).toEqual(et("2026-12-14", "09:30"));
  });

  it("counts for the lead's owner even when only the owner's own activity counts", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-15", "10:00") });
    const c = ctx({ leads: [l], activities: [seq({ ownerId: REP_B, occurredAt: et("2026-12-15", "00:00"), leadId: l.id })] }, asOf, {
      customerActivityByAnyUser: false,
    });
    expect(computeSpeedToContact(c, ONLY_A, R).rows[0].status).toBe("same_day");
  });

  it("can be switched off, and other automated emails still never count", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-15", "10:00") });
    const acts = [
      seq({ ownerId: REP_A, occurredAt: et("2026-12-15", "00:00"), leadId: l.id }),
      email({ ownerId: REP_A, occurredAt: et("2026-12-15", "11:00"), kind: "email_outbound", isAutomated: true, leadId: l.id }),
    ];
    expect(computeSpeedToContact(ctx({ leads: [l], activities: acts }, asOf, { firstContactCountsSequences: false }), ONLY_A, R).rows[0].firstContactAt).toBeNull();
    expect(computeSpeedToContact(ctx({ leads: [l], activities: acts.slice(1) }, asOf), ONLY_A, R).rows[0].firstContactAt).toBeNull();
  });

  it("takes a lead on a sequence off the Action Center's 'not contacted' list", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-12-15", "10:00") });
    const waiting = lead({ ownerId: REP_A, createdAt: et("2026-12-15", "10:00") });
    const c = ctx({ leads: [l, waiting], activities: [seq({ ownerId: REP_A, occurredAt: et("2026-12-15", "00:00"), leadId: l.id })] }, asOf);
    const ids = buildActionItems(c, ONLY_A).filter((i) => i.recordType === "Lead").map((i) => i.recordId);
    expect(ids).toEqual([waiting.id]);
  });
});

describe("sequences count as follow-up after a quote", () => {
  // Quote sent Tue Oct 6, 2026 10:00 ET; the day-7 window runs Oct 11 → Oct 15.
  const asOf = et("2026-12-11", "12:00");
  const R = range("2026-10-01", "2026-10-31");

  it("a message on the original lead inside a window completes it", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-10-05", "09:00"), isConverted: true });
    const o = opp({ ownerId: REP_A, leadId: l.id });
    const c = ctx({ leads: [l], opportunities: [o], quotes: [quote(o.id, et("2026-10-06", "10:00"))], activities: [seq({ ownerId: REP_A, occurredAt: et("2026-10-12", "00:00"), leadId: l.id })] }, asOf);
    const r = computeFollowUp(c, ONLY_A, R);
    expect(r.milestones.map((m) => m.completed)).toEqual([0, 1, 0]);
    expect(r.passed.value).toBe(100);
  });

  it("a scheduled message counts only once its date has come", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-10-05", "09:00"), isConverted: true });
    const o = opp({ ownerId: REP_A, leadId: l.id });
    const acts = [
      enrolled({ ownerId: REP_A, occurredAt: et("2026-10-05", "09:05"), leadId: l.id }),
      seq({ ownerId: REP_A, occurredAt: et("2026-10-12", "09:00"), leadId: l.id }),
    ];
    const before = ctx({ leads: [l], opportunities: [o], quotes: [quote(o.id, et("2026-10-06", "10:00"))], activities: acts }, et("2026-10-11", "12:00"));
    expect(computeFollowUp(before, ONLY_A, R).rows[0].milestones[1].status).toBe("in_progress");
    const after = ctx({ leads: [l], opportunities: [o], quotes: [quote(o.id, et("2026-10-06", "10:00"))], activities: acts }, et("2026-10-12", "12:00"));
    expect(computeFollowUp(after, ONLY_A, R).rows[0].milestones[1].status).toBe("completed");
  });

  it("being put on a sequence isn't a follow-up message itself", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-10-05", "09:00"), isConverted: true });
    const o = opp({ ownerId: REP_A, leadId: l.id });
    const c = ctx({ leads: [l], opportunities: [o], quotes: [quote(o.id, et("2026-10-06", "10:00"))], activities: [enrolled({ ownerId: REP_A, occurredAt: et("2026-10-07", "09:00"), leadId: l.id })] }, asOf);
    expect(computeFollowUp(c, ONLY_A, R).passed.value).toBe(0);
  });

  it("on a 3-D quote any outbound call counts, voicemail or under 60 seconds", () => {
    const o = opp({ ownerId: REP_A, is3d: true });
    const c = ctx(
      {
        opportunities: [o],
        quotes: [quote(o.id, et("2026-10-06", "10:00"))],
        activities: [call({ ownerId: REP_A, occurredAt: et("2026-10-07", "11:00"), direction: "outbound", result: "voicemail", durationSeconds: 20, opportunityId: o.id })],
      },
      asOf,
    );
    const r = computeFollowUp(c, ONLY_A, R);
    expect(r.rows[0].phoneOnly?.reason).toBe("3d");
    expect(r.passed.value).toBe(100);
  });

  it("doesn't count on a 3-D quote, which needs a phone call", () => {
    const l = lead({ ownerId: REP_A, createdAt: et("2026-10-05", "09:00"), isConverted: true });
    const o = opp({ ownerId: REP_A, leadId: l.id, is3d: true });
    const c = ctx({ leads: [l], opportunities: [o], quotes: [quote(o.id, et("2026-10-06", "10:00"))], activities: [seq({ ownerId: REP_A, occurredAt: et("2026-10-12", "00:00"), leadId: l.id })] }, asOf);
    expect(computeFollowUp(c, ONLY_A, R).passed.value).toBe(0);
  });
});

describe("what the dashboard reads of sequences (keeps it loading)", () => {
  const FROM = "2026-09-15T04:00:00.000Z";
  const { or, keep } = sequenceActivityFilter(FROM);
  const row = (p: Record<string, unknown>) => ({ id: "x", source: SEQUENCE_SOURCE, kind: "email_outbound", occurred_at: "2026-12-15T15:00:00.000Z", lead_id: "00Q1", opportunity_id: null, account_id: null, contact_id: null, ...p });

  it("uses the sync's source name", () => {
    expect(SEQUENCE_ACTIVITY_SOURCE).toBe(SEQUENCE_SOURCE);
  });

  it("keeps enrolments and messages linked to an opportunity, account or contact", () => {
    expect(keep(row({ kind: "other", id: "seqstart:00Q1:a:2026-12-13" }))).toBe(true);
    expect(keep(row({ opportunity_id: "0061" }))).toBe(true);
    expect(keep(row({ account_id: "0011" }))).toBe(true);
    expect(keep(row({ contact_id: "0031" }))).toBe(true);
  });

  it("leaves out messages on a lead only, and anything before call data begins", () => {
    expect(keep(row({}))).toBe(false);
    expect(keep(row({ opportunity_id: "" }))).toBe(false);
    expect(keep(row({ kind: "other", occurred_at: "2026-09-01T15:00:00.000Z" }))).toBe(false);
    expect(keep(row({ opportunity_id: "0061", occurred_at: "2026-09-01T15:00:00.000Z" }))).toBe(false);
  });

  it("passes every other activity unchanged", () => {
    expect(keep({ id: "t", source: "salesforce_task", kind: "call", occurred_at: "2026-01-01T00:00:00.000Z", lead_id: "00Q1" })).toBe(true);
    expect(keep({ id: "e", source: "salesforce_email", kind: "email_outbound", occurred_at: "2026-12-15T15:00:00.000Z" })).toBe(true);
  });

  it("asks the database for the same rows", () => {
    expect(or).toBe(
      `source.neq.salesforce_sequence,and(occurred_at.gte."${FROM}",or(kind.eq.other,opportunity_id.not.is.null,account_id.not.is.null,contact_id.not.is.null))`,
    );
  });
});

describe("linking a converted lead's sequence messages", () => {
  const conversions = conversionsFrom([
    { id: "00Q1", converted_opportunity_id: "0061", converted_account_id: "0011", converted_contact_id: "0031" },
    { id: "00Q2", converted_opportunity_id: null, converted_account_id: null, converted_contact_id: null },
  ]);
  const msg = (p: Record<string, unknown>) => ({ id: "a0X1", source: SEQUENCE_SOURCE, kind: "email_outbound", lead_id: "00Q1", opportunity_id: null, account_id: null, contact_id: null, ...p });

  it("links a message on a converted lead to what the lead became", () => {
    expect(needsConversionLink(msg({}))).toBe(true);
    const linked = linkToConversion(msg({}), conversions);
    expect(linked).toMatchObject({ lead_id: "00Q1", opportunity_id: "0061", account_id: "0011", contact_id: "0031" });
    expect(needsConversionLink(linked)).toBe(false);
    expect(sequenceActivityFilter("2026-01-01T00:00:00.000Z").keep({ ...linked, occurred_at: "2026-12-15T15:00:00.000Z" })).toBe(true);
  });

  it("leaves alone leads not converted, enrolments, linked messages and other activities", () => {
    expect(linkToConversion(msg({ lead_id: "00Q9" }), conversions).opportunity_id).toBeNull();
    expect(linkToConversion(msg({ lead_id: "00Q2" }), conversions).opportunity_id).toBeNull();
    expect(linkToConversion(msg({ kind: "other" }), conversions).opportunity_id).toBeNull();
    expect(linkToConversion(msg({ opportunity_id: "0069" }), conversions)).toMatchObject({ opportunity_id: "0069", account_id: null });
    expect(linkToConversion(msg({ source: "salesforce_task" }), conversions).opportunity_id).toBeNull();
  });

  it("a linked message still completes the quote's follow-up window", () => {
    const asOf = et("2026-10-30", "12:00");
    const R = range("2026-10-01", "2026-10-31");
    const l = lead({ ownerId: REP_A, createdAt: et("2026-10-01", "09:00") });
    const o = opp({ ownerId: REP_A, leadId: l.id });
    const linked = seq({ ownerId: REP_A, occurredAt: et("2026-10-12", "00:00"), leadId: l.id, opportunityId: o.id });
    const c = ctx({ leads: [l], opportunities: [o], quotes: [quote(o.id, et("2026-10-06", "10:00"))], activities: [linked] }, asOf);
    expect(computeFollowUp(c, ONLY_A, R).passed.value).toBe(100);
  });
});
