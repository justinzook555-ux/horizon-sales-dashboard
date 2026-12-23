import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ObjectDescribe } from "@/lib/integrations/salesforce/client";

// Made-up records only. A small in-memory stand-in for the database, the
// sync's bookmarks and Salesforce, so whole sync runs can be checked offline.

vi.mock("server-only", () => ({}));

type Row = Record<string, unknown>;
type Filter = (r: Row) => boolean;

const db = {
  tables: new Map<string, Row[]>(),
  /** Every read: table, filters described, order. */
  reads: [] as { table: string; where: string[]; order: string[] }[],
  /** Make a read fail when this returns an error message. */
  failRead: null as null | ((table: string, where: string[], order: string[]) => string | null),
  failUpsert: null as null | ((table: string, rows: Row[]) => string | null),
};
const table = (name: string) => {
  if (!db.tables.has(name)) db.tables.set(name, []);
  return db.tables.get(name)!;
};

function query(name: string) {
  const filters: Filter[] = [];
  const where: string[] = [];
  const order: string[] = [];
  let limit = Infinity;
  let update: Row | null = null;
  const cmp = (a: unknown, b: unknown) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => (where.push(`${c}=${v}`), filters.push((r) => r[c] === v), q),
    gt: (c: string, v: unknown) => (where.push(`${c}>${v}`), filters.push((r) => r[c] !== null && cmp(r[c], v) > 0), q),
    gte: (c: string, v: unknown) => (where.push(`${c}>=${v}`), filters.push((r) => r[c] !== null && cmp(r[c], v) >= 0), q),
    lt: (c: string, v: unknown) => (where.push(`${c}<${v}`), filters.push((r) => r[c] !== null && cmp(r[c], v) < 0), q),
    in: (c: string, vs: unknown[]) => (where.push(`${c} in`), filters.push((r) => vs.includes(r[c])), q),
    is: (c: string, v: unknown) => (where.push(`${c} is ${v}`), filters.push((r) => (r[c] ?? null) === v), q),
    or: () => q,
    order: (c: string) => (order.push(c), q),
    limit: (n: number) => ((limit = n), q),
    returns: () => q,
    update: (values: Row) => ((update = values), q),
    then: (resolve: (v: { data: Row[] | null; error: { message: string } | null }) => void) => {
      const rows = table(name);
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (update) {
        for (const r of hit) Object.assign(r, update);
        return resolve({ data: null, error: null });
      }
      db.reads.push({ table: name, where: [...where], order: [...order] });
      const failed = db.failRead?.(name, where, order);
      if (failed) return resolve({ data: null, error: { message: failed } });
      const sorted = [...hit].sort((a, b) => {
        for (const c of order) {
          const d = cmp(a[c], b[c]);
          if (d) return d;
        }
        return 0;
      });
      resolve({ data: sorted.slice(0, limit).map((r) => ({ ...r })), error: null });
    },
  };
  return q;
}

async function upsert(name: string, rows: Row[]) {
  const failed = db.failUpsert?.(name, rows);
  if (failed) throw new Error(`${name}: ${failed}`);
  const t = table(name);
  for (const r of rows) {
    const i = t.findIndex((x) => x.id === r.id);
    if (i >= 0) t[i] = { ...t[i], ...r };
    else t.push({ ...r });
  }
  return rows.length;
}

vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => ({ from: (name: string) => query(name) }),
  upsertChunks: (name: string, rows: Row[]) => upsert(name, rows),
}));

const marks = new Map<string, Date>();
const markLog: { object: string; at: string }[] = [];
let mapping: unknown;
const finished: { status: string; message: string | null; details: Row }[] = [];
vi.mock("@/lib/integrations/store", () => ({
  acquireJob: async () => true,
  loadSalesforceMapping: async () => mapping,
  startRun: async () => ({ id: "run", read: 0, written: 0, details: {} }),
  finishRun: async (run: { details: Row }, status: string, message: string | null) => {
    finished.push({ status, message, details: run.details });
  },
  getWatermark: async (_s: string, object: string) => marks.get(object) ?? null,
  setWatermark: async (_s: string, object: string, at: Date) => {
    marks.set(object, at);
    markLog.push({ object, at: at.toISOString() });
  },
}));
vi.mock("@/lib/env", async (original) => ({ ...(await original<object>()), salesforceConfigured: () => true }));
vi.mock("@/lib/data", () => ({ getRepository: () => ({ getRules: async () => ({ timezone: "America/New_York", callDataAvailableFrom: "2026-11-01" }) }) }));

