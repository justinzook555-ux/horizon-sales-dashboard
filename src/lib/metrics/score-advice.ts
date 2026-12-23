import { SCORE_METRIC_DEFS, type ScoreMetricKey } from "@/lib/config/scorecard";
import { actionItemShares, circleNumber, dayText, durationText, targetText } from "@/lib/scoreboard";
import { CALL_LOG_READINGS } from "./common";
import { attainmentOf, readingsDisagree, type ActionItemList, type MeasureDetail, type MetricScore, type UnscoredReason } from "./scorecard";

/**
 * What a circle means and, when it is red, what would turn it green: worked
 * out from the same counts and the same comparison the score uses, so a
 * promise here is never wrong. "Make 3 more calls" is only said when 3 more
 * calls really bring the measured figure to its target.
 *
 * - Weekly figures (calls, talk time) are averages over working days so far:
 *   the advice gives what reaches the pace today, and what finishes the
 *   period at the target.
 * - Rates count successes among judged records. The advice gives how many
 *   of the records still open must succeed, then how many new ones in a row,
 *   assuming no other misses. Records already judged never change.
 * - Once the period (or the quotes judged) can no longer change, it says so.
 */

export interface AdviceLine {
  label: string;
  value: string;
  /** A smaller second line under the value. */
  sub?: string;
}

export interface CircleAdvice {
  state: "met" | "missed" | "excluded";
  lines: AdviceLine[];
  /** The one thing that earns the point now (bold). Null when met, excluded or out of reach. */
  action: string | null;
  /** A second, longer-range way to earn it (e.g. by the end of the period). */
  more: string | null;
  /** A short caveat or explanation. */
  note: string | null;
  /** Why a red circle can't turn green any more. */
  final: string | null;
  /** How much is needed now, in `unit` (for ranking what's closest). */
  needed: number | null;
  unit: string | null;
  /** When it has to happen: "Today", "Thu, Dec 31". */
  when: string | null;
}

export interface AdviceContext {
  todayKey: string;
  engagementWindowDays: number;
}

const n = (v: number) => v.toLocaleString("en-US");
const plural = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;
const trim1 = (v: number) => {
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};

/** Smallest n ≥ start that passes, or null within the limit. */
function smallest(start: number, ok: (n: number) => boolean, limit = 200_000): number | null {
  for (let i = Math.max(0, Math.floor(start)); i <= limit; i++) if (ok(i)) return i;
  return null;
}

/** Smallest n that passes, searching from a little below an estimate (rounding can make fewer enough). */
function smallestNear(estimate: number, ok: (n: number) => boolean): number | null {
  let lo = Math.max(0, Math.floor(estimate) - 3);
  while (lo > 0 && ok(lo - 1)) lo--;
  return smallest(lo, ok);
}

const UNSCORED_NOTE: Record<UnscoredReason, string> = {
  not_verified: "Not counted: management hasn't verified this category's data yet.",
  no_target: "Not counted: no target is set for this salesperson.",
  target_not_approved: "Not counted: this salesperson's target isn't approved yet.",
  no_data: "Not counted: no records in this period.",
  too_few: "Not counted: too few records to judge fairly.",
  call_logs_unclear: `Not counted: some call logs can be read more than one way (${CALL_LOG_READINGS}), and the result depends on which.`,
};

