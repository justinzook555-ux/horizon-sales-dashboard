import { z } from "zod";

/**
 * Which Salesforce objects and fields hold each piece of data the dashboard
 * needs. Standard Salesforce fields are pre-filled as SUGGESTIONS; anything
 * specific to Horizon's org (product line, quote "sent" date, call results,
 * automated-email rules, conversation types) is left empty.
 *
 * Every section starts unverified. The sync refuses to import a section
 * until an administrator has checked it against the real org (Settings →
 * Connections & data → "Scan Salesforce setup", compare, then tick
 * "Verified"). Nothing here is assumed to be correct.
 */

const apiName = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)?$/, "Use a Salesforce API name such as Product_Line__c or Account.Name");
const optionalApiName = z.union([apiName, z.literal("").transform(() => null), z.null()]);
const valueList = z.array(z.string().trim().min(1)).default([]);
/**
 * Fields that mark a record, one per entry: "Field__c" (marked when ticked or
 * filled in) or "Field__c = Value 1, Value 2" (marked when it holds one of
 * those values).
 */
const flagFields = z
  .array(
    z
      .string()
      .trim()
      .regex(/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)?(\s*=\s*\S.*)?$/, "Use a Salesforce API name, optionally followed by = and the values that count"),
  )
  .default([]);

export const salesforceMappingSchema = z.object({
  leads: z.object({
    verified: z.boolean(),
    /** Field holding the product line on a Lead (custom in most orgs). */
    productLineField: optionalApiName,
    /** Fields that mark a lead as coming from the 3-D builder. Empty: none is. */
    threeDFields: flagFields,
    /** Lead phone fields, used to match calls that RingCentral logged with no record attached. */
    phoneFields: z.array(apiName).default(["Phone", "MobilePhone"]),
  }),
  opportunities: z.object({
    verified: z.boolean(),
    productLineField: optionalApiName,
    /** Fields that mark an opportunity as coming from the 3-D builder. Empty: none is. */
    threeDFields: flagFields,
    /**
     * When the opportunity was won or lost. CloseDate is a date only. A closed
     * opportunity with this field empty falls back to CloseDate.
     */
    closedAtField: apiName,
    /**
     * Stage names that count as a sale even though Salesforce still has the
     * opportunity open (e.g. Horizon's "Order" stage). Salesforce's own
     * closed-won stages always count.
     */
    wonStageValues: valueList,
    amountField: apiName,
    /** Primary contact on the opportunity, if the org fills it. */
    contactField: optionalApiName,
    /** The customer's phone fields (read through the opportunity), used to match calls. */
    phoneFields: z.array(apiName).default(["Account.Phone", "Contact.Phone", "Contact.MobilePhone"]),
  }),
  quotes: z.object({
    verified: z.boolean(),
    /** Standard "Quote", or a custom/CPQ object such as SBQQ__Quote__c. */
    object: apiName,
    opportunityField: apiName,
    amountField: apiName,
    /** When the quote was sent to the customer. Empty = use the created date. */
    sentAtField: optionalApiName,
    statusField: optionalApiName,
    nameField: optionalApiName,
    /**
     * Each quote version sent is saved as a PDF in the opportunity's Files
     * (true at Horizon). When on, every PDF counts as one quote sent, dated
     * when it was saved; PDFs saved after the sale are ignored.
     */
    pdfFilesAreQuotes: z.boolean().default(false),
  }),
  calls: z.object({
    verified: z.boolean(),
    /** Task field whose value says inbound/outbound. A Task with a value here is a call. */
    directionField: apiName,
    inboundValues: valueList,
    outboundValues: valueList,
    durationSecondsField: apiName,
    /** Field holding the call outcome (connected / voicemail / missed ...). */
    resultField: optionalApiName,
    connectedValues: valueList,
    voicemailValues: valueList,
    missedValues: valueList,
    /**
     * Optional: treat a call as connected when it lasted at least this many
     * seconds and has no recognised result value. Off (null) unless management
     * decides duration alone is good enough.
     */
    connectedIfSecondsAtLeast: z.number().int().min(1).nullable(),
    /** Telephony session id, used to drop duplicate call logs. */
    callKeyField: optionalApiName,
    /** When the call happened. */
    occurredAtField: apiName,
    /**
     * The customer's number on a call: the number dialed on an outbound call
     * and the caller's number on an inbound one. Used to match calls that
     * were logged with no lead, contact or opportunity attached. RingCentral
     * for Salesforce fills these (Horizon's setup scan of 14 Dec 2026 lists both).
     */
    toNumberField: optionalApiName.default("rcsfl__to_number__c"),
    fromNumberField: optionalApiName.default("rcsfl__from_number__c"),
  }),
  emails: z.object({
    verified: z.boolean(),
    /**
     * Email tasks (TaskSubtype = Email) are matched to EmailMessage records
     * to learn whether they were sent or received. If an email task has no
     * EmailMessage, treat it as a sent email, or ignore it.
     */
    taskWithoutMessage: z.enum(["outbound", "ignore"]),
    /** Subjects containing any of these (case-insensitive) are automated. */
    automatedSubjectContains: valueList,
    /** From-addresses (or domains starting with @) that are automated senders. */
    automatedFromAddresses: valueList,
  }),
  tasks: z.object({
    verified: z.boolean(),
    /** Task "Type" values that record a verified customer conversation (e.g. a meeting). */
    conversationTypeValues: valueList,
    /** Task "Type" values that are internal/administrative, never customer contact. */
    administrativeTypeValues: valueList,
    /** Salesforce users whose activity is automated (integration or marketing users). */
    automatedUserIds: valueList,
  }),
  /**
   * Horizon's sequences: one record per message a sequence sends, shown on
   * the lead as "Sequence History" (e.g. "Horse Barn", scheduled 12/15/2026,
   * status Sent). They are not Salesforce emails, so this is the only place
   * they can be seen. Records with a counted status (sent or scheduled) put
   * the lead "on a sequence" from when they were created, and each counts as
   * a message on its scheduled date.
   */
  sequences: z.object({
    verified: z.boolean(),
    /** The object holding the scheduled sequence messages. */
    object: optionalApiName,
    /** Links to the records the message is about. At least one is needed. */
    leadField: optionalApiName,
    contactField: optionalApiName,
    opportunityField: optionalApiName,
    accountField: optionalApiName,
    /** Link to the sequence itself (e.g. Horse Barn), to tell one enrolment from another. */
    sequenceField: optionalApiName,
    /** When the message is (or was) sent. A date-only field counts as the start of that day. */
    dateField: optionalApiName,
    /** Status of the message. Empty: every record counts. */
    statusField: optionalApiName,
    /** Status values that count (e.g. Sent, Scheduled). */
    countedValues: valueList,
    /** Optional: the sequence's name, shown as the message's subject (e.g. c_sequence__r.Name). */
    nameField: optionalApiName,
  }),
  productLines: z.object({
    verified: z.boolean(),
    /** Salesforce value → dashboard product line, for values that differ. */
    aliases: z.record(z.string(), z.string()).default({}),
  }),
});