const { DEFAULT_SALESFORCE_MAPPING, enabledSections } = await import("@/lib/integrations/salesforce/mapping");
const { inStage, linkConvertedLeads, PASS_DONE, readablePaths, readablePhoneMapping, runSalesforceSync } = await import("@/lib/integrations/salesforce/sync");
const { ApiLimitError } = await import("@/lib/integrations/salesforce/client");

/** The default mapping with every section checked by an administrator. */
function verifiedMapping(change: (m: typeof DEFAULT_SALESFORCE_MAPPING) => void = () => {}) {
  const m = structuredClone(DEFAULT_SALESFORCE_MAPPING) as unknown as Record<string, Record<string, unknown>>;
  for (const k of Object.keys(m)) if (m[k] && typeof m[k] === "object" && "verified" in m[k]) m[k].verified = true;
  change(m as unknown as typeof DEFAULT_SALESFORCE_MAPPING);
  return m as unknown as typeof DEFAULT_SALESFORCE_MAPPING;
}

const field = (name: string, extra: Partial<ObjectDescribe["fields"][number]> = {}) => ({ name, label: name, type: "string", custom: name.endsWith("__c"), ...extra });
const lookup = (name: string, rel: string, to: string[]) => field(name, { type: "reference", relationshipName: rel, referenceTo: to });

/** Opportunity as a user sees it who can't read the standard Contact link. */
const opportunityNoContact: ObjectDescribe = {
  name: "Opportunity",
  label: "Opportunity",
  fields: [field("Id"), lookup("AccountId", "Account", ["Account"]), lookup("OwnerId", "Owner", ["User"]), lookup("Primary_Contact__c", "Primary_Contact__r", ["Contact"])],
};
const account: ObjectDescribe = { name: "Account", label: "Account", fields: [field("Id"), field("Phone")] };
const contact: ObjectDescribe = { name: "Contact", label: "Contact", fields: [field("Id"), field("Phone"), field("MobilePhone")] };

function describer(objects: ObjectDescribe[], calls: string[] = []) {
  return async (name: string) => {
    calls.push(name);
    const d = objects.find((o) => o.name.toLowerCase() === name.toLowerCase());
    if (!d) throw new Error(`NOT_FOUND: The requested resource does not exist (${name})`);
    return d;
  };
}