/** What a rate counts, for "32 of 55 leads contacted on time". */
function rateWords(key: ScoreMetricKey, ctx: AdviceContext) {
  switch (key) {
    case "first_contact":
      return {
        item: "lead",
        judged: "contacted on time",
        pending: (s: number, p: number) => `Contact ${n(s)} of the ${plural(p, "new lead")} still within their deadline to earn this point.`,
        next: (f: number) => (f === 1 ? "Contact the next new lead on time to earn this point." : `Contact each of the next ${n(f)} new leads on time to earn this point.`),
        both: (p: number, f: number) => `Contact all ${plural(p, "new lead")} still within the deadline, then each of the next ${n(f)} on time.`,
      };
    case "follow_up":
      return {
        item: "quote",
        judged: "followed up on time",
        pending: (s: number, p: number) => `Follow up on ${n(s)} of the ${plural(p, "quote")} whose follow-up window is still open to earn this point.`,
        next: (f: number) => (f === 1 ? "Follow up on time on the next new quote to earn this point." : `Follow up on time on each of the next ${n(f)} new quotes to earn this point.`),
        both: (p: number, f: number) => `Follow up on all ${plural(p, "quote")} with an open window, then on time on each of the next ${n(f)} new quotes.`,
      };
    case "action_items":
      return {
        item: "action item",
        judged: "done",
        pending: (s: number, p: number) => `Finish ${n(s)} of the ${plural(p, "action item")} coming due to earn this point.`,
        next: (f: number) => (f === 1 ? "Finish the next action item when it comes due to earn this point." : `Finish each of the next ${n(f)} action items when they come due to earn this point.`),
        both: (p: number, f: number) => `Finish all ${plural(p, "action item")} coming due, then each of the next ${n(f)}.`,
      };
    default:
      return {
        item: "customer quoted",
        judged: "with a conversation first",
        pending: (s: number, p: number) => `Talk with ${n(s)} of ${n(p)} customers before their quote.`,
        next: (f: number) =>
          f === 1 ? "Talk with the next customer before sending their quote to earn this point." : `Talk with each of the next ${n(f)} customers before sending their quote to earn this point.`,
        both: (p: number, f: number) => `Talk with the next ${n(p + f)} customers before sending their quote.`,
      };
  }
}

const ITEM_PLURAL: Record<string, string> = { lead: "leads", quote: "quotes", "customer quoted": "customers quoted" };
const items = (v: number, one: string) => `${n(v)} ${v === 1 ? one : ITEM_PLURAL[one] ?? `${one}s`}`;

function closedText(m: MetricScore): string {
  const judged = m.judgedLabel ?? m.cohortLabel;
  if (judged) {
    const what = judged.charAt(0).toLowerCase() + judged.slice(1);
    return `This judges ${what}, whose windows have closed, so it can't change now. Work on newer quotes counts as they are judged.`;
  }
  return "This period has ended, so this result can't change.";
}

/** Said on a red or green circle whose result another reading of the call logs would change. */
export const READINGS_DIFFER_NOTE = `Judged on the number shown. Some call logs can be read more than one way (${CALL_LOG_READINGS}), and another reading would give a different result.`;

/** Advice for one circle. `name` is the salesperson's display name (for the title only). */
export function adviseCircle(m: MetricScore, ctx: AdviceContext): CircleAdvice {
  const advice = adviseJudged(m, ctx);
  if (m.point === null || !readingsDisagree(SCORE_METRIC_DEFS[m.key], m, m.target)) return advice;
  return { ...advice, note: advice.note ? `${advice.note} ${READINGS_DIFFER_NOTE}` : READINGS_DIFFER_NOTE };
}

