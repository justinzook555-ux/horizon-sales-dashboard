"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { canConfigureIntegrations, canManageGoals, canManageReps, type Viewer } from "@/lib/auth/permissions";
import { forgetPersonalPasscodes, requireViewer } from "@/lib/auth/session";
import { generateRepPasscode, hashRepPasscode, matchRepPasscode, newSalt } from "@/lib/auth/passcode";
import { RULE_GROUPS, businessRulesSchema, type BusinessRules, type FollowUpMilestone } from "@/lib/config/business-rules";
import { MEASURES, type MeasureKey } from "@/lib/config/metrics";
import { PRODUCT_LINES, isPermanentlyExcludedName } from "@/lib/config/roster";
import { RULE_FIELDS } from "@/lib/config/rule-fields";
import { SCORE_METRICS, SCORE_METRIC_DEFS, isScoreMetricKey, type ScoreMetricKey } from "@/lib/config/scorecard";
import { getRepository } from "@/lib/data";
import { referenceTargetInputs } from "@/lib/data/reference-targets";
import type { NewTargetInput } from "@/lib/data/repository";
import { isEffective, type TargetRecord } from "@/lib/metrics/targets";
import { isLeaderboardKey } from "@/lib/metrics/leaderboard";
import { removeTvLink, replaceTvLink } from "@/lib/services/tv";
import { clearDatasetCache, warmDatasetCache } from "@/lib/services/world";
import { dateKeyInTz } from "@/lib/time/calendar";
import { env } from "@/lib/env";
import { canTriggerSync } from "@/lib/auth/permissions";
import { connectionStatus, disconnect as disconnectQuickBooks } from "@/lib/integrations/quickbooks/client";
import { quickBooksMappingSchema, quickBooksMappingProblems, type QuickBooksMapping } from "@/lib/integrations/quickbooks/mapping";
import { resetQuickBooksWatermarks, runQuickBooksSync } from "@/lib/integrations/quickbooks/sync";
import { MAPPING_SECTIONS, salesforceMappingSchema, type MappingSection, type SalesforceMapping } from "@/lib/integrations/salesforce/mapping";
import { initialWatermark, resetWatermarks, runSalesforceSync, type SalesforceObject } from "@/lib/integrations/salesforce/sync";
import { runReconcile } from "@/lib/integrations/reconcile";
import { loadQuickBooksMapping, loadSalesforceMapping, saveQuickBooksMapping, saveSalesforceMapping } from "@/lib/integrations/store";
import { supabaseAdmin } from "@/lib/supabase/admin";

/**
 * Settings changes. Every action re-checks the visitor's access level on
 * the server (the page hiding a button is not security), validates input,
 * and is recorded in the audit log by the repository.
 */

type Tab = "reps" | "scorecard" | "goals" | "rules" | "integrations";

function done(tab: Tab, kind: "ok" | "error", message: string): never {
  redirect(`/settings?tab=${tab}&${kind}=${encodeURIComponent(message)}`);
}

/** After a settings change: redraw the pages (rules, roster and targets are read on every view). */
function refresh() {
  revalidatePath("/", "layout");
}

/**
 * After the records themselves changed outside a sync (a sync finished, or
 * QuickBooks settings that change which sales are counted): read them again
 * and share the fresh copy, so every server shows the change.
 */
async function refreshRecords() {
  if (!(await warmDatasetCache())) clearDatasetCache("database");
  revalidatePath("/", "layout");
}

async function guard(tab: Tab, allowed: (v: Viewer) => boolean): Promise<Viewer> {
  const viewer = await requireViewer();
  if (!allowed(viewer)) done(tab, "error", "Only administrators can change this.");
  return viewer;
}

