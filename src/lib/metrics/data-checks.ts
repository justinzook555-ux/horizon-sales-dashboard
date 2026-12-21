import type { Activity } from "@/lib/domain/types";
import { businessDaysInKeys, dateKeyInTz } from "@/lib/time/calendar";
import { formatKeySpan, type DateRange } from "@/lib/time/ranges";
import { contactTimeFor, isFirstContactActivity, isFromSequence, engagementType } from "./classify";
import { computeCalls } from "./calls";
import { cohortRange, type CohortRange } from "./cohort";
import { inRange, type Scope } from "./common";
import type { MetricContext } from "./context";
import { computeEngagement } from "./engagement";
import { computeFollowUp, followUpEvents } from "./follow-up";
import { computeSpeedToContact } from "./speed-to-contact";

/**
 * Data checks: evidence for whether the activity-based metrics (first
 * contact, follow-up, engagement, talk before quote) can be trusted before
 * they count toward anyone's score. Everything here is counted from the
 * synced records; nothing is assumed.
 */

export type CheckLevel = "ok" | "warning" | "problem" | "info";

export interface DataCheck {
  key: string;
  title: string;
  level: CheckLevel;
  finding: string;
  /** What it means for the scorecard, and what to do. */
  advice: string | null;
  figures: { label: string; value: string }[];
}

export interface FunnelStep {
  label: string;
  count: number;
}

export interface DataChecks {
  range: DateRange;
  checks: DataCheck[];
  /** linked: attached in Salesforce; byPhone: calls with nothing attached, matched by their number. */
  activityByKind: { kind: string; total: number; linked: number; byPhone: number }[];
  leadFunnel: FunnelStep[];
  followUpFunnel: FunnelStep[];
  followUpCohort: string;
  engagementFunnel: FunnelStep[];
  engagementCohort: string;
}

const KIND_LABEL: Record<string, string> = {
  call_outbound: "Outbound calls",
  call_inbound: "Inbound calls",
  email_outbound: "Emails sent by reps",
  email_inbound: "Emails from customers",
  conversation: "Logged conversations",
  other: "Other activity",
};

const pct = (n: number, d: number) => (d > 0 ? `${((n / d) * 100).toFixed(1)}%` : "—");
const int = (n: number) => n.toLocaleString("en-US");

function kindOf(a: Activity): keyof typeof KIND_LABEL {
  if (a.kind === "call") return a.direction === "inbound" ? "call_inbound" : "call_outbound";
  return a.kind in KIND_LABEL ? (a.kind as keyof typeof KIND_LABEL) : "other";
}

/**
 * Which quotes a funnel judged, by the dates their first quote was sent, and
 * what was left out, e.g. "Judged: 231 quotes first sent Nov 16 – Nov 28.
 * 239 newer quotes are still open and not counted."
 */
function cohortNote(
  judged: { firstQuoteAt: Date }[],
  open: number,
  nothingDue: number,
  cohort: CohortRange,
  tz: string,
  revisionsCount: boolean,
): string {
  const parts: string[] = [];
  if (judged.length) {
    const keys = judged.map((r) => dateKeyInTz(r.firstQuoteAt, tz)).sort();
    parts.push(`Judged: ${int(judged.length)} ${judged.length === 1 ? "quote" : "quotes"} first sent ${formatKeySpan(keys[0], keys[keys.length - 1])}.`);
  } else {
    parts.push(`No quotes judged${cohort.lagged ? ` (looked at quotes sent ${formatKeySpan(cohort.range.startKey, cohort.range.endKey)})` : ""}.`);
  }
  if (cohort.lagged && judged.length) parts.push("The selected period is too recent to judge, so earlier quotes are used.");
  if (open) parts.push(`${int(open)} newer ${open === 1 ? "quote is" : "quotes are"} still open and not counted.`);
  if (nothingDue) parts.push(`${int(nothingDue)} closed before any follow-up was due.`);
  parts.push(`Each opportunity counts once, from its first quote${revisionsCount ? "; a revised quote counts as follow-up" : ""}.`);
  return parts.join(" ");
}

