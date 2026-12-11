/**
 * Command-line version of Settings → Connections & data → "Scan Salesforce
 * setup": lists Horizon's real Salesforce objects, fields and picklist values
 * and how values are actually used. Read-only.
 *
 *   npm run sf:inspect
 *
 * Output: reports/salesforce-schema-<date>.md and .json (git-ignored,
 * because they can include user names and picklist values).
 */
import "./load-env";
import { mkdirSync, writeFileSync } from "node:fs";
import { inspectSalesforce } from "../src/lib/integrations/salesforce/inspect";
import { reportMarkdown } from "../src/lib/integrations/salesforce/inspect-report";

async function main() {
  const report = await inspectSalesforce();
  const date = report.generatedAt.slice(0, 10);
  mkdirSync("reports", { recursive: true });
  writeFileSync(`reports/salesforce-schema-${date}.md`, reportMarkdown(report));
  writeFileSync(`reports/salesforce-schema-${date}.json`, JSON.stringify(report, null, 2));
  for (const p of report.problems) console.warn(p);
  console.log(`Wrote reports/salesforce-schema-${date}.md (${report.objects.length} objects). Nothing in Salesforce was changed.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
