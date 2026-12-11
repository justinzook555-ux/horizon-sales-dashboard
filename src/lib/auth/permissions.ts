import type { Role } from "@/lib/domain/types";

/**
 * Permission rules, enforced on the server for every page and API route.
 *
 * Administrator: everything, including goals, integrations, sync logs.
 * Management:    all reps, comparisons, customer-level records, exports.
 * Sales rep:     team-level metrics, approved leaderboards, their own
 *                dashboard and their own Action Center.
 *
 * On the live site access is by passcode (src/lib/auth/passcode.ts): the
 * admin passcode is "Administrator" and the team passcode is "Management",
 * so everyone with the team passcode sees every rep (the maintainer's
 * decision, December 2026). The "Sales rep" level is only reachable in demo
 * mode's preview. The database's row-level security still keeps out anyone
 * using Supabase's public key directly; the dashboard itself reads with the
 * server key after these checks.
 */

export interface Viewer {
  userId: string;
  email: string | null;
  name: string;
  role: Role;
  /** Salesforce User Id of the rep this login belongs to (reps only). */
  repId: string | null;
}

export class ForbiddenError extends Error {
  constructor(message = "You don't have permission to view this.") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export const isAdmin = (v: Viewer) => v.role === "admin";
export const isManager = (v: Viewer) => v.role === "admin" || v.role === "management";

export function canViewTeamMetrics(v: Viewer): boolean {
  return v.role === "admin" || v.role === "management" || v.role === "rep";
}

/** Individual dashboards: managers see everyone, reps only themselves. */
export function canViewRep(v: Viewer, repId: string): boolean {
  if (isManager(v)) return true;
  return v.role === "rep" && v.repId !== null && v.repId === repId;
}

/** Customer-level records (names, quotes, calls) owned by a rep. */
export function canViewCustomerRecords(v: Viewer, ownerRepId: string): boolean {
  return canViewRep(v, ownerRepId);
}

/** Side-by-side individual figures for every rep (team table, comparisons). */
export function canCompareReps(v: Viewer): boolean {
  return isManager(v);
}

export function canViewLeaderboard(v: Viewer, key: string, repVisible: string[]): boolean {
  if (isManager(v)) return true;
  return v.role === "rep" && repVisible.includes(key);
}

export function canExport(v: Viewer): boolean {
  return isManager(v);
}

export function canManageGoals(v: Viewer): boolean {
  return isAdmin(v);
}

export function canManageReps(v: Viewer): boolean {
  return isAdmin(v);
}

export function canConfigureIntegrations(v: Viewer): boolean {
  return isAdmin(v);
}

export function canViewSyncLogs(v: Viewer): boolean {
  return isAdmin(v);
}

export function canTriggerSync(v: Viewer): boolean {
  return isAdmin(v);
}

/**
 * Rep ids whose records this viewer may see in customer-level lists such
 * as the Action Center. Managers: the requested set. Reps: only their own.
 */
export function visibleRepIds(v: Viewer, requested: string[]): string[] {
  if (isManager(v)) return requested;
  if (v.role === "rep" && v.repId) return requested.includes(v.repId) ? [v.repId] : [];
  return [];
}

export function assert(condition: boolean, message?: string): asserts condition {
  if (!condition) throw new ForbiddenError(message);
}