function adviseJudged(m: MetricScore, ctx: AdviceContext): CircleAdvice {
  const key = m.key;
  const def = SCORE_METRIC_DEFS[key];
  const base: CircleAdvice = { state: "excluded", lines: [], action: null, more: null, note: null, final: null, needed: null, unit: null, when: null };
  const meets = (v: number) => (attainmentOf(def, v, m.target) ?? 0) >= 1;
  const d: MeasureDetail | null = m.detail;
  const points: AdviceLine = { label: "Points earned", value: m.point === 1 ? "1/1" : m.point === 0 ? "0/1" : "Not counted" };

  // --- Not counted -------------------------------------------------------
  if (m.point === null) {
    const lines: AdviceLine[] = [];
    if (m.value !== null) lines.push(...measuredLines(m, d, false));
    if (m.target !== null) lines.push({ label: "Target", value: targetLine(m, d) });
    lines.push(points);
    let note = m.reason ? UNSCORED_NOTE[m.reason] : "Not counted.";
    if (m.reason === "too_few") note = `Not counted: too few records to judge fairly (${n(m.sample)} of the ${n(m.minimum)} ${def.sampleNoun} needed).`;
    if (m.reason === "no_data" && key === "action_items" && m.available) note = "Not counted: nothing was on the Action Center list for this period, so there is no figure.";
    return { ...base, state: "excluded", lines, note };
  }

  const lines: AdviceLine[] = measuredLines(m, d, true);
  lines.push({ label: "Target", value: targetLine(m, d) });
  const gap = gapLine(m, d);
  if (gap) lines.push(gap);
  lines.push(points);

  if (m.point === 1) return { ...base, state: "met", lines, note: "Target met: this circle earns 1 point." };

  const out: CircleAdvice = { ...base, state: "missed", lines };
  if (!d || m.value === null || m.target === null) return { ...out, note: "Below target." };

  switch (d.kind) {
    case "weekly":
      return weeklyAdvice(m, d, out, meets);
    case "rate":
      return rateAdvice(m, d, out, ctx);
    case "wins":
      return winsAdvice(m, d, out);
    case "volume":
      return volumeAdvice(m, d, out, ctx, meets);
  }
}

// --- Lines -------------------------------------------------------------------

/** The figure the circle was judged on ("Actual"); for action items, done and left. */
function measuredLines(m: MetricScore, d: MeasureDetail | null, withSub: boolean): AdviceLine[] {
  if (m.value === null) return [];
  if (d?.kind === "rate" && d.list) return listLines(d, d.list);
  return [{ label: "Actual", value: actualText(m, d) ?? circleNumber(m.key, m.value, m.target), sub: withSub ? (actualSub(m, d) ?? undefined) : undefined }];
}

/**
 * Action items done: the period's list split by where each item is now
 * (done; left, meaning still to do in the Action Center; pending review;
 * taken off as too old), adding up to 100%, then what the list is made of,
 * so the circle explains its own numbers.
 */
function listLines(d: Extract<MeasureDetail, { kind: "rate" }>, l: ActionItemList): AdviceLine[] {
  const toDo = l.overdue + l.dueLater;
  // One decimal; never 100% or 0% for a share that isn't the whole list or empty.
  const shares = actionItemShares({ done: d.num, left: toDo, pending: l.awaitingReview, takenOff: l.agedOut }, null, "detail")!;
  const of = (k: number) => `${n(k)} of ${n(d.den)}`;
  const dueIn = d.den - l.carriedIn;
  const counted = `${n(dueIn)} due ${l.period}` + (l.carriedIn > 0 ? ` + ${n(l.carriedIn)} overdue from before, carried over` : "");
  const parts = [l.overdue > 0 ? `${n(l.overdue)} overdue` : null, l.dueLater > 0 ? `${n(l.dueLater)} due later` : null].filter((x): x is string => x !== null);
  const lines: AdviceLine[] = [
    { label: "Done", value: shares.done, sub: `${n(d.num)} of ${plural(d.den, "action item")}` },
    { label: "Left", value: shares.left, sub: toDo > 0 ? `${of(toDo)} still to do in the Action Center: ${parts.join(" · ")}` : "Nothing left to do in the Action Center" },
  ];
  if (shares.pending) lines.push({ label: "Pending review", value: shares.pending, sub: `${of(l.awaitingReview)}: completed by the salesperson, waiting for a manager's approval or for the data to confirm it` });
  if (shares.takenOff) lines.push({ label: "Taken off", value: shares.takenOff, sub: `${of(l.agedOut)}: taken off the Action Center as too old, so not done` });
  lines.push({ label: "On the list", value: plural(d.den, "action item"), sub: counted });
  return lines;
}

const isCalls = (m: MetricScore) => m.key === "outbound_calls";