const actorOf = (v: Viewer) => v.email ?? v.name;
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const SF_USER_ID = /^005[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// Representatives
// ---------------------------------------------------------------------------

export async function saveRepAction(form: FormData) {
  const viewer = await guard("reps", canManageReps);
  const repo = getRepository();
  // Either picked from the synced Salesforce users ("id|name") or typed in.
  const [pickedId, ...pickedName] = str(form, "sfUser").split("|");
  const id = str(form, "id") || pickedId;
  const name = str(form, "name") || pickedName.join("|");
  const productLines = form.getAll("productLines").map(String).filter((p) => (PRODUCT_LINES as readonly string[]).includes(p));
  const active = form.get("active") === "on";
  const existing = (await repo.getReps()).find((r) => r.id === id);

  if (!SF_USER_ID.test(id)) done("reps", "error", "That isn't a Salesforce User Id. It should be 15 or 18 characters and start with 005.");
  if (!name) done("reps", "error", "Enter the rep's name as it appears in Salesforce.");
  if (isPermanentlyExcludedName(name) || existing?.excluded) done("reps", "error", `${name} is permanently excluded from reporting and can't be added or activated.`);
  if (!productLines.length) done("reps", "error", "Choose at least one product line.");

  // Keep the chosen primary line first.
  const primary = str(form, "primary");
  const ordered = primary && productLines.includes(primary) ? [primary, ...productLines.filter((p) => p !== primary)] : productLines;
  try {
    await repo.saveRep({ id, name, email: existing?.email ?? null, productLines: ordered, active, excluded: false }, actorOf(viewer));
  } catch (e) {
    done("reps", "error", (e as Error).message);
  }
  refresh();
  done("reps", "ok", existing ? `Saved ${name}.` : `Added ${name}.`);
}

export async function setRepActiveAction(form: FormData) {
  const viewer = await guard("reps", canManageReps);
  const repo = getRepository();
  const rep = (await repo.getReps()).find((r) => r.id === str(form, "id"));
  if (!rep) done("reps", "error", "Rep not found.");
  const active = str(form, "active") === "true";
  if (active && rep.excluded) done("reps", "error", `${rep.name} is permanently excluded.`);
  await repo.saveRep({ ...rep, active }, actorOf(viewer));
  refresh();
  done("reps", "ok", `${rep.name} is now ${active ? "active" : "inactive"}.`);
}

export async function removeRepAction(form: FormData) {
  const viewer = await guard("reps", canManageReps);
  const repo = getRepository();
  const rep = (await repo.getReps()).find((r) => r.id === str(form, "id"));
  if (!rep) done("reps", "error", "Rep not found.");
  if (rep.excluded) done("reps", "error", "Permanently excluded people stay on the list so they are always filtered out.");
  await repo.deleteRep(rep.id, actorOf(viewer));
  refresh();
  done("reps", "ok", `Removed ${rep.name} from the roster. Their Salesforce records are unchanged.`);
}

// ---------------------------------------------------------------------------
// Personal passcodes (so the Action Center knows which salesperson is signed in)
// ---------------------------------------------------------------------------

export type PasscodeResult = { ok: true; code: string; name: string } | { ok: false; message: string };

/**
 * Creates or resets a salesperson's personal passcode. The passcode is shown
 * once, to the administrator, and stored only as a salted hash. Resetting
 * signs out every device that used the old one.
 */
export async function createRepPasscodeAction(repId: string): Promise<PasscodeResult> {
  const viewer = await requireViewer();
  if (!canManageReps(viewer)) return { ok: false, message: "Only administrators can create personal passcodes." };
  if (env.dataMode === "live" && !process.env.ADMIN_PASSCODE?.trim()) return { ok: false, message: "ADMIN_PASSCODE isn't set in Vercel." };
  const repo = getRepository();
  const rep = (await repo.getReps()).find((r) => r.id === repId);
  if (!rep || rep.excluded) return { ok: false, message: "Rep not found." };
  if (!rep.active) return { ok: false, message: `${rep.name} is inactive. Activate them first.` };
  const codes = await repo.getRepPasscodes();
  const existing = codes.find((c) => c.repId === repId);
  // Six digits can repeat; make sure nobody else already has this one.
  const others = codes.filter((c) => c.repId !== repId);
  let code = generateRepPasscode();
  for (let i = 0; (await matchRepPasscode(code, others)) !== null; i++) {
    if (i >= 20) return { ok: false, message: "Couldn't find an unused passcode. Try again." };
    code = generateRepPasscode();
  }
  const salt = newSalt();
  try {
    await repo.setRepPasscode(
      {
        repId,
        salt,
        hash: await hashRepPasscode(code, salt),
        // Always higher than any earlier version, even after "Turn off", so old devices stay signed out.
        version: Math.max((existing?.version ?? 0) + 1, Math.floor(Date.now() / 1000)),
        setAt: new Date().toISOString(),
        setBy: actorOf(viewer),
      },
      actorOf(viewer),
    );
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  forgetPersonalPasscodes();
  revalidatePath("/settings");
  return { ok: true, code, name: rep.name };
}

export async function removeRepPasscodeAction(form: FormData) {
  const viewer = await guard("reps", canManageReps);
  const repo = getRepository();
  const rep = (await repo.getReps()).find((r) => r.id === str(form, "id"));
  if (!rep) done("reps", "error", "Rep not found.");
  await repo.removeRepPasscode(rep.id, actorOf(viewer));
  forgetPersonalPasscodes();
  revalidatePath("/settings");
  done("reps", "ok", `${rep.name}'s personal passcode is turned off. Devices that used it are signed out.`);
}

// ---------------------------------------------------------------------------
// The office TV's link (the scoreboard only; see lib/auth/tv-link.ts)
// ---------------------------------------------------------------------------

export async function replaceTvLinkAction() {
  const viewer = await guard("reps", canManageReps);
  try {
    await replaceTvLink(actorOf(viewer));
  } catch (e) {
    done("reps", "error", (e as Error).message);
  }
  revalidatePath("/settings");
  done("reps", "ok", "New TV link made. Open it once on the TV. TVs using an older link are signed out.");
}

export async function removeTvLinkAction() {
  const viewer = await guard("reps", canManageReps);
  await removeTvLink(actorOf(viewer));
  revalidatePath("/settings");
  done("reps", "ok", "TV link turned off. TVs that used it are signed out.");
}

// ---------------------------------------------------------------------------
// Goals and benchmarks
// ---------------------------------------------------------------------------

const TARGET_STATUSES = ["proposed", "provisional", "approved"] as const;
const BENCHMARK_STATUSES = ["unverified", "verified"] as const;

export async function addTargetAction(form: FormData) {
  const viewer = await guard("goals", canManageGoals);
  const repo = getRepository();
  const rules = await repo.getRules();
  const measure = str(form, "measure") as MeasureKey;
  const def = MEASURES[measure];
  const scope = str(form, "scope");
  const kind = str(form, "kind");
  const status = str(form, "status");
  const value = Number(str(form, "value").replace(/[$,%\s]/g, ""));
  const effectiveFrom = str(form, "effectiveFrom") || dateKeyInTz(new Date(), rules.timezone);
  let scopeId: string | null = null;

  if (!def || !def.targetable) done("goals", "error", "Choose a measure.");
  if (scope !== "company" && scope !== "product_line" && scope !== "rep") done("goals", "error", "Choose who the target applies to.");
  if (kind !== "target" && kind !== "benchmark") done("goals", "error", "Choose target or benchmark.");
  const okStatus = kind === "target" ? (TARGET_STATUSES as readonly string[]).includes(status) : (BENCHMARK_STATUSES as readonly string[]).includes(status);
  if (!okStatus) done("goals", "error", kind === "target" ? "A target is proposed, provisional or approved." : "A benchmark is unverified or verified.");
  if (!Number.isFinite(value) || value < 0) done("goals", "error", "Enter a number for the value.");
  if (def.unit === "percent" && value > 100) done("goals", "error", "A percentage can't be more than 100.");
  if (!DATE_KEY.test(effectiveFrom)) done("goals", "error", "Enter the start date as YYYY-MM-DD.");
  if (scope === "rep") {
    scopeId = str(form, "repId");
    if (!(await repo.getReps()).some((r) => r.id === scopeId && !r.excluded)) done("goals", "error", "Choose a rep.");
  } else if (scope === "product_line") {
    scopeId = str(form, "productLine");
    if (!(PRODUCT_LINES as readonly string[]).includes(scopeId)) done("goals", "error", "Choose a product line.");
  }

  const input: NewTargetInput = {
    measure,
    scope,
    scopeId,
    kind,
    status: status as NewTargetInput["status"],
    value,
    effectiveFrom,
    source: str(form, "source") || `Entered by ${viewer.name}`,
    notes: str(form, "notes") || null,
  };
  try {
    await repo.addTarget(input, actorOf(viewer));
  } catch (e) {
    done("goals", "error", (e as Error).message);
  }
  refresh();
  done("goals", "ok", `Saved. Any earlier ${kind} for the same measure and scope now ends the day before ${effectiveFrom}; it stays in the history.`);
}

export async function endTargetAction(form: FormData) {
  const viewer = await guard("goals", canManageGoals);
  const repo = getRepository();
  const id = str(form, "id");
  const effectiveTo = str(form, "effectiveTo");
  if (!DATE_KEY.test(effectiveTo)) done("goals", "error", "Enter the end date as YYYY-MM-DD.");
  if (!(await repo.getTargets()).some((t) => t.id === id)) done("goals", "error", "Record not found.");
  await repo.endTarget(id, effectiveTo, actorOf(viewer));
  refresh();
  done("goals", "ok", `Ended on ${effectiveTo}. The record stays in the history.`);
}

/** Loads the specification's reference figures, skipping any already present. */
export async function loadReferenceFiguresAction() {
  const viewer = await guard("goals", canManageGoals);
  const repo = getRepository();
  const rules = await repo.getRules();
  const [reps, existing] = await Promise.all([repo.getReps(), repo.getTargets()]);
  const { inputs, unmatched } = referenceTargetInputs(reps, dateKeyInTz(new Date(), rules.timezone));
  let added = 0;
  for (const i of inputs) {
    const dup = existing.some((t) => t.measure === i.measure && t.scope === i.scope && t.scopeId === i.scopeId && t.kind === i.kind && t.value === i.value && t.source === i.source);
    if (dup) continue;
    await repo.addTarget(i, actorOf(viewer));
    added++;
  }
  refresh();
  const extra = unmatched.length ? ` Not matched to a roster rep (add them first): ${unmatched.join(", ")}.` : "";
  done("goals", "ok", `Loaded ${added} reference figure${added === 1 ? "" : "s"} (all marked unverified, provisional or proposed).${extra}`);
}

// ---------------------------------------------------------------------------
// Scorecard
// ---------------------------------------------------------------------------

/** Team score goal, and which categories' data management has verified (only those count toward scores). */
export async function saveScorecardSettingsAction(form: FormData) {
  const viewer = await guard("scorecard", canManageGoals);
  const repo = getRepository();
  const current = await repo.getRules();
  const teamScoreTarget = Number(str(form, "teamScoreTarget"));
  if (!Number.isFinite(teamScoreTarget) || teamScoreTarget < 1 || teamScoreTarget > 100) done("scorecard", "error", "The team score goal must be between 1% and 100%.");
  const scored = SCORE_METRICS.filter((k) => form.get(`score:${k}`) === "on");
  // Keep data marks that aren't on this form: "engagement" (talk after quote) is no longer
  // scored, but its mark still tells the Action Center to trust that data.
  const kept = current.scorecard.scoredMetrics.filter((k) => !isScoreMetricKey(k));
  const scoredMetrics = [...kept, ...scored];
  const parsed = businessRulesSchema.safeParse({ ...current, scorecard: { teamScoreTarget, scoredMetrics } });
  if (!parsed.success) done("scorecard", "error", parsed.error.issues[0].message);
  await repo.saveRules(parsed.data, actorOf(viewer));
  refresh();
  done("scorecard", "ok", `Saved. ${scored.length} of ${SCORE_METRICS.length} categories are marked verified and count toward scores.`);
}

const SCORE_MEASURES = new Set<string>(SCORE_METRICS.map((k) => SCORE_METRIC_DEFS[k].measure));
const METRIC_BY_MEASURE = new Map<string, ScoreMetricKey>(SCORE_METRICS.map((k) => [SCORE_METRIC_DEFS[k].measure, k]));

function currentTarget(targets: TargetRecord[], measure: string, scope: string, scopeId: string | null, onKey: string): TargetRecord | null {
  const list = targets
    .filter((t) => t.kind === "target" && t.measure === measure && t.scope === scope && (t.scopeId ?? null) === scopeId && isEffective(t, onKey))
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1));
  return list[0] ?? null;
}

