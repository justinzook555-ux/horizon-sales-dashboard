import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decrypt, encrypt, parseKey } from "@/lib/integrations/crypto";
import { HttpError, fetchWithRetry } from "@/lib/integrations/http";
import { DEFAULT_QUICKBOOKS_MAPPING, quickBooksMappingProblems, type QuickBooksMapping } from "@/lib/integrations/quickbooks/mapping";
import { amount, dealKey, productLine, repKey, transactionQueryPath, transactionRow, type QbTransaction } from "@/lib/integrations/quickbooks/normalize";
import { DEFAULT_SALESFORCE_MAPPING, blockingReason, enabledSections, parseStoredMapping, salesforceMappingSchema, sectionProblems, type SalesforceMapping } from "@/lib/integrations/salesforce/mapping";
import { isManualCall, leadFields, leadRow, normalizeProductLine, opportunityFields, opportunityRow, parseFlagField, parseSfDate, taskRow, type TaskContext } from "@/lib/integrations/salesforce/normalize";
import { amountRevisionUsage, perOpportunityUsage } from "@/lib/integrations/salesforce/inspect-report";

const TZ = "America/New_York";

function verifiedMapping(): SalesforceMapping {
  const m = structuredClone(DEFAULT_SALESFORCE_MAPPING);
  for (const k of Object.keys(m) as (keyof SalesforceMapping)[]) m[k].verified = true;
  m.calls.resultField = "CallDisposition";
  m.calls.connectedValues = ["Connected", "Answered"];
  m.calls.voicemailValues = ["Voicemail"];
  m.calls.missedValues = ["Missed", "No Answer"];
  m.tasks.conversationTypeValues = ["In-person visit"];
  m.tasks.administrativeTypeValues = ["Internal"];
  m.tasks.automatedUserIds = ["005AUTOMATION0001"];
  m.emails.automatedSubjectContains = ["Automatic reply"];
  m.emails.automatedFromAddresses = ["@marketing.example.com"];
  m.productLines.aliases = { "Garden Shed": "Sheds" };
  return m;
}

function ctx(m: SalesforceMapping, emails: TaskContext["emailByActivityId"] = new Map()): TaskContext {
  return { mapping: m, tz: TZ, enabled: enabledSections(m), emailByActivityId: emails };
}

const call = (extra: Record<string, unknown> = {}) => ({
  Id: "00T000000000001",
  OwnerId: "005000000000001",
  CreatedById: "005000000000001",
  CreatedDate: "2026-11-03T14:22:11.000+0000",
  CallType: "Outbound",
  CallDurationInSeconds: 95,
  CallDisposition: "Connected",
  CallObject: "rc-session-1",
  WhoId: "00Q000000000001",
  WhatId: "006000000000001",
  IsDeleted: false,
  SystemModstamp: "2026-11-03T14:22:12.000+0000",
  ...extra,
});

describe("Salesforce mapping safety", () => {
  it("blocks the sync until every required section is verified", () => {
    expect(blockingReason(DEFAULT_SALESFORCE_MAPPING)).toMatch(/Leads, Opportunities, Quotes, Calls/);
    expect(blockingReason(verifiedMapping())).toBeNull();
  });

  it("does not treat a verified call section as ready without direction values or with an unmapped result field", () => {
    const m = verifiedMapping();
    m.calls.connectedValues = [];
    expect(sectionProblems(m, "calls")).toContain("A result field is set but no value is marked as 'connected'.");
    m.calls.inboundValues = [];
    expect(sectionProblems(m, "calls").length).toBe(2);
    expect(blockingReason(m)).toMatch(/Calls/);
  });

  it("fills in sections added after a mapping was saved, keeping saved choices", () => {
    const old = { leads: { verified: true, productLineField: "Product_Line__c" } };
    const m = parseStoredMapping(old);
    expect(m.leads.productLineField).toBe("Product_Line__c");
    expect(m.leads.verified).toBe(true);
    expect(m.calls.verified).toBe(false);
  });

  it("falls back to the safe defaults when a stored mapping is invalid", () => {
    const m = parseStoredMapping({ quotes: { object: "Quote; DROP" } });
    expect(m.quotes.object).toBe("Quote");
    expect(m.quotes.verified).toBe(false);
  });
});

