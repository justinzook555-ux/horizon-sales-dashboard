import { PRODUCT_LINES } from "@/lib/config/roster";
import type { QuickBooksMapping } from "./mapping";

/**
 * Pure conversion of QuickBooks Online transactions into sales_transactions
 * rows. Unit-tested; no network or database access.
 */

export const QB_ENTITIES = ["Invoice", "SalesReceipt", "CreditMemo", "RefundReceipt"] as const;
export type QbEntity = (typeof QB_ENTITIES)[number];

/**
 * The API path for one page (1,000 rows) of a transaction query. It asks for
 * enhanced custom fields: on QuickBooks Online Advanced a plain query returns
 * only the legacy ones, so a field such as Horizon's "Rep" would be missing.
 */
export function transactionQueryPath(entity: string, where: string, start: number): string {
  const q = `SELECT * FROM ${entity}${where ? ` WHERE ${where}` : ""} STARTPOSITION ${start} MAXRESULTS 1000`;
  return `/query?query=${encodeURIComponent(q)}&include=enhancedAllCustomFields`;
}

/** Credits reduce sales; invoices and receipts add to them. */
const SIGN: Record<QbEntity, 1 | -1> = { Invoice: 1, SalesReceipt: 1, CreditMemo: -1, RefundReceipt: -1 };

export interface QbRef {
  value?: string;
  name?: string;
}

export interface QbTransaction {
  Id: string;
  TxnDate?: string;
  DocNumber?: string;
  TotalAmt?: number;
  TxnTaxDetail?: { TotalTax?: number };
  CustomerRef?: QbRef;
  ClassRef?: QbRef;
  DepartmentRef?: QbRef;
  CustomField?: { DefinitionId?: string; Name?: string; StringValue?: string }[];
  /** Other transactions this one is tied to, e.g. the estimate a progress invoice bills. */
  LinkedTxn?: { TxnId?: string; TxnType?: string }[];
  MetaData?: { CreateTime?: string; LastUpdatedTime?: string };
}

export function entitiesFor(m: QuickBooksMapping): QbEntity[] {
  return QB_ENTITIES.filter((e) => {
    if (e === "SalesReceipt") return m.includeSalesReceipts;
    if (e === "CreditMemo" || e === "RefundReceipt") return m.includeCredits;
    return true;
  });
}

export function customField(t: QbTransaction, name: string | null): string | null {
  if (!name) return null;
  const f = t.CustomField?.find((c) => (c.Name ?? "").trim().toLowerCase() === name.trim().toLowerCase());
  const v = f?.StringValue?.trim();
  return v ? v : null;
}

/** The raw value identifying the rep (kept even before it is matched to a rep). */
export function repKey(t: QbTransaction, m: QuickBooksMapping): string | null {
  switch (m.repSource) {
    case "custom_field":
      return customField(t, m.repCustomFieldName);
    case "class":
      return t.ClassRef?.name?.trim() || null;
    case "department":
      return t.DepartmentRef?.name?.trim() || null;
    default:
      return null;
  }
}

/** Identifier shared by every transaction of one order (deposit, installments, final). */
export function dealKey(entity: QbEntity, t: QbTransaction, m: QuickBooksMapping): string {
  const own = `txn:${entity}:${t.Id}`;
  switch (m.dealGrouping) {
    case "custom_field": {
      const v = customField(t, m.dealCustomFieldName);
      return v ? `cf:${v.toLowerCase()}` : own;
    }
    case "doc_number_prefix": {
      const doc = t.DocNumber?.trim();
      if (!doc) return own;
      const i = doc.indexOf(m.docNumberSeparator);
      return `doc:${(i > 0 ? doc.slice(0, i) : doc).toLowerCase()}`;
    }
    case "linked_estimate": {
      // Progress invoices made from one estimate are one order; anything not
      // invoiced from an estimate is its own deal.
      const est = t.LinkedTxn?.find((l) => l.TxnType === "Estimate" && l.TxnId)?.TxnId;
      return est ? `est:${est}` : own;
    }
    default:
      return own;
  }
}

export function productLine(t: QbTransaction, m: QuickBooksMapping): string | null {
  const raw = m.productLineSource === "class" ? t.ClassRef?.name : m.productLineSource === "custom_field" ? customField(t, m.productLineCustomFieldName) : null;
  if (!raw) return null;
  // QuickBooks classes can be nested ("Sales:Barns"); match on the last part.
  const leaf = raw.split(":").pop()?.trim() ?? raw;
  return PRODUCT_LINES.find((p) => p.toLowerCase() === leaf.toLowerCase()) ?? leaf;
}

export function amount(entity: QbEntity, t: QbTransaction, m: QuickBooksMapping): number {
  const total = Number(t.TotalAmt ?? 0);
  const tax = m.amountBasis === "excluding_tax" ? Number(t.TxnTaxDetail?.TotalTax ?? 0) : 0;
  return Math.round((total - tax) * 100) / 100 * SIGN[entity];
}

export function transactionRow(entity: QbEntity, t: QbTransaction, m: QuickBooksMapping, repIdByKey: Map<string, string>): Record<string, unknown> | null {
  if (!t.Id || !t.TxnDate) return null;
  const key = repKey(t, m);
  const opp = customField(t, m.opportunityCustomFieldName);
  return {
    id: `${entity}:${t.Id}`,
    source: "quickbooks",
    rep_key: key,
    rep_id: key ? (repIdByKey.get(key.toLowerCase()) ?? null) : null,
    deal_key: dealKey(entity, t, m),
    txn_date: t.TxnDate.slice(0, 10),
    txn_type: entity,
    doc_number: t.DocNumber ?? null,
    amount: amount(entity, t, m),
    customer_name: t.CustomerRef?.name ?? null,
    product_line: productLine(t, m),
    opportunity_id: opp && /^006[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(opp) ? opp : null,
    is_deleted: false,
    last_updated: t.MetaData?.LastUpdatedTime ?? null,
  };
}