/**
 * Saves a grid of scorecard targets. Fields are named
 * t|<measure>|<company|product_line|rep>|<scopeId or empty>. Only changed
 * cells are saved; an empty cell changes nothing (end a target in
 * Goals & benchmarks). Talk time is entered in hours and stored in minutes.
 */
export async function saveScorecardTargetsAction(form: FormData) {
  const viewer = await guard("scorecard", canManageGoals);
  const repo = getRepository();
  const rules = await repo.getRules();
  const today = dateKeyInTz(new Date(), rules.timezone);
  const status = str(form, "status");
  const effectiveFrom = str(form, "effectiveFrom") || today;
  const source = str(form, "source") || `Entered by ${viewer.name}`;
  if (!(TARGET_STATUSES as readonly string[]).includes(status)) done("scorecard", "error", "Choose proposed, provisional or approved.");
  if (!DATE_KEY.test(effectiveFrom)) done("scorecard", "error", "Enter the start date as YYYY-MM-DD.");
  const [reps, targets] = await Promise.all([repo.getReps(), repo.getTargets()]);
  const repIds = new Set(reps.filter((r) => !r.excluded).map((r) => r.id));

  const changes: NewTargetInput[] = [];
  for (const [name, raw] of form.entries()) {
    if (!name.startsWith("t|")) continue;
    const text = String(raw).trim().replace(/[$,%\s]/g, "");
    if (!text) continue;
    const [, measure, scope, rawId] = name.split("|");
    const scopeId = rawId || null;
    const metric = METRIC_BY_MEASURE.get(measure);
    if (!SCORE_MEASURES.has(measure) || !metric) done("scorecard", "error", "Unknown measure.");
    if (scope !== "company" && scope !== "product_line" && scope !== "rep") done("scorecard", "error", "Unknown scope.");
    if (scope === "rep" && !repIds.has(scopeId ?? "")) done("scorecard", "error", "A rep in the grid is not on the roster.");
    if (scope === "product_line" && !(PRODUCT_LINES as readonly string[]).includes(scopeId ?? "")) done("scorecard", "error", "Unknown product line.");
    const def = SCORE_METRIC_DEFS[metric];
    let value = Number(text);
    if (!Number.isFinite(value) || value < 0) done("scorecard", "error", `${def.label}: enter a number.`);
    if (def.unit === "percent" && value > 100) done("scorecard", "error", `${def.label}: a percentage can't be more than 100.`);
    if (def.unit === "hours_per_week") value = Math.round(value * 60 * 100) / 100;
    const existing = currentTarget(targets, measure, scope, scopeId, effectiveFrom);
    // Unchanged numbers are left alone (their status too), so saving one cell never re-marks the rest.
    if (existing && Math.abs(existing.value - value) < 1e-9) continue;
    changes.push({ measure: measure as MeasureKey, scope, scopeId, kind: "target", status: status as NewTargetInput["status"], value, effectiveFrom, source, notes: null });
  }
  if (!changes.length) done("scorecard", "ok", "Nothing changed.");
  try {
    for (const c of changes) await repo.addTarget(c, actorOf(viewer));
  } catch (e) {
    done("scorecard", "error", (e as Error).message);
  }
  refresh();
  done("scorecard", "ok", `Saved ${changes.length} target${changes.length === 1 ? "" : "s"} from ${effectiveFrom}. Earlier values stay in the history.`);
}