/** A weekly figure over exactly five working days is a plain total, not an average. */
const oneWeek = (d: MeasureDetail | null) => d?.kind === "weekly" && d.workDays === 5;

function actualText(m: MetricScore, d: MeasureDetail | null): string | null {
  if (m.value === null) return null;
  const v = circleNumber(m.key, m.value, m.target);
  if (d?.kind === "weekly") {
    if (oneWeek(d)) return isCalls(m) ? plural(Math.round(d.total), "call") : durationText(d.total);
    return isCalls(m) ? `${v} calls a week on average` : `${v} a week on average`;
  }
  if (d?.kind === "volume") return plural(d.total, "quote");
  // The detail box has room for the exact figure the circle was judged on.
  if (SCORE_METRIC_DEFS[m.key].unit === "percent") return `${trim1(m.value)}%`;
  return v;
}

function actualSub(m: MetricScore, d: MeasureDetail | null): string | null {
  if (!d) return null;
  switch (d.kind) {
    case "weekly":
      if (oneWeek(d)) return `In ${plural(d.workDays, "working day")}`;
      return isCalls(m)
        ? `${plural(Math.round(d.total), "outbound call")} in ${plural(d.workDays, "working day")}`
        : `${durationText(d.total)} on connected calls in ${plural(d.workDays, "working day")}`;
    case "rate": {
      const w = rateWords(m.key, { todayKey: "", engagementWindowDays: 0 });
      return `${n(d.num)} of ${items(d.den, w.item)} ${w.judged}`;
    }
    case "wins":
      return `${n(d.won)} of ${plural(d.den, "mature quote")} won`;
    case "volume":
      return null;
  }
}

function targetLine(m: MetricScore, d: MeasureDetail | null): string {
  if (d?.kind === "weekly") {
    if (isCalls(m)) return oneWeek(d) ? plural(Math.round(m.target ?? 0), "call") : `${trim1(m.target ?? 0)} calls a week`;
    return oneWeek(d) ? durationText(m.target ?? 0) : `${trim1((m.target ?? 0) / 60)} h a week`;
  }
  if (d?.kind === "volume") {
    const now = Math.round((m.target ?? 0) * 10) / 10;
    const whole = m.periodTarget !== null && d.open ? ` (${trim1(m.periodTarget)} for the period)` : "";
    return `${trim1(now)} by today${whole}`;
  }
  return targetText(m.key, m.target);
}

function gapLine(m: MetricScore, d: MeasureDetail | null): AdviceLine | null {
  if (m.value === null || m.target === null || m.point === 1) return null;
  if (d?.kind === "weekly") {
    if (oneWeek(d)) {
      const left = Math.max(0, m.target - m.value);
      return { label: "Remaining", value: isCalls(m) ? plural(Math.ceil(left - 1e-9), "call") : durationText(Math.ceil(left - 1e-9)) };
    }
    const g = m.target - m.value;
    return { label: "Gap", value: isCalls(m) ? `${trim1(g)} calls a week` : `${trim1(g / 60)} h a week` };
  }
  if (d?.kind === "volume") return { label: "Remaining", value: plural(Math.max(0, Math.ceil(m.target - m.value - 1e-9)), "quote") };
  const g = Math.round((m.target - m.value) * 10) / 10;
  return { label: "Gap", value: `${trim1(g)} percentage ${g === 1 ? "point" : "points"}` };
}

// --- Weekly averages (outbound calls, talk time) -------------------------------