describe("which phone fields Salesforce lets the dashboard read", () => {
  it("follows each link to the object it points to, and keeps only fields that are there", async () => {
    const got = await readablePaths(describer([opportunityNoContact, account, contact]), "Opportunity", [
      "Account.Phone",
      "Contact.Phone",
      "Contact.MobilePhone",
      "primary_contact__r.phone",
      "Account.Fax",
    ]);
    expect(got).toEqual({ readable: ["Account.Phone", "primary_contact__r.phone"], left: ["Contact.Phone", "Contact.MobilePhone", "Account.Fax"] });
  });

  it("counts a link to several kinds of object, or an object it can't describe, as not readable", async () => {
    const task: ObjectDescribe = { name: "Task", label: "Task", fields: [lookup("WhoId", "Who", ["Contact", "Lead"]), field("rcsfl__to_number__c")] };
    expect(await readablePaths(describer([task]), "Task", ["Who.Phone", "rcsfl__to_number__c"])).toEqual({ readable: ["rcsfl__to_number__c"], left: ["Who.Phone"] });
    const opp = { ...opportunityNoContact, fields: [...opportunityNoContact.fields, lookup("ContactId", "Contact", ["Contact"])] };
    expect(await readablePaths(describer([opp, account]), "Opportunity", ["Account.Phone", "Contact.Phone"])).toEqual({ readable: ["Account.Phone"], left: ["Contact.Phone"] });
  });

  it("describes each object once", async () => {
    const calls: string[] = [];
    await readablePaths(describer([opportunityNoContact, account, contact], calls), "Opportunity", ["Account.Phone", "Primary_Contact__r.Phone", "Primary_Contact__r.MobilePhone"]);
    expect(calls.sort()).toEqual(["Account", "Contact", "Opportunity"]);
  });

  it("narrows only the object's own phone fields, and gives up when that can't help", async () => {
    const m = verifiedMapping();
    const d = describer([opportunityNoContact, account, contact]);
    const got = await readablePhoneMapping("opportunities", m, d);
    expect(got?.readable).toEqual(["Account.Phone"]);
    expect(got?.left).toEqual(["Contact.Phone", "Contact.MobilePhone"]);
    expect(got?.mapping.opportunities.phoneFields).toEqual(["Account.Phone"]);
    expect(got?.mapping.opportunities.contactField).toBe("ContactId");
    expect(got?.mapping.leads).toEqual(m.leads);
    expect(got?.mapping.calls).toEqual(m.calls);
    // Every phone field readable: the field at fault is another one.
    const withContact = { ...opportunityNoContact, fields: [...opportunityNoContact.fields, lookup("ContactId", "Contact", ["Contact"])] };
    expect(await readablePhoneMapping("opportunities", m, describer([withContact, account, contact]))).toBeNull();
    // None readable.
    expect(await readablePhoneMapping("opportunities", m, describer([{ ...opportunityNoContact, fields: [field("Id")] }]))).toBeNull();
    // Not a phone object, or the object can't be described.
    expect(await readablePhoneMapping("quotes", m, d)).toBeNull();
    expect((await readablePaths(describer([]), "Opportunity", ["Account.Phone"])).readable).toEqual([]);
  });

  it("narrows call number fields one by one", async () => {
    const m = verifiedMapping();
    const task: ObjectDescribe = { name: "Task", label: "Task", fields: [field("rcsfl__from_number__c")] };
    const got = await readablePhoneMapping("tasks", m, describer([task]));
    expect(got?.mapping.calls.toNumberField).toBeNull();
    expect(got?.mapping.calls.fromNumberField).toBe("rcsfl__from_number__c");
  });

  it("lets the API-limit stop through", async () => {
    const limited = async () => {
      throw new ApiLimitError(99, 100);
    };
    await expect(readablePhoneMapping("opportunities", verifiedMapping(), limited)).rejects.toBeInstanceOf(ApiLimitError);
  });
});

describe("naming the part of a step that failed", () => {
  it("puts the part's name before the error, and lets limit stops through unchanged", async () => {
    await expect(inStage("Linking messages of converted leads", async () => {
      throw new Error("canceling statement due to statement timeout");
    })).rejects.toThrow("Linking messages of converted leads: canceling statement due to statement timeout");
    const limit = new ApiLimitError(1, 2);
    await expect(inStage("x", async () => {
      throw limit;
    })).rejects.toBe(limit);
    expect(await inStage("x", async () => 7)).toBe(7);
  });
});

// ---------------------------------------------------------------------------
// Linking the sequence messages of converted leads.

const iso = (minute: number) => new Date(Date.UTC(2026, 11, 20, 12, 0, 0) + minute * 60_000).toISOString();

/** 250 converted leads (several saved at the same moment), 20 not converted, and lead-only messages for each. */
function convertedWorld() {
  db.tables.clear();
  const leads: Row[] = [];
  const acts: Row[] = [];
  for (let i = 0; i < 270; i++) {
    const id = `00Q${String(1000 + ((i * 37) % 270)).padStart(6, "0")}`;
    const converted = i < 250;
    leads.push({
      id,
      is_converted: converted,
      converted_opportunity_id: converted ? `006${id.slice(3)}` : null,
      converted_account_id: converted ? `001${id.slice(3)}` : null,
      converted_contact_id: converted ? `003${id.slice(3)}` : null,
      synced_at: iso(Math.floor(i / 3)), // three leads share each moment
    });
    for (let k = 0; k < 2; k++) {
      acts.push({ id: `a-${id}-${k}`, source: "salesforce_sequence", kind: "email_outbound", is_deleted: false, lead_id: id, opportunity_id: null, account_id: null, contact_id: null });
    }
  }
  // One message already linked, and one of another kind: left alone.
  acts.push({ id: "a-linked", source: "salesforce_sequence", kind: "email_outbound", is_deleted: false, lead_id: leads[0].id, opportunity_id: "006other", account_id: null, contact_id: null });
  acts.push({ id: "a-call", source: "salesforce_task", kind: "call", is_deleted: false, lead_id: leads[0].id, opportunity_id: null, account_id: null, contact_id: null });
  db.tables.set("sf_leads", leads);
  db.tables.set("activities", acts);
  return { leads, acts };
}

