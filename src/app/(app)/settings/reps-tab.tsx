import { Ban } from "lucide-react";
import { ConfirmButton } from "@/components/settings/confirm-button";
import { PasscodeButton } from "@/components/settings/passcode-button";
import { Notice, Section } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input, NativeSelect } from "@/components/ui/input";
import { canManageReps, type Viewer } from "@/lib/auth/permissions";
import { PERMANENTLY_EXCLUDED_NAMES, PRODUCT_LINES, isPermanentlyExcludedName } from "@/lib/config/roster";
import type { SalesRep } from "@/lib/domain/types";
import { settingsBase } from "@/lib/services/settings";
import { dateTime } from "@/lib/format";
import { headers } from "next/headers";
import { env } from "@/lib/env";
import { currentTvKey } from "@/lib/services/tv";
import { createRepPasscodeAction, removeRepAction, removeRepPasscodeAction, removeTvLinkAction, replaceTvLinkAction, saveRepAction, setRepActiveAction } from "./actions";

function ProductLineFields({ rep }: { rep?: SalesRep }) {
  const chosen = rep?.productLines ?? [];
  return (
    <fieldset className="space-y-2">
      <legend className="text-[12px] font-medium text-ink-2">Product lines</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {PRODUCT_LINES.map((p) => (
          <label key={p} className="flex items-center gap-1.5 text-[13px]">
            <input type="checkbox" name="productLines" value={p} defaultChecked={chosen.includes(p)} className="size-4 accent-navy" />
            {p}
          </label>
        ))}
      </div>
      <label className="flex items-center gap-2 text-[12px] text-ink-2">
        Primary line
        <NativeSelect name="primary" defaultValue={chosen[0] ?? ""} className="h-8 w-40">
          <option value="">First ticked</option>
          {PRODUCT_LINES.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </NativeSelect>
      </label>
    </fieldset>
  );
}

export async function RepsTab({ viewer }: { viewer: Viewer }) {
  const w = await settingsBase(viewer);
  const admin = canManageReps(viewer);
  const roster = w.allReps.filter((r) => !r.excluded).sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  const excludedNames = [...new Set([...PERMANENTLY_EXCLUDED_NAMES, ...w.allReps.filter((r) => r.excluded).map((r) => r.name)])];
  const sfUsers = admin ? await w.repo.listSalesforceUsers() : [];
  const inRoster = new Set(w.allReps.map((r) => r.id));
  const passcodes = admin ? new Map((await w.repo.getRepPasscodes().catch(() => [])).map((c) => [c.repId, c])) : new Map();
  const tvKey = admin && env.dataMode === "live" ? await currentTvKey().catch(() => null) : null;
  const host = (await headers()).get("host");
  const tvLink = tvKey && host ? `https://${host}/tv/connect?key=${encodeURIComponent(tvKey)}` : null;
  const candidates = sfUsers.filter((u) => u.active && !inRoster.has(u.id) && !isPermanentlyExcludedName(u.name)).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="space-y-8">
      <Section
        title="Reporting roster"
        description="Reps are identified by their Salesforce User Id. Inactive reps keep their history but are left out of current reports and leaderboards."
      >
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {roster.map((r) => (
            <Card key={r.id} className={r.active ? "" : "bg-hover/40"}>
              <CardContent className="space-y-3 pt-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-[15px] font-semibold text-ink">{r.name}</p>
                    <p className="font-mono text-[12px] text-ink-3">{r.id}</p>
                  </div>
                  <Badge variant={r.active ? "good" : "neutral"}>{r.active ? "Active" : "Inactive"}</Badge>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {r.productLines.map((p, i) => (
                    <Badge key={p} variant={i === 0 ? "brand" : "outline"}>
                      {p}
                      {i === 0 && r.productLines.length > 1 ? " · primary" : ""}
                    </Badge>
                  ))}
                  {!r.productLines.length && <span className="text-[12px] text-ink-3">No product lines</span>}
                </div>
                {admin && (
                  <div className="space-y-2 border-t border-line pt-3">
                    <details className="group">
                      <summary className="cursor-pointer text-[13px] font-medium text-series-1">Edit product lines</summary>
                      <form action={saveRepAction} className="mt-3 space-y-3">
                        <input type="hidden" name="id" value={r.id} />
                        <input type="hidden" name="name" value={r.name} />
                        {r.active && <input type="hidden" name="active" value="on" />}
                        <ProductLineFields rep={r} />
                        <Button size="sm" type="submit">
                          Save {r.name.split(" ")[0]}
                        </Button>
                      </form>
                    </details>
                    <div className="flex flex-wrap gap-2">
                      <form action={setRepActiveAction}>
                        <input type="hidden" name="id" value={r.id} />
                        <input type="hidden" name="active" value={r.active ? "false" : "true"} />
                        <Button size="xs" variant="outline" type="submit">
                          {r.active ? "Deactivate" : "Activate"}
                        </Button>
                      </form>
                      <form action={removeRepAction}>
                        <input type="hidden" name="id" value={r.id} />
                        <ConfirmButton
                          size="xs"
                          variant="ghost"
                          message={`Remove ${r.name} from the roster? Their history stops appearing in reports. Deactivating instead keeps it.`}
                        >
                          Remove
                        </ConfirmButton>
                      </form>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      </Section>

      {admin && (
        <Section
          title="Personal passcodes"
          description="Each salesperson can sign in with their own six-digit passcode, so the Action Center knows who checked an item off. They see the same dashboard as the team passcode. The team passcode keeps working for the TV and shared screens, but it can't check items off. After 10 wrong tries in an hour, personal passcodes pause until the hour is up."
        >
          <Card>
            <CardContent className="divide-y divide-line pt-1">
              {roster
                .filter((r) => r.active)
                .map((r) => {
                  const code = passcodes.get(r.id);
                  return (
                    <div key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                      <div>
                        <p className="text-[14px] font-medium text-ink">{r.name}</p>
                        <p className="text-[12px] text-ink-3">
                          {code ? `Personal passcode set ${dateTime(code.setAt, w.rules.timezone)}` : "No personal passcode yet"}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-start gap-2">
                        <PasscodeButton
                          repId={r.id}
                          create={createRepPasscodeAction}
                          label={code ? "Reset passcode" : "Create passcode"}
                          confirm={code ? `Reset ${r.name}'s passcode? Devices using the old one are signed out.` : undefined}
                        />
                        {code && (
                          <form action={removeRepPasscodeAction}>
                            <input type="hidden" name="id" value={r.id} />
                            <ConfirmButton size="xs" variant="ghost" message={`Turn off ${r.name}'s personal passcode? Devices using it are signed out.`}>
                              Turn off
                            </ConfirmButton>
                          </form>
                        )}
                      </div>
                    </div>
                  );
                })}
            </CardContent>
          </Card>
        </Section>
      )}

      {admin && (
        <Section
          title="TV display"
          description="A link for the office TV. Opened once on the TV, it shows the TV scoreboard (team score and each salesperson's points) and nothing else: no other pages, customer records or settings. It stays signed in. The scoreboard updates at 8 AM, 10 AM, noon, 2 PM and 4 PM Eastern on working days."
        >
          <Card>
            <CardContent className="space-y-3 pt-4">
              {env.dataMode !== "live" ? (
                <p className="text-[13px] text-ink-2">Demo mode has no passcodes; open /tv directly.</p>
              ) : tvLink ? (
                <>
                  <p className="text-[13px] text-ink-2">Open this link on the TV&apos;s browser, then press F11 (or the browser&apos;s full-screen option). Keep it private: anyone with it can see the scoreboard.</p>
                  <Input readOnly value={tvLink} aria-label="TV link" className="font-mono text-[12px]" />
                </>
              ) : (
                <p className="text-[13px] text-ink-2">No TV link yet. TVs can also show the scoreboard with the team passcode, but then anyone at the TV can open the whole dashboard.</p>
              )}
              {env.dataMode === "live" && (
                <div className="flex flex-wrap gap-2">
                  <form action={replaceTvLinkAction}>
                    {tvLink ? (
                      <ConfirmButton size="xs" message="Make a new TV link? TVs using the current one are signed out until you open the new one on them.">
                        Replace TV link
                      </ConfirmButton>
                    ) : (
                      <Button size="xs" type="submit">
                        Create TV link
                      </Button>
                    )}
                  </form>
                  {tvLink && (
                    <form action={removeTvLinkAction}>
                      <ConfirmButton size="xs" variant="ghost" message="Turn off the TV link? TVs using it are signed out.">
                        Turn off
                      </ConfirmButton>
                    </form>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </Section>
      )}

      <Section title="Permanently excluded" description="Never included in any metric, leaderboard, team total or export, even if their records exist in Salesforce.">
        <div className="flex flex-wrap gap-2">
          {excludedNames.map((n) => (
            <span key={n} className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-3 py-1 text-[13px] text-ink-2">
              <Ban className="size-3.5 text-ink-3" aria-hidden />
              {n}
            </span>
          ))}
        </div>
      </Section>

      {admin && (
        <Section title="Add a rep" description="Pick a Salesforce user (synced from Salesforce) or type the User Id from their Salesforce user record.">
          <Card>
            <CardContent className="pt-4">
              <form action={saveRepAction} className="grid gap-4 lg:grid-cols-2">
                <div className="space-y-3">
                  <label className="block space-y-1">
                    <span className="text-[12px] font-medium text-ink-2">Salesforce user</span>
                    <NativeSelect name="sfUser" defaultValue="">
                      <option value="">{candidates.length ? "Choose…" : "No other active Salesforce users found"}</option>
                      {candidates.map((u) => (
                        <option key={u.id} value={`${u.id}|${u.name}`}>
                          {u.name}
                          {u.email ? ` (${u.email})` : ""}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                  <p className="text-[12px] text-ink-3">or enter them by hand:</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block space-y-1">
                      <span className="text-[12px] font-medium text-ink-2">Name</span>
                      <Input name="name" placeholder="As shown in Salesforce" />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[12px] font-medium text-ink-2">Salesforce User Id</span>
                      <Input name="id" placeholder="005…" className="font-mono" pattern="005[A-Za-z0-9]{12}([A-Za-z0-9]{3})?" title="15 or 18 characters starting with 005" />
                    </label>
                  </div>
                </div>
                <div className="space-y-3">
                  <ProductLineFields />
                  <label className="flex items-center gap-2 text-[13px]">
                    <input type="checkbox" name="active" defaultChecked className="size-4 accent-navy" />
                    Active (include in current reports)
                  </label>
                  <Button type="submit">Add rep</Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </Section>
      )}
      {!admin && <Notice>Only administrators can change the roster.</Notice>}
    </div>
  );
}
