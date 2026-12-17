"use server";

import { revalidatePath } from "next/cache";
import { ForbiddenError } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import {
  answerClarification,
  checkOff,
  checkOffMany,
  decide,
  explainCompletion,
  explainMany,
  postpone,
  postponeMany,
  undoCompletion,
  undoMany,
  type CheckResult,
  type Decision,
} from "@/lib/services/checklist";

/**
 * The Action Center checklist's buttons. Each one works out who is signed in
 * on the server and checks they may change that item: the page hiding a
 * button is not security. Nothing here touches Salesforce or contacts a
 * customer; it only records what people did in the dashboard's own database.
 */

export type Simple = { ok: boolean; message?: string };

async function guarded<T>(run: () => Promise<T>, onError: (message: string) => T): Promise<T> {
  try {
    const out = await run();
    revalidatePath("/action-center");
    return out;
  } catch (e) {
    if (e instanceof ForbiddenError) return onError(e.message);
    console.error("[action-center]", e);
    return onError("That didn't save. Check the connection and try again.");
  }
}

const asCheck = (message: string): CheckResult => ({ kind: "error", message });
const asSimple = (message: string): Simple => ({ ok: false, message });

export type ManyResult = { key: string; result: CheckResult }[];

/** A customer's line holds a handful of items; anything else isn't from the page. */
function validKeys(keys: unknown): string[] | null {
  return Array.isArray(keys) && keys.length > 0 && keys.length <= 50 && keys.every((k) => typeof k === "string" && k.length > 0 && k.length <= 200) ? [...new Set(keys as string[])] : null;
}

const manyError = (message: string): ManyResult => [{ key: "", result: { kind: "error", message } }];

export async function checkOffAction(key: string): Promise<CheckResult> {
  return guarded(async () => checkOff(await requireViewer(), key), asCheck);
}

export async function explainAction(key: string, reason: string, text: string): Promise<CheckResult> {
  return guarded(async () => explainCompletion(await requireViewer(), key, reason, text), asCheck);
}

export async function checkOffManyAction(keys: string[]): Promise<ManyResult> {
  const k = validKeys(keys);
  if (!k) return manyError("Nothing to check off.");
  return guarded(async () => checkOffMany(await requireViewer(), k), manyError);
}

export async function explainManyAction(keys: string[], reason: string, text: string): Promise<ManyResult> {
  const k = validKeys(keys);
  if (!k) return manyError("Nothing to explain.");
  return guarded(async () => explainMany(await requireViewer(), k, reason, text), manyError);
}

export async function postponeManyAction(keys: string[], until: string, reason: string): Promise<Simple> {
  const k = validKeys(keys);
  if (!k) return { ok: false, message: "Nothing to postpone." };
  return guarded(async () => {
    const r = await postponeMany(await requireViewer(), k, until, reason);
    return r.ok ? { ok: true } : { ok: false, message: r.message };
  }, asSimple);
}

export async function undoManyAction(keys: string[]): Promise<Simple> {
  const k = validKeys(keys);
  if (!k) return { ok: false, message: "Nothing to undo." };
  return guarded(async () => undoMany(await requireViewer(), k), asSimple);
}

export async function postponeAction(key: string, until: string, reason: string): Promise<Simple> {
  return guarded(async () => {
    const r = await postpone(await requireViewer(), key, until, reason);
    return r.ok ? { ok: true } : { ok: false, message: r.message };
  }, asSimple);
}

export async function undoAction(key: string): Promise<Simple> {
  return guarded(async () => undoCompletion(await requireViewer(), key), asSimple);
}

export async function answerAction(key: string, text: string): Promise<Simple> {
  return guarded(async () => answerClarification(await requireViewer(), key, text), asSimple);
}

export async function decideAction(key: string, decision: Decision, note: string): Promise<Simple> {
  if (!["approve", "reopen", "clarify", "acknowledge"].includes(decision)) return { ok: false, message: "Unknown decision." };
  return guarded(async () => decide(await requireViewer(), key, decision, note), asSimple);
}
