import "server-only";
import { KPI_LABELS, KPI_ORDER, type KpiKey } from "@/lib/config/metrics";
import { canCompareReps, canViewRep, visibleRepIds, type Viewer } from "@/lib/auth/permissions";
import { salesforceRecordUrl } from "@/lib/env";
import { NA, dateOnly, dateTime, hours, minutes, money, num, num1, pct, seconds } from "@/lib/format";
import { callsInScope, computeCalls } from "@/lib/metrics/calls";
import { CALL_LOGS_UNCLEAR_NOTE } from "@/lib/metrics/context";
import { returnCallTask } from "@/lib/metrics/checklist";
import { cohortMaturityDays, cohortRange, lastMatureKey } from "@/lib/metrics/cohort";
import { CALL_LOG_READINGS, type Scope } from "@/lib/metrics/common";
import { computeEngagement } from "@/lib/metrics/engagement";
import { computeFollowUp, type PhoneOnly } from "@/lib/metrics/follow-up";
import { buildKpiCard, type KpiCardData } from "@/lib/metrics/kpis";
import { computeSales } from "@/lib/metrics/sales";
import { computeSpeedToContact, type ContactStatus } from "@/lib/metrics/speed-to-contact";
import { computeTalkBeforeQuote } from "@/lib/metrics/talk-before-quote";
import { computeWinRate, countQuotesSent } from "@/lib/metrics/win-rate";
import { formatPhone } from "@/lib/phone";
import { formatKeySpan, rangeFromKeys, trendBuckets, type DateRange } from "@/lib/time/ranges";
import { addDaysToKey, dateKeyInTz } from "@/lib/time/calendar";
import type { PageFrame } from "./dashboard";
import { parseFilterState, resolveFilters, type SearchParams } from "./filters";
import { loadWorld, type World } from "./world";

/**
 * Drill-down for one KPI: how it is defined, the per-rep breakdown, a
 * longer trend, and the underlying records (with Salesforce links).
 * Values are formatted here so the page stays a plain renderer.
 */

/** Why a quote needs a phone call for follow-up, in a few words. */
export function phoneOnlyText(p: PhoneOnly, tz: string): string {
  return p.reason === "3d" ? "Yes: 3-D quote" : `Yes: talked by phone ${dateOnly(p.since, tz)}`;
}

export interface Cell {
  text: string;
  href?: string | null;
  muted?: boolean;
  tone?: "good" | "bad" | "warn" | null;
  /** What the column sorts by when it differs from the text (a date's time, an amount). */
  sort?: number | string | null;
}

export interface SimpleTable {
  columns: { key: string; label: string; numeric?: boolean }[];
  rows: { id: string; cells: Record<string, Cell> }[];
  total?: { cells: Record<string, Cell> } | null;
}

export interface MetricDetail {
  frame: PageFrame;
  key: KpiKey;
  card: KpiCardData;
  definition: string[];
  breakdown: SimpleTable;
  breakdownNote: string | null;
  /**
   * What the "*" after a rep's name in the breakdown means, in words that stand on their own (an export
   * has no "see above"); null when no rep's row is marked.
   */
  breakdownStarNote: string | null;
  /** The same for a customer's row in the records: what its "*" means, on its own; null when no row is marked. */
  recordsStarNote: string | null;
  trend: { label: string; value: number | null }[];
  trendTitle: string;
  records: SimpleTable | null;
  recordsTitle: string;
  recordsNote: string | null;
  recordCount: number;
  recordsTruncated: boolean;
  canCompare: boolean;
  /** Whether the records can be narrowed to misses, and whether they are. */
  missFilter: { available: boolean; on: boolean; label: string };
  /**
   * The records follow the selected dates. Where the score judges older
   * quotes (follow-up, win rate), this switches to the quotes it judged.
   */
  judgedToggle: { available: boolean; on: boolean; label: string };
  /** A second table under the records (calls by day). */
  secondary: { title: string; table: SimpleTable } | null;
}

export interface MetricDetailOptions {
  /** Quotes created: list quotes first sent in the selected dates, not the older judged batch. */
  uncohorted?: boolean;
  /** Show only the records that need attention (late contact, missed follow-up, open quote, unreturned call, no conversation). */
  onlyMissed?: boolean;
  /** List the older quotes the score judged instead of the selected dates (follow-up, win rate). */
  judged?: boolean;
}

const MAX_RECORDS = 300;

export function isKpiKey(v: string): v is KpiKey {
  return (KPI_ORDER as string[]).includes(v);
}

const c = (text: string, extra: Partial<Cell> = {}): Cell => ({ text, muted: text === NA || text === "—", ...extra });
/** A date cell that sorts by time. */
const cAt = (d: Date | null, fmt: (d: Date) => string, extra: Partial<Cell> = {}): Cell => (d ? c(fmt(d), { sort: d.getTime(), ...extra }) : c("—", { sort: null, ...extra }));
/** A money cell that sorts by amount. */
const cMoney = (v: number | null): Cell => c(money(v), { sort: v });

function frameOf(w: World, viewer: Viewer, filters: PageFrame["filters"]): PageFrame {
  return {
    viewer,
    filters,
    isDemo: w.isDemo,
    sync: w.sync,
    reps: w.ctx.reps.filter((r) => canViewRep(viewer, r.id)).map((r) => ({ id: r.id, name: r.name, productLines: r.productLines })),
    salesSource: w.ctx.dataset.salesSource,
    asOf: w.asOf,
    timezone: w.rules.timezone,
    callDataFrom: w.rules.callDataAvailableFrom,
    figuresAt: w.figuresAt?.toISOString() ?? null,
    figuresBehind: w.figuresBehind,
  };
}