const APPROVE_SCOPES = ["company", "product_line", "rep"] as const;
const SCOPE_WORDS: Record<(typeof APPROVE_SCOPES)[number], string> = { company: "company-wide", product_line: "product-line", rep: "rep" };

/**
 * Approves the scorecard targets in effect today for one scope (company,
 * product line or rep). Only approved targets count toward scores. The
 * approval is a new record with the same value and start date, so the
 * history shows what was proposed and when it was approved.
 */
export async function approveScorecardTargetsAction(form: FormData) {
  const viewer = await guard("scorecard", canManageGoals);
  const scope = str(form, "scope");
  if (!(APPROVE_SCOPES as readonly string[]).includes(scope)) done("scorecard", "error", "Unknown scope.");
  const repo = getRepository();
  const rules = await repo.getRules();
  const today = dateKeyInTz(new Date(), rules.timezone);
  const targets = await repo.getTargets();
  const waiting = targets.filter((t) => t.kind === "target" && t.scope === scope && SCORE_MEASURES.has(t.measure) && isEffective(t, today) && t.status !== "approved");
  // One per measure and scope id: the record in effect today.
  const byKey = new Map<string, TargetRecord>();
  for (const t of waiting) {
    const k = `${t.measure}|${t.scopeId ?? ""}`;
    const cur = currentTarget(targets, t.measure, t.scope, t.scopeId ?? null, today);
    if (cur && cur.id === t.id) byKey.set(k, t);
  }
  const words = SCOPE_WORDS[scope as (typeof APPROVE_SCOPES)[number]];
  if (!byKey.size) done("scorecard", "ok", `Every ${words} target in effect is already approved.`);
  try {
    for (const t of byKey.values()) {
      await repo.addTarget(
        {
          measure: t.measure,
          scope: t.scope,
          scopeId: t.scopeId,
          kind: "target",
          status: "approved",
          value: t.value,
          effectiveFrom: t.effectiveFrom,
          source: t.source,
          notes: `Approved by ${viewer.name} on ${today}${t.notes ? `. ${t.notes}` : ""}`,
        },
        actorOf(viewer),
      );
    }
  } catch (e) {
    done("scorecard", "error", (e as Error).message);
  }
  refresh();
  done("scorecard", "ok", `Approved ${byKey.size} ${words} target${byKey.size === 1 ? "" : "s"}. They now count toward scores in verified categories.`);
}