describe("Salesforce records → dashboard rows", () => {
  it("reads Salesforce datetimes and treats date-only values as the start of the local day", () => {
    expect(parseSfDate("2026-11-03T14:22:11.000+0000", TZ)?.toISOString()).toBe("2026-11-03T14:22:11.000Z");
    expect(parseSfDate("2026-11-03", TZ)?.toISOString()).toBe("2026-11-03T05:00:00.000Z");
    expect(parseSfDate(null, TZ)).toBeNull();
    expect(parseSfDate("not a date", TZ)).toBeNull();
  });

  it("matches product lines by name or alias and keeps unknown values visible", () => {
    const m = verifiedMapping();
    expect(normalizeProductLine("barns", m)).toBe("Barns");
    expect(normalizeProductLine("Garden Shed", m)).toBe("Sheds");
    expect(normalizeProductLine("Gazebos", m)).toBe("Gazebos");
    expect(normalizeProductLine("", m)).toBeNull();
  });

  it("never uses an open opportunity's expected close date as a close time", () => {
    const m = verifiedMapping();
    const base = { Id: "006000000000001", OwnerId: "005000000000001", CreatedDate: "2026-10-01T12:00:00.000+0000", CloseDate: "2026-12-31", Amount: 42000 };
    expect(opportunityRow({ ...base, IsClosed: false, IsWon: false }, m, TZ)?.closed_at).toBeNull();
    const won = opportunityRow({ ...base, IsClosed: true, IsWon: true, CloseDate: "2026-11-20" }, m, TZ);
    expect(won?.closed_at).toBe("2026-11-20T05:00:00.000Z");
    expect(won?.is_won).toBe(true);
    expect(won?.amount).toBe(42000);
  });

  it("counts stages listed as a sale (e.g. Order) as won, dated by the mapped date field", () => {
    const m = verifiedMapping();
    m.opportunities.wonStageValues = ["Order"];
    m.opportunities.closedAtField = "c_order_date__c";
    const base = { Id: "006000000000001", OwnerId: "005000000000001", CreatedDate: "2026-10-01T12:00:00.000+0000", CloseDate: "2026-12-31", Amount: 42000 };

    // Salesforce still has it open, but the business counts an order as a sale.
    const order = opportunityRow({ ...base, StageName: "Order", IsClosed: false, IsWon: false, c_order_date__c: "2026-11-18" }, m, TZ);
    expect(order).toMatchObject({ stage: "Order", is_won: true, is_closed: true, closed_at: "2026-11-18T05:00:00.000Z" });
    // Stage names match regardless of capitalisation.
    expect(opportunityRow({ ...base, StageName: "order", IsClosed: false, IsWon: false, c_order_date__c: "2026-11-18" }, m, TZ)?.is_won).toBe(true);
    // No order date filled in: fall back to CloseDate rather than losing the sale.
    expect(opportunityRow({ ...base, StageName: "Order", IsClosed: false, IsWon: false, c_order_date__c: null }, m, TZ)?.closed_at).toBe("2026-12-31T05:00:00.000Z");

    // Other open stages stay open, with no close time.
    const quote = opportunityRow({ ...base, StageName: "Quote", IsClosed: false, IsWon: false, c_order_date__c: null }, m, TZ);
    expect(quote).toMatchObject({ is_won: false, is_closed: false, closed_at: null });
    // Salesforce's own Closed Won and Closed Lost still work as before.
    expect(opportunityRow({ ...base, StageName: "Closed Won", IsClosed: true, IsWon: true, c_order_date__c: "2026-11-02" }, m, TZ)).toMatchObject({ is_won: true, closed_at: "2026-11-02T05:00:00.000Z" });
    expect(opportunityRow({ ...base, StageName: "Closed Lost", IsClosed: true, IsWon: false, CloseDate: "2026-11-05", c_order_date__c: null }, m, TZ)).toMatchObject({
      is_won: false,
      is_closed: true,
      closed_at: "2026-11-05T05:00:00.000Z",
    });
  });

  it("leaves stage-based wins off until stages are listed, including for mappings saved before the setting existed", () => {
    const old = structuredClone(DEFAULT_SALESFORCE_MAPPING) as Record<string, Record<string, unknown>>;
    delete old.opportunities.wonStageValues;
    const m = parseStoredMapping(old);
    expect(m.opportunities.wonStageValues).toEqual([]);
    const row = opportunityRow({ Id: "006000000000001", OwnerId: "005000000000001", CreatedDate: "2026-10-01T12:00:00.000+0000", StageName: "Order", IsClosed: false, IsWon: false }, m, TZ);
    expect(row).toMatchObject({ is_won: false, is_closed: false });
  });

  it("turns a RingCentral call task into a call with direction, outcome, length and links", () => {
    const row = taskRow(call(), ctx(verifiedMapping()));
    expect(row).toMatchObject({
      kind: "call",
      direction: "outbound",
      result: "connected",
      duration_seconds: 95,
      call_key: "rc-session-1",
      lead_id: "00Q000000000001",
      contact_id: null,
      opportunity_id: "006000000000001",
      is_automated: false,
    });
  });

  it("stores a call's number as its 10 digits however RingCentral wrote it: the caller's on inbound calls, the number dialed on outbound", () => {
    const m = verifiedMapping();
    for (const form of ["+1 (215) 555-0303", "215.555.0303", "12155550303", "2155550303"]) {
      const inbound = taskRow(call({ CallType: "Inbound", CallDisposition: "Missed", rcsfl__from_number__c: form, rcsfl__to_number__c: "6105550000" }), ctx(m));
      const outbound = taskRow(call({ rcsfl__to_number__c: form, rcsfl__from_number__c: "6105550000" }), ctx(m));
      expect([inbound?.direction, inbound?.phone_number, outbound?.direction, outbound?.phone_number]).toEqual(["inbound", "2155550303", "outbound", "2155550303"]);
    }
    // Not a usable number: stored empty, so it matches nothing.
    expect(taskRow(call({ rcsfl__to_number__c: "555-0303" }), ctx(m))?.phone_number).toBeNull();
  });

  it("turns a call logged by hand (Log a Call) into an outbound call of unknown result, dated when it was logged", () => {
    // What Salesforce stores for "Log a Call": a Call task with none of the phone system's fields.
    const logged = { Id: "00T000000000009", OwnerId: "005000000000001", CreatedById: "005000000000001", CreatedDate: "2026-12-10T15:05:00.000+0000", Subject: "Call", TaskSubtype: "Call", WhoId: "003000000000001", WhatId: "001000000000001", AccountId: "001000000000001", IsDeleted: false, SystemModstamp: "2026-12-10T15:05:01.000+0000" };
    const m = verifiedMapping();
    expect(isManualCall(logged, m)).toBe(true);
    expect(taskRow(logged, ctx(m))).toMatchObject({
      kind: "call",
      source: "salesforce_task",
      direction: "outbound",
      result: "unknown",
      duration_seconds: null,
      occurred_at: "2026-12-10T15:05:00.000Z",
      contact_id: "003000000000001",
      account_id: "001000000000001",
      is_automated: false,
    });
    // Logged the same day: when it was logged. Logged a day late: the end of the day the rep picked.
    expect(taskRow({ ...logged, ActivityDate: "2026-12-10" }, ctx(m))?.occurred_at).toBe("2026-12-10T15:05:00.000Z");
    expect(taskRow({ ...logged, ActivityDate: "2026-12-09" }, ctx(m))?.occurred_at).toBe("2026-12-10T04:59:59.000Z");
    // A phone-system call keeps its own direction, result and length.
    expect(isManualCall(call({ TaskSubtype: "Call" }), m)).toBe(false);
    expect(taskRow(call({ TaskSubtype: "Call" }), ctx(m))).toMatchObject({ result: "connected", duration_seconds: 95 });
    // A logged conversation type still counts as a conversation, not a call.
    expect(taskRow({ ...logged, Type: "In-person visit" }, ctx(m))?.kind).toBe("conversation");
    // Other tasks are still ignored, and nothing is imported while calls are switched off.
    expect(taskRow({ ...logged, TaskSubtype: "Task" }, ctx(m))).toBeNull();
    const off = verifiedMapping();
    off.calls.verified = false;
    expect(taskRow(logged, ctx(off))).toBeNull();
  });

  it("maps voicemail and missed outcomes, and leaves unrecognised ones unknown", () => {
    const c = ctx(verifiedMapping());
    expect(taskRow(call({ CallDisposition: "voicemail" }), c)?.result).toBe("voicemail");
    expect(taskRow(call({ CallDisposition: "No Answer" }), c)?.result).toBe("missed");
    expect(taskRow(call({ CallDisposition: "Left message with receptionist" }), c)?.result).toBe("unknown");
  });

  it("uses call length as 'connected' only when an administrator turned that rule on", () => {
    const m = verifiedMapping();
    m.calls.resultField = null;
    m.calls.connectedValues = [];
    expect(taskRow(call(), ctx(m))?.result).toBe("unknown");
    m.calls.connectedIfSecondsAtLeast = 30;
    expect(taskRow(call(), ctx(m))?.result).toBe("connected");
    expect(taskRow(call({ CallDurationInSeconds: 12 }), ctx(m))?.result).toBe("unknown");
  });

  it("skips internal calls and imports nothing from an unverified section", () => {
    expect(taskRow(call({ CallType: "Internal" }), ctx(verifiedMapping()))).toBeNull();
    const m = verifiedMapping();
    m.calls.verified = false;
    expect(taskRow(call(), ctx(m))).toBeNull();
  });

  it("marks activity by automation users as automated", () => {
    expect(taskRow(call({ CreatedById: "005AUTOMATION0001" }), ctx(verifiedMapping()))?.is_automated).toBe(true);
  });

  it("classifies emails from their EmailMessage and flags automated ones", () => {
    const m = verifiedMapping();
    const email = { Id: "00T000000000009", OwnerId: "005000000000001", CreatedDate: "2026-11-04T15:00:00.000+0000", TaskSubtype: "Email", Subject: "Re: your barn quote", WhoId: "003000000000001" };
    const inbound = taskRow(email, ctx(m, new Map([[email.Id, { incoming: true, fromAddress: "customer@example.com" }]])));
    expect(inbound).toMatchObject({ kind: "email_inbound", is_automated: false, contact_id: "003000000000001" });
    const autoReply = taskRow({ ...email, Subject: "Automatic reply: out of office" }, ctx(m, new Map([[email.Id, { incoming: true, fromAddress: "customer@example.com" }]])));
    expect(autoReply?.is_automated).toBe(true);
    const marketing = taskRow(email, ctx(m, new Map([[email.Id, { incoming: false, fromAddress: "news@marketing.example.com" }]])));
    expect(marketing).toMatchObject({ kind: "email_outbound", is_automated: true });
  });

  it("ignores email tasks with no message unless told to count them as sent", () => {
    const m = verifiedMapping();
    const email = { Id: "00T000000000010", OwnerId: "005000000000001", CreatedDate: "2026-11-04T15:00:00.000+0000", TaskSubtype: "Email", Subject: "Quote" };
    expect(taskRow(email, ctx(m))).toBeNull();
    m.emails.taskWithoutMessage = "outbound";
    expect(taskRow(email, ctx(m))?.kind).toBe("email_outbound");
  });

  it("recognises logged conversations only by the configured task types", () => {
    const m = verifiedMapping();
    const visit = { Id: "00T000000000011", OwnerId: "005000000000001", CreatedDate: "2026-11-05T15:00:00.000+0000", Type: "In-person visit", WhatId: "006000000000001" };
    expect(taskRow(visit, ctx(m))?.kind).toBe("conversation");
    expect(taskRow({ ...visit, Type: "Meeting" }, ctx(m))).toBeNull();
  });
});