const isLinked = (a: Activity) => !!(a.leadId || a.opportunityId || a.contactId || a.accountId);

export function computeDataChecks(ctx: MetricContext, range: DateRange): DataChecks {
  const repIds = ctx.reps.map((r) => r.id);
  const onRoster = new Set(repIds);
  const scope: Scope = { repIds, productLine: null };
  const asOfMs = ctx.asOf.getTime();

  // ---- What was imported -------------------------------------------------
  const acts = ctx.dataset.activities.filter((a) => onRoster.has(a.ownerId) && inRange(a.occurredAt, range));
  const genuine = acts.filter((a) => !a.isAutomated && !a.isAdministrative);
  const byKind = new Map<string, { total: number; linked: number; byPhone: number }>();
  for (const k of Object.keys(KIND_LABEL)) byKind.set(k, { total: 0, linked: 0, byPhone: 0 });
  for (const a of genuine) {
    const e = byKind.get(kindOf(a))!;
    e.total++;
    if (isLinked(a)) e.linked++;
    else if (ctx.phoneLinks(a).length) e.byPhone++;
  }
  const phonesLoaded = ctx.dataset.leads.some((l) => (l.phones?.length ?? 0) > 0);
  const emails = (byKind.get("email_outbound")?.total ?? 0) + (byKind.get("email_inbound")?.total ?? 0);
  const outbound = byKind.get("call_outbound")!;
  const automated = acts.filter((a) => a.isAutomated).length;
  const administrative = acts.filter((a) => a.isAdministrative).length;
  const future = ctx.dataset.activities.filter((a) => a.occurredAt.getTime() > asOfMs + 60 * 60 * 1000).length;

  // ---- New leads ---------------------------------------------------------
  const speed = computeSpeedToContact(ctx, scope, range);
  const leadRows = speed.rows;
  let withAnyActivity = 0;
  let withContactActivity = 0;
  let onlyBeforeCreation = 0;
  let contactByOtherUser = 0;
  let leadsOnSequence = 0;
  for (const row of leadRows) {
    const lead = ctx.leadById.get(row.leadId);
    if (!lead) continue;
    const linked = ctx.activitiesFor(ctx.leadRelationKeys(lead)).filter((a) => a.occurredAt.getTime() <= asOfMs);
    if (linked.length) withAnyActivity++;
    const after = linked.filter((a) => a.occurredAt.getTime() >= lead.createdAt.getTime());
    if (linked.length && !after.length) onlyBeforeCreation++;
    const contact = linked.filter((a) => isFirstContactActivity(a, ctx.rules) && contactTimeFor(a, lead.createdAt, ctx.cal.timezone) !== null);
    if (contact.length) withContactActivity++;
    if (linked.some((a) => isFromSequence(a) && contactTimeFor(a, lead.createdAt, ctx.cal.timezone) !== null)) leadsOnSequence++;
    if (contact.length && contact.every((a) => a.ownerId !== lead.ownerId)) contactByOtherUser++;
  }
  const leadsJudged = leadRows.filter((r) => r.status !== "pending").length;
  const startKey = range.startKey;
  const endKey = dateKeyInTz(new Date(Math.min(range.end.getTime(), asOfMs)), ctx.cal.timezone);
  const workDays = Math.max(1, businessDaysInKeys(startKey, endKey, ctx.cal));
  const leadsPerDay = leadRows.length / workDays;
  const calls = computeCalls(ctx, scope, range);
  const outboundPerDay = calls.coverage.unavailable ? null : calls.outbound / Math.max(1, calls.businessDays);

  // ---- Quote funnels ------------------------------------------------------
  // Every step of a funnel counts the SAME quotes: those whose windows have
  // all closed ("judged"), one per opportunity, dated by when its first quote
  // was sent. Newer quotes are reported separately and never counted in a
  // step, so no step can be more than the quotes judged.
  const quotedById = new Map(ctx.quotedOpps.map((q) => [q.opp.id, q]));
  const fuCohort = cohortRange(ctx, range, "follow_up");
  const fu = computeFollowUp(ctx, scope, fuCohort.range);
  const fuJudged = fu.rows.filter((r) => r.passed !== null);
  const fuOpen = fu.rows.filter((r) => r.milestones.some((m) => !m.final)).length;
  const fuNothingDue = fu.rows.length - fuJudged.length - fuOpen;
  let fuAnyFollowUp = 0;
  let fuNoActivity = 0;
  // Which follow-ups earned the credit: sequences and other automated emails, or something else.
  const actById = new Map(ctx.dataset.activities.map((a) => [a.id, a]));
  const isAutomatedEmail = (id: string) => {
    const a = actById.get(id);
    return Boolean(a && a.isAutomated && a.kind === "email_outbound");
  };
  let fuBySequence = 0;
  let fuOnlySequence = 0;
  for (const row of fuJudged) {
    const q = quotedById.get(row.opportunityId);
    if (!q) continue;
    const t0 = q.firstQuoteAt.getTime();
    const after = (t: number) => t > t0 && t <= asOfMs;
    const events = followUpEvents(ctx, q);
    if (events.some((e) => after(e.occurredAt.getTime()))) fuAnyFollowUp++;
    if (!ctx.activitiesFor(q.relationKeys).some((a) => after(a.occurredAt.getTime()))) fuNoActivity++;
    const credited = row.milestones
      .filter((m) => m.status === "completed" && m.activityAt)
      .map((m) => events.find((e) => e.occurredAt.getTime() === m.activityAt!.getTime()))
      .filter((e): e is (typeof events)[number] => e !== undefined);
    if (credited.some((e) => isAutomatedEmail(e.id))) {
      fuBySequence++;
      if (credited.every((e) => isAutomatedEmail(e.id))) fuOnlySequence++;
    }
  }
  const automatedEmailsSent = acts.filter((a) => a.isAutomated && a.kind === "email_outbound").length;
  const sequenceMessages = acts.filter((a) => isFromSequence(a) && a.kind === "email_outbound" && a.occurredAt.getTime() <= asOfMs).length;
  const fuMetMilestone = (i: number) => fuJudged.filter((r) => r.milestones[i]?.status === "completed").length;

  const engCohort = cohortRange(ctx, range, "engagement");
  const eng = computeEngagement(ctx, scope, engCohort.range);
  const engJudged = eng.rows.filter((r) => r.windowClosed);
  let engAnyCall = 0;
  let engAnyTwoWay = 0;
  for (const row of engJudged) {
    const q = quotedById.get(row.opportunityId);
    if (!q) continue;
    const t0 = q.firstQuoteAt.getTime();
    const after = ctx.activitiesFor(q.relationKeys).filter((a) => a.occurredAt.getTime() > t0 && a.occurredAt.getTime() <= asOfMs);
    if (after.some((a) => a.kind === "call")) engAnyCall++;
    if (after.some((a) => engagementType(a, ctx.rules) !== null)) engAnyTwoWay++;
  }

  // ---- Verdicts -----------------------------------------------------------
  const checks: DataCheck[] = [];
  checks.push({
    key: "emails",
    title: "Emails imported",
    level: emails === 0 ? "problem" : "ok",
    finding:
      emails === 0
        ? "No emails have been imported for this period. Only calls can count as first contact, follow-up or talk after quote."
        : `${int(emails)} emails imported (${int(byKind.get("email_outbound")!.total)} sent by reps, ${int(byKind.get("email_inbound")!.total)} from customers).`,
    advice:
      emails === 0
        ? "Leads and quotes handled by email show no recorded contact, which pushes first contact, follow-up and talk after quote down. Set up the Emails section under Connections & data, or keep those metrics switched off until it is."
        : null,
    figures: [{ label: "Emails", value: int(emails) }],
  });

  const unlinked = outbound.total - outbound.linked - outbound.byPhone;
  const linkedAll = outbound.linked + outbound.byPhone;
  checks.push({
    key: "linking",
    title: "Calls linked to a customer record",
    level: outbound.total === 0 ? "warning" : unlinked / outbound.total > 0.25 ? "problem" : unlinked / outbound.total > 0.1 ? "warning" : "ok",
    finding:
      outbound.total === 0
        ? "No outbound calls were imported for this period."
        : `${pct(linkedAll, outbound.total)} of outbound calls are linked to a customer: ${int(outbound.linked)} attached in Salesforce and ${int(outbound.byPhone)} matched by the number dialed. ${int(unlinked)} ${unlinked === 1 ? "is" : "are"} still not linked to anything.`,
    advice:
      outbound.total > 0 && !phonesLoaded
        ? "Matching calls by phone number starts once its one-time database update has been run and the next syncs have read the phone numbers."
        : outbound.total > 0 && unlinked / outbound.total > 0.1
          ? "A call with no record attached, whose number isn't on exactly one lead or customer, can't count toward any lead or quote. Check that RingCentral logs calls against the matching Salesforce record, and that leads have their phone number filled in."
          : null,
    figures: [
      { label: "Outbound calls", value: int(outbound.total) },
      { label: "Attached in Salesforce", value: int(outbound.linked) },
      { label: "Matched by phone number", value: int(outbound.byPhone) },
      { label: "Not linked", value: int(unlinked) },
    ],
  });

  checks.push({
    key: "lead_activity",
    title: "New leads with any logged activity",
    level: leadRows.length === 0 ? "info" : withAnyActivity / leadRows.length < 0.5 ? "problem" : withAnyActivity / leadRows.length < 0.8 ? "warning" : "ok",
    finding:
      leadRows.length === 0
        ? "No new leads in this period (within call coverage)."
        : `${pct(withAnyActivity, leadRows.length)} of ${int(leadRows.length)} new leads have any activity linked to them at all; ${pct(withContactActivity, leadRows.length)} have a rep call or email after they arrived.`,
    advice:
      leadRows.length > 0 && withAnyActivity / leadRows.length < 0.8
        ? "Leads with nothing linked can only show as \"no recorded contact\". Either nobody has contacted them yet, or the contact happened by email or phone that wasn't logged, or was logged against another record."
        : null,
    figures: [
      { label: "New leads", value: int(leadRows.length) },
      { label: "Any activity", value: int(withAnyActivity) },
      { label: "Rep call or email", value: int(withContactActivity) },
      { label: "Contacted on time", value: int(speed.sameDay) },
    ],
  });

  checks.push({
    key: "capacity",
    title: "New leads compared with outbound calls",
    level: outboundPerDay === null ? "info" : outboundPerDay < leadsPerDay ? "warning" : "ok",
    finding:
      outboundPerDay === null
        ? "No call data for this period."
        : `About ${leadsPerDay.toFixed(0)} new leads per working day and ${outboundPerDay.toFixed(0)} outbound calls per working day across the team.`,
    advice:
      outboundPerDay !== null && outboundPerDay < leadsPerDay
        ? "There are fewer outbound calls than new leads, so a same-day contact target can't be met by calls alone. Confirm whether every lead type is meant to get a call (some may be handled by email or be web form noise)."
        : null,
    figures: [
      { label: "Leads per day", value: leadsPerDay.toFixed(1) },
      { label: "Outbound calls per day", value: outboundPerDay === null ? "—" : outboundPerDay.toFixed(1) },
    ],
  });

  checks.push({
    key: "ownership",
    title: "Record ownership",
    level: "info",
    finding: ctx.rules.customerActivityByAnyUser
      ? `Activity by any user counts toward a lead's owner. ${int(contactByOtherUser)} leads were contacted only by someone other than their owner.`
      : `Only the owner's own activity counts. ${int(contactByOtherUser)} leads were contacted only by someone else, so they show as having no recorded contact.`,
    advice: null,
    figures: [{ label: "Records owned by people outside the roster (left out)", value: int(ctx.dataQuality.recordsOwnedByNonRoster) }],
  });

  checks.push({
    key: "timestamps",
    title: "Timestamps",
    level: future > 0 || onlyBeforeCreation / Math.max(1, leadRows.length) > 0.1 ? "warning" : "ok",
    finding: `${int(onlyBeforeCreation)} new leads only have activity dated before the lead was created; ${int(future)} activities are dated in the future.`,
    advice:
      onlyBeforeCreation / Math.max(1, leadRows.length) > 0.1
        ? "Activity before a lead exists usually means a returning customer or a lead created after the first call. Such leads show as having no recorded contact."
        : null,
    figures: [],
  });

  checks.push({
    key: "call_logging",
    title: "Call logging",
    level: ctx.dataQuality.callsWithUnknownResult > calls.total * 0.1 ? "warning" : "ok",
    finding: `${int(calls.total)} calls in this period. ${int(ctx.dataQuality.callsWithUnknownResult)} calls (all time) have a result that isn't mapped; ${int(ctx.dataQuality.callsWithoutDuration)} have no duration; ${int(ctx.dataQuality.duplicateCallsRemoved)} duplicate call logs were removed, ${int(ctx.dataQuality.routedCallLegsRemoved)} call legs answered on another phone were not counted; ${int(ctx.dataQuality.ambiguousCallCopies)} calls have more than one log for one person (one call logged twice or separate calls: figures they affect are provisional); and ${int(ctx.dataQuality.callsWithConflictingLinks)} calls have logs naming different records.`,
    advice:
      ctx.dataQuality.callsWithUnknownResult > calls.total * 0.1
        ? "Calls with an unmapped result can't count as connected, which lowers talk before and after quote and talk time. Map the remaining call results under Connections & data."
        : null,
    figures: [],
  });

  checks.push({
    key: "quote_follow_up",
    title: "Quotes with nothing logged after them",
    level: fuJudged.length === 0 ? "info" : fuNoActivity / fuJudged.length > 0.5 ? "problem" : fuNoActivity / fuJudged.length > 0.25 ? "warning" : "ok",
    finding:
      fuJudged.length === 0
        ? "No quotes have had all their follow-up windows close in this period yet."
        : `${int(fuNoActivity)} of ${int(fuJudged.length)} judged quotes (${pct(fuNoActivity, fuJudged.length)}) have no call, email or task logged after the quote, by anyone, on the opportunity, its contact, account or original lead. ${int(fuJudged.length - fuAnyFollowUp - fuNoActivity)} more have activity that doesn't count as follow-up under the rules (for example, an automated email, someone else's activity, or an email where a phone call is required).`,
    advice:
      fuJudged.length > 0 && fuNoActivity / fuJudged.length > 0.25
        ? "Spot-check a few of these opportunities in Salesforce: if the rep did call or email, the activity is missing or logged against a different record, and follow-up compliance is understated."
        : null,
    figures: [
      { label: "Judged quotes", value: int(fuJudged.length) },
      { label: "Nothing logged after the quote", value: int(fuNoActivity) },
      { label: "Follow-up that counts", value: int(fuAnyFollowUp) },
    ],
  });

  const sequencesCount = ctx.rules.followUpCountsAutomatedEmails;
  const sequencesContact = ctx.rules.firstContactCountsSequences;
  const sequenceText =
    sequenceMessages === 0
      ? leadsOnSequence > 0
        ? `No sequence messages to leads that became opportunities were due in this period; ${int(leadsOnSequence)} of ${int(leadRows.length)} new leads were put on a sequence${sequencesContact ? ", which counts as first contact" : " (that doesn't count as first contact under the current rules)"}.`
        : "No sequence messages (a lead's Sequence History) were imported for this period."
      : `${int(sequenceMessages)} sequence messages to leads that became opportunities (a lead's Sequence History) were due in this period${leadRows.length > 0 ? `; ${int(leadsOnSequence)} of ${int(leadRows.length)} new leads were put on a sequence${sequencesContact ? ", which counts as first contact" : " (that doesn't count as first contact under the current rules)"}` : ""}.`;
  const followUpText = !sequencesCount
    ? "Automated emails don't count as follow-up under the current rules."
    : automatedEmailsSent === 0
      ? "No automated emails were imported, so none can count as follow-up."
      : `Automated emails, sequence messages included, count as follow-up except on 3-D quotes and after a phone conversation where those rules are on: they earned the credit on ${int(fuBySequence)} of ${int(fuJudged.length)} judged quotes${fuOnlySequence ? `, and were the only follow-up on ${int(fuOnlySequence)}` : ""}.`;
  checks.push({
    key: "sequences",
    title: "Sequences and other automated emails",
    level: !sequencesCount && !sequencesContact ? "info" : sequenceMessages === 0 && leadsOnSequence === 0 ? "warning" : "ok",
    finding: `${sequenceText} ${followUpText}`,
    advice:
      sequenceMessages === 0 && leadsOnSequence === 0 && (sequencesCount || sequencesContact)
        ? "Sequence messages are read from each lead's Sequence History once Connections & data → Sequences is filled in and ticked Verified; then press Sync now. If the latest sync message says Sequence History could not be read, check the field names there."
        : null,
    figures: [
      { label: "Sequence messages due (opportunities)", value: int(sequenceMessages) },
      { label: "New leads put on one", value: int(leadsOnSequence) },
      { label: "Automated emails sent", value: int(automatedEmailsSent) },
      { label: "Quotes credited by one", value: int(fuBySequence) },
    ],
  });

  checks.push({
    key: "classification",
    title: "Activity left out on purpose",
    level: "info",
    finding: `${int(automated)} automated or marketing activities and ${int(administrative)} administrative tasks were left out of talk after quote and call figures, and of first contact apart from sequence messages${sequencesContact ? "" : " (switched off)"}, as the rules require.${sequencesCount ? " Automated emails such as sequences still count as follow-up." : ""}`,
    advice: null,
    figures: [],
  });

  const leadFunnel: FunnelStep[] = [
    { label: "New leads", count: leadRows.length },
    { label: "Outcome known (deadline passed or contacted)", count: leadsJudged },
    { label: "Any linked activity", count: withAnyActivity },
    { label: "Rep call or email after arrival", count: withContactActivity },
    { label: "Contacted on time", count: speed.sameDay },
  ];
  const followUpFunnel: FunnelStep[] = [
    { label: "Quotes judged (every follow-up window closed)", count: fuJudged.length },
    { label: "Any follow-up that counts, after the quote", count: fuAnyFollowUp },
    { label: `Met at least one window${ctx.rules.followUpAnyWindowPasses ? " (passes follow-up)" : ""}`, count: fu.anyMilestone.num },
    ...fu.milestones.map((m, i) => ({ label: `Met "${m.label.toLowerCase()}"`, count: fuMetMilestone(i) })),
    { label: `Met every window${ctx.rules.followUpAnyWindowPasses ? "" : " (passes follow-up)"}`, count: fu.allMilestones.num },
  ];
  const engagementFunnel: FunnelStep[] = [
    { label: `Quotes judged (${ctx.rules.engagementWindowDays}-day window closed)`, count: engJudged.length },
    { label: "Any call after the quote (by anyone)", count: engAnyCall },
    { label: "A conversation after the quote, at any time (by anyone)", count: engAnyTwoWay },
    { label: `Talked within ${ctx.rules.engagementWindowDays} days (passes)`, count: eng.rate.num },
  ];

  return {
    range,
    checks,
    activityByKind: [...byKind.entries()].map(([k, v]) => ({ kind: KIND_LABEL[k], ...v })),
    leadFunnel,
    followUpFunnel,
    followUpCohort: cohortNote(fuJudged, fuOpen, fuNothingDue, fuCohort, ctx.cal.timezone, ctx.rules.followUpCountsRevisedQuotes),
    engagementFunnel,
    engagementCohort: cohortNote(engJudged, eng.rows.length - engJudged.length, 0, engCohort, ctx.cal.timezone, false),
  };
}
