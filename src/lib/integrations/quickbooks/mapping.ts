import { z } from "zod";

/**
 * How QuickBooks Online transactions are turned into rep-attributed deals.
 * QuickBooks Online has no built-in "sales rep" on invoices, so Horizon's
 * books must say where the rep is recorded (usually a custom field) and how
 * a deposit invoice and its final invoice are tied to one order. None of
 * that is guessed: every choice starts empty and unverified, and QuickBooks
 * cannot become the sales source until an administrator verifies it.
 */

const name = z.union([z.string().trim().min(1).max(60), z.literal("").transform(() => null), z.null()]);

export const quickBooksMappingSchema = z.object({
  verified: z.boolean(),
  /** Where the sales rep is recorded on each transaction. */
  repSource: z.enum(["none", "custom_field", "class", "department"]),
  repCustomFieldName: name,
  /** How transactions that belong to one order are grouped into one deal. */
  dealGrouping: z.enum(["none", "custom_field", "doc_number_prefix", "linked_estimate", "each_transaction"]),
  dealCustomFieldName: name,
  /** For doc_number_prefix: "1042-1" and "1042-2" share "1042" when the separator is "-". */
  docNumberSeparator: z.string().min(1).max(3),
  /** Sales tax is (or is not) part of "dollars sold". */
  amountBasis: z.enum(["excluding_tax", "including_tax"]),
  includeSalesReceipts: z.boolean(),
  /** Credit memos and refund receipts reduce the deal they are grouped with. */
  includeCredits: z.boolean(),
  productLineSource: z.enum(["none", "class", "custom_field"]),
  productLineCustomFieldName: name,
  /** Optional custom field holding the Salesforce Opportunity Id. */
  opportunityCustomFieldName: name,
});

export type QuickBooksMapping = z.infer<typeof quickBooksMappingSchema>;

export const DEFAULT_QUICKBOOKS_MAPPING: QuickBooksMapping = {
  verified: false,
  repSource: "none",
  repCustomFieldName: null,
  dealGrouping: "none",
  dealCustomFieldName: null,
  docNumberSeparator: "-",
  amountBasis: "excluding_tax",
  includeSalesReceipts: true,
  includeCredits: true,
  productLineSource: "none",
  productLineCustomFieldName: null,
  opportunityCustomFieldName: null,
};

/** Problems that prevent QuickBooks from being used as the official sales source. */
export function quickBooksMappingProblems(m: QuickBooksMapping): string[] {
  const out: string[] = [];
  if (m.repSource === "none") out.push("Choose where the sales rep is recorded on QuickBooks transactions.");
  if (m.repSource === "custom_field" && !m.repCustomFieldName) out.push("Enter the name of the QuickBooks custom field that holds the sales rep.");
  if (m.dealGrouping === "none") out.push("Choose how deposit and final invoices are grouped into one deal.");
  if (m.dealGrouping === "custom_field" && !m.dealCustomFieldName) out.push("Enter the name of the custom field that identifies the order.");
  if (m.productLineSource === "custom_field" && !m.productLineCustomFieldName) out.push("Enter the name of the custom field that holds the product line.");
  if (!m.verified) out.push("Not verified yet.");
  return out;
}

export function parseStoredQuickBooksMapping(stored: unknown): QuickBooksMapping {
  const merged = { ...DEFAULT_QUICKBOOKS_MAPPING, ...((stored as object) ?? {}) };
  const parsed = quickBooksMappingSchema.safeParse(merged);
  return parsed.success ? parsed.data : structuredClone(DEFAULT_QUICKBOOKS_MAPPING);
}