const linkCtx = (deadline = Number.POSITIVE_INFINITY) => ({
  enabled: new Set(["sequences"]) as never,
  m: verifiedMapping(),
  deadline,
  run: { id: "run", read: 0, written: 0, details: {} as Row },
});

const linkedCount = () => table("activities").filter((a) => a.source === "salesforce_sequence" && a.opportunity_id && a.id !== "a-linked").length;

describe("linking sequence messages of converted leads", () => {
  beforeEach(() => {
    marks.clear();
    markLog.length = 0;
    db.reads.length = 0;
    db.failRead = null;
    db.failUpsert = null;
  });

  it("reads converted leads in sync-time order (for the new index) and links every one", async () => {
    const { leads } = convertedWorld();
    const ctx = linkCtx();
    const before = Date.now();
    await linkConvertedLeads(ctx);
    expect(linkedCount()).toBe(500);
    for (const a of table("activities")) {
      const lead = leads.find((l) => l.id === a.lead_id)!;
      if (a.id === "a-linked") expect(a.opportunity_id).toBe("006other");
      else if (a.kind === "call" || !lead.is_converted) expect(a.opportunity_id).toBeNull();
      else expect([a.opportunity_id, a.account_id, a.contact_id]).toEqual([lead.converted_opportunity_id, lead.converted_account_id, lead.converted_contact_id]);
    }
    const leadReads = db.reads.filter((r) => r.table === "sf_leads");
    expect(leadReads.length).toBeGreaterThan(0);
    for (const r of leadReads) {
      expect(r.order).toEqual(["synced_at", "id"]);
      expect(r.where).toContain("is_converted=true");
    }
    expect(ctx.run.details.sequence_links).toEqual({ leads: 250, linked: 500 });
    // Progress after each group of 100 leads, then the end-of-pass bookmark (5 minutes' overlap).
    const saved = markLog.filter((x) => x.object === "sequence_links").map((x) => x.at);
    expect(saved).toHaveLength(3);
    expect(saved[0] < saved[1]).toBe(true);
    expect(new Date(saved[2]).getTime()).toBeGreaterThanOrEqual(before - 5 * 60_000 - 1000);
  });

  it("keeps its place when a group fails, and the next run finishes the rest without missing a lead", async () => {
    convertedWorld();
    let groups = 0;
    db.failUpsert = (name) => (name === "activities" && ++groups === 2 ? "canceling statement due to statement timeout" : null);
    await expect(linkConvertedLeads(linkCtx())).rejects.toThrow("statement timeout");
    expect(linkedCount()).toBe(200); // the first group of 100 leads
    const kept = marks.get("sequence_links")!;
    expect(kept).toBeInstanceOf(Date);
    // The bookmark is where the second group starts: no lead of that group or later is before it.
    const done = new Set(table("activities").filter((a) => a.opportunity_id && a.id !== "a-linked").map((a) => a.lead_id));
    for (const l of table("sf_leads").filter((x) => x.is_converted && !done.has(x.id))) expect(String(l.synced_at) >= kept.toISOString()).toBe(true);

    db.failUpsert = null;
    db.reads.length = 0;
    await linkConvertedLeads(linkCtx());
    expect(linkedCount()).toBe(500);
    // The second run only read leads from the bookmark on.
    const firstRead = db.reads.find((r) => r.table === "sf_leads")!;
    expect(firstRead.where).toContain(`synced_at>=${kept.toISOString()}`);
  });

  it("stops at the time limit with its place kept, then carries on", async () => {
    convertedWorld();
    await expect(linkConvertedLeads(linkCtx(0))).rejects.toThrow();
    expect(linkedCount()).toBe(200);
    expect(marks.get("sequence_links")).toBeInstanceOf(Date);
    await linkConvertedLeads(linkCtx());
    expect(linkedCount()).toBe(500);
  });

  it("changes nothing when run again", async () => {
    convertedWorld();
    await linkConvertedLeads(linkCtx());
    const once = JSON.stringify(table("activities").map(({ synced_at: _s, ...r }) => r));
    marks.clear();
    await linkConvertedLeads(linkCtx());
    expect(JSON.stringify(table("activities").map(({ synced_at: _s, ...r }) => r))).toBe(once);
  });
});

