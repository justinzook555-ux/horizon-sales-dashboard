/**
 * Re-imports history from a chosen date (for example after a field mapping
 * is verified, or to load more than the default two years).
 *
 *   npm run sync:backfill -- --from 2024-01-01            # Salesforce
 *   npm run sync:backfill -- --from 2024-01-01 --quickbooks
 *
 * Runs repeated sync passes with no time limit until caught up. Safe to
 * re-run: records are matched by their Salesforce / QuickBooks id.
 */
import "./load-env";
import { resetQuickBooksWatermarks, runQuickBooksSync } from "../src/lib/integrations/quickbooks/sync";
import { resetWatermarks, runSalesforceSync } from "../src/lib/integrations/salesforce/sync";
import { setWatermark } from "../src/lib/integrations/store";

async function main() {
  const args = process.argv.slice(2);
  const fromArg = args[args.indexOf("--from") + 1];
  if (!args.includes("--from") || !/^\d{4}-\d{2}-\d{2}$/.test(fromArg ?? "")) {
    console.error("Usage: npm run sync:backfill -- --from YYYY-MM-DD [--quickbooks]");
    process.exit(1);
  }
  if (process.env.DATA_MODE !== "live") {
    console.error("DATA_MODE must be 'live' (in .env.local) to backfill real data.");
    process.exit(1);
  }
  const from = new Date(`${fromArg}T00:00:00Z`);

  if (args.includes("--quickbooks")) {
    await resetQuickBooksWatermarks();
    // The first pass after a reset reads by transaction date from the default
    // start; to go further back, seed each entity's mark at the chosen date.
    for (const e of ["Invoice", "SalesReceipt", "CreditMemo", "RefundReceipt"]) await setWatermark("quickbooks", e, from);
    const r = await runQuickBooksSync({ job: "backfill" });
    console.log(`QuickBooks: ${r.status}. ${r.message} (${r.read} read, ${r.written} saved)`);
    return;
  }

  await resetWatermarks(from);
  for (let pass = 1; pass <= 50; pass++) {
    const r = await runSalesforceSync({ job: "backfill" });
    console.log(`Pass ${pass}: ${r.status}. ${r.message} (${r.read} read, ${r.written} saved)`);
    if (r.status !== "partial") break;
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
