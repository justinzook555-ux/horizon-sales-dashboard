import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, XCircle } from "lucide-react";
import { NoAccess } from "@/components/shell/no-access";
import { PageHeader } from "@/components/shell/page-header";
import { canConfigureIntegrations, isAdmin, isManager } from "@/lib/auth/permissions";
import { requireViewer } from "@/lib/auth/session";
import { cn } from "@/lib/utils";
import { AuditTab } from "./audit-tab";
import { DataChecksTab } from "./data-checks-tab";
import { GoalsTab } from "./goals-tab";
import { IntegrationsTab } from "./integrations-tab";
import { RepsTab } from "./reps-tab";
import { RulesTab } from "./rules-tab";
import { ScorecardTab } from "./scorecard-tab";

export const metadata: Metadata = { title: "Settings" };
// A manual sync started from this page can take a few minutes.
export const maxDuration = 300;

type TabKey = "reps" | "scorecard" | "data" | "goals" | "rules" | "integrations" | "audit";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const viewer = await requireViewer();
  if (!isManager(viewer)) return <NoAccess message="Settings are available to management and administrators." />;
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : null);

  const tabs: { key: TabKey; label: string }[] = [
    { key: "reps", label: "Representatives" },
    { key: "scorecard", label: "Scorecard & targets" },
    { key: "data", label: "Data checks" },
    { key: "goals", label: "Goals & benchmarks" },
    { key: "rules", label: "Business rules" },
    ...(canConfigureIntegrations(viewer) ? [{ key: "integrations" as const, label: "Connections & data" }] : []),
    ...(isAdmin(viewer) ? [{ key: "audit" as const, label: "Change log" }] : []),
  ];
  const wanted = one("tab") as TabKey | null;
  const tab = tabs.find((t) => t.key === wanted)?.key ?? "reps";
  const ok = one("ok");
  const error = one("error");

  return (
    <>
      <PageHeader
        title="Settings"
        description={
          isAdmin(viewer)
            ? "Roster, goals, business rules and connections. Every change is recorded in the change log."
            : "View the roster, goals and business rules. Only administrators can change them."
        }
      />
      <nav className="no-print mb-5 flex flex-wrap gap-1 border-b border-line" aria-label="Settings sections">
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={`/settings?tab=${t.key}`}
            aria-current={t.key === tab ? "page" : undefined}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-[13px] font-medium",
              t.key === tab ? "border-navy text-ink" : "border-transparent text-ink-3 hover:text-ink",
            )}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {ok && (
        <p role="status" className="mb-4 flex items-start gap-2 rounded-md border border-[#bfe5d4] bg-good-wash px-3.5 py-2.5 text-[13px] text-good-ink">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
          {ok}
        </p>
      )}
      {error && (
        <p role="alert" className="mb-4 flex items-start gap-2 rounded-md border border-[#f2c6c2] bg-bad-wash px-3.5 py-2.5 text-[13px] text-bad-ink">
          <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {error}
        </p>
      )}
      {tab === "reps" && <RepsTab viewer={viewer} />}
      {tab === "scorecard" && <ScorecardTab viewer={viewer} />}
      {tab === "data" && <DataChecksTab viewer={viewer} preset={one("period")} />}
      {tab === "goals" && <GoalsTab viewer={viewer} />}
      {tab === "rules" && <RulesTab viewer={viewer} />}
      {tab === "integrations" && <IntegrationsTab viewer={viewer} />}
      {tab === "audit" && <AuditTab viewer={viewer} />}
    </>
  );
}
