import type { BusinessRules } from "./business-rules";

/**
 * Plain-language labels and input types for each business rule, used by
 * Settings → Business rules. The rules themselves (and their validation)
 * live in business-rules.ts.
 */
export type RuleFieldType =
  | "text"
  | "time"
  | "date"
  | "int"
  | "number"
  | "bool"
  | "weekdays"
  | "weekday"
  | "dates"
  | "strings"
  | "amount_basis"
  | "milestones"
  | "leaderboards";

export const RULE_FIELDS: Record<Exclude<keyof BusinessRules, "confirmedRules" | "scorecard">, { label: string; type: RuleFieldType; help?: string }> = {
  timezone: { label: "Business timezone", type: "text", help: "IANA name, e.g. America/New_York." },
  workDays: { label: "Work days", type: "weekdays" },
  dayStart: { label: "Business day starts", type: "time" },
  dayEnd: { label: "Business day ends", type: "time" },
  holidays: { label: "Company holidays", type: "dates", help: "One date per line (YYYY-MM-DD). Not counted as business days." },
  weekStartsOn: { label: "Week starts on", type: "weekday" },
  callDataAvailableFrom: { label: "Call data available from", type: "date", help: "Periods before this date show N/A for call measures, never zero." },
  customerActivityByAnyUser: { label: "Contact by any user counts", type: "bool", help: "Yes: a call or email by anyone counts as contact on a rep's lead or quote. No: only the owner's own activity counts. Talk before quote has its own setting." },
  quoteCohortMaturityDays: { label: "Days before a quote can be judged won/lost", type: "int" },
  quoteAmountBasis: { label: "Quote value uses", type: "amount_basis" },
  followUpMilestones: { label: "Follow-up windows", type: "milestones", help: "Offsets count from the moment the first quote is sent." },
  followUpAnyWindowPasses: {
    label: "One window is enough to pass follow-up",
    type: "bool",
    help: "Yes: a quote passes when any one of the windows above has a follow-up. No: every window needs one.",
  },
  followUpCountsOutboundCalls: { label: "Outbound calls count as follow-up", type: "bool" },
  followUpCountsPersonalEmails: { label: "Personal (non-automated) emails count as follow-up", type: "bool" },
  followUpCountsConnectedInboundCalls: { label: "Connected inbound calls count as follow-up", type: "bool" },
  followUpCountsManualConversations: { label: "Logged in-person/manual conversations count as follow-up", type: "bool" },
  followUpCountsRevisedQuotes: {
    label: "Sending a revised quote counts as follow-up",
    type: "bool",
    help: "Needs quote PDFs turned on in the Quotes mapping. The timers still run from the first quote.",
  },
  followUpCountsAutomatedEmails: {
    label: "Automated emails (e.g. sequences) count as follow-up",
    type: "bool",
    help: "Except where a phone call is required (the two rules below). Automated emails never count as talk after quote, and only sequence messages count as first contact (see First contact).",
  },
  sameDayCutoff: {
    label: "Lunchtime cutoff for same-day contact",
    type: "time",
    help: "A lead that arrives during business hours before this time is due by the end of that business day; at or after it, by the same time the next business day. Leads that arrive after hours are due by the end of the next business day. Setting it to the closing time above makes every lead due the same day.",
  },
  sameDayCutoffFrom: {
    label: "Lunchtime cutoff applies to leads from",
    type: "date",
    help: "Leads that arrived before this date keep the earlier rule (due by the end of the business day they arrived), so past figures don't change. Moving this date re-scores the leads in between.",
  },
  firstContactCountsSequences: {
    label: "Being put on a sequence counts as first contact",
    type: "bool",
    help: "From the moment the lead's Sequence History was created, whether its messages are sent or still scheduled (read once Connections & data → Sequences is verified). Other automated emails never count.",
  },
  followUpPhoneOnlyFor3D: {
    label: "3-D builder quotes need a phone call",
    type: "bool",
    help: "Emails and revised quotes don't count as follow-up on them. Which Salesforce field marks a 3-D quote is set under Connections & data.",
  },
  followUpPhoneOnlyAfterConversation: {
    label: "After a phone conversation, only a phone call counts",
    type: "bool",
    help: "Once the customer has had a real conversation (a connected call longer than the talk-before-quote length, or a logged in-person conversation), later emails and revised quotes don't count as follow-up.",
  },
  engagementWindowDays: { label: "Talk after quote window (days after quote)", type: "int" },
  talkAfterQuoteMinSeconds: { label: "Talk after quote: call must be longer than (seconds)", type: "int" },
  talkBeforeQuoteMinSeconds: {
    label: "Phone conversation: connected call longer than (seconds)",
    type: "int",
    help: "Always counts as talk before quote. Also the phone conversation after which follow-up must be by phone.",
  },
  talkBeforeQuoteCountsOutboundCalls: { label: "Any outbound call before the quote counts (any length, voicemail included)", type: "bool" },
  talkBeforeQuoteCountsAnsweredInboundCalls: { label: "An answered inbound call before the quote counts (any length)", type: "bool" },
  talkBeforeQuoteCountsRepEmails: {
    label: "A personal email from the rep before the quote counts",
    type: "bool",
    help: "Not on 3-D builder quotes, which need a call. Automated emails, sequences included, never count.",
  },
  talkBeforeQuoteRepOnly: {
    label: "Only the quote rep's own calls and emails count",
    type: "bool",
    help: "Yes: a call, email or logged conversation by anyone else, even on the same customer or account, doesn't count. No: \"Contact by any user counts\" decides.",
  },
  talkBeforeQuoteOncePerCustomer: {
    label: "Count each customer once",
    type: "bool",
    help: "Quotes for the same lead, contact or account count as one customer, judged by their first quote in the period.",
  },
  meaningfulCallSeconds: { label: "\"Connected call\" benchmark: longer than (seconds)", type: "int" },
  ignoreAfterHoursMissedCalls: {
    label: "Leave out inbound calls missed outside office hours",
    type: "bool",
    help: "Yes: a missed or voicemail inbound call outside the work days and hours above is left out of call counts and the answered/missed rates. Answered calls always count.",
  },
  amberBandPercent: { label: "Amber (near target) band, % of target", type: "number" },
  baselineDays: { label: "Baseline period (days)", type: "int" },
  suggestedImprovementPercent: { label: "Suggested target improvement over baseline (%)", type: "number" },
  minSampleSize: { label: "Minimum records to judge or rank a percentage", type: "int" },
  minDealsForAverage: { label: "Minimum deals to judge or rank an average deal size", type: "int" },
  repVisibleLeaderboards: { label: "Leaderboards sales reps can see", type: "leaderboards" },
  actionLeadLookbackDays: { label: "Check leads created in the last (days)", type: "int" },
  actionQuoteLookbackDays: { label: "Check quotes first sent in the last (days)", type: "int" },
  highValueQuoteAmount: { label: "High-value quote threshold ($)", type: "number" },
  staleActivityDays: { label: "High-value quote is stale after (days without activity)", type: "int" },
  missedCallLookbackDays: { label: "Check missed inbound calls from the last (days)", type: "int" },
  actionIgnoreLeadStatuses: { label: "Lead statuses to ignore", type: "strings", help: "One per line. Must match Salesforce Lead Status values exactly." },
  actionChecklistStart: { label: "Daily checklist starts from", type: "date", help: "Only work due on or after this date appears on salespeople's checklists." },
  actionChecklistDays: {
    label: "Daily checklist shows open work from the last (days)",
    type: "int",
    help: "Older open items come off the list and the history records it. They don't come back if this is raised later. A postponed item counts from the day it comes back.",
  },
};

export const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