export type SalesforceMapping = z.infer<typeof salesforceMappingSchema>;
export type MappingSection = keyof SalesforceMapping;

export const DEFAULT_SALESFORCE_MAPPING: SalesforceMapping = {
  leads: { verified: false, productLineField: null, threeDFields: [], phoneFields: ["Phone", "MobilePhone"] },
  opportunities: {
    verified: false,
    productLineField: null,
    threeDFields: [],
    closedAtField: "CloseDate",
    wonStageValues: [],
    amountField: "Amount",
    contactField: "ContactId",
    phoneFields: ["Account.Phone", "Contact.Phone", "Contact.MobilePhone"],
  },
  quotes: {
    verified: false,
    object: "Quote",
    opportunityField: "OpportunityId",
    amountField: "GrandTotal",
    sentAtField: null,
    statusField: "Status",
    nameField: "Name",
    pdfFilesAreQuotes: false,
  },
  calls: {
    verified: false,
    directionField: "CallType",
    inboundValues: ["Inbound"],
    outboundValues: ["Outbound"],
    durationSecondsField: "CallDurationInSeconds",
    resultField: null,
    connectedValues: [],
    voicemailValues: [],
    missedValues: [],
    connectedIfSecondsAtLeast: null,
    callKeyField: "CallObject",
    occurredAtField: "CreatedDate",
    toNumberField: "rcsfl__to_number__c",
    fromNumberField: "rcsfl__from_number__c",
  },
  emails: {
    verified: false,
    taskWithoutMessage: "ignore",
    automatedSubjectContains: [],
    automatedFromAddresses: [],
  },
  tasks: {
    verified: false,
    conversationTypeValues: [],
    administrativeTypeValues: [],
    automatedUserIds: [],
  },
  // Suggestions from Horizon's Object Manager (Scheduled Sequence, 16 Dec 2026); still to be verified.
  sequences: {
    verified: false,
    object: "c_sequence_scheduled__c",
    leadField: "c_lead__c",
    contactField: null,
    opportunityField: "Opportunity__c",
    accountField: "Account__c",
    sequenceField: "c_sequence__c",
    dateField: "c_scheduled_date_time__c",
    statusField: "c_status__c",
    countedValues: ["Sent", "Scheduled"],
    nameField: "c_sequence__r.Name",
  },
  productLines: { verified: false, aliases: {} },
};

