"use server";

import { revalidatePath } from "next/cache";
import { ForbiddenError } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import {
  answerClarification,
  checkOff,
  decide,
  explainCompletion,
  postpone,
  undoCompletion,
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

export async function checkOffAction(key: string): Promise<CheckResult> {
  return guarded(async () => checkOff(await requireViewer(), key), asCheck);
}

export async function explainAction(key: string, reason: string, text: string): Promise<CheckResult> {
  return guarded(async () => explainCompletion(await requireViewer(), key, reason, text), asCheck);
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
