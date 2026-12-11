import { Notice, Section } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input, NativeSelect } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import type { Viewer } from "@/lib/auth/permissions";
import type { AppUser } from "@/lib/data/repository";
import type { SalesRep } from "@/lib/domain/types";
import { usersData } from "@/lib/services/settings";
import { saveUserAction } from "./actions";

const ROLE_LABEL: Record<AppUser["role"], string> = { admin: "Administrator", management: "Management", rep: "Sales rep" };

function UserFields({ user, reps }: { user?: AppUser; reps: SalesRep[] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      <label className="block space-y-1 xl:col-span-2">
        <span className="text-[12px] font-medium text-ink-2">Email</span>
        <Input name="email" type="email" required defaultValue={user?.email ?? ""} readOnly={Boolean(user)} className={user ? "bg-hover" : ""} />
      </label>
      <label className="block space-y-1">
        <span className="text-[12px] font-medium text-ink-2">Name</span>
        <Input name="name" required defaultValue={user?.name ?? ""} />
      </label>
      <label className="block space-y-1">
        <span className="text-[12px] font-medium text-ink-2">Role</span>
        <NativeSelect name="role" defaultValue={user?.role ?? "rep"}>
          <option value="rep">Sales rep (own dashboard only)</option>
          <option value="management">Management (whole team, read-only settings)</option>
          <option value="admin">Administrator (everything)</option>
        </NativeSelect>
      </label>
      <label className="block space-y-1">
        <span className="text-[12px] font-medium text-ink-2">Linked rep (sales reps)</span>
        <NativeSelect name="repId" defaultValue={user?.repId ?? ""}>
          <option value="">—</option>
          {reps.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </NativeSelect>
      </label>
      <label className="flex items-center gap-2 text-[13px] sm:col-span-2 xl:col-span-5">
        <input type="checkbox" name="active" defaultChecked={user?.active ?? true} className="size-4 accent-navy" />
        Can sign in
      </label>
    </div>
  );
}

export async function UsersTab({ viewer }: { viewer: Viewer }) {
  const { w, users } = await usersData(viewer);
  const reps = w.allReps.filter((r) => !r.excluded);
  const repName = new Map(w.allReps.map((r) => [r.id, r.name]));
  const sorted = [...users].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));

  return (
    <div className="space-y-8">
      <Notice>
        People sign in with a one-time link emailed to them (no passwords). Sales reps see only their own dashboard and records; management sees the
        whole team; administrators can also change settings. {w.isDemo ? "Demo mode: these are demonstration accounts; use “Preview as” at the top to try each role." : ""}
      </Notice>
      <Section title="People with access">
        <Card>
          <Table>
            <THead>
              <TR>
                <TH>Name</TH>
                <TH>Email</TH>
                <TH>Role</TH>
                <TH>Linked rep</TH>
                <TH>Status</TH>
              </TR>
            </THead>
            <TBody>
              {sorted.map((u) => (
                <TR key={u.id} className="align-top">
                  <TD className="font-medium">{u.name}</TD>
                  <TD className="text-[12px]">{u.email}</TD>
                  <TD>{ROLE_LABEL[u.role]}</TD>
                  <TD>{u.repId ? (repName.get(u.repId) ?? u.repId) : u.role === "rep" ? <span className="text-warn-ink">Not linked</span> : "—"}</TD>
                  <TD>
                    <Badge variant={u.active ? "good" : "neutral"}>{u.active ? "Active" : "Disabled"}</Badge>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
        <div className="mt-3 space-y-2">
          {sorted.map((u) => (
            <details key={u.id} className="rounded-lg border border-line bg-surface">
              <summary className="cursor-pointer px-4 py-2.5 text-[13px] font-medium">
                Edit {u.name} <span className="font-normal text-ink-3">({u.email})</span>
              </summary>
              <form action={saveUserAction} className="space-y-3 border-t border-line px-4 py-3">
                <input type="hidden" name="id" value={u.id} />
                <UserFields user={u} reps={reps} />
                <Button size="sm" type="submit">
                  Save
                </Button>
              </form>
            </details>
          ))}
        </div>
      </Section>
      <Section title="Add a person" description="They can sign in straight away with a one-time link sent to this address. No email is sent until they ask for one on the sign-in page.">
        <Card>
          <CardContent className="pt-4">
            <form action={saveUserAction} className="space-y-3">
              <UserFields reps={reps} />
              <Button type="submit">Add person</Button>
            </form>
          </CardContent>
        </Card>
      </Section>
    </div>
  );
}
