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

// --- How quotes are sent and revised --------------------------------------
// Horizon keeps quotes on the opportunity, and its Quote Version number does
// not change when a quote is revised. These summaries show where (if
// anywhere) each sent quote leaves a dated record. Counts only: no record
// names, amounts or customer details.

const isOpportunityId = (id: string | null | undefined): id is string => typeof id === "string" && id.startsWith("006");

/**
 * How many related records (emails, files ...) each opportunity has.
 * `totalOpportunities`, when known, adds the opportunities with none.
 */
export function perOpportunityUsage(label: string, parentIds: (string | null | undefined)[], totalOpportunities?: number): ValueUsage {
  const per = new Map<string, number>();
  let elsewhere = 0;
  for (const id of parentIds) {
    if (isOpportunityId(id)) per.set(id, (per.get(id) ?? 0) + 1);
    else elsewhere++;
  }
  const buckets = [0, 0, 0, 0];
  for (const n of per.values()) buckets[Math.min(n, 4) - 1]++;
  return {
    label,
    rows: [
      ...(totalOpportunities === undefined ? [] : [{ value: "Opportunities with none", count: Math.max(0, totalOpportunities - per.size) }]),
      { value: "Opportunities with 1", count: buckets[0] },
      { value: "Opportunities with 2", count: buckets[1] },
      { value: "Opportunities with 3", count: buckets[2] },
      { value: "Opportunities with 4 or more", count: buckets[3] },
      ...(elsewhere ? [{ value: "Not linked to an opportunity", count: elsewhere }] : []),
    ],
  };
}

export interface AmountHistoryRow {
  opportunityId: string;
  amount: number | null;
  stage: string | null;
  at: string;
}

/**
 * From Opportunity History (which Salesforce keeps for every opportunity):
 * how many different amounts each opportunity had, and in which stage the
 * amount changed. A first amount filled in is not a change.
 */
export function amountRevisionUsage(rows: AmountHistoryRow[], period: string): ValueUsage[] {
  const byOpp = new Map<string, AmountHistoryRow[]>();
  for (const r of rows) {
    const list = byOpp.get(r.opportunityId) ?? [];
    list.push(r);
    byOpp.set(r.opportunityId, list);
  }
  const distinct = [0, 0, 0, 0, 0];
  const byStage = new Map<string, number>();
  for (const list of byOpp.values()) {
    list.sort((a, b) => a.at.localeCompare(b.at));
    const amounts = new Set(list.map((r) => r.amount).filter((a): a is number => a !== null));
    distinct[Math.min(amounts.size, 4)]++;
    let prev: number | null = null;
    for (const r of list) {
      if (r.amount === null) continue;
      if (prev !== null && r.amount !== prev) {
        const stage = r.stage ?? "(blank)";
        byStage.set(stage, (byStage.get(stage) ?? 0) + 1);
      }
      prev = r.amount;
    }
  }
  return [
    {
      label: `Different amounts per opportunity (opportunities created in the ${period}, from Opportunity History)`,
      rows: [
        { value: "No amount", count: distinct[0] },
        { value: "1 amount (never changed)", count: distinct[1] },
        { value: "2 different amounts", count: distinct[2] },
        { value: "3 different amounts", count: distinct[3] },
        { value: "4 or more", count: distinct[4] },
      ],
    },
    {
      label: `Amount changes, by the stage the opportunity was in at the time (same opportunities)`,
      rows: [...byStage.entries()].sort((a, b) => b[1] - a[1]).map(([value, count]) => ({ value, count })),
    },
  ];
}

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