// ---------------------------------------------------------------------------
// Whole sync runs against a made-up Salesforce.

type SoqlHandler = (soql: string) => Row[];

function fakeClient(objects: ObjectDescribe[], answer: SoqlHandler) {
  const soql: string[] = [];
  return {
    soql,
    apiUsage: null,
    calls: 0,
    describe: describer(objects),
    async *queryPages(q: string) {
      soql.push(q);
      yield answer(q);
    },
    queryAll: async () => [],
  };
}

const from = (q: string) => /FROM (\w+)/.exec(q)?.[1];

function opportunityRecord(id: string) {
  return {
    Id: id,
    Name: `Made-up ${id}`,
    StageName: "Quoted",
    Amount: 1000,
    CreatedDate: "2026-12-01T15:00:00.000+0000",
    CloseDate: "2026-12-31",
    OwnerId: "005A",
    AccountId: "001A",
    ContactId: "003A",
    IsClosed: false,
    IsWon: false,
    IsDeleted: false,
    SystemModstamp: "2026-12-20T15:00:00.000+0000",
    LastModifiedDate: "2026-12-20T15:00:00.000+0000",
    Account: { Phone: "(555) 210-0001" },
    Contact: { Phone: "555-210-0002", MobilePhone: null },
  };
}

describe("a sync run when Salesforce refuses some opportunity phone fields", () => {
  beforeEach(() => {
    marks.clear();
    markLog.length = 0;
    finished.length = 0;
    db.tables.clear();
    db.reads.length = 0;
    db.failRead = null;
    db.failUpsert = null;
    mapping = verifiedMapping((m) => {
      m.sequences.object = null;
    });
  });

  /** Refuses any opportunity query that reads through the Contact link (as at Horizon). */
  const refuseContact: SoqlHandler = (q) => {
    if (from(q) === "Opportunity" && /\bContact\./.test(q)) {
      throw new Error("INVALID_FIELD: \nSELECT Id, Contact.Phone FROM Opportunity\n ^\nERROR at Row:1:Column:1\nDidn't understand relationship 'Contact' in field path.");
    }
    if (from(q) === "Opportunity") return [opportunityRecord("006A"), opportunityRecord("006B")];
    return [];
  };

  it("keeps reading Account.Phone, leaves out only the refused fields, and says which", async () => {
    expect(enabledSections(mapping as never).has("opportunities")).toBe(true);
    const client = fakeClient([opportunityNoContact, account, contact], refuseContact);
    const result = await runSalesforceSync({ client: client as never });
    expect(result.status).toBe("success");
    expect(result.message).toContain("Phone numbers for opportunities were read from Account.Phone only: Salesforce couldn't read Contact.Phone, Contact.MobilePhone (Didn't understand relationship 'Contact' in field path.)");
    expect(result.message).not.toContain("Phone numbers couldn't be read");
    const opps = table("sf_opportunities");
    expect(opps.map((o) => [o.id, o.phones])).toEqual([
      ["006A", ["5552100001"]],
      ["006B", ["5552100001"]],
    ]);
    // Opportunity queries: the refused one, the narrowed retry, and the one-off catch-up with the same fields.
    const oppQueries = client.soql.filter((q) => from(q) === "Opportunity");
    expect(oppQueries).toHaveLength(3);
    for (const q of oppQueries.slice(1)) {
      expect(q).toContain("Account.Phone");
      expect(q).not.toMatch(/\bContact\./);
      expect(q).toContain("ContactId");
    }
    // The catch-up keeps a bookmark of its own, so the full one still runs once Contact can be read.
    expect(marks.get("phones_opportunities_partial")?.getTime()).toBe(PASS_DONE.getTime());
    expect(marks.has("phones_opportunities")).toBe(false);
  });

  it("falls back to reading without phone numbers, as before, when the field at fault isn't a phone field", async () => {
    const withContact = { ...opportunityNoContact, fields: [...opportunityNoContact.fields, lookup("ContactId", "Contact", ["Contact"])] };
    table("sf_opportunities").push({ id: "006A", phones: ["5552109999"] });
    const client = fakeClient([withContact, account, contact], refuseContact);
    const result = await runSalesforceSync({ client: client as never });
    expect(result.status).toBe("success");
    expect(result.message).toContain("Phone numbers couldn't be read for opportunities");
    expect(result.message).not.toContain("were read from");
    // Stored numbers stay as they were; the catch-up skips opportunities.
    expect(table("sf_opportunities").find((o) => o.id === "006A")?.phones).toEqual(["5552109999"]);
    expect(marks.has("phones_opportunities")).toBe(false);
    expect(marks.has("phones_opportunities_partial")).toBe(false);
  });

  it("falls back as before when the narrowed read is refused too", async () => {
    const refuseAll: SoqlHandler = (q) => {
      if (from(q) === "Opportunity" && /Phone/.test(q)) throw new Error("INVALID_FIELD: No such column 'Phone' on entity 'Account'.");
      return refuseContact(q);
    };
    const client = fakeClient([opportunityNoContact, account, contact], refuseAll);
    const result = await runSalesforceSync({ client: client as never });
    expect(result.status).toBe("success");
    expect(result.message).toContain("Phone numbers couldn't be read for opportunities");
    expect(result.message).not.toContain("were read from");
    expect(table("sf_opportunities").map((o) => o.id)).toEqual(["006A", "006B"]);
  });

  it("reads exactly as before when nothing is refused", async () => {
    const withContact = { ...opportunityNoContact, fields: [...opportunityNoContact.fields, lookup("ContactId", "Contact", ["Contact"])] };
    const client = fakeClient([withContact, account, contact], (q) => (from(q) === "Opportunity" ? [opportunityRecord("006A")] : []));
    const result = await runSalesforceSync({ client: client as never });
    expect(result.status).toBe("success");
    expect(result.message).toBe("Up to date.");
    expect(table("sf_opportunities")[0].phones).toEqual(["5552100001", "5552100002"]);
    expect(marks.get("phones_opportunities")?.getTime()).toBe(PASS_DONE.getTime());
  });
});