describe("Salesforce scan: where revised quotes leave a trace", () => {
  it("counts related records per opportunity, including opportunities with none", () => {
    const u = perOpportunityUsage("Files", ["006A", "006A", "006B", "006C", "006C", "006C", "006C", "006C", "00QLEAD", null], 10);
    expect(u.rows).toEqual([
      { value: "Opportunities with none", count: 7 },
      { value: "Opportunities with 1", count: 1 },
      { value: "Opportunities with 2", count: 1 },
      { value: "Opportunities with 3", count: 0 },
      { value: "Opportunities with 4 or more", count: 1 },
      { value: "Not linked to an opportunity", count: 2 },
    ]);
  });

  it("counts amount changes per opportunity and by stage, ignoring the first amount filled in", () => {
    const h = (opportunityId: string, at: string, amount: number | null, stage = "Quote") => ({ opportunityId, at, amount, stage });
    const [distinct, byStage] = amountRevisionUsage(
      [
        // Quoted at 9,500, revised to 11,200 two days later, then ordered at the same price.
        h("006A", "2026-12-16T10:00:00Z", 11200),
        h("006A", "2026-12-14T10:00:00Z", 9500),
        h("006A", "2026-12-20T10:00:00Z", 11200, "Order"),
        // Created with no amount, then given one: not a revision.
        h("006B", "2026-12-01T10:00:00Z", null),
        h("006B", "2026-12-02T10:00:00Z", 8000),
        // Never had an amount.
        h("006C", "2026-12-03T10:00:00Z", null),
        // Price changed when the order was placed.
        h("006D", "2026-12-04T10:00:00Z", 5000),
        h("006D", "2026-12-09T10:00:00Z", 5400, "Order"),
      ],
      "last 60 days",
    );
    expect(distinct.rows.map((r) => r.count)).toEqual([1, 1, 2, 0, 0]);
    expect(byStage.rows).toEqual([
      { value: "Quote", count: 1 },
      { value: "Order", count: 1 },
    ]);
  });
});

