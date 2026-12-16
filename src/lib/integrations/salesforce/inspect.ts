import "server-only";
import { SalesforceClient, type ObjectDescribe } from "./client";
import { NOTABLE, amountRevisionUsage, perOpportunityUsage, type ReportObject, type SalesforceSetupReport, type ValueUsage } from "./inspect-report";
import { readField } from "./soql";

const CORE = ["Lead", "Opportunity", "Quote", "Task", "Event", "EmailMessage", "User", "OpportunityContactRole"];

/**
 * Reads Horizon's Salesforce setup for the field-mapping check. Read-only:
 * it only describes objects and runs counts (about 40 API calls).
 */
export async function inspectSalesforce(sf = new SalesforceClient({ maxApiUsageShare: 0.95 })): Promise<SalesforceSetupReport> {
  const problems: string[] = [];
  const listed = await sf.listObjects();
  const quoteLike = listed.filter((o) => o.queryable && /quote/i.test(o.name) && !CORE.includes(o.name)).map((o) => o.name);
  // Horizon's sequences (a lead's Sequence History) live in custom objects.
  const sequenceLike = listed.filter((o) => o.queryable && o.custom && /sequence/i.test(`${o.name} ${o.label}`)).map((o) => o.name);
  const names = [...CORE.filter((n) => listed.some((o) => o.name === n)), ...quoteLike, ...sequenceLike];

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

  // How sequence messages are marked (e.g. Scheduled / Sent), for the Sequences mapping.
  for (const obj of described.filter((o) => sequenceLike.includes(o.name))) {
    for (const f of obj.fields.filter((x) => /status/i.test(`${x.name} ${x.label}`) && (x.type === "picklist" || x.type === "string"))) {
      await group(`${obj.name}.${f.name} (records changed in the last 60 days)`, `SELECT ${f.name}, COUNT(Id) FROM ${obj.name} WHERE SystemModstamp = LAST_N_DAYS:60 GROUP BY ${f.name}`);
    }
  }

  // Where each sent quote (first or revised) leaves a dated record.
  const collect = async (label: string, run: () => Promise<ValueUsage[]>) => {
    try {
      usage.push(...(await run()));
    } catch (e) {
      usage.push({ label, rows: [], error: (e as Error).message });
    }
  };
  const id = (v: unknown) => (typeof v === "string" ? v : null);
  const period = "last 60 days";
  const quoteWords = "Subject LIKE '%quote%'";
  await group(`Opportunity fields with change history turned on (OpportunityFieldHistory, ${period})`, `SELECT Field, COUNT(Id) FROM OpportunityFieldHistory WHERE ${recent} GROUP BY Field`);
  await collect("Amount changes on opportunities (OpportunityHistory)", async () => {
    const rows = await sf.queryAll(`SELECT OpportunityId, Amount, StageName, CreatedDate FROM OpportunityHistory WHERE Opportunity.CreatedDate = LAST_N_DAYS:60`);
    return amountRevisionUsage(
      rows.map((r) => ({ opportunityId: String(r.OpportunityId), amount: typeof r.Amount === "number" ? r.Amount : null, stage: id(r.StageName), at: String(r.CreatedDate) })),
      period,
    );
  });
  const sentQuoteEmails = `FROM EmailMessage WHERE ${recent} AND Incoming = false AND ${quoteWords}`;
  await group(`Sent emails with 'quote' in the subject, by whether they have an attachment (EmailMessage, ${period})`, `SELECT HasAttachment, COUNT(Id) ${sentQuoteEmails} GROUP BY HasAttachment`);
  await group(`Most common subjects of sent emails mentioning 'quote' (EmailMessage, ${period}, used 5+ times)`, `SELECT Subject, COUNT(Id) ${sentQuoteEmails} GROUP BY Subject HAVING COUNT(Id) > 4 ORDER BY COUNT(Id) DESC LIMIT 15`);
  await collect("Sent emails mentioning 'quote' per opportunity", async () => {
    const rows = await sf.queryAll(`SELECT RelatedToId ${sentQuoteEmails}`);
    return [perOpportunityUsage(`Sent emails mentioning 'quote' per opportunity (EmailMessage, ${period})`, rows.map((r) => id(r.RelatedToId)))];
  });
  const quoteTasks = `FROM Task WHERE ${recent} AND ${quoteWords}`;
  await group(`Tasks with 'quote' in the subject, by subtype (Task, ${period})`, `SELECT TaskSubtype, COUNT(Id) ${quoteTasks} GROUP BY TaskSubtype`);
  await group(`Most common task subjects mentioning 'quote' (Task, ${period}, used 5+ times)`, `SELECT Subject, COUNT(Id) ${quoteTasks} GROUP BY Subject HAVING COUNT(Id) > 4 ORDER BY COUNT(Id) DESC LIMIT 15`);
  await collect("Email tasks mentioning 'quote' per opportunity", async () => {
    const rows = await sf.queryAll(`SELECT WhatId ${quoteTasks} AND TaskSubtype = 'Email'`);
    return [perOpportunityUsage(`Email tasks mentioning 'quote' per opportunity (Task, ${period})`, rows.map((r) => id(r.WhatId)))];
  });
  await collect("Files on opportunities", async () => {
    const total = await sf.count(`SELECT COUNT() FROM Opportunity WHERE ${recent}`);
    const links = await sf.queryAll(`SELECT LinkedEntityId, ContentDocument.FileExtension, ContentDocument.Title FROM ContentDocumentLink WHERE LinkedEntityId IN (SELECT Id FROM Opportunity WHERE ${recent})`);
    const pdfs = links.filter((r) => String(readField(r, "ContentDocument.FileExtension") ?? "").toLowerCase() === "pdf");
    const quoteFiles = links.filter((r) => /quote/i.test(String(readField(r, "ContentDocument.Title") ?? "")));
    return [
      perOpportunityUsage(`PDF files per opportunity (opportunities created in the ${period}; ${total} in all)`, pdfs.map((r) => id(r.LinkedEntityId)), total),
      perOpportunityUsage(`Files with 'quote' in the name per opportunity (same opportunities)`, quoteFiles.map((r) => id(r.LinkedEntityId)), total),
    ];
  });
  await collect("Older-style attachments on opportunities", async () => {
    const rows = await sf.queryAll(`SELECT ParentId FROM Attachment WHERE ${recent} AND Parent.Type = 'Opportunity'`);
    return [perOpportunityUsage(`Older-style attachments per opportunity (Attachment, ${period})`, rows.map((r) => id(r.ParentId)))];
  });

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
