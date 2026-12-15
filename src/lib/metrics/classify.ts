import type { BusinessRules } from "@/lib/config/business-rules";
import type { Activity } from "@/lib/domain/types";

/**
 * Which logged activities count for which metric. Automated, marketing,
 * system-generated and administrative records never count for anything.
 */

function isGenuine(a: Activity): boolean {
  return !a.isAutomated && !a.isAdministrative;
}

export function isOutboundCall(a: Activity): boolean {
  return a.kind === "call" && a.direction === "outbound";
}

export function isConnectedCall(a: Activity): boolean {
  return a.kind === "call" && a.result === "connected";
}

/** Speed to first contact: a logged outbound call (any outcome) or a personal outbound email. */
export function isFirstContactActivity(a: Activity): boolean {
  if (!isGenuine(a)) return false;
  return isOutboundCall(a) || a.kind === "email_outbound";
}

/**
 * Follow-up compliance: outreach as configured. Automated emails (e.g.
 * sequences) count here when the rule says so, unlike everywhere else.
 * Whether a particular quote needs a phone call instead is decided per quote
 * (see followUpEvents).
 */
export function isFollowUpActivity(a: Activity, rules: BusinessRules): boolean {
  if (a.isAdministrative) return false;
  if (a.isAutomated) return rules.followUpCountsAutomatedEmails && a.kind === "email_outbound";
  if (isPhoneFollowUp(a, rules)) return true;
  return rules.followUpCountsPersonalEmails && a.kind === "email_outbound";
}

/** Follow-up a quote that needs a phone call accepts: calls and logged conversations, never emails. */
export function isPhoneFollowUp(a: Activity, rules: BusinessRules): boolean {
  if (!isGenuine(a)) return false;
  if (rules.followUpCountsOutboundCalls && isOutboundCall(a)) return true;
  if (rules.followUpCountsConnectedInboundCalls && a.kind === "call" && a.direction === "inbound" && a.result === "connected") return true;
  return rules.followUpCountsManualConversations && a.kind === "conversation";
}

/**
 * Talk after quote (scorecard key "engagement"): a real conversation. A
 * connected call (inbound or outbound) longer than the talk-after-quote
 * length, a customer email reply, or a manually logged conversation.
 * Short calls, unanswered outbound calls/emails and automated emails do not count.
 */
export type EngagementType = "connected_call" | "email_reply" | "conversation";

export function engagementType(a: Activity, rules: BusinessRules): EngagementType | null {
  if (!isGenuine(a)) return null;
  if (isConnectedCall(a) && (a.durationSeconds ?? 0) > rules.talkAfterQuoteMinSeconds) return "connected_call";
  if (a.kind === "email_inbound") return "email_reply";
  if (a.kind === "conversation") return "conversation";
  return null;
}

/** Talk before quote: connected call LONGER than the threshold, or a verified logged conversation. */
export function isRealConversation(a: Activity, rules: BusinessRules): boolean {
  if (!isGenuine(a)) return false;
  if (a.kind === "conversation") return true;
  return isConnectedCall(a) && (a.durationSeconds ?? 0) > rules.talkBeforeQuoteMinSeconds;
}

/** The historical call-based follow-up benchmark: any logged outbound call. */
export function isLegacyFollowUpCall(a: Activity): boolean {
  return isGenuine(a) && isOutboundCall(a);
}

/** The historical call-only engagement benchmark: any logged call, either direction. */
export function isLegacyEngagementCall(a: Activity): boolean {
  return isGenuine(a) && a.kind === "call";
}

export function byAllowedUser(a: Activity, ownerId: string, rules: BusinessRules): boolean {
  return rules.customerActivityByAnyUser || a.ownerId === ownerId;
}
