import type { BusinessRules } from "@/lib/config/business-rules";
import type { Activity } from "@/lib/domain/types";
import { dateKeyInTz } from "@/lib/time/calendar";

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

/**
 * From Horizon's sequences (a lead's Sequence History): a message (an
 * automated outbound email, sent or scheduled) or the moment the lead was put
 * on the sequence (kind "other"). Always automated.
 */
export function isFromSequence(a: Activity): boolean {
  return a.source === "salesforce_sequence";
}

/**
 * Speed to first contact: a logged outbound call (any outcome), a personal
 * outbound email, or, when the rule says so, being put on a sequence
 * (management decision, 16 Dec 2026: a lead that asks for pricing and is put
 * on a sequence has been contacted, whether its messages are sent or still
 * scheduled). Other automated emails never count.
 */
export function isFirstContactActivity(a: Activity, rules: BusinessRules): boolean {
  if (isFromSequence(a)) return rules.firstContactCountsSequences;
  if (!isGenuine(a)) return false;
  return isOutboundCall(a) || a.kind === "email_outbound";
}

/**
 * When an activity counts as contact on a lead that arrived at `createdAt`,
 * or null when it came before the lead. A sequence counts from the lead's
 * arrival day on, at the lead's arrival at the earliest, since its dates can
 * be a day only.
 */
export function contactTimeFor(a: Activity, createdAt: Date, timezone: string): Date | null {
  if (isFromSequence(a)) {
    if (dateKeyInTz(a.occurredAt, timezone) < dateKeyInTz(createdAt, timezone)) return null;
    return a.occurredAt.getTime() < createdAt.getTime() ? createdAt : a.occurredAt;
  }
  return a.occurredAt.getTime() >= createdAt.getTime() ? a.occurredAt : null;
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

/**
 * What counted as talk before a quote, or null. Management decision (16 Dec
 * 2026), each part a rule: any logged outbound call (any length, voicemail
 * included), an answered inbound call, or a personal email from the rep
 * (not on a 3-D builder quote, which needs a call). A logged conversation
 * and a connected call longer than talkBeforeQuoteMinSeconds always count.
 * Automated emails never do.
 */
export type TalkType = "conversation" | "outbound_call" | "inbound_call" | "email";

export function talkBeforeQuoteType(a: Activity, rules: BusinessRules, is3d: boolean): TalkType | null {
  if (!isGenuine(a)) return null;
  if (a.kind === "conversation") return "conversation";
  if (a.kind === "call") {
    const inbound = a.direction === "inbound";
    if (isRealConversation(a, rules)) return inbound ? "inbound_call" : "outbound_call";
    if (rules.talkBeforeQuoteCountsOutboundCalls && isOutboundCall(a)) return "outbound_call";
    if (rules.talkBeforeQuoteCountsAnsweredInboundCalls && inbound && a.result === "connected") return "inbound_call";
    return null;
  }
  if (rules.talkBeforeQuoteCountsRepEmails && !is3d && a.kind === "email_outbound") return "email";
  return null;
}

/** A phone conversation: a connected call LONGER than the threshold, or a verified logged conversation. */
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
  // A sequence runs on the owner's behalf, whoever owns the message record.
  return rules.customerActivityByAnyUser || isFromSequence(a) || a.ownerId === ownerId;
}