/** Adds the recommended company-wide starting targets (as proposed) where they differ from what is in effect. */
export async function applyRecommendedTargetsAction() {
  const viewer = await guard("scorecard", canManageGoals);
  const repo = getRepository();
  const rules = await repo.getRules();
  const today = dateKeyInTz(new Date(), rules.timezone);
  const targets = await repo.getTargets();
  let added = 0;
  for (const k of SCORE_METRICS) {
    const rec = SCORE_METRIC_DEFS[k].recommendation;
    if (rec.scope !== "company" || rec.value === null) continue;
    const existing = currentTarget(targets, SCORE_METRIC_DEFS[k].measure, "company", null, today);
    if (existing && existing.value === rec.value) continue;
    await repo.addTarget(
      {
        measure: SCORE_METRIC_DEFS[k].measure,
        scope: "company",
        scopeId: null,
        kind: "target",
        status: "proposed",
        value: rec.value,
        effectiveFrom: today,
        source: "Recommended starting target (scorecard brief, December 2026)",
        notes: rec.text,
      },
      actorOf(viewer),
    );
    added++;
  }
  refresh();
  done(
    "scorecard",
    "ok",
    added
      ? `Added ${added} recommended company target${added === 1 ? "" : "s"} as proposed, starting today. They count toward scores once approved.`
      : "The recommended company targets are already in effect.",
  );
}

// ---------------------------------------------------------------------------
// Business rules
// ---------------------------------------------------------------------------

function parseRules(form: FormData, current: BusinessRules): BusinessRules {
  const next: Record<string, unknown> = { ...current };
  for (const [key, meta] of Object.entries(RULE_FIELDS)) {
    const name = `rule:${key}`;
    switch (meta.type) {
      case "bool":
        next[key] = form.get(name) === "true";
        break;
      case "int":
      case "number":
      case "weekday":
        next[key] = Number(str(form, name));
        break;
      case "weekdays":
        next[key] = form.getAll(name).map(Number).sort((a, b) => a - b);
        break;
      case "dates":
      case "strings":
        next[key] = str(form, name)
          .split(/[\n,]/)
          .map((x) => x.trim())
          .filter(Boolean);
        break;
      case "leaderboards":
        next[key] = form.getAll(name).map(String).filter(isLeaderboardKey);
        break;
      case "milestones": {
        const rows: FollowUpMilestone[] = [];
        for (let i = 0; i < 8; i++) {
          const k = str(form, `ms:${i}:key`);
          if (!k) continue;
          rows.push({
            key: k,
            label: str(form, `ms:${i}:label`) || k,
            basis: str(form, `ms:${i}:basis`) === "business_days" ? "business_days" : "calendar_days",
            startOffset: Number(str(form, `ms:${i}:start`)),
            endOffset: Number(str(form, `ms:${i}:end`)),
          });
        }
        next[key] = rows;
        break;
      }
      default:
        next[key] = str(form, name);
    }
  }
  next.confirmedRules = RULE_GROUPS.filter((g) => form.get(`confirm:${g.key}`) === "on").map((g) => g.key);
  return next as BusinessRules;
}

