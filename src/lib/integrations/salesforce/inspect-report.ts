/**
 * The Salesforce setup report: Horizon's real objects, fields, picklist
 * values and how often each value is used, so the field mapping can be
 * checked against them. Pure shapes and formatting (no network) so it can be
 * tested; inspect.ts gathers the data.
 */

export interface ReportField {
  name: string;
  label: string;
  type: string;
  referenceTo: string[];
  custom: boolean;
  picklist: string[];
  /** Name suggests it matters for the mapping (product line, sent date, call result, RingCentral…). */
  notable: boolean;
}

export interface ReportObject {
  name: string;
  label: string;
  fields: ReportField[];
}

export interface ValueUsage {
  label: string;
  rows: { value: string; count: number }[];
  error?: string;
}

export interface SalesforceSetupReport {
  generatedAt: string;
  apiVersion: string;
  apiUsage: { used: number; max: number } | null;
  quoteLikeObjects: string[];
  usage: ValueUsage[];
  objects: ReportObject[];
  problems: string[];
}

export const NOTABLE = /product|line|sent|result|disposition|call|ringcentral|^rc|rcsfl|quote|duration|direction|session|revision|deposit|type|status|source/i;

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

export function reportMarkdown(r: SalesforceSetupReport): string {
  const date = r.generatedAt.slice(0, 10);
  return [
    `# Salesforce setup report (${date})`,
    "",
    `API version ${r.apiVersion}. API usage when finished: ${r.apiUsage ? `${r.apiUsage.used} of ${r.apiUsage.max} calls (last 24 hours)` : "unknown"}.`,
    "Nothing in Salesforce was changed.",
    "",
    "⭐ marks fields whose name suggests they matter for the mapping (product line, quote sent date, call result, RingCentral).",
    "",
    r.quoteLikeObjects.length ? `Other quote-like objects found: ${r.quoteLikeObjects.join(", ")}` : "No custom quote objects found.",
    ...(r.problems.length ? ["", "## Problems", "", ...r.problems.map((p) => `- ${p}`)] : []),
    "",
    "## How values are actually used",
    "",
    ...r.usage.flatMap((u) => [
      `### ${u.label}`,
      "",
      ...(u.error ? [`Query failed: ${cell(u.error)}`, ""] : ["| Value | Records |", "|---|---|", ...u.rows.map((x) => `| ${cell(x.value)} | ${x.count} |`), ""]),
    ]),
    ...r.objects.flatMap((o) => [
      `## ${o.label} (\`${o.name}\`)`,
      "",
      "| Field | Label | Type | Kind | Active picklist values |",
      "|---|---|---|---|---|",
      ...o.fields.map(
        (f) =>
          `| \`${f.name}\`${f.notable ? " ⭐" : ""} | ${cell(f.label)} | ${f.type}${f.referenceTo.length ? ` → ${f.referenceTo.join("/")}` : ""} | ${f.custom ? "custom" : "standard"} | ${cell(f.picklist.slice(0, 25).join(", "))}${f.picklist.length > 25 ? " …" : ""} |`,
      ),
      "",
    ]),
  ].join("\n");
}