describe("QuickBooks transactions → deals", () => {
  const m: QuickBooksMapping = {
    ...DEFAULT_QUICKBOOKS_MAPPING,
    verified: true,
    repSource: "custom_field",
    repCustomFieldName: "Sales Rep",
    dealGrouping: "doc_number_prefix",
    productLineSource: "class",
    opportunityCustomFieldName: "SF Opportunity",
  };
  const inv = (extra: Partial<QbTransaction> = {}): QbTransaction => ({
    Id: "145",
    TxnDate: "2026-11-02",
    DocNumber: "1042-1",
    TotalAmt: 10600,
    TxnTaxDetail: { TotalTax: 600 },
    CustomerRef: { value: "88", name: "Smith Farm" },
    ClassRef: { value: "3", name: "Sales:Barns" },
    CustomField: [
      { DefinitionId: "1", Name: "Sales Rep", StringValue: "David M" },
      { DefinitionId: "2", Name: "SF Opportunity", StringValue: "006000000000001AAA" },
    ],
    MetaData: { LastUpdatedTime: "2026-11-02T10:00:00-08:00" },
    ...extra,
  });

  it("is not ready until rep, deal grouping and verification are all set", () => {
    expect(quickBooksMappingProblems(DEFAULT_QUICKBOOKS_MAPPING).length).toBeGreaterThan(1);
    expect(quickBooksMappingProblems(m)).toEqual([]);
    expect(quickBooksMappingProblems({ ...m, repCustomFieldName: null })).toHaveLength(1);
  });

  it("groups a deposit and final invoice into one deal by the invoice-number prefix", () => {
    expect(dealKey("Invoice", inv(), m)).toBe("doc:1042");
    expect(dealKey("Invoice", inv({ Id: "146", DocNumber: "1042-2" }), m)).toBe("doc:1042");
    expect(dealKey("Invoice", inv({ DocNumber: undefined }), m)).toBe("txn:Invoice:145");
  });

  it("groups by a custom field when chosen, falling back to the single transaction", () => {
    const cf = { ...m, dealGrouping: "custom_field" as const, dealCustomFieldName: "SF Opportunity" };
    expect(dealKey("Invoice", inv(), cf)).toBe("cf:006000000000001aaa");
    expect(dealKey("Invoice", inv({ CustomField: [] }), cf)).toBe("txn:Invoice:145");
  });

  it("groups progress invoices under the estimate they bill, other transactions stay their own deal", () => {
    const est = { ...m, dealGrouping: "linked_estimate" as const };
    const progress = (id: string) => inv({ Id: id, LinkedTxn: [{ TxnId: "901", TxnType: "Payment" }, { TxnId: "370", TxnType: "Estimate" }] });
    expect(dealKey("Invoice", progress("145"), est)).toBe("est:370");
    expect(dealKey("Invoice", progress("146"), est)).toBe("est:370");
    expect(dealKey("Invoice", inv({ LinkedTxn: [{ TxnId: "901", TxnType: "Payment" }] }), est)).toBe("txn:Invoice:145");
    expect(dealKey("Invoice", inv(), est)).toBe("txn:Invoice:145");
    expect(quickBooksMappingProblems(est)).toEqual([]);
  });

  it("asks QuickBooks for enhanced custom fields, where QuickBooks Online Advanced keeps fields like Rep", () => {
    const path = transactionQueryPath("Invoice", "TxnDate >= '2026-10-01'", 1001);
    expect(path).toContain("&include=enhancedAllCustomFields");
    expect(decodeURIComponent(path)).toContain("SELECT * FROM Invoice WHERE TxnDate >= '2026-10-01' STARTPOSITION 1001 MAXRESULTS 1000");
    // The shape QuickBooks returns for a dropdown such as Rep: its position, as text.
    const rep = inv({ CustomField: [{ DefinitionId: "1000000005", Name: "Rep", StringValue: "9" }] });
    expect(repKey(rep, { ...m, repCustomFieldName: "Rep" })).toBe("9");
  });

  it("excludes sales tax when configured and makes credits negative", () => {
    expect(amount("Invoice", inv(), m)).toBe(10000);
    expect(amount("Invoice", inv(), { ...m, amountBasis: "including_tax" })).toBe(10600);
    expect(amount("CreditMemo", inv({ TotalAmt: 530, TxnTaxDetail: { TotalTax: 30 } }), m)).toBe(-500);
  });

  it("reads the rep, product line and opportunity from the configured places", () => {
    expect(repKey(inv(), m)).toBe("David M");
    expect(repKey(inv(), { ...m, repSource: "class" })).toBe("Sales:Barns");
    expect(productLine(inv(), m)).toBe("Barns");
    const row = transactionRow("Invoice", inv(), m, new Map([["david m", "005000000000001"]]));
    expect(row).toMatchObject({ id: "Invoice:145", rep_id: "005000000000001", rep_key: "David M", deal_key: "doc:1042", amount: 10000, opportunity_id: "006000000000001AAA" });
    expect(transactionRow("Invoice", inv(), m, new Map())?.rep_id).toBeNull();
  });
});

