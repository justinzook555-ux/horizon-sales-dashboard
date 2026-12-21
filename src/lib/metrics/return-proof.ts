import type { Activity } from "@/lib/domain/types";
import { normalizePhone } from "@/lib/phone";
import { activityKeys, mayBeSameCall, type MetricContext } from "./context";

export interface ReturnProof {
  /** The first later call that proves a call back, or null. */
  back: Activity | null;
  /**
   * With no proof: the first later call that would prove one but for a doubt the data can't settle,
   * for a person to check; unclearWhy says which doubt.
   */
  unclear: Activity | null;
  /**
   * "same_call": it may be part of this same call (see below). Found by the number alone (on none of the
   * records this call names): "common_number", the number is on too many customers' records to tell who
   * was reached (MetricContext.numberTooCommon); "other_customer", it is logged on another customer's records.
   */
  unclearWhy: "same_call" | "common_number" | "other_customer" | null;
  /** Activity after the call on the records the proof looks at, or to its number, oldest first, each once. */
  later: Activity[];
}

const proofCache = new WeakMap<MetricContext, Map<string, ReturnProof>>();
const numberIndex = new WeakMap<MetricContext, Map<string, Activity[]>>();

/**
 * The calls logged with a number, by its 10 digits however it is written (the sync stores numbers in that
 * form). A value that isn't a usable 10-digit number (empty, too short, a placeholder such as "Unknown" or
 * all zeros) matches nothing, not even the same value: it doesn't say who was called.
 */
function callsWithNumber(ctx: MetricContext, phone: string | null): Activity[] {
  const n = normalizePhone(phone);
  if (!n) return [];
  let index = numberIndex.get(ctx);
  if (!index) {
    index = new Map();
    for (const x of ctx.calls) {
      const k = normalizePhone(x.phoneNumber);
      if (!k) continue;
      const list = index.get(k);
      if (list) list.push(x);
      else index.set(k, [x]);
    }
    numberIndex.set(ctx, index);
  }
  return index.get(n) ?? [];
}

/**
 * What proves a missed or voicemail inbound call was returned: a later outbound call, or a call that
 * connected, on the records it names (MetricContext.returnKeys) or to its number, that is a separate call.
 * A log that may be a leg of the same call proves nothing: the same session id; or, when session ids
 * can't tell, one starting in the same minute or while this call (or a log chained to it that way) was
 * still going (mayBeSameCall). A later start time alone doesn't make it a separate call.
 * A call found by the number alone (not on a record the proof looks at) proves it only when the number
 * tells a customer (on at most MAX_CUSTOMERS_PER_NUMBER customers' records, as phone matching requires),
 * and the two don't name different customers: logged on nothing, or this call names no customer, or they
 * name the same customer (MetricContext.sameCustomer). A number two customers share doesn't show which one
 * a call logged on the other reached. Numbers compare by their 10 digits, however they are written; a
 * value that isn't a usable number proves nothing.
 * When such a log is the only candidate, `unclear` names it, for a person to check.
 * Logs at the same moment are taken in id order (the lower first), so the evidence and the log named
 * don't depend on the order the logs were read in.
 */
export function returnProof(ctx: MetricContext, c: Activity): ReturnProof {
  let cache = proofCache.get(ctx);
  if (!cache) proofCache.set(ctx, (cache = new Map()));
  const hit = cache.get(c.id);
  if (hit) return hit;
  const now = ctx.asOf.getTime();
  const t = c.occurredAt.getTime();
  const keys = ctx.returnKeys(c);
  const onRecords = keys.length ? ctx.activitiesFor(keys) : [];
  const onTheirRecords = new Set(onRecords.map((a) => a.id));
  const seen = new Set<string>([c.id]);
  const later = [...onRecords, ...callsWithNumber(ctx, c.phoneNumber)]
    .filter((a) => a.occurredAt.getTime() > t && a.occurredAt.getTime() <= now && !seen.has(a.id) && (seen.add(a.id), true))
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let back: Activity | null = null;
  let unclear: Activity | null = null;
  let unclearWhy: ReturnProof["unclearWhy"] = null;
  const doubt = (a: Activity, why: NonNullable<ReturnProof["unclearWhy"]>) => {
    if (unclear) return;
    unclear = a;
    unclearWhy = why;
  };
  const commonNumber = ctx.numberTooCommon(c.phoneNumber);
  let until = t + (c.durationSeconds ?? 0) * 1000;
  for (const a of later) {
    if (a.kind !== "call") continue;
    const bothIds = Boolean(c.callKey && a.callKey);
    if (bothIds && a.callKey === c.callKey) continue;
    const maybeSame = !bothIds && (mayBeSameCall(c, a) || a.occurredAt.getTime() <= until);
    if (maybeSame) until = Math.max(until, a.occurredAt.getTime() + (a.durationSeconds ?? 0) * 1000);
    if (a.direction !== "outbound" && a.result !== "connected") continue;
    if (maybeSame) {
      doubt(a, "same_call");
      continue;
    }
    if (!onTheirRecords.has(a.id)) {
      // Found by the number alone, and the number is on too many customers' records to say who was reached.
      if (commonNumber) {
        doubt(a, "common_number");
        continue;
      }
      // Found by the number alone, logged on another customer's records: no evidence it reached this caller.
      const theirs = keys.length ? activityKeys(a) : [];
      if (theirs.length && !ctx.sameCustomer(keys, theirs)) {
        doubt(a, "other_customer");
        continue;
      }
    }
    back = a;
    break;
  }
  const r: ReturnProof = back ? { back, unclear: null, unclearWhy: null, later } : { back, unclear, unclearWhy, later };
  cache.set(c.id, r);
  return r;
}
