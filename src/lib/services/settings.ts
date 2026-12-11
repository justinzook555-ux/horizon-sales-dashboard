import "server-only";
import { KPI_ORDER } from "@/lib/config/metrics";
import { canConfigureIntegrations, canManageUsers, isManager, ForbiddenError, type Viewer } from "@/lib/auth/permissions";
import { configurationChecklist, env, quickbooksConfigured, salesforceConfigured } from "@/lib/env";
import { computeBaseline } from "@/lib/metrics/baseline";
import { connectionStatus, type QuickBooksConnection } from "@/lib/integrations/quickbooks/client";
import { DEFAULT_QUICKBOOKS_MAPPING, quickBooksMappingProblems, type QuickBooksMapping } from "@/lib/integrations/quickbooks/mapping";
import { latestQualityReport, type QualityReport } from "@/lib/integrations/reconcile";
import { DEFAULT_SALESFORCE_MAPPING, blockingReason, type SalesforceMapping } from "@/lib/integrations/salesforce/mapping";
import { loadQuickBooksMapping, loadSalesforceMapping } from "@/lib/integrations/store";
import { fetchAll, supabaseAdmin } from "@/lib/supabase/admin";
import { loadWorld } from "./world";

/** Data for each Settings tab. Every loader re-checks the viewer's role. */

export async function settingsBase(viewer: Viewer) {
  if (!isManager(viewer)) throw new ForbiddenError("Settings are for management and administrators.");
  return loadWorld();
}

export async function goalsData(viewer: Viewer) {
  const w = await settingsBase(viewer);
  const team = { repIds: w.ctx.reps.map((r) => r.id), productLine: null };
  const baselines = KPI_ORDER.map((k) => computeBaseline(k, w.ctx, team));
  return { w, baselines };
}

export interface QuickBooksRepKey {
  key: string;
  transactions: number;
  amount: number;
  repId: string | null;
}

export interface IntegrationsData {
  live: boolean;
  checklist: ReturnType<typeof configurationChecklist>;
  salesforceConfigured: boolean;
  quickbooksConfigured: boolean;
  sfMapping: SalesforceMapping;
  sfBlocked: string | null;
  qbMapping: QuickBooksMapping;
  qbProblems: string[];
  qbConnection: QuickBooksConnection;
  qbRepKeys: QuickBooksRepKey[];
  useQuickBooks: boolean;
  report: QualityReport | null;
  loadError: string | null;
}

export async function integrationsData(viewer: Viewer): Promise<IntegrationsData> {
  if (!canConfigureIntegrations(viewer)) throw new ForbiddenError("Only administrators can manage connections.");
  const w = await loadWorld();
  const live = env.dataMode === "live";
  const base: IntegrationsData = {
    live,
    checklist: configurationChecklist(),
    salesforceConfigured: salesforceConfigured(),
    quickbooksConfigured: quickbooksConfigured(),
    sfMapping: structuredClone(DEFAULT_SALESFORCE_MAPPING),
    sfBlocked: blockingReason(DEFAULT_SALESFORCE_MAPPING),
    qbMapping: structuredClone(DEFAULT_QUICKBOOKS_MAPPING),
    qbProblems: quickBooksMappingProblems(DEFAULT_QUICKBOOKS_MAPPING),
    qbConnection: { connected: false, realmId: null, refreshExpiresAt: null },
    qbRepKeys: [],
    useQuickBooks: await w.repo.getIntegrationSetting("quickbooks.use_for_sales"),
    report: null,
    loadError: null,
  };
  if (!live) return base;
  try {
    const [sfMapping, qbMapping, qbConnection, report] = await Promise.all([
      loadSalesforceMapping(),
      loadQuickBooksMapping(),
      connectionStatus(),
      latestQualityReport(),
    ]);
    const since = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
    const rows = await fetchAll<Record<string, unknown>>((a, b) =>
      supabaseAdmin().from("sales_transactions").select("rep_key, rep_id, amount").eq("is_deleted", false).gte("txn_date", since).order("id").range(a, b),
    );
    const byKey = new Map<string, QuickBooksRepKey>();
    for (const r of rows) {
      const key = r.rep_key ? String(r.rep_key) : null;
      if (!key) continue;
      const k = key.toLowerCase();
      const e = byKey.get(k) ?? { key, transactions: 0, amount: 0, repId: (r.rep_id as string | null) ?? null };
      e.transactions++;
      e.amount += Number(r.amount);
      e.repId ??= (r.rep_id as string | null) ?? null;
      byKey.set(k, e);
    }
    return {
      ...base,
      sfMapping,
      sfBlocked: blockingReason(sfMapping),
      qbMapping,
      qbProblems: quickBooksMappingProblems(qbMapping),
      qbConnection,
      qbRepKeys: [...byKey.values()].sort((a, b) => Number(a.repId !== null) - Number(b.repId !== null) || b.amount - a.amount),
      report,
    };
  } catch (e) {
    return { ...base, loadError: e instanceof Error ? e.message : String(e) };
  }
}

export async function usersData(viewer: Viewer) {
  if (!canManageUsers(viewer)) throw new ForbiddenError("Only administrators can manage users.");
  const w = await loadWorld();
  return { w, users: await w.repo.listUsers() };
}