export async function saveRulesAction(form: FormData) {
  const viewer = await guard("rules", canManageGoals);
  const repo = getRepository();
  const candidate = parseRules(form, await repo.getRules());
  const parsed = businessRulesSchema.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = RULE_FIELDS[issue.path[0] as keyof typeof RULE_FIELDS]?.label ?? String(issue.path[0]);
    done("rules", "error", `${field}: ${issue.message}`);
  }
  const r = parsed.data;
  if (r.dayStart >= r.dayEnd) done("rules", "error", "The business day must end after it starts.");
  for (const m of r.followUpMilestones) {
    if (m.endOffset < m.startOffset) done("rules", "error", `Follow-up window "${m.label}" ends before it starts.`);
  }
  if (new Set(r.followUpMilestones.map((m) => m.key)).size !== r.followUpMilestones.length) done("rules", "error", "Each follow-up window needs its own short key.");
  await repo.saveRules(r, actorOf(viewer));
  refresh();
  done("rules", "ok", "Business rules saved. Every page now uses the new rules.");
}

// ---------------------------------------------------------------------------
// Integrations
// ---------------------------------------------------------------------------

export async function setQuickBooksForSalesAction(form: FormData) {
  const viewer = await guard("integrations", canConfigureIntegrations);
  const on = str(form, "value") === "true";
  if (on && env.dataMode === "live") {
    if (!(await connectionStatus()).connected) done("integrations", "error", "Connect QuickBooks first.");
    const problems = quickBooksMappingProblems(await loadQuickBooksMapping());
    if (problems.length) done("integrations", "error", `QuickBooks isn't ready to be the sales source: ${problems.join(" ")}`);
  }
  await getRepository().setIntegrationSetting("quickbooks.use_for_sales", on, actorOf(viewer));
  await refreshRecords();
  done(
    "integrations",
    "ok",
    on ? "Dollars sold now come from QuickBooks." : "Dollars sold now come from Salesforce closed-won opportunities (labelled provisional).",
  );
}

// ---------------------------------------------------------------------------
// Connections: field mappings, QuickBooks rep matching, manual syncs
// ---------------------------------------------------------------------------

function liveOnly() {
  if (env.dataMode !== "live") done("integrations", "error", "Demo mode has no Salesforce or QuickBooks connection, so connection settings can't be changed here.");
}

const list = (f: FormData, k: string) =>
  str(f, k)
    .split(/[\n,]/)
    .map((x) => x.trim())
    .filter(Boolean);
const optional = (f: FormData, k: string) => str(f, k) || null;

/** Which synced objects depend on each mapping section (re-read when it changes). */
const SECTION_OBJECTS: Record<MappingSection, SalesforceObject[]> = {
  leads: ["leads"],
  opportunities: ["opportunities"],
  quotes: ["quotes", "quote_files"],
  calls: ["tasks"],
  emails: ["tasks"],
  tasks: ["tasks"],
  sequences: ["sequences"],
  productLines: ["leads", "opportunities"],
};