function definitionFor(key: KpiKey, w: World): string[] {
  const r = w.rules;
  switch (key) {
    case "win_rate":
      return [
        "Won quoted opportunities ÷ quoted opportunities, counted by the date of each opportunity's first quote (its cohort).",
        "Revisions of a quote on the same opportunity count once. The dollar rate uses each opportunity's latest quote amount.",
        `Quotes are judged once they are ${r.quoteCohortMaturityDays} days old; newer quotes are shown separately as "too recent to judge" so they don't drag the rate down.`,
      ];
    case "speed_to_contact":
      return [
        `Time from lead creation to the first outbound call (any result or length) or personal outbound email${r.firstContactCountsSequences ? ", or to the lead being put on a sequence (its Sequence History, messages sent or scheduled)" : ""}, in business hours.`,
        `Business hours: ${r.dayStart}–${r.dayEnd} (${r.timezone.replace("_", " ")}), ${weekdays(r.workDays)}, excluding company holidays.`,
        `Deadline: a lead that arrives during business hours before ${r.sameDayCutoff} is due by the end of that business day; at or after ${r.sameDayCutoff}, by the same time the next business day (a Friday afternoon lead is due Monday at the same time). A lead that arrives after hours is due by the end of the next business day. Leads from before ${r.sameDayCutoffFrom} were due by the end of the business day they arrived.`,
        r.firstContactCountsSequences ? "Other automated emails and administrative activity never count as contact." : "Automated emails, sequence messages and administrative activity never count as contact.",
      ];
    case "follow_up":
      return [
        `Each quote has ${r.followUpMilestones.length} follow-up windows: ${r.followUpMilestones.map((m) => `${m.label.toLowerCase()} (${m.basis === "business_days" ? "business" : "calendar"} days ${m.startOffset}–${m.endOffset})`).join(", ")}.`,
        "One activity can only satisfy one milestone. Windows that came due after the quote was already won or lost are not counted.",
        ...(r.followUpCountsAutomatedEmails
          ? ["Sequence messages (a lead's Sequence History), sent or scheduled, count on their date like other automated emails, except where a phone call is needed (3-D quotes, and after a phone conversation). There any outbound call counts, voicemail included."]
          : []),
        r.followUpAnyWindowPasses
          ? "A quote passes when any one applicable window has a follow-up. It is judged once all its windows have closed, so recent quotes aren't counted early."
          : "A quote passes only when every applicable window was met. Windows still open are left out until they close.",
      ];
    case "engagement":
      return [
        `A quote passes if, within ${r.engagementWindowDays} days of being sent, the customer had a real conversation with the rep: a connected call longer than ${r.talkAfterQuoteMinSeconds} seconds (either side dialing), a customer email reply, or a logged conversation.`,
        "Short calls, unanswered calls, voicemails and automated emails don't count. Quotes are judged once their window has closed.",
        "The historical benchmark counted any logged call; that call-only measure is shown alongside for comparison.",
      ];
    case "talk_before_quote":
      return [
        `A customer counts if, before their first quote was sent, the rep ${[
          r.talkBeforeQuoteCountsOutboundCalls ? "made any outbound call (any length, voicemail included)" : null,
          r.talkBeforeQuoteCountsAnsweredInboundCalls ? "answered an inbound call" : null,
          `had a connected call longer than ${r.talkBeforeQuoteMinSeconds} seconds or a logged conversation`,
          r.talkBeforeQuoteCountsRepEmails ? "sent them a personal email (not on 3-D builder quotes, which need a call)" : null,
        ]
          .filter(Boolean)
          .join(", or ")}. Automated emails don't count.`,
        r.talkBeforeQuoteOncePerCustomer
          ? "A customer with several quotes (the same lead, contact or account) counts once, judged by their first quote in the period."
          : "Each quoted opportunity counts separately.",
        "Activity is matched to the opportunity, its originating lead, contact or account.",
      ];
    case "sales":
      return [
        "Total sold dollars in the date range, and average deal size = total dollars ÷ unique deals.",
        "Deposits, installments and final invoices for the same order are combined into one deal, dated by its first payment.",
        "Source: QuickBooks once connected and verified; until then, Salesforce closed-won opportunities (labelled provisional).",
      ];
    case "calls":
      return [
        "RingCentral calls logged in Salesforce, de-duplicated. Per-week figures are per rep per five-day work week, using business days with call data.",
        `Talk time is the total length of connected calls. "Connected over ${r.meaningfulCallSeconds}s" counts outbound connected calls longer than that.`,
        `Call data exists from ${dateOnly(`${r.callDataAvailableFrom}T12:00:00Z`, r.timezone)}. Earlier periods show N/A, never zero.`,
      ];
  }
}

const MONTH_START = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/;
/** "Quotes sent Nov 14…" → "quotes sent Nov 14…"; month names keep their capital. */
function lowerFirst(label: string): string {
  return MONTH_START.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1);
}

const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
function weekdays(days: number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  const contiguous = sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1);
  if (contiguous && sorted.length > 2) return `${DAY_NAMES[sorted[0] - 1]} to ${DAY_NAMES[sorted[sorted.length - 1] - 1]}`;
  return sorted.map((d) => DAY_NAMES[d - 1]).join(", ");
}

const CONTACT_LABEL: Record<ContactStatus, { text: string; tone: Cell["tone"] }> = {
  same_day: { text: "On time", tone: "good" },
  next_day: { text: "Up to a business day late", tone: "warn" },
  late: { text: "Later", tone: "bad" },
  pending: { text: "Not yet due", tone: null },
  overdue: { text: "Overdue, no recorded contact", tone: "bad" },
};

