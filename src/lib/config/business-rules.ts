import { z } from "zod";

/**
 * Configurable business rules. Defaults below are starting points chosen by
 * the developer where the specification left a value open. Every one marked
 * `unconfirmed` in RULE_DEFAULT_NOTES must be reviewed by management; the
 * Settings → Business rules page shows which have been confirmed.
 */

const timeOfDay = z.string().regex(/^\d{2}:\d{2}$/, "Use HH:MM (24-hour)");
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export const followUpMilestoneSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  /** business_days: offsets are business days, window ends at close of business. */
  basis: z.enum(["business_days", "calendar_days"]),
  startOffset: z.number().int().min(0),
  endOffset: z.number().int().min(0),
});
export type FollowUpMilestone = z.infer<typeof followUpMilestoneSchema>;

export const businessRulesSchema = z.object({
  timezone: z.string().min(1),
  /** ISO weekday numbers: 1 = Monday ... 7 = Sunday. */
  workDays: z.array(z.number().int().min(1).max(7)).min(1),
  dayStart: timeOfDay,
  dayEnd: timeOfDay,
  holidays: z.array(dateKey),

  /** First date RingCentral call logs exist in Salesforce. Earlier = no data, never zero. */
  callDataAvailableFrom: dateKey,

  /**
   * Customer-facing metrics (first contact, follow-up, engagement): count
   * contact made by ANY Salesforce user, or only by the record's owner. Talk
   * before quote has its own rule (talkBeforeQuoteRepOnly).
   */
  customerActivityByAnyUser: z.boolean(),

  /** Week starts on this ISO weekday for "This week" / "Last week". */
  weekStartsOn: z.number().int().min(1).max(7),

  // --- First contact ---
  /** Being put on a sequence (the lead's Sequence History, sent or scheduled) counts as first contact. */
  firstContactCountsSequences: z.boolean(),
  /**
   * Same-Day Contact lunchtime cutoff (HH:MM). A lead arriving during business
   * hours before it is due by the end of that business day; at or after it, by
   * the same time on the next business day.
   */
  sameDayCutoff: timeOfDay,
  /** The lunchtime cutoff applies to leads arriving on or after this date; earlier leads keep the end-of-day rule. */
  sameDayCutoffFrom: dateKey,

  // --- Quote win rate ---
  /** Quotes younger than this are an "immature cohort" shown separately. */
  quoteCohortMaturityDays: z.number().int().min(0),
  /** Which revision's amount represents a quoted opportunity's value. */
  quoteAmountBasis: z.enum(["latest_revision", "first_revision", "largest_revision"]),

  // --- Follow-up compliance ---
  followUpMilestones: z.array(followUpMilestoneSchema).min(1),
  /** A quote passes follow-up with a follow-up in any one window (true), or only in every window (false). */
  followUpAnyWindowPasses: z.boolean(),
  followUpCountsOutboundCalls: z.boolean(),
  followUpCountsPersonalEmails: z.boolean(),
  followUpCountsConnectedInboundCalls: z.boolean(),
  followUpCountsManualConversations: z.boolean(),
  /** Sending a revised quote (another quote version) counts as follow-up. */
  followUpCountsRevisedQuotes: z.boolean(),
  /** Automated emails (e.g. sequences) count as follow-up, like personal ones. */
  followUpCountsAutomatedEmails: z.boolean(),
  /** Quotes from the 3-D builder only accept a phone call as follow-up. */
  followUpPhoneOnlyFor3D: z.boolean(),
  /** Once a phone conversation has happened, only a phone call counts as follow-up. */
  followUpPhoneOnlyAfterConversation: z.boolean(),

  // --- Talk after quote (scorecard key "engagement") ---
  engagementWindowDays: z.number().int().min(1),
  /** A connected call must be LONGER than this to count as a conversation after the quote. */
  talkAfterQuoteMinSeconds: z.number().int().min(0),

  // --- Talk before quote ---
  /** A connected call must be LONGER than this to count as a real conversation (also the "phone conversation" that makes follow-up phone-only). */
  talkBeforeQuoteMinSeconds: z.number().int().min(0),
  /** Any logged outbound call before the quote counts, whatever its length (voicemail included). */
  talkBeforeQuoteCountsOutboundCalls: z.boolean(),
  /** An answered inbound call before the quote counts, whatever its length. */
  talkBeforeQuoteCountsAnsweredInboundCalls: z.boolean(),
  /** A personal email from the rep before the quote counts, except on a 3-D builder quote (that needs a call). */
  talkBeforeQuoteCountsRepEmails: z.boolean(),
  /** A customer with several quotes counts once (quotes sharing a lead, contact or account). */
  talkBeforeQuoteOncePerCustomer: z.boolean(),
  /**
   * Only the quote rep's own calls, emails and logged conversations count, not
   * anyone else's on the same customer or account. Off: "Contact by any user
   * counts" (customerActivityByAnyUser) decides, as for the other measures.
   */
  talkBeforeQuoteRepOnly: z.boolean(),

  // --- Calls ---
  /** "Connected calls over N seconds" benchmark threshold. */
  meaningfulCallSeconds: z.number().int().min(0),
  /**
   * Leave inbound calls that were missed or went to voicemail outside office
   * hours (the work days and times above) out of every call measure.
   */
  ignoreAfterHoursMissedCalls: z.boolean(),

  // --- Status colors ---
  /** Within this % of target (on the wrong side) shows amber instead of red. */
  amberBandPercent: z.number().min(0).max(100),

  // --- Baselines ---
  baselineDays: z.number().int().min(7),
  suggestedImprovementPercent: z.number().min(0).max(100),

  // --- Leaderboard ---
  minSampleSize: z.number().int().min(1),
  /** Minimum unique deals before an average deal size is ranked or judged. */
  minDealsForAverage: z.number().int().min(1),
  /** Leaderboards sales representatives are allowed to see. */
  repVisibleLeaderboards: z.array(z.string()),

  // --- Action Center ---
  actionLeadLookbackDays: z.number().int().min(1),
  actionQuoteLookbackDays: z.number().int().min(1),
  highValueQuoteAmount: z.number().min(0),
  staleActivityDays: z.number().int().min(1),
  missedCallLookbackDays: z.number().int().min(1),
  /** Lead statuses that mean "no longer being worked" (never flagged as uncontacted). */
  actionIgnoreLeadStatuses: z.array(z.string()),
  /**
   * The daily checklist only lists work due on or after this date, so
   * salespeople don't start with a backlog of old overdue items.
   */
  actionChecklistStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
  /**
   * The daily checklist only lists open work due in this many past days.
   * Older open items come off the list (the history records it), so nobody
   * is buried in old work. A postponed item counts from the day it comes back.
   */
  actionChecklistDays: z.number().int().min(1).max(365),

  // --- Scorecard ---
  scorecard: z.object({
    /** Team score goal: percent of possible points earned. */
    teamScoreTarget: z.number().min(0).max(100),
    /**
     * Scorecard categories whose data management has verified against
     * Salesforce. Every other category shows gray ("Not verified") and is
     * left out of the possible points.
     */
    scoredMetrics: z.array(z.string()),
  }),

  /** Keys of rules management has explicitly reviewed and confirmed. */
  confirmedRules: z.array(z.string()),
});

