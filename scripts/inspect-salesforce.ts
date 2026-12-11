/**
 * Lists Horizon's real Salesforce objects, fields and picklist values so the
 * field mapping (Settings → Integrations) can be checked against them, and
 * counts how values are actually used (e.g. which call results RingCentral
 * writes). Read-only: it only describes and queries.
 *
 *   npm run sf:inspect
 *
 * Output: reports/salesforce-schema-<date>.md and .json (git-ignored,
 * because they can include user names and picklist values).
 */
import "./load-env";
import { mkdirSync, writeFileSync } from "node:fs";
import { SalesforceClient, type FieldDescribe, type ObjectDescribe } from "../src/lib/integrations/salesforce/client";

const CORE = ["Lead", "Opportunity", "Quote", "Task", "Event", "EmailMessage", "User", "OpportunityContactRole"];
const INTERESTING = /product|line|sent|result|disposition|call|ringcentral|^rc|rcsfl|quote|duration|direction|session|revision|deposit|type|status|source/i;

async function main() {
  const sf = new SalesforceClient({ maxApiUsageShare: 0.95 });
  const objects = await sf.listObjects();
  const quoteLike = objects.filter((o) => o.queryable && /quote/i.test(o.name) && !CORE.includes(o.name)).map((o) => o.name);
  const names = [...CORE.filter((n) => objects.some((o) => o.name === n)), ...quoteLike];

  const described: ObjectDescribe[] = [];
  for (const n of names) {
    try {
      described.push(await sf.describe(n));
    } catch (e) {
      console.warn(`Could not describe ${n}: ${(e as Error).message}`);
    }
  }

  const usage: Record<string, { value: string; count: number }[]> = {};
  const group = async (label: string, soql: string) => {
    try {
      const rows = await sf.queryAll(soql);
      usage[label] = rows.map((r) => {
        const entries = Object.entries(r).filter(([k]) => k !== "Id" && k !== "expr0");
        return { value: String(entries[0]?.[1] ?? "(blank)"), count: Number(r.expr0 ?? 0) };
      });
    } catch (e) {
      usage[label] = [{ value: `query failed: ${(e as Error).message}`, count: 0 }];
    }
  };
  const recent = "CreatedDate = LAST_N_DAYS:60";
  await group("Task.CallType (last 60 days)", `SELECT CallType, COUNT(Id) FROM Task WHERE ${recent} GROUP BY CallType`);
  await group("Task.CallDisposition (last 60 days, calls)", `SELECT CallDisposition, COUNT(Id) FROM Task WHERE ${recent} AND CallType != null GROUP BY CallDisposition`);
  await group("Task.TaskSubtype (last 60 days)", `SELECT TaskSubtype, COUNT(Id) FROM Task WHERE ${recent} GROUP BY TaskSubtype`);
  await group("Task.Type (last 60 days)", `SELECT Type, COUNT(Id) FROM Task WHERE ${recent} GROUP BY Type`);
  await group("Task calls with no duration (last 60 days)", `SELECT CallType, COUNT(Id) FROM Task WHERE ${recent} AND CallType != null AND CallDurationInSeconds = null GROUP BY CallType`);
  await group("Lead.Status (last 365 days)", `SELECT Status, COUNT(Id) FROM Lead WHERE CreatedDate = LAST_N_DAYS:365 GROUP BY Status`);
  await group("Opportunity.StageName (last 365 days)", `SELECT StageName, COUNT(Id) FROM Opportunity WHERE CreatedDate = LAST_N_DAYS:365 GROUP BY StageName`);
  await group("Opportunity owners (last 365 days)", `SELECT Owner.Name, COUNT(Id) FROM Opportunity WHERE CreatedDate = LAST_N_DAYS:365 GROUP BY Owner.Name`);
  if (objects.some((o) => o.name === "Quote")) {
    await group("Quote.Status (last 365 days)", `SELECT Status, COUNT(Id) FROM Quote WHERE CreatedDate = LAST_N_DAYS:365 GROUP BY Status`);
  }
  // Picklist-like custom fields that might hold the product line.
  for (const obj of described.filter((o) => o.name === "Lead" || o.name === "Opportunity")) {
    for (const f of obj.fields.filter((f) => f.custom && /product|line/i.test(`${f.name} ${f.label}`) && ["picklist", "string", "multipicklist"].includes(f.type))) {
      if (f.type === "multipicklist") continue; // cannot GROUP BY
      await group(`${obj.name}.${f.name} (last 365 days)`, `SELECT ${f.name}, COUNT(Id) FROM ${obj.name} WHERE CreatedDate = LAST_N_DAYS:365 GROUP BY ${f.name}`);
    }
  }

  const date = new Date().toISOString().slice(0, 10);
  mkdirSync("reports", { recursive: true });
  const fieldLine = (f: FieldDescribe) => {
    const pick = f.picklistValues?.filter((p) => p.active).map((p) => p.value) ?? [];
    const flag = INTERESTING.test(`${f.name} ${f.label}`) ? " ⭐" : "";
    return `| \`${f.name}\`${flag} | ${f.label} | ${f.type}${f.referenceTo?.length ? ` → ${f.referenceTo.join("/")}` : ""} | ${f.custom ? "custom" : "standard"} | ${pick.slice(0, 25).join(", ")}${pick.length > 25 ? " …" : ""} |`;
  };
  const md = [
    `# Salesforce schema report (${date})`,
    "",
    `API version ${sf.apiVersion}. API usage at finish: ${sf.apiUsage ? `${sf.apiUsage.used} of ${sf.apiUsage.max} calls (24h)` : "unknown"}.`,
    "",
    "⭐ marks fields whose name suggests they matter for the mapping (product line, quote sent date, call result, RingCentral).",
    "",
    quoteLike.length ? `Other quote-like objects found: ${quoteLike.join(", ")}` : "No custom quote objects found.",
    "",
    "## How values are actually used",
    "",
    ...Object.entries(usage).flatMap(([label, rows]) => [`### ${label}`, "", "| Value | Records |", "|---|---|", ...rows.map((r) => `| ${r.value} | ${r.count} |`), ""]),
    ...described.flatMap((o) => [`## ${o.label} (\`${o.name}\`)`, "", "| Field | Label | Type | Kind | Active picklist values |", "|---|---|---|---|---|", ...o.fields.map(fieldLine), ""]),
  ].join("\n");
  writeFileSync(`reports/salesforce-schema-${date}.md`, md);
  writeFileSync(`reports/salesforce-schema-${date}.json`, JSON.stringify({ described, usage }, null, 2));
  console.log(`Wrote reports/salesforce-schema-${date}.md (${described.length} objects). Nothing in Salesforce was changed.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