export const MAPPING_SECTIONS: {
  key: MappingSection;
  label: string;
  required: boolean;
  explains: string;
}[] = [
  {
    key: "leads",
    label: "Leads",
    required: true,
    explains: "Lead owner, created date, status, product line and 3-D builder. Used for speed to first contact and follow-up.",
  },
  {
    key: "opportunities",
    label: "Opportunities",
    required: true,
    explains: "Won/lost, close date, amount, product line and 3-D builder. Used for win rate, follow-up and provisional sales.",
  },
  {
    key: "quotes",
    label: "Quotes",
    required: true,
    explains: "Which object holds quotes, which date means 'sent', and whether each version sent is saved as a PDF. Used for win rate, quotes sent, follow-up, and talk before and after quote.",
  },
  {
    key: "calls",
    label: "Calls (RingCentral tasks)",
    required: true,
    explains: "How RingCentral writes call direction, length and outcome onto Salesforce tasks. Used for every call metric.",
  },
  {
    key: "emails",
    label: "Emails",
    required: false,
    explains: "How sent and received emails are recognised, and which are automated. Until verified, emails are not imported and email-based credit is unavailable.",
  },
  {
    key: "tasks",
    label: "Logged conversations and other tasks",
    required: false,
    explains: "Task types that mean a real conversation (e.g. an in-person visit), administrative tasks, and automation users.",
  },
  {
    key: "sequences",
    label: "Sequences (Sequence History)",
    required: false,
    explains:
      "The messages a sequence sends, listed on the lead as Sequence History. They aren't Salesforce emails, so without this section sequences never count. A lead put on a sequence (messages sent or scheduled) counts as contacted; each message counts as follow-up on its date (automated-email rules apply).",
  },
  {
    key: "productLines",
    label: "Product line values",
    required: false,
    explains: "How Salesforce product line values match Barns, Sheds, Kennels, Greenhouses and Coops.",
  },
];

/** Things that stop a section from syncing even after it is marked verified. */
export function sectionProblems(m: SalesforceMapping, key: MappingSection): string[] {
  const out: string[] = [];
  if (!m[key].verified) out.push("Not verified yet.");
  if (key === "calls") {
    const c = m.calls;
    if (!c.inboundValues.length || !c.outboundValues.length) out.push("List the values that mean inbound and outbound.");
    if (c.resultField && !c.connectedValues.length) out.push("A result field is set but no value is marked as 'connected'.");
  }
  if (key === "sequences") {
    const q = m.sequences;
    if (!q.object) out.push("Name the object that holds the sequence messages.");
    if (!q.leadField && !q.contactField && !q.opportunityField) out.push("Name the field that links a message to its lead.");
    if (!q.dateField) out.push("Name the field with the date the message is sent.");
    if (q.statusField && !q.countedValues.length) out.push("A status field is set but no status value is listed as counting.");
  }
  return out;
}

/** Sections the sync may import right now. */
export function enabledSections(m: SalesforceMapping): Set<MappingSection> {
  const out = new Set<MappingSection>();
  for (const s of MAPPING_SECTIONS) if (sectionProblems(m, s.key).length === 0) out.add(s.key);
  return out;
}

/** Why the sync is blocked, or null when every required section is ready. */
export function blockingReason(m: SalesforceMapping): string | null {
  const missing = MAPPING_SECTIONS.filter((s) => s.required && sectionProblems(m, s.key).length > 0);
  if (!missing.length) return null;
  return `Salesforce field mapping not verified for: ${missing.map((s) => s.label).join(", ")}. An administrator must check these in Settings → Integrations before data is imported.`;
}

/** Merge a stored (possibly older) mapping over the defaults and validate. */
export function parseStoredMapping(stored: unknown): SalesforceMapping {
  if (!stored || typeof stored !== "object") return structuredClone(DEFAULT_SALESFORCE_MAPPING);
  const s = stored as Record<string, unknown>;
  const merged: Record<string, unknown> = {};
  for (const key of Object.keys(DEFAULT_SALESFORCE_MAPPING) as MappingSection[]) {
    merged[key] = { ...DEFAULT_SALESFORCE_MAPPING[key], ...((s[key] as object) ?? {}) };
  }
  const parsed = salesforceMappingSchema.safeParse(merged);
  return parsed.success ? parsed.data : structuredClone(DEFAULT_SALESFORCE_MAPPING);
}