function weeklyAdvice(m: MetricScore, d: Extract<MeasureDetail, { kind: "weekly" }>, out: CircleAdvice, meets: (v: number) => boolean): CircleAdvice {
  const target = m.target ?? 0;
  const calls = isCalls(m);
  const unit = calls ? "calls" : "minutes";
  const perDay = calls ? `${trim1(target / 5)} a day` : `${durationText(target / 5)} a day`;
  const pace = calls ? `${trim1(target)}/week` : `${trim1(target / 60)} h/week`;
  if (!d.open) return { ...out, final: "This period has ended, so this result can't change." };

  // By today (or, on a day off, by the end of the next working day).
  const days = d.todayIsWorkDay || !d.nextWorkDayKey ? d.workDays : d.workDays + 1;
  const weeks = days / 5;
  const now = smallestNear(target * weeks - d.total, (x) => meets((d.total + x) / weeks));
  if (now === null) return { ...out, final: "Out of reach in this period." };
  const when = d.todayIsWorkDay || !d.nextWorkDayKey ? "today" : `by the end of ${dayText(d.nextWorkDayKey)}`;
  const action = calls
    ? `Make ${plural(now, "more outbound call")} ${when} to earn this point.`
    : `Add ${durationText(now)} of talk time on connected calls ${when} to earn this point.`;

  let more: string | null = null;
  if (d.periodWorkDays > days) {
    const whole = smallestNear((target * d.periodWorkDays) / 5 - d.total, (x) => meets((d.total + x) / (d.periodWorkDays / 5)));
    if (whole !== null && whole > 0) {
      // Working days still to come, counting today when it is one. Spread evenly, rounded up so the
      // daily figure is always enough.
      const left = d.periodWorkDays - d.workDays + (d.todayIsWorkDay ? 1 : 0);
      const daily = Math.ceil(whole / left - 1e-9);
      const each = calls ? plural(daily, "outbound call") : `${durationText(daily)} of talk time on connected calls`;
      const total = calls ? plural(whole, "more call") : `${durationText(whole)} more`;
      more = `To finish the period on target: average ${each} per remaining working day (${total} by ${dayText(d.periodEndKey)}, ${plural(left, "working day")} left${d.todayIsWorkDay ? " counting today" : ""}).`;
    }
  }
  return {
    ...out,
    action,
    more,
    note: `The pace rises each working day: ${pace} is ${perDay}.`,
    needed: now,
    unit,
    when: d.todayIsWorkDay || !d.nextWorkDayKey ? "Today" : dayText(d.nextWorkDayKey),
  };
}

// --- Rates -------------------------------------------------------------------

const PENDING_WHEN: Partial<Record<ScoreMetricKey, string>> = {
  first_contact: "By each lead's deadline",
  follow_up: "Before each window closes",
};