function readSalesforceSection(form: FormData, key: MappingSection, current: SalesforceMapping): SalesforceMapping[MappingSection] {
  const verified = form.get("verified") === "on";
  switch (key) {
    case "leads":
      return {
        verified,
        productLineField: optional(form, "productLineField"),
        threeDFields: list(form, "threeDFields"),
        phoneFields: form.has("phoneFields") ? list(form, "phoneFields") : current.leads.phoneFields,
      };
    case "opportunities":
      return {
        verified,
        productLineField: optional(form, "productLineField"),
        threeDFields: list(form, "threeDFields"),
        closedAtField: str(form, "closedAtField"),
        wonStageValues: list(form, "wonStageValues"),
        amountField: str(form, "amountField"),
        contactField: optional(form, "contactField"),
        phoneFields: form.has("phoneFields") ? list(form, "phoneFields") : current.opportunities.phoneFields,
      };
    case "quotes":
      return {
        verified,
        object: str(form, "object"),
        opportunityField: str(form, "opportunityField"),
        amountField: str(form, "amountField"),
        sentAtField: optional(form, "sentAtField"),
        statusField: optional(form, "statusField"),
        nameField: optional(form, "nameField"),
        pdfFilesAreQuotes: str(form, "pdfFilesAreQuotes") === "true",
      };
    case "calls": {
      const secs = str(form, "connectedIfSecondsAtLeast");
      return {
        verified,
        directionField: str(form, "directionField"),
        inboundValues: list(form, "inboundValues"),
        outboundValues: list(form, "outboundValues"),
        durationSecondsField: str(form, "durationSecondsField"),
        resultField: optional(form, "resultField"),
        connectedValues: list(form, "connectedValues"),
        voicemailValues: list(form, "voicemailValues"),
        missedValues: list(form, "missedValues"),
        connectedIfSecondsAtLeast: secs ? Number(secs) : null,
        callKeyField: optional(form, "callKeyField"),
        occurredAtField: str(form, "occurredAtField"),
        toNumberField: form.has("toNumberField") ? optional(form, "toNumberField") : current.calls.toNumberField,
        fromNumberField: form.has("fromNumberField") ? optional(form, "fromNumberField") : current.calls.fromNumberField,
      };
    }
    case "emails":
      return {
        verified,
        taskWithoutMessage: str(form, "taskWithoutMessage") === "outbound" ? "outbound" : "ignore",
        automatedSubjectContains: list(form, "automatedSubjectContains"),
        automatedFromAddresses: list(form, "automatedFromAddresses"),
      };
    case "tasks":
      return {
        verified,
        conversationTypeValues: list(form, "conversationTypeValues"),
        administrativeTypeValues: list(form, "administrativeTypeValues"),
        automatedUserIds: list(form, "automatedUserIds"),
      };
    case "sequences":
      return {
        verified,
        object: optional(form, "object"),
        leadField: optional(form, "leadField"),
        contactField: optional(form, "contactField"),
        opportunityField: optional(form, "opportunityField"),
        accountField: optional(form, "accountField"),
        sequenceField: optional(form, "sequenceField"),
        dateField: optional(form, "dateField"),
        statusField: optional(form, "statusField"),
        countedValues: list(form, "countedValues"),
        nameField: optional(form, "nameField"),
      };
    case "productLines": {
      const aliases: Record<string, string> = {};
      for (const line of str(form, "aliases").split("\n")) {
        const [from, to] = line.split("=").map((x) => x?.trim());
        if (!from) continue;
        if (!to || !(PRODUCT_LINES as readonly string[]).includes(to)) {
          done("integrations", "error", `Product line alias "${line.trim()}" must look like: Salesforce value = ${PRODUCT_LINES.join(" / ")}`);
        }
        aliases[from] = to;
      }
      return { verified, aliases };
    }
  }
  return current[key];
}

export async function saveSalesforceMappingAction(form: FormData) {
  const viewer = await guard("integrations", canConfigureIntegrations);
  liveOnly();
  const key = str(form, "section") as MappingSection;
  const section = MAPPING_SECTIONS.find((s) => s.key === key);
  if (!section) done("integrations", "error", "Unknown mapping section.");
  const current = await loadSalesforceMapping();
  const candidate = { ...current, [key]: readSalesforceSection(form, key, current) };
  const parsed = salesforceMappingSchema.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    done("integrations", "error", `${section.label} → ${issue.path.slice(1).join(".")}: ${issue.message}`);
  }
  const next = parsed.data;
  const before = JSON.stringify({ ...current[key], verified: null });
  const after = JSON.stringify({ ...next[key], verified: null });
  const verifiedNow = next[key].verified && !current[key].verified;
  await saveSalesforceMapping(next, actorOf(viewer), `${section.label}: ${next[key].verified ? "verified" : "not verified"}${before !== after ? ", fields changed" : ""}`);
  // A changed or newly verified section means older records must be read again.
  let reread = "";
  if (before !== after || verifiedNow) {
    await resetWatermarks(initialWatermark(), SECTION_OBJECTS[key]);
    reread = " The affected Salesforce records will be re-imported over the next few syncs.";
  }
  refresh();
  done("integrations", "ok", `Saved the ${section.label} mapping.${reread}`);
}