describe("Token encryption", () => {
  const key = randomBytes(32);
  it("round-trips and uses a fresh IV each time", () => {
    const a = encrypt("refresh-token-value", key);
    const b = encrypt("refresh-token-value", key);
    expect(a).not.toBe(b);
    expect(decrypt(a, key)).toBe("refresh-token-value");
  });
  it("rejects tampered data and the wrong key", () => {
    const t = encrypt("secret", key).split(":");
    t[3] = Buffer.from("tampered!").toString("base64");
    expect(() => decrypt(t.join(":"), key)).toThrow();
    expect(() => decrypt(encrypt("secret", key), randomBytes(32))).toThrow();
  });
  it("accepts 32-byte keys in base64 or hex only", () => {
    expect(parseKey(key.toString("base64")).length).toBe(32);
    expect(parseKey(key.toString("hex")).length).toBe(32);
    expect(() => parseKey("too-short")).toThrow(/32 random bytes/);
    expect(() => parseKey(null)).toThrow(/not set/);
  });
});

describe("Retrying API calls", () => {
  const noSleep = { sleep: async () => {}, baseDelayMs: 1 };
  it("retries rate limits and server errors, then succeeds", async () => {
    const replies = [new Response("busy", { status: 503 }), new Response("slow down", { status: 429, headers: { "retry-after": "0" } }), new Response("ok")];
    let calls = 0;
    const res = await fetchWithRetry("https://x.test", {}, { ...noSleep, fetchImpl: async () => replies[calls++] });
    expect(calls).toBe(3);
    expect(await res.text()).toBe("ok");
  });
  it("does not retry client errors", async () => {
    let calls = 0;
    const res = await fetchWithRetry("https://x.test", {}, { ...noSleep, fetchImpl: async () => (calls++, new Response("bad", { status: 400 })) });
    expect(calls).toBe(1);
    expect(res.status).toBe(400);
  });
  it("gives up after the retry limit", async () => {
    let calls = 0;
    await expect(fetchWithRetry("https://x.test", {}, { ...noSleep, retries: 2, fetchImpl: async () => (calls++, new Response("down", { status: 500 })) })).rejects.toBeInstanceOf(HttpError);
    expect(calls).toBe(3);
  });
  it("retries network failures", async () => {
    let calls = 0;
    const res = await fetchWithRetry("https://x.test", {}, {
      ...noSleep,
      fetchImpl: async () => {
        if (calls++ === 0) throw new TypeError("fetch failed");
        return new Response("ok");
      },
    });
    expect(res.ok).toBe(true);
  });
});