export type BusinessRules = z.infer<typeof businessRulesSchema>;

export const DEFAULT_BUSINESS_RULES: BusinessRules = {
  timezone: "America/New_York",
  workDays: [1, 2, 3, 4, 5],
  dayStart: "08:00",
  dayEnd: "17:00",
  holidays: [
    "2026-01-01", "2026-05-25", "2026-07-03", "2026-09-07", "2026-11-26", "2026-11-27", "2026-12-25",
    "2027-01-01", "2027-05-31", "2027-07-05", "2027-09-06", "2027-11-25", "2027-11-26", "2027-12-24",
  ],
  callDataAvailableFrom: "2026-09-16",
  customerActivityByAnyUser: true,
  weekStartsOn: 1,
  firstContactCountsSequences: true,
  // The maintainer's decision (18 December 2026): before 12:00 noon, the same day;
  // after, within 24 hours (the same time the next business day). Only for leads
  // from the day after it went live, so past weeks keep the rule they were scored on.
  sameDayCutoff: "12:00",
  sameDayCutoffFrom: "2026-12-19",
  quoteCohortMaturityDays: 90,
  quoteAmountBasis: "latest_revision",
  followUpMilestones: [
    { key: "day2", label: "Within 2 business days", basis: "business_days", startOffset: 0, endOffset: 2 },
    { key: "day7", label: "Around day 7", basis: "calendar_days", startOffset: 5, endOffset: 9 },
    { key: "day14", label: "Around day 14", basis: "calendar_days", startOffset: 12, endOffset: 16 },
  ],
  followUpAnyWindowPasses: true,
  followUpCountsOutboundCalls: true,
  followUpCountsPersonalEmails: true,
  followUpCountsConnectedInboundCalls: false,
  followUpCountsManualConversations: true,
  followUpCountsRevisedQuotes: true,
  followUpCountsAutomatedEmails: true,
  followUpPhoneOnlyFor3D: true,
  followUpPhoneOnlyAfterConversation: true,
  engagementWindowDays: 14,
  talkAfterQuoteMinSeconds: 60,
  talkBeforeQuoteMinSeconds: 60,
  talkBeforeQuoteCountsOutboundCalls: true,
  talkBeforeQuoteCountsAnsweredInboundCalls: true,
  talkBeforeQuoteCountsRepEmails: true,
  talkBeforeQuoteOncePerCustomer: true,
  // The maintainer's decision (18 December 2026): only the quote rep's own contact counts.
  talkBeforeQuoteRepOnly: true,
  meaningfulCallSeconds: 60,
  ignoreAfterHoursMissedCalls: true,
  amberBandPercent: 10,
  baselineDays: 90,
  suggestedImprovementPercent: 10,
  minSampleSize: 10,
  minDealsForAverage: 3,
  repVisibleLeaderboards: ["dollars_sold", "outbound_calls", "connected_calls", "talk_time"],
  actionLeadLookbackDays: 30,
  actionQuoteLookbackDays: 60,
  highValueQuoteAmount: 50000,
  staleActivityDays: 7,
  missedCallLookbackDays: 7,
  actionIgnoreLeadStatuses: ["Unqualified", "Closed - Not Converted", "Disqualified", "Junk", "Duplicate"],
  // The maintainer's decision (16 December 2026): start the checklist with the past 7 days.
  actionChecklistStart: "2026-12-09",
  // The maintainer's decision (17 December 2026): only open work from the past 30 days.
  actionChecklistDays: 30,
  scorecard: { teamScoreTarget: 90, scoredMetrics: [] },
  confirmedRules: [],
};