export async function saveQuickBooksMappingAction(form: FormData) {
  const viewer = await guard("integrations", canConfigureIntegrations);
  liveOnly();
  const current = await loadQuickBooksMapping();
  const parsed = quickBooksMappingSchema.safeParse({
    verified: form.get("verified") === "on",
    repSource: str(form, "repSource"),
    repCustomFieldName: optional(form, "repCustomFieldName"),
    dealGrouping: str(form, "dealGrouping"),
    dealCustomFieldName: optional(form, "dealCustomFieldName"),
    docNumberSeparator: str(form, "docNumberSeparator") || "-",
    amountBasis: str(form, "amountBasis"),
    includeSalesReceipts: form.get("includeSalesReceipts") === "on",
    includeCredits: form.get("includeCredits") === "on",
    productLineSource: str(form, "productLineSource"),
    productLineCustomFieldName: optional(form, "productLineCustomFieldName"),
    opportunityCustomFieldName: optional(form, "opportunityCustomFieldName"),
  } satisfies Record<keyof QuickBooksMapping, unknown>);
  if (!parsed.success) done("integrations", "error", `QuickBooks mapping: ${parsed.error.issues[0].path.join(".")}: ${parsed.error.issues[0].message}`);
  const next = parsed.data;
  const changed = JSON.stringify({ ...current, verified: null }) !== JSON.stringify({ ...next, verified: null });
  await saveQuickBooksMapping(next, actorOf(viewer), `QuickBooks mapping ${next.verified ? "verified" : "not verified"}${changed ? ", settings changed" : ""}`);
  if (changed) {
    const excluded = [...(next.includeSalesReceipts ? [] : ["SalesReceipt"]), ...(next.includeCredits ? [] : ["CreditMemo", "RefundReceipt"])];
    if (excluded.length) await supabaseAdmin().from("sales_transactions").update({ is_deleted: true, synced_at: new Date().toISOString() }).in("txn_type", excluded);
    await resetQuickBooksWatermarks();
  }
  // Using QuickBooks for sales requires a ready mapping: switch back if it no longer is.
  let note = "";
  if (quickBooksMappingProblems(next).length && (await getRepository().getIntegrationSetting("quickbooks.use_for_sales"))) {
    await getRepository().setIntegrationSetting("quickbooks.use_for_sales", false, actorOf(viewer));
    note = " Dollars sold switched back to Salesforce (provisional) until the mapping is verified again.";
  }
  await refreshRecords();
  done("integrations", "ok", `Saved the QuickBooks mapping.${changed ? " QuickBooks transactions will be re-read on the next sync." : ""}${note}`);
}

export async function mapQuickBooksRepAction(form: FormData) {
  const viewer = await guard("integrations", canConfigureIntegrations);
  liveOnly();
  const key = str(form, "key");
  const repId = str(form, "repId");
  if (!key) done("integrations", "error", "Missing QuickBooks value.");
  const db = supabaseAdmin();
  const lower = key.toLowerCase();
  const pattern = key.replace(/[\\%_]/g, (c) => `\\${c}`);
  if (repId) {
    const rep = (await getRepository().getReps()).find((r) => r.id === repId && !r.excluded);
    if (!rep) done("integrations", "error", "Choose a rep from the roster.");
    const { error } = await db.from("rep_external_ids").upsert({ source: "quickbooks", external_key: lower, rep_id: repId });
    if (error) done("integrations", "error", error.message);
    await db.from("sales_transactions").update({ rep_id: repId, synced_at: new Date().toISOString() }).ilike("rep_key", pattern);
    await db.from("audit_log").insert({ actor: actorOf(viewer), action: "quickbooks.rep_match", detail: `"${key}" → ${rep.name}` });
  } else {
    await db.from("rep_external_ids").delete().eq("source", "quickbooks").eq("external_key", lower);
    await db.from("sales_transactions").update({ rep_id: null, synced_at: new Date().toISOString() }).ilike("rep_key", pattern);
    await db.from("audit_log").insert({ actor: actorOf(viewer), action: "quickbooks.rep_match", detail: `"${key}" unmatched` });
  }
  await refreshRecords();
  done("integrations", "ok", repId ? `QuickBooks "${key}" now counts toward that rep.` : `QuickBooks "${key}" is no longer matched to a rep.`);
}

export async function disconnectQuickBooksAction() {
  const viewer = await guard("integrations", canConfigureIntegrations);
  liveOnly();
  await disconnectQuickBooks();
  await getRepository().setIntegrationSetting("quickbooks.use_for_sales", false, actorOf(viewer));
  await supabaseAdmin().from("audit_log").insert({ actor: actorOf(viewer), action: "quickbooks.disconnect", detail: "Disconnected QuickBooks" });
  await refreshRecords();
  done("integrations", "ok", "QuickBooks disconnected. Dollars sold now use Salesforce (provisional). Imported transactions are kept.");
}

/**
 * One round of a manual sync, for the Sync now button. It returns the result
 * instead of reloading the page, so the button can start another round by
 * itself while a long import still has more to read (see sync-now-button.tsx).
 */
export async function syncRoundAction(source: string): Promise<{ ok: boolean; message: string; read: number; written: number; more: boolean; busy: boolean }> {
  await guard("integrations", canTriggerSync);
  liveOnly();
  let result;
  if (source === "salesforce") result = await runSalesforceSync({ job: "manual", deadline: Date.now() + 200_000 });
  else if (source === "quickbooks") result = await runQuickBooksSync({ job: "manual" });
  else if (source === "reconcile") result = await runReconcile();
  else return { ok: false, message: "Unknown source.", read: 0, written: 0, more: false, busy: false };
  // The cache is cleared once, when all rounds are done (syncFinishedAction):
  // clearing it after every round would make everyone else's pages wait.
  const ok = result.status === "success" || result.status === "partial" || (result.status === "skipped" && result.busy === true);
  return { ok, message: result.message, read: result.read, written: result.written, more: result.more === true, busy: result.busy === true };
}

/** Called once the Sync now button has finished all its rounds: show the new data everywhere. */
export async function syncFinishedAction() {
  await guard("integrations", canTriggerSync);
  await refreshRecords();
}