describe("3-D builder flag", () => {
  const TZ3 = "America/New_York";
  const lead = { Id: "00Q1", OwnerId: "005A", CreatedDate: "2026-11-02T14:00:00.000+0000", Name: "L" };
  const withFields = (leads: string[], opps: string[]) => {
    const m = structuredClone(DEFAULT_SALESFORCE_MAPPING);
    m.leads.threeDFields = leads;
    m.opportunities.threeDFields = opps;
    return m;
  };

  it("isn't written at all until a field is chosen (the column may not exist yet)", () => {
    expect(leadRow(lead, DEFAULT_SALESFORCE_MAPPING, TZ3)).not.toHaveProperty("is_3d");
    expect(leadFields(DEFAULT_SALESFORCE_MAPPING)).not.toContain("X3D_Quote__c");
  });

  it("marks a record when a link field is filled in or a checkbox is ticked", () => {
    const m = withFields(["X3D_Quote__c", "c_barn_builder__c"], []);
    expect(leadFields(m)).toEqual(expect.arrayContaining(["X3D_Quote__c", "c_barn_builder__c"]));
    expect(leadRow({ ...lead, X3D_Quote__c: "a0B123", c_barn_builder__c: false }, m, TZ3)?.is_3d).toBe(true);
    expect(leadRow({ ...lead, X3D_Quote__c: null, c_barn_builder__c: true }, m, TZ3)?.is_3d).toBe(true);
    expect(leadRow({ ...lead, X3D_Quote__c: null, c_barn_builder__c: false }, m, TZ3)?.is_3d).toBe(false);
  });

  it("matches picklist values when listed", () => {
    const m = withFields([], ["c_form_source__c = Barn Builder, Kennel Builder"]);
    expect(parseFlagField("c_form_source__c = Barn Builder, Kennel Builder")).toEqual({ field: "c_form_source__c", values: ["Barn Builder", "Kennel Builder"] });
    expect(opportunityFields(m)).toContain("c_form_source__c");
    const base = { Id: "0061", OwnerId: "005A", Name: "O", CreatedDate: "2026-11-02T14:00:00.000+0000", IsClosed: false, IsWon: false };
    expect(opportunityRow({ ...base, c_form_source__c: "kennel builder" }, m, TZ3)?.is_3d).toBe(true);
    expect(opportunityRow({ ...base, c_form_source__c: "Contact Us" }, m, TZ3)?.is_3d).toBe(false);
  });

  it("reads mappings saved before the field existed, and rejects malformed entries", () => {
    const old = structuredClone(DEFAULT_SALESFORCE_MAPPING) as unknown as { leads: Record<string, unknown> };
    delete old.leads.threeDFields;
    expect(salesforceMappingSchema.parse(old).leads.threeDFields).toEqual([]);
    const bad = withFields(["3D quote"], []);
    expect(salesforceMappingSchema.safeParse(bad).success).toBe(false);
  });
});