describe("a sync run whose sequence step fails", () => {
  const sequenceObject: ObjectDescribe = {
    name: "c_sequence_scheduled__c",
    label: "Scheduled Sequence",
    fields: [
      field("Id"),
      lookup("OwnerId", "Owner", ["User"]),
      lookup("c_lead__c", "c_lead__r", ["Lead"]),
      lookup("c_sequence__c", "c_sequence__r", ["c_sequence__c"]),
      field("c_scheduled_date_time__c"),
      field("c_status__c"),
      field("Name"),
    ],
  };

  beforeEach(() => {
    marks.clear();
    markLog.length = 0;
    finished.length = 0;
    db.tables.clear();
    db.reads.length = 0;
    db.failUpsert = null;
    mapping = verifiedMapping();
    // The converted-lead lookup hits the database's time limit.
    db.failRead = (name, _where, order) => (name === "sf_leads" && order[0] === "synced_at" ? "canceling statement due to statement timeout" : null);
  });

  it("says the messages were read and the linking didn't finish", async () => {
    const client = fakeClient([sequenceObject], () => []);
    const result = await runSalesforceSync({ client: client as never });
    expect(result.status).toBe("partial");
    expect(finished[0].details.sequences).toEqual({ error: "Linking messages of converted leads: canceling statement due to statement timeout" });
    expect(result.message).toContain("Sequence messages were read, but linking those of converted leads to their opportunities didn't finish; it continues from where it stopped next run");
  });

  it("still says Sequence History couldn't be read when the reading fails", async () => {
    const client = fakeClient([{ ...sequenceObject, fields: sequenceObject.fields.filter((f) => f.name !== "c_status__c") }], () => []);
    const result = await runSalesforceSync({ client: client as never });
    expect(result.status).toBe("partial");
    expect(String((finished[0].details.sequences as Row).error)).toMatch(/^Reading sequence messages: c_sequence_scheduled__c has no field c_status__c/);
    expect(result.message).toContain("Sequence History could not be read, so sequences aren't counted yet");
  });
});