export async function getMetricDetail(viewer: Viewer, key: KpiKey, sp: SearchParams, opts: MetricDetailOptions = {}): Promise<MetricDetail> {
  const w = await loadWorld();
  const filters = resolveFilters(parseFilterState(sp), w.rules, w.asOf);
  const compare = canCompareReps(viewer);
  const tz = w.rules.timezone;

  // Which reps' figures this viewer may see individually.
  const allIds = w.ctx.reps.map((r) => r.id);
  const repFilter = filters.repId && w.ctx.repById.has(filters.repId) && canViewRep(viewer, filters.repId) ? filters.repId : null;
  filters.repId = repFilter;
  const scope: Scope = { repIds: repFilter ? [repFilter] : allIds, productLine: filters.productLine };
  const card = buildKpiCard(key, w.ctx, w.targets, scope, { repId: repFilter }, filters.range, filters.previous);

  const breakdownReps = w.ctx.reps.filter(
    (r) => (compare || r.id === viewer.repId) && (!filters.productLine || r.productLines.includes(filters.productLine)),
  );
  const recordRepIds = visibleRepIds(viewer, scope.repIds);
  const recordScope: Scope = { repIds: recordRepIds, productLine: filters.productLine };
  const repName = (id: string) => w.ctx.repById.get(id)?.name ?? id;
  const oppUrl = (id: string) => salesforceRecordUrl("Opportunity", id);
  const leadUrl = (id: string) => salesforceRecordUrl("Lead", id);

  const months = trendBuckets({ ...filters.range, preset: "this_month", endKey: dateKeyInTz(w.asOf, tz) }, 12, w.rules.weekStartsOn);
  const teamScope: Scope = { repIds: allIds, productLine: filters.productLine };

  let breakdown: SimpleTable;
  let breakdownNote: string | null = card.cohortLabel ? `Judged on ${lowerFirst(card.cohortLabel)}; quotes from the selected dates are too recent.` : null;
  let trend: MetricDetail["trend"];
  let trendTitle = "Last 12 months";
  let records: SimpleTable | null = null;
  let recordsTitle = "Records";
  let recordsNote: string | null = null;
  let recordCount = 0;
  let missLabel = "";
  const onlyMissed = !!opts.onlyMissed;
  let judgedLabel = "";
  let judgedOn = false;
  // Some figure or record here could differ by how uncertain call logs are read (see MetricContext.uncertainCallIds).
  let callLogsUnclear = false;
  let secondary: MetricDetail["secondary"] = null;
  const span = formatKeySpan(filters.range.startKey, filters.range.endKey);
  const todayKey = dateKeyInTz(w.asOf, tz);

  const per = <T,>(fn: (s: Scope) => T) => ({
    reps: breakdownReps.map((r) => ({ rep: r, v: fn({ repIds: [r.id], productLine: filters.productLine }) })),
    team: fn(scope),
  });

  switch (key) {
    case "win_rate": {
      const cohort = cohortRange(w.ctx, filters.range, "win_rate");
      const range: DateRange = opts.uncohorted ? filters.range : cohort.range;
      if (opts.uncohorted) breakdownNote = null;
      const p = per((s) => ({ ...computeWinRate(w.ctx, s, range), sent: countQuotesSent(w.ctx, s, filters.range) }));
      const row = (v: ReturnType<typeof computeWinRate> & { sent: ReturnType<typeof countQuotesSent> }) => ({
        rate: c(pct(v.countRate.value)),
        dollars: c(pct(v.dollarRate.value)),
        quoted: c(num(v.mature.quoted)),
        won: c(num(v.mature.won)),
        lost: c(num(v.mature.lost)),
        open: c(num(v.mature.open)),
        recent: c(`${num(v.immature.quoted)}${v.immature.quoted ? ` (${num(v.immature.won)} won)` : ""}`),
        sent: c(`${num(v.sent.quotes)}${v.sent.revisions ? ` (${num(v.sent.revisions)} revised)` : ""}`),
      });
      breakdown = {
        columns: [
          { key: "rate", label: "Win rate (count)", numeric: true },
          { key: "dollars", label: "Win rate ($)", numeric: true },
          { key: "quoted", label: "Mature quotes", numeric: true },
          { key: "won", label: "Won", numeric: true },
          { key: "lost", label: "Lost", numeric: true },
          { key: "open", label: "Still open", numeric: true },
          { key: "recent", label: "Too recent to judge", numeric: true },
          { key: "sent", label: "Quotes sent in selected dates (incl. revisions)", numeric: true },
        ],
        rows: p.reps.map(({ rep, v }) => ({ id: rep.id, cells: { name: c(rep.name), ...row(v) } })),
        total: { cells: { name: c(repFilter ? "Selected" : "Team total"), ...row(p.team) } },
      };
      const lastMature = lastMatureKey(w.ctx, w.rules.quoteCohortMaturityDays);
      if (opts.uncohorted) {
        trend = months.map((b) => ({ label: b.label, value: computeWinRate(w.ctx, teamOr(scope, teamScope), b).all.quoted }));
        trendTitle = "Quotes created by month (revisions count once)";
      } else {
        trend = months.map((b) => ({ label: b.label, value: b.endKey <= lastMature ? computeWinRate(w.ctx, teamOr(scope, teamScope), b).countRate.value : null }));
        trendTitle = "Win rate by month quoted (only months old enough to judge)";
      }
      // The list follows the selected dates; the quotes the score judged are one click away.
      judgedOn = !opts.uncohorted && !!opts.judged && cohort.lagged;
      if (!opts.uncohorted && cohort.lagged) judgedLabel = `the quotes the score judged (${lowerFirst(cohort.range.label)})`;
      const recRange = judgedOn ? cohort.range : filters.range;
      missLabel = "Only quotes still open";
      const rr = computeWinRate(w.ctx, recordScope, recRange)
        .rows.filter((x) => !onlyMissed || (x.outcome !== "won" && x.outcome !== "lost"))
        .sort((a, b) => b.firstQuoteAt.getTime() - a.firstQuoteAt.getTime());
      recordCount = rr.length;
      recordsTitle = judgedOn ? `Quoted opportunities the score judged (${lowerFirst(cohort.range.label)})` : `Quoted opportunities first quoted ${span}`;
      records = {
        columns: [
          { key: "name", label: "Opportunity" },
          { key: "rep", label: "Rep" },
          { key: "pl", label: "Product line" },
          { key: "sent", label: "First quote" },
          { key: "amount", label: "Amount", numeric: true },
          { key: "rev", label: "Quote versions sent", numeric: true },
          { key: "outcome", label: "Outcome" },
          { key: "closed", label: "Closed" },
        ],
        rows: rr.slice(0, MAX_RECORDS).map((x) => ({
          id: x.opportunityId,
          cells: {
            name: c(x.name, { href: oppUrl(x.opportunityId) }),
            rep: c(repName(x.ownerId)),
            pl: c(x.productLine ?? "—"),
            sent: cAt(x.firstQuoteAt, (d) => dateOnly(d, tz)),
            amount: cMoney(x.amount),
            rev: c(num(x.revisions)),
            outcome: c(x.outcome === "won" ? "Won" : x.outcome === "lost" ? "Lost" : x.mature ? "Open" : "Open (too recent)", {
              tone: x.outcome === "won" ? "good" : x.outcome === "lost" ? "bad" : null,
            }),
            closed: cAt(x.closedAt, (d) => dateOnly(d, tz)),
          },
        })),
      };
      break;
    }

    case "speed_to_contact": {
      const p = per((s) => computeSpeedToContact(w.ctx, s, filters.range));
      callLogsUnclear ||= p.team.callLogsUnclear || p.reps.some((r) => r.v.callLogsUnclear);
      const row = (v: ReturnType<typeof computeSpeedToContact>) => ({
        rate: c(pct(v.sameDayRate.value)),
        median: c(hours(v.medianHours)),
        avg: c(hours(v.avgHours)),
        leads: c(num(v.leads)),
        sameDay: c(num(v.sameDay)),
        nextDay: c(num(v.nextDay)),
        late: c(num(v.late)),
        overdue: c(num(v.overdue), { tone: v.overdue ? "bad" : null }),
        pending: c(num(v.pending)),
      });
      breakdown = {
        columns: [
          { key: "rate", label: "On-time rate", numeric: true },
          { key: "median", label: "Median", numeric: true },
          { key: "avg", label: "Average", numeric: true },
          { key: "leads", label: "Leads", numeric: true },
          { key: "sameDay", label: "On time", numeric: true },
          { key: "nextDay", label: "Up to 1 day late", numeric: true },
          { key: "late", label: "Later", numeric: true },
          { key: "overdue", label: "Overdue", numeric: true },
          { key: "pending", label: "Not yet due", numeric: true },
        ],
        rows: p.reps.map(({ rep, v }) => ({ id: rep.id, cells: { name: c(`${rep.name}${v.callLogsUnclear ? " *" : ""}`), ...row(v) } })),
        total: { cells: { name: c(repFilter ? "Selected" : "Team total"), ...row(p.team) } },
      };
      if (p.team.excludedBeforeCoverage) breakdownNote = `${num(p.team.excludedBeforeCoverage)} leads created before call data existed are left out.`;
      trend = months.map((b) => ({ label: b.label, value: computeSpeedToContact(w.ctx, teamOr(scope, teamScope), b).sameDayRate.value }));
      trendTitle = "Same-day contact rate by month";
      missLabel = "Only leads not contacted on time";
      const rr = computeSpeedToContact(w.ctx, recordScope, filters.range)
        .rows.filter((x) => !onlyMissed || (x.status !== "same_day" && x.status !== "pending"))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      recordCount = rr.length;
      recordsTitle = `Leads created ${span}`;
      records = {
        columns: [
          { key: "name", label: "Lead" },
          { key: "rep", label: "Rep" },
          { key: "pl", label: "Product line" },
          { key: "created", label: "Created" },
          { key: "first", label: "First contact" },
          { key: "hrs", label: "Business hours", numeric: true },
          { key: "status", label: "Result" },
        ],
        rows: rr.slice(0, MAX_RECORDS).map((x) => ({
          id: x.leadId,
          cells: {
            name: c(`${x.name}${x.callLogsUnclear ? " *" : ""}`, { href: leadUrl(x.leadId) }),
            rep: c(repName(x.ownerId)),
            pl: c(x.productLine ?? "—"),
            created: cAt(x.createdAt, (d) => dateTime(d, tz)),
            first: cAt(x.firstContactAt, (d) => dateTime(d, tz)),
            hrs: c(x.businessHours === null ? "—" : num1(x.businessHours), { sort: x.businessHours }),
            status: c(CONTACT_LABEL[x.status].text, { tone: CONTACT_LABEL[x.status].tone }),
          },
        })),
      };
      break;
    }

    case "follow_up": {
      const range = cohortRange(w.ctx, filters.range, "follow_up").range;
      const p = per((s) => computeFollowUp(w.ctx, s, range));
      callLogsUnclear ||= p.team.callLogsUnclear || p.reps.some((r) => r.v.callLogsUnclear);
      const ms = w.rules.followUpMilestones;
      const row = (v: ReturnType<typeof computeFollowUp>) => ({
        all: c(pct(v.passed.value)),
        ...Object.fromEntries(v.milestones.map((m) => [m.key, c(`${pct(m.rate.value, 0)}`)])),
        open: c(num(v.milestones.reduce((a, m) => a + m.inProgress, 0))),
        legacy: c(pct(v.legacyCallWithin14.value)),
        quotes: c(num(v.quotes)),
      });
      breakdown = {
        columns: [
          { key: "all", label: w.rules.followUpAnyWindowPasses ? "Passed (any window)" : "Passed (every window)", numeric: true },
          ...ms.map((m) => ({ key: m.key, label: m.label, numeric: true })),
          { key: "open", label: "Windows still open", numeric: true },
          { key: "legacy", label: "Call within 14 days (historical measure)", numeric: true },
          { key: "quotes", label: "Quotes", numeric: true },
        ],
        rows: p.reps.map(({ rep, v }) => ({ id: rep.id, cells: { name: c(`${rep.name}${v.callLogsUnclear ? " *" : ""}`), ...row(v) } })),
        total: { cells: { name: c(repFilter ? "Selected" : "Team total"), ...row(p.team) } },
      };
      trend = months.map((b) => ({ label: b.label, value: computeFollowUp(w.ctx, teamOr(scope, teamScope), b).passed.value }));
      trendTitle = w.rules.followUpAnyWindowPasses ? "Quotes with a follow-up in at least one window, by month quoted" : "Quotes meeting every milestone, by month quoted";
      const cohort = cohortRange(w.ctx, filters.range, "follow_up");
      judgedOn = !!opts.judged;
      judgedLabel = `the quotes the score judged (${lowerFirst(cohort.range.label.startsWith("Quotes sent") ? cohort.range.label : `Quotes sent ${span}`)})`;
      const msLabel = new Map(ms.map((m) => [m.key, m.label]));
      const phoneCell = (x: { phoneOnly: PhoneOnly | null }) => (x.phoneOnly ? c(phoneOnlyText(x.phoneOnly, tz)) : c("—", { muted: true }));
      if (!judgedOn) {
        // Every follow-up due in the selected dates (one line per quote and window),
        // from quotes sent up to one follow-up period before them.
        missLabel = "Only missed follow-ups";
        const wide = rangeFromKeys(addDaysToKey(filters.range.startKey, -cohortMaturityDays("follow_up", w.rules)), filters.range.endKey, tz);
        const lastDay = (m: { windowEnd: Date }) => new Date(m.windowEnd.getTime() - 1);
        const due = computeFollowUp(w.ctx, recordScope, wide)
          .rows.flatMap((x) =>
            x.milestones.map((m, i) => ({ x, m, i, dueKey: dateKeyInTz(lastDay(m), tz) })).filter(
              (r) => r.m.status !== "not_applicable" && r.dueKey >= filters.range.startKey && r.dueKey <= filters.range.endKey,
            ),
          )
          .filter((r) => !onlyMissed || r.m.status === "missed")
          .sort((a, b) => b.m.windowEnd.getTime() - a.m.windowEnd.getTime());
        recordCount = due.length;
        recordsTitle = `Follow-ups due ${span}`;
        recordsNote = "One line per quote and follow-up window, newest first.";
        const sinceThen = (r: (typeof due)[number]): Cell => {
          if (r.m.status !== "missed") return c("—", { muted: true });
          const later = r.x.milestones.slice(r.i + 1);
          const laterDone = later.find((m) => m.status === "completed" && m.activityAt);
          if (laterDone) return cAt(laterDone.activityAt, (d) => `Followed up ${dateOnly(d, tz)}`, { tone: "good" });
          const earlier = r.x.milestones.slice(0, r.i).find((m) => m.status === "completed" && m.activityAt);
          if (earlier) return cAt(earlier.activityAt, (d) => `Followed up earlier, ${dateOnly(d, tz)}`);
          const open = later.find((m) => m.status === "in_progress");
          if (open) return c(`Not yet; next window open until ${dateOnly(lastDay(open), tz)}`, { tone: "warn" });
          return c("No follow-up", { tone: "bad" });
        };
        records = {
          columns: [
            { key: "name", label: "Opportunity" },
            { key: "rep", label: "Rep" },
            { key: "sent", label: "Quote sent" },
            { key: "amount", label: "Amount", numeric: true },
            { key: "window", label: "Follow-up" },
            { key: "due", label: "Due by" },
            { key: "status", label: "Status" },
            { key: "since", label: "Since then" },
            { key: "phone", label: "Phone call needed" },
          ],
          rows: due.slice(0, MAX_RECORDS).map((r) => ({
            id: `${r.x.opportunityId}:${r.m.key}`,
            cells: {
              name: c(`${r.x.name}${r.x.callLogsUnclear ? " *" : ""}`, { href: oppUrl(r.x.opportunityId) }),
              rep: c(repName(r.x.ownerId)),
              sent: cAt(r.x.firstQuoteAt, (d) => dateOnly(d, tz)),
              amount: cMoney(r.x.amount),
              window: c(msLabel.get(r.m.key) ?? r.m.key),
              due: cAt(lastDay(r.m), (d) => dateOnly(d, tz)),
              status:
                r.m.status === "completed"
                  ? cAt(r.m.activityAt, (d) => `Done ${dateOnly(d, tz)}`, { tone: "good" })
                  : r.m.status === "missed"
                    ? c("Missed", { tone: "bad" })
                    : c(r.dueKey === todayKey ? "Open, due today" : "Open", { tone: r.dueKey === todayKey ? "warn" : null }),
              since: sinceThen(r),
              phone: phoneCell(r.x),
            },
          })),
        };
        break;
      }
      missLabel = w.rules.followUpAnyWindowPasses ? "Only quotes that failed follow-up" : "Only quotes that missed a follow-up";
      const rr = computeFollowUp(w.ctx, recordScope, range)
        .rows.filter((x) => !onlyMissed || (w.rules.followUpAnyWindowPasses ? x.passed === false : x.milestones.some((m) => m.status === "missed")))
        .sort((a, b) => b.firstQuoteAt.getTime() - a.firstQuoteAt.getTime());
      recordCount = rr.length;
      recordsTitle = `Quotes the score judged (${lowerFirst(range.label.startsWith("Quotes sent") ? range.label : `Quotes sent ${span}`)})`;
      const st = (s: string): Cell =>
        s === "completed" ? c("Done", { tone: "good" }) : s === "missed" ? c("Missed", { tone: "bad" }) : s === "in_progress" ? c("Open") : c("N/A");
      records = {
        columns: [
          { key: "name", label: "Opportunity" },
          { key: "rep", label: "Rep" },
          { key: "sent", label: "Quote sent" },
          { key: "amount", label: "Amount", numeric: true },
          ...ms.map((m) => ({ key: m.key, label: m.label })),
          { key: "missedAt", label: "Missed at" },
          { key: "phone", label: "Phone call needed" },
        ],
        rows: rr.slice(0, MAX_RECORDS).map((x) => ({
          id: x.opportunityId,
          cells: {
            name: c(`${x.name}${x.callLogsUnclear ? " *" : ""}`, { href: oppUrl(x.opportunityId) }),
            rep: c(repName(x.ownerId)),
            sent: cAt(x.firstQuoteAt, (d) => dateOnly(d, tz)),
            amount: cMoney(x.amount),
            ...Object.fromEntries(x.milestones.map((m) => [m.key, st(m.status)])),
            missedAt: c(
              x.milestones
                .filter((m) => m.status === "missed")
                .map((m) => msLabel.get(m.key) ?? m.key)
                .join(", ") || "—",
              { tone: x.milestones.some((m) => m.status === "missed") ? "bad" : null },
            ),
            phone: phoneCell(x),
          },
        })),
      };
      break;
    }

    case "engagement": {
      const range = cohortRange(w.ctx, filters.range, "engagement").range;
      const p = per((s) => computeEngagement(w.ctx, s, range));
      callLogsUnclear ||= p.team.callLogsUnclear || p.reps.some((r) => r.v.callLogsUnclear);
      const row = (v: ReturnType<typeof computeEngagement>) => ({
        rate: c(pct(v.rate.value)),
        engaged: c(num(v.engaged)),
        unengaged: c(num(v.unengaged)),
        call: c(num(v.withConnectedConversation)),
        email: c(num(v.withEmailReply)),
        open: c(num(v.inProgress)),
        legacy: c(pct(v.legacyCallWithin14.value)),
      });
      breakdown = {
        columns: [
          { key: "rate", label: "Talk after quote rate", numeric: true },
          { key: "engaged", label: "Talked", numeric: true },
          { key: "unengaged", label: "No conversation", numeric: true },
          { key: "call", label: "Connected call", numeric: true },
          { key: "email", label: "Email reply", numeric: true },
          { key: "open", label: "Window still open", numeric: true },
          { key: "legacy", label: "Any call (historical measure)", numeric: true },
        ],
        rows: p.reps.map(({ rep, v }) => ({ id: rep.id, cells: { name: c(`${rep.name}${v.callLogsUnclear ? " *" : ""}`), ...row(v) } })),
        total: { cells: { name: c(repFilter ? "Selected" : "Team total"), ...row(p.team) } },
      };
      trend = months.map((b) => ({ label: b.label, value: computeEngagement(w.ctx, teamOr(scope, teamScope), b).rate.value }));
      trendTitle = "Talk after quote rate by month quoted";
      missLabel = "Only quotes with no conversation after the quote";
      const rr = computeEngagement(w.ctx, recordScope, range)
        .rows.filter((x) => !onlyMissed || (!x.engaged && x.windowClosed))
        .sort((a, b) => b.firstQuoteAt.getTime() - a.firstQuoteAt.getTime());
      recordCount = rr.length;
      recordsTitle = "Quotes and conversations after the quote";
      const typeLabel: Record<string, string> = { connected_call: "Connected call", email_reply: "Email reply", conversation: "Conversation" };
      records = {
        columns: [
          { key: "name", label: "Opportunity" },
          { key: "rep", label: "Rep" },
          { key: "sent", label: "Quote sent" },
          { key: "amount", label: "Amount", numeric: true },
          { key: "engaged", label: "Talked after quote" },
          { key: "how", label: "How" },
        ],
        rows: rr.slice(0, MAX_RECORDS).map((x) => ({
          id: x.opportunityId,
          cells: {
            name: c(`${x.name}${x.callLogsUnclear ? " *" : ""}`, { href: oppUrl(x.opportunityId) }),
            rep: c(repName(x.ownerId)),
            sent: cAt(x.firstQuoteAt, (d) => dateOnly(d, tz)),
            amount: cMoney(x.amount),
            engaged: x.engaged ? c("Yes", { tone: "good" }) : x.windowClosed ? c("No", { tone: "bad" }) : c("Window open"),
            how: c(x.types.map((t) => typeLabel[t] ?? t).join(", ") || "—"),
          },
        })),
      };
      break;
    }

    case "talk_before_quote": {
      const p = per((s) => computeTalkBeforeQuote(w.ctx, s, filters.range));
      callLogsUnclear ||= p.team.callLogsUnclear || p.reps.some((r) => r.v.callLogsUnclear);
      const row = (v: ReturnType<typeof computeTalkBeforeQuote>) => ({
        rate: c(pct(v.rate.value)),
        yes: c(num(v.withConversation)),
        no: c(num(v.withoutConversation)),
        quotes: c(num(v.quotes)),
      });
      breakdown = {
        columns: [
          { key: "rate", label: "Talk-before-quote rate", numeric: true },
          { key: "yes", label: "With conversation", numeric: true },
          { key: "no", label: "Without", numeric: true },
          { key: "quotes", label: w.rules.talkBeforeQuoteOncePerCustomer ? "Customers quoted" : "Quotes", numeric: true },
        ],
        rows: p.reps.map(({ rep, v }) => ({ id: rep.id, cells: { name: c(`${rep.name}${v.callLogsUnclear ? " *" : ""}`), ...row(v) } })),
        total: { cells: { name: c(repFilter ? "Selected" : "Team total"), ...row(p.team) } },
      };
      if (p.team.excludedBeforeCoverage) breakdownNote = `${num(p.team.excludedBeforeCoverage)} quotes whose lead began before call data existed are left out.`;
      trend = months.map((b) => ({ label: b.label, value: computeTalkBeforeQuote(w.ctx, teamOr(scope, teamScope), b).rate.value }));
      trendTitle = "Talk-before-quote rate by month quoted";
      missLabel = "Only customers quoted without a conversation";
      const rr = computeTalkBeforeQuote(w.ctx, recordScope, filters.range)
        .rows.filter((x) => !onlyMissed || !x.talked)
        .sort((a, b) => b.firstQuoteAt.getTime() - a.firstQuoteAt.getTime());
      recordCount = rr.length;
      recordsTitle = w.rules.talkBeforeQuoteOncePerCustomer ? `Customers quoted ${span}` : `Quotes sent ${span}`;
      const talkLabel: Record<string, string> = { outbound_call: "Outbound call", inbound_call: "Inbound call", email: "Email", conversation: "Logged conversation" };
      records = {
        columns: [
          { key: "name", label: "Opportunity" },
          { key: "rep", label: "Rep" },
          { key: "sent", label: "First quote sent" },
          { key: "quotes", label: "Quotes", numeric: true },
          { key: "amount", label: "Amount", numeric: true },
          { key: "talked", label: "Conversation first" },
          { key: "how", label: "What was found" },
          { key: "when", label: "When" },
        ],
        rows: rr.slice(0, MAX_RECORDS).map((x) => ({
          id: x.opportunityId,
          cells: {
            name: c(`${x.name}${x.is3d ? " (3-D)" : ""}${x.callLogsUnclear ? " *" : ""}`, { href: oppUrl(x.opportunityId) }),
            rep: c(repName(x.ownerId)),
            sent: cAt(x.firstQuoteAt, (d) => dateOnly(d, tz)),
            quotes: c(num(x.opportunityIds.length)),
            amount: cMoney(x.amount),
            talked: x.talked ? c("Yes", { tone: "good" }) : c("No", { tone: "bad" }),
            how: c(
              x.conversationType
                ? talkLabel[x.conversationType]
                : x.miss?.kind === "after"
                  ? `Nothing before the quote; first: ${x.miss.what.toLowerCase()} after it`
                  : x.miss?.kind === "not_counted"
                    ? x.miss.what
                    : "No calls or emails linked to this customer in Salesforce",
            ),
            when: cAt(x.conversationAt ?? (x.miss && x.miss.kind !== "nothing" ? x.miss.at : null), (d) => dateTime(d, tz)),
          },
        })),
      };
      break;
    }

    case "sales": {
      const p = per((s) => computeSales(w.ctx, s, filters.range));
      const row = (v: ReturnType<typeof computeSales>) => ({ dollars: c(money(v.dollars)), deals: c(num(v.deals)), avg: c(money(v.avgDealSize)) });
      breakdown = {
        columns: [
          { key: "dollars", label: "Dollars sold", numeric: true },
          { key: "deals", label: "Deals", numeric: true },
          { key: "avg", label: "Average deal", numeric: true },
        ],
        rows: p.reps.map(({ rep, v }) => ({ id: rep.id, cells: { name: c(rep.name), ...row(v) } })),
        total: { cells: { name: c(repFilter ? "Selected" : "Team total"), ...row(p.team) } },
      };
      if (w.ctx.dataset.salesSource === "salesforce_provisional") breakdownNote = "Provisional: Salesforce closed-won opportunities until QuickBooks is connected.";
      trend = months.map((b) => ({ label: b.label, value: computeSales(w.ctx, teamOr(scope, teamScope), b).dollars }));
      trendTitle = "Dollars sold by month";
      const rr = computeSales(w.ctx, recordScope, filters.range).rows;
      recordCount = rr.length;
      recordsTitle = "Deals sold in this range";
      recordsNote = "Payments for the same order (deposit, installments, final invoice) appear as one deal.";
      records = {
        columns: [
          { key: "date", label: "Date" },
          { key: "customer", label: "Customer" },
          { key: "rep", label: "Rep" },
          { key: "pl", label: "Product line" },
          { key: "amount", label: "Amount", numeric: true },
          { key: "tx", label: "Payments", numeric: true },
        ],
        rows: rr.slice(0, MAX_RECORDS).map((x) => ({
          id: x.key,
          cells: {
            date: cAt(x.date, (d) => dateOnly(d, tz)),
            customer: c(x.customerName ?? "—", { href: x.opportunityId ? oppUrl(x.opportunityId) : null }),
            rep: c(repName(x.repId)),
            pl: c(x.productLine ?? "—"),
            amount: cMoney(x.amount),
            tx: c(num(x.transactionCount)),
          },
        })),
      };
      break;
    }

    case "calls": {
      const p = per((s) => computeCalls(w.ctx, s, filters.range));
      callLogsUnclear ||= p.team.provisional || p.reps.some((r) => r.v.provisional);
      const row = (v: ReturnType<typeof computeCalls>) => {
        const na = v.coverage.unavailable;
        const f = (x: number | null, fmt: (n: number) => string) => c(na || x === null ? NA : fmt(x));
        const unmapped = v.resultMappingMissing;
        return {
          outWk: f(v.perWeek.outbound, num1),
          meaningful: f(unmapped ? null : v.perWeek.meaningfulOutbound, num1),
          inWk: f(v.perWeek.inbound, num1),
          talkWk: f(unmapped ? null : v.perWeek.talkMinutes, minutes),
          out: f(v.outbound, num),
          inb: f(v.inbound, num),
          missed: c(na || unmapped ? NA : pct(v.inboundMissedRate.value)),
          avg: c(na ? NA : seconds(v.avgCallSeconds)),
        };
      };
      breakdown = {
        columns: [
          { key: "outWk", label: "Outbound / week", numeric: true },
          { key: "meaningful", label: `Connected >${w.rules.meaningfulCallSeconds}s / week`, numeric: true },
          { key: "inWk", label: "Inbound / week", numeric: true },
          { key: "talkWk", label: "Talk time / week", numeric: true },
          { key: "out", label: "Outbound total", numeric: true },
          { key: "inb", label: "Inbound total", numeric: true },
          { key: "missed", label: "Inbound missed or voicemail", numeric: true },
          { key: "avg", label: "Avg call", numeric: true },
        ],
        rows: p.reps.map(({ rep, v }) => ({ id: rep.id, cells: { name: c(`${rep.name}${v.provisional ? " *" : ""}`), ...row(v) } })),
        total: { cells: { name: c(repFilter ? "Selected (per rep)" : "Team (per rep)"), ...row(p.team) } },
      };
      breakdownNote = p.team.coverage.note;
      trend = months.map((b) => {
        const r = computeCalls(w.ctx, teamOr(scope, teamScope), b);
        return { label: b.label, value: r.coverage.unavailable ? null : r.perWeek.outbound };
      });
      trendTitle = "Outbound calls per rep per week, by month";
      const daily = computeCalls(w.ctx, recordScope, filters.range).daily;
      // Every call in the selected dates, with who it was with; missed calls show whether anyone called back.
      missLabel = "Only missed calls nobody returned";
      const RESULT: Record<string, string> = { connected: "Connected", missed: "Missed", voicemail: "Voicemail", unknown: "Unknown" };
      const calls = callsInScope(w.ctx, recordScope, filters.range)
        .calls.map((a) => ({ a, back: returnCallTask(w.ctx, a) }))
        .filter((r) => !onlyMissed || r.back?.status === "open")
        .sort((x, y) => y.a.occurredAt.getTime() - x.a.occurredAt.getTime());
      recordCount = calls.length;
      recordsTitle = `Calls ${span}`;
      recordsNote = "Newest first.";
      const who = (a: (typeof calls)[number]["a"]): Cell => {
        const keys = w.ctx.phoneLinks(a);
        const linked = (kind: string) => keys.find((k) => k.startsWith(`${kind}:`))?.slice(kind.length + 1);
        const opp = w.ctx.oppById.get(a.opportunityId ?? linked("opp") ?? "");
        if (opp) return c(opp.accountName ?? opp.name, { href: oppUrl(opp.id) });
        const lead = w.ctx.leadById.get(a.leadId ?? linked("lead") ?? "");
        if (lead) return c(lead.name, { href: leadUrl(lead.id) });
        return c(formatPhone(a.phoneNumber) ?? "Unknown caller", { muted: !a.phoneNumber });
      };
      records = {
        columns: [
          { key: "when", label: "When" },
          { key: "who", label: "Customer" },
          { key: "rep", label: "Rep" },
          { key: "dir", label: "Direction" },
          { key: "result", label: "Result" },
          { key: "len", label: "Length", numeric: true },
          { key: "back", label: "Called back" },
        ],
        rows: calls.slice(0, MAX_RECORDS).map(({ a, back }) => ({
          id: a.id,
          cells: {
            when: cAt(a.occurredAt, (d) => dateTime(d, tz)),
            who: who(a),
            rep: c(repName(a.ownerId)),
            dir: c(a.direction === "outbound" ? "Outbound" : "Inbound"),
            result: c(a.direction === "outbound" && a.result === "missed" ? "No answer" : a.result ? RESULT[a.result] : "—"),
            len: c(a.durationSeconds ? seconds(a.durationSeconds) : "—", { sort: a.durationSeconds ?? 0 }),
            back: !back
              ? c("—", { muted: true })
              : back.status === "open"
                ? c("No", { tone: "bad" })
                : cAt(back.evidence?.at ?? null, (d) => `Yes, ${dateTime(d, tz)}`, { tone: "good" }),
          },
        })),
      };
      secondary = {
        title: "Calls by day",
        table: {
        columns: [
          { key: "day", label: "Day" },
          { key: "out", label: "Outbound", numeric: true },
          { key: "in", label: "Inbound", numeric: true },
          { key: "conn", label: "Connected", numeric: true },
          { key: "talk", label: "Talk time", numeric: true },
        ],
        rows: [...daily].reverse().map((d) => ({
          id: d.dateKey,
          cells: { day: c(d.label), out: c(num(d.outbound)), in: c(num(d.inbound)), conn: c(num(d.connected)), talk: c(minutes(d.talkMinutes)) },
        })),
        },
      };
      break;
    }
  }

  if (callLogsUnclear) {
    const note = `* ${CALL_LOGS_UNCLEAR_NOTE}`;
    breakdownNote = [breakdownNote, key === "calls" ? "* Provisional for this rep (see above)." : note].filter(Boolean).join(" ");
    if (records) recordsNote = [recordsNote, note].filter(Boolean).join(" ");
  }

  const breakdownStarNote = breakdown.rows.some((r) => r.cells.name?.text.endsWith(" *"))
    ? key === "calls"
      ? `* Provisional for this rep: some call logs can be read more than one way (${CALL_LOG_READINGS}), and the data can't tell which, so this rep's call figures could differ.`
      : `* ${CALL_LOGS_UNCLEAR_NOTE}`
    : null;
  // A customer's row is marked when that record could count differently: the page's records note says so in these words.
  const recordsStarNote = records?.rows.some((r) => r.cells.name?.text.endsWith(" *")) ? `* ${CALL_LOGS_UNCLEAR_NOTE}` : null;

  if (!compare) {
    breakdownNote = [breakdownNote, "Your own figures are shown with the team total; other reps' individual figures are visible to management."].filter(Boolean).join(" ");
  }

  return {
    frame: frameOf(w, viewer, filters),
    key,
    card,
    definition: definitionFor(key, w),
    breakdown,
    breakdownNote,
    breakdownStarNote,
    recordsStarNote,
    trend,
    trendTitle,
    records,
    recordsTitle: `${recordsTitle}${recordRepIds.length < scope.repIds.length ? " (your records)" : ""}`,
    recordsNote,
    recordCount,
    recordsTruncated: recordCount > MAX_RECORDS,
    canCompare: compare,
    missFilter: { available: missLabel !== "", on: onlyMissed && missLabel !== "", label: missLabel },
    judgedToggle: { available: judgedLabel !== "", on: judgedOn && judgedLabel !== "", label: judgedLabel },
    secondary,
  };
}

/** The trend follows the selected rep if there is one, otherwise the team. */
function teamOr(scope: Scope, team: Scope): Scope {
  return scope.repIds.length === 1 ? scope : team;
}

export { KPI_LABELS };
