import { Section } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ForbiddenError, isAdmin, type Viewer } from "@/lib/auth/permissions";
import { dateTime } from "@/lib/format";
import { settingsBase } from "@/lib/services/settings";

export async function AuditTab({ viewer }: { viewer: Viewer }) {
  if (!isAdmin(viewer)) throw new ForbiddenError("Only administrators can see the change log.");
  const w = await settingsBase(viewer);
  const entries = await w.repo.getAuditLog(300);
  return (
    <Section title="Change log" description="Every change to the roster, goals, rules, connections and users, newest first (last 300).">
      <Card>
        <Table>
          <THead>
            <TR>
              <TH>When</TH>
              <TH>Who</TH>
              <TH>What</TH>
              <TH>Details</TH>
            </TR>
          </THead>
          <TBody>
            {entries.map((e, i) => (
              <TR key={`${e.at}-${i}`}>
                <TD className="whitespace-nowrap text-[12px]">{dateTime(e.at, w.rules.timezone)}</TD>
                <TD className="text-[12px]">{e.actor}</TD>
                <TD className="font-mono text-[12px]">{e.action}</TD>
                <TD className="text-[12px] text-ink-2">{e.detail}</TD>
              </TR>
            ))}
            {!entries.length && (
              <TR>
                <TD colSpan={4} className="py-6 text-center text-ink-3">
                  No changes recorded yet.
                </TD>
              </TR>
            )}
          </TBody>
        </Table>
      </Card>
    </Section>
  );
}