function rateAdvice(m: MetricScore, d: Extract<MeasureDetail, { kind: "rate" }>, out: CircleAdvice, ctx: AdviceContext): CircleAdvice {
  const def = SCORE_METRIC_DEFS[m.key];
  const meets = (num: number, den: number) => den > 0 && (attainmentOf(def, (num / den) * 100, m.target) ?? 0) >= 1;
  // Action items: everything on the period's list is already in the figure. Late items still
  // count once they're done, so finishing what's left is the way to the point.
  if (m.key === "action_items") {
    const todo = d.list ? d.list.overdue + d.list.dueLater : d.den - d.num;
    const waiting = d.list ? d.list.awaitingReview : 0;
    const s = todo + waiting > 0 ? smallest(1, (x) => meets(d.num + x, d.den), todo + waiting) : null;
    if (s === null) return { ...out, final: "Even with every item still on the list done, this period stays below target: items taken off as too old count as not done." };
    // "4 of the 5 action items", or "all 4 action items" when every one is needed.
    const some = (k: number, of: number, one: string) => (k < of ? `${n(k)} of the ${plural(of, one)}` : of === 1 ? `the 1 ${one}` : `all ${n(of)} ${one}s`);
    const action =
      s <= todo
        ? `Finish ${some(s, todo, "action item")} still to do in the Action Center to earn this point.`
        : todo === 0
          ? `Get ${some(s, waiting, "explained item")} approved to earn this point.`
          : `Finish the ${plural(todo, "action item")} still to do and get ${some(s - todo, waiting, "explained item")} approved to earn this point.`;
    return { ...out, action, note: "Late items count once they're done; explanations once a manager approves them.", needed: s, unit: "action items", when: "Any time" };
  }
  const w = rateWords(m.key, ctx);
  const { won, lost, open: openNow } = d.pending;
  const num = d.num + won;
  const den = d.den + won + lost + openNow;
  const caveat = "Assumes no other misses in the meantime.";
  const target100 = (m.target ?? 0) >= 100;

  // Records still open in this period.
  if (openNow > 0) {
    const s = smallest(0, (x) => meets(num + x, den), openNow);
    if (s === 0) return { ...out, note: "On track: records already done count once their windows close.", needed: 0, unit: ITEM_PLURAL[w.item] ?? w.item };
    if (s !== null) return { ...out, action: w.pending(s, openNow), note: caveat, needed: s, unit: ITEM_PLURAL[w.item] ?? w.item, when: PENDING_WHEN[m.key] ?? null };
  }
  if (!d.open) {
    if (openNow > 0) return { ...out, final: "Even if every record still open succeeds, this period stays below target." };
    return { ...out, final: closedText(m) };
  }
  if (target100) return { ...out, final: "After a miss in this period, 100% can't be reached." };
  // New records, every one a success.
  const f = smallest(1, (x) => meets(num + openNow + x, den + x), 100_000);
  if (f === null) return { ...out, final: "Out of reach in this period." };
  return {
    ...out,
    action: openNow > 0 ? w.both(openNow, f) : w.next(f),
    note: caveat,
    needed: openNow + f,
    unit: ITEM_PLURAL[w.item] ?? w.item,
  };
}

// --- Win rate ------------------------------------------------------------------

function winsAdvice(m: MetricScore, d: Extract<MeasureDetail, { kind: "wins" }>, out: CircleAdvice): CircleAdvice {
  const def = SCORE_METRIC_DEFS[m.key];
  const meets = (won: number) => d.den > 0 && (attainmentOf(def, (won / d.den) * 100, m.target) ?? 0) >= 1;
  const judged = m.judgedLabel ?? m.cohortLabel;
  if (d.stillOpen === 0) return { ...out, final: "Every quote judged here is closed, so this result can't change now." };
  const w = smallest(1, (x) => meets(d.won + x), d.stillOpen);
  if (w === null) {
    const best = circleNumber(m.key, ((d.won + d.stillOpen) / d.den) * 100, m.target);
    return { ...out, final: `Even winning all ${plural(d.stillOpen, "open quote")} would make it ${best}, so the target can't be reached with these quotes.` };
  }
  return {
    ...out,
    action: `Win ${n(w)} of the ${plural(d.stillOpen, "mature quote")} still open to earn this point.`,
    note: judged ? `Judged on ${judged.charAt(0).toLowerCase()}${judged.slice(1)}.` : null,
    needed: w,
    unit: "wins",
  };
}

// --- Monthly volume (quotes created) -----------------------------------------------

function volumeAdvice(m: MetricScore, d: Extract<MeasureDetail, { kind: "volume" }>, out: CircleAdvice, ctx: AdviceContext, meets: (v: number) => boolean): CircleAdvice {
  if (!d.open) return { ...out, final: "This period has ended, so this result can't change." };
  const now = smallestNear((m.target ?? 0) - d.total, (x) => meets(d.total + x));
  if (now === null) return { ...out, final: "Out of reach in this period." };
  let more: string | null = null;
  if (m.periodTarget !== null && d.periodEndKey > ctx.todayKey) {
    const left = Math.max(0, Math.ceil(m.periodTarget - d.total - 1e-9));
    if (left > now) more = `${plural(left, "more quote")} by ${dayText(d.periodEndKey)} reaches the goal for the whole period.`;
  }
  return { ...out, action: `Create ${plural(now, "more quote")} today to earn this point.`, more, note: "The goal grows each working day.", needed: now, unit: "quotes", when: "Today" };
}
