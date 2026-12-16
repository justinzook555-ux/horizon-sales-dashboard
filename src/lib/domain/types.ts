/**
 * Normalized domain model.
 *
 * Every integration (Salesforce, RingCentral-via-Salesforce, QuickBooks) and
 * the demonstration data generator converts its records into these shapes.
 * The metric engine only ever sees these types, never raw API payloads, so
 * metric logic is testable without any external system.
 */

/** Salesforce User Id (18-character). The primary identifier for a rep. */
export type RepId = string;
export type ProductLine = string;
export type Role = "admin" | "management" | "rep";

export interface SalesRep {
  id: RepId;
  name: string;
  email?: string | null;
  /** First entry is treated as the rep's primary product line. */
  productLines: ProductLine[];
  active: boolean;
  /** Permanently excluded from every report (e.g. Mark Zook, Nicole Bucala). */
  excluded: boolean;
}

export interface Lead {
  id: string;
  ownerId: RepId;
  createdAt: Date;
  name: string;
  productLine: ProductLine | null;
  status: string | null;
  isConverted: boolean;
  convertedOpportunityId: string | null;
  convertedContactId: string | null;
  convertedAccountId: string | null;
  /** Came from the 3-D builder (Settings → Connections & data says which field marks it). */
  is3d?: boolean;
  /** The lead's phone numbers as 10 digits, used to match calls with no record attached. */
  phones?: string[];
}

export interface Opportunity {
  id: string;
  ownerId: RepId;
  name: string;
  accountId: string | null;
  accountName: string | null;
  contactId: string | null;
  /** Lead this opportunity was converted from, when known. */
  leadId: string | null;
  productLine: ProductLine | null;
  stage: string;
  isClosed: boolean;
  isWon: boolean;
  /** Moment the opportunity was closed (won or lost); null while open. */
  closedAt: Date | null;
  createdAt: Date;
  amount: number | null;
  /** Came from the 3-D builder (Settings → Connections & data says which field marks it). */
  is3d?: boolean;
  /** The customer's phone numbers (account and contact) as 10 digits, used to match calls. */
  phones?: string[];
}

/** One quote document. Several revisions can belong to one opportunity. */
export interface Quote {
  id: string;
  opportunityId: string;
  createdAt: Date;
  /** When the quote was sent to the customer, if the org records it. */
  sentAt: Date | null;
  amount: number | null;
  status: string | null;
  name: string | null;
  /**
   * A PDF saved on the opportunity (one per quote version sent), when the
   * mapping says each PDF is a quote. Its date is when the file was saved.
   */
  isFile?: boolean;
}

export type CallDirection = "inbound" | "outbound";
export type CallResult = "connected" | "missed" | "voicemail" | "unknown";

export type ActivityKind =
  | "call"
  /** Personal email sent by a user to a customer. */
  | "email_outbound"
  /** Email received from a customer. */
  | "email_inbound"
  /** Manually logged, verified customer conversation (e.g. in-person). */
  | "conversation"
  | "other";

export type ActivitySource =
  | "ringcentral"
  | "salesforce_task"
  | "salesforce_email"
  /** A message sent by one of Horizon's sequences (Salesforce Sequence History). */
  | "salesforce_sequence"
  | "salesforce_event"
  | "demo";

export interface Activity {
  id: string;
  /** The Salesforce user who performed / owns the activity. */
  ownerId: RepId;
  occurredAt: Date;
  kind: ActivityKind;
  source: ActivitySource;
  leadId: string | null;
  opportunityId: string | null;
  contactId: string | null;
  accountId: string | null;

  // --- Calls ---
  direction: CallDirection | null;
  result: CallResult | null;
  durationSeconds: number | null;
  /** Telephony session id (RingCentral) used to de-duplicate call logs. */
  callKey: string | null;
  phoneNumber: string | null;

  // --- Classification ---
  /** Marketing, mass, auto-reply or system-generated: never qualifies. */
  isAutomated: boolean;
  /** Administrative task (not customer contact): never qualifies. */
  isAdministrative: boolean;
  subject: string | null;
}

/**
 * One financial transaction line attributed to a rep. Several transactions
 * (deposit invoice, final invoice, ...) can belong to one deal; they share a
 * dealKey and are combined into a single deal by the metric engine.
 */
export interface SaleTransaction {
  id: string;
  repId: RepId;
  dealKey: string;
  date: Date;
  amount: number;
  customerName: string | null;
  productLine: ProductLine | null;
  opportunityId: string | null;
}

export type SalesSource = "quickbooks" | "salesforce_provisional" | "demo";

export interface Dataset {
  leads: Lead[];
  opportunities: Opportunity[];
  quotes: Quote[];
  activities: Activity[];
  sales: SaleTransaction[];
  salesSource: SalesSource;
  /** True when every record is generated demonstration data. */
  isDemo: boolean;
}
