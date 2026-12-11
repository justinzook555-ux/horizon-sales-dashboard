import "server-only";
import { SalesforceClient, type ObjectDescribe } from "./client";
import { NOTABLE, type ReportObject, type SalesforceSetupReport, type ValueUsage } from "./inspect-report";

const CORE = ["Lead", "Opportunity", "Quote", "Task", "Event", "EmailMessage", "User", "OpportunityContactRole"];

/**
 * Reads Horizon's Salesforce setup for the field-mapping check. Read-only:
 * it only describes objects and runs grouped counts (about 25 API calls).
 */
export async function inspectSalesforce(sf = new SalesforceClient({ maxApiUsageShare: 0.95 })): Promise<SalesforceSetupReport> {
  const problems: string[] = [];
  const listed = await sf.listObjects();
  const quoteLike = listed.filter((o) => o.queryable && /quote/i.test(o.name) && !CORE.includes(o.name)).map((o) => o.name);
  const names = [...CORE.filter((n) => listed.some((o) => o.name === n)), ...quoteLike];

  const described: ObjectDescribe[] = [];
  for (const n of names) {
    try {
      described.push(await sf.describe(n));
    } catch (e) {
      problems.push(`Could not read the fields of ${n}: ${(e as Error).message}`);
    }
  }

  const usage: ValueUsage[] = [];
  const group = async (label: string, soql: string) => {
    try {
      const rows = await sf.queryAll(soql);
      usage.push({
        label,
        rows: rows.map((r) => {
          const entries = Object.entries(r).filter(([k]) => k !== "Id" && k !== "expr0" && k !== "attributes");
          const v = entries[0]?.[1];
          const value = v && typeof v === "object" ? String(Object.values(v as Record<string, unknown>).find((x) => typeof x === "string") ?? "(blank)") : String(v ?? "(blank)");
          return { value, count: Number(r.expr0 ?? 0) };
        }),
      });
    } catch (e) {
      usage.push({ label, rows: [], error: (e as Error).message });
    }
  };
  const recent = "CreatedDate = LAST_N_DAYS:60";
  await group("Call direction (Task.CallType, last 60 days)", `SELECT CallType, COUNT(Id) FROM Task WHERE ${recent} GROUP BY CallType`);
  await group("Call result (Task.CallDisposition, calls in the last 60 days)", `SELECT CallDisposition, COUNT(Id) FROM Task WHERE ${recent} AND CallType != null GROUP BY CallDisposition`);
  await group("Task subtype (Task.TaskSubtype, last 60 days)", `SELECT TaskSubtype, COUNT(Id) FROM Task WHERE ${recent} GROUP BY TaskSubtype`);
  await group("Task type (Task.Type, last 60 days)", `SELECT Type, COUNT(Id) FROM Task WHERE ${recent} GROUP BY Type`);
  await group("Calls with no duration (last 60 days)", `SELECT CallType, COUNT(Id) FROM Task WHERE ${recent} AND CallType != null AND CallDurationInSeconds = null GROUP BY CallType`);
  await group("Lead status (last 365 days)", `SELECT Status, COUNT(Id) FROM Lead WHERE CreatedDate = LAST_N_DAYS:365 GROUP BY Status`);
  await group("Opportunity stage (last 365 days)", `SELECT StageName, COUNT(Id) FROM Opportunity WHERE CreatedDate = LAST_N_DAYS:365 GROUP BY StageName`);
  await group("Opportunity owners (last 365 days)", `SELECT Owner.Name, COUNT(Id) FROM Opportunity WHERE CreatedDate = LAST_N_DAYS:365 GROUP BY Owner.Name`);
  if (listed.some((o) => o.name === "Quote")) {
    await group("Quote status (last 365 days)", `SELECT Status, COUNT(Id) FROM Quote WHERE CreatedDate = LAST_N_DAYS:365 GROUP BY Status`);
  }
  // Custom fields that might hold the product line.
  for (const obj of described.filter((o) => o.name === "Lead" || o.name === "Opportunity")) {
    for (const f of obj.fields.filter((x) => x.custom && /product|line/i.test(`${x.name} ${x.label}`) && (x.type === "picklist" || x.type === "string"))) {
      await group(`${obj.name}.${f.name} (last 365 days)`, `SELECT ${f.name}, COUNT(Id) FROM ${obj.name} WHERE CreatedDate = LAST_N_DAYS:365 GROUP BY ${f.name}`);
    }
  }

  const objects: ReportObject[] = described.map((o) => ({
    name: o.name,
    label: o.label,
    fields: o.fields.map((f) => ({
      name: f.name,
      label: f.label,
      type: f.type,
      referenceTo: f.referenceTo ?? [],
      custom: f.custom,
      picklist: f.picklistValues?.filter((p) => p.active).map((p) => p.value) ?? [],
      notable: NOTABLE.test(`${f.name} ${f.label}`),
    })),
  }));

  return { generatedAt: new Date().toISOString(), apiVersion: sf.apiVersion, apiUsage: sf.apiUsage, quoteLikeObjects: quoteLike, usage, objects, problems };
}