/**
 * Rule groups and where each default came from. Shown on the settings page
 * so nobody mistakes a developer default for a management decision.
 */
export const RULE_GROUPS: {
  key: string;
  label: string;
  fields: (keyof BusinessRules)[];
  origin: "specification" | "management" | "developer_default";
  note: string;
}[] = [
  {
    key: "calendar",
    label: "Business hours, holidays and timezone",
    fields: ["timezone", "workDays", "dayStart", "dayEnd", "holidays", "weekStartsOn"],
    origin: "developer_default",
    note: "Timezone America/New_York is from the specification. Mon–Fri 8:00–17:00 and the US holiday list are developer defaults.",
  },
  {
    key: "call_coverage",
    label: "Call data start date",
    fields: ["callDataAvailableFrom"],
    origin: "specification",
    note: "RingCentral history begins September 16, 2026 (specification).",
  },
  {
    key: "attribution",
    label: "Who gets credit for customer contact",
    fields: ["customerActivityByAnyUser"],
    origin: "developer_default",
    note: "Default: a call or email by any user counts as contact on a lead or quote; the lead or quote stays attributed to its current Salesforce owner. Confirm, and confirm how reassigned records should be credited. Talk before quote has its own rule (only the quote rep's own contact counts, decided 18 December 2026).",
  },
  {
    key: "first_contact",
    label: "First contact",
    fields: ["firstContactCountsSequences"],
    origin: "management",
    note: "Management decision (16 December 2026): a lead that asks for pricing and is put on a sequence has been contacted, from the moment it is put on the sequence, whether its messages are sent or still scheduled. A rep's outbound call (any length, voicemail included) or personal email counts too. Sequence messages, sent or scheduled, also count as follow-up after a quote once their date comes.",
  },
  {
    key: "same_day_contact",
    label: "Same-day contact deadline",
    fields: ["sameDayCutoff", "sameDayCutoffFrom"],
    origin: "management",
    note: "Management decision (18 December 2026): a lead that arrives during business hours before lunchtime (12:00 noon) must be contacted by the end of that business day. One that arrives at or after lunchtime is due within 24 hours: by the same time on the next business day, so a Friday 2 PM lead is due Monday 2 PM and days off don't use up its time. A lead that arrives outside business hours counts as arriving when the office next opens, so it is due by the end of that day, as before. The rule covers leads that arrived on or after the start date; earlier leads keep the old rule (due by the end of the business day they arrived), so past weeks don't change.",
  },
  {
    key: "win_rate",
    label: "Quote cohorts",
    fields: ["quoteCohortMaturityDays", "quoteAmountBasis"],
    origin: "developer_default",
    note: "90-day maturity and 'latest revision' amount are developer defaults. Review the typical time from quote to close before confirming.",
  },
  {
    key: "follow_up",
    label: "Follow-up windows and qualifying activity",
    fields: [
      "followUpMilestones",
      "followUpAnyWindowPasses",
      "followUpCountsOutboundCalls",
      "followUpCountsPersonalEmails",
      "followUpCountsConnectedInboundCalls",
      "followUpCountsManualConversations",
      "followUpCountsRevisedQuotes",
      "followUpCountsAutomatedEmails",
      "followUpPhoneOnlyFor3D",
      "followUpPhoneOnlyAfterConversation",
    ],
    origin: "developer_default",
    note: "The specification says 'within two business days', 'around day 7' and 'around day 14'. The exact windows (days 5–9 and 12–16) are developer defaults. Management decisions (December 2026): a revised quote counts as follow-up; emails count, automated ones (such as sequences, including the messages in a lead's Sequence History) included; but a 3-D builder quote, or a quote whose customer has already had a phone conversation, needs a phone call: emails and revised quotes don't count for it. 16 December 2026: a quote passes when any one of the windows has a follow-up; it doesn't need all three.",
  },
  {
    key: "engagement",
    label: "Talk after quote",
    fields: ["engagementWindowDays", "talkAfterQuoteMinSeconds"],
    origin: "developer_default",
    note: "14 days is from the specification. Management decision (16 December 2026): this category is talk after quote. A connected call longer than 60 seconds (either direction), a customer email reply or a logged conversation within the window counts; shorter calls don't. 17 December 2026: no longer part of the score (Action items done took its place); still shown as a supporting figure.",
  },
  {
    key: "action_items",
    label: "Action items done",
    fields: [],
    origin: "management",
    note: "Management decisions: this score category replaced talk after quote (17 December 2026); its target is set under Scorecard & targets. 18 December 2026: it shows how much of each salesperson's Action Center list for the selected dates is done, as it stands now. The list is every item due in those dates, plus overdue items from before that were still open when they began (or were added during them), so an overdue item counts in every period it sat on the list. Open items count straight away as not done yet, whether their deadline has passed or not. Done means proven by the data (Verified Complete), or explained by the salesperson and approved by a manager; an explanation still waiting for review doesn't count yet. An item done late still counts once it is done. A postponed item counts on its new date. Items that are no longer needed (the record was closed in Salesforce, the next follow-up window replaced it, or the record or salesperson left the data) are left out; an item that came off the list for being too old counts as not done. An empty list gives no figure. The Action Center's records begin on the date under Action Center thresholds (\"Daily checklist starts from\"), so earlier periods have no figure.",
  },
  {
    key: "after_hours_missed_calls",
    label: "Missed calls outside office hours",
    fields: ["ignoreAfterHoursMissedCalls"],
    origin: "management",
    note: "Management decision (December 2026): inbound calls missed or sent to voicemail outside the work days and hours under Business calendar don't count against the team. The Action Center still lists them until someone calls back.",
  },
  {
    key: "talk_before_quote",
    label: "Talk before quote",
    fields: [
      "talkBeforeQuoteCountsOutboundCalls",
      "talkBeforeQuoteCountsAnsweredInboundCalls",
      "talkBeforeQuoteCountsRepEmails",
      "talkBeforeQuoteOncePerCustomer",
      "talkBeforeQuoteRepOnly",
      "talkBeforeQuoteMinSeconds",
      "meaningfulCallSeconds",
    ],
    origin: "management",
    note: "The specification asked for calls longer than 60 seconds. Management decision (16 December 2026): any logged outbound call before the quote counts, whatever its length (it may have reached voicemail), as does an answered inbound call; a personal email from the rep counts too, except on a 3-D builder quote, which needs a call. A customer with several quotes (the same lead, contact or account) counts once. A connected call longer than the length below always counts, and is the phone conversation after which follow-up must be by phone. Management decision (18 December 2026): only the quote rep's own calls, emails and logged conversations count; someone else's, even on the same customer or account, doesn't.",
  },
  {
    key: "status",
    label: "Status colors, baselines and sample sizes",
    fields: ["amberBandPercent", "baselineDays", "suggestedImprovementPercent", "minSampleSize", "minDealsForAverage"],
    origin: "developer_default",
    note: "90-day baseline is from the specification. Amber band (10%), suggested improvement (+10%), minimum sample size (10) and minimum deals for an average (3) are developer defaults.",
  },
  {
    key: "leaderboard_visibility",
    label: "Leaderboards visible to representatives",
    fields: ["repVisibleLeaderboards"],
    origin: "developer_default",
    note: "Reps can see the volume leaderboards by default. Management decides which others are 'approved'.",
  },
  {
    key: "action_center",
    label: "Action Center thresholds",
    fields: [
      "actionLeadLookbackDays",
      "actionQuoteLookbackDays",
      "highValueQuoteAmount",
      "staleActivityDays",
      "missedCallLookbackDays",
      "actionIgnoreLeadStatuses",
      "actionChecklistStart",
      "actionChecklistDays",
    ],
    origin: "developer_default",
    note: "High-value threshold ($50,000), stale after 7 days, look-back windows and the list of lead statuses to ignore are developer defaults. The status list must match your Salesforce picklist values.",
  },
];
