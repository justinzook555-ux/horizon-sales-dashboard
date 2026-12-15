import { Notice } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { canManageGoals, type Viewer } from "@/lib/auth/permissions";
import { RULE_GROUPS, type BusinessRules } from "@/lib/config/business-rules";
import { RULE_FIELDS, WEEKDAY_NAMES } from "@/lib/config/rule-fields";
import { LEADERBOARDS, PAGE_EXTRA_BOARDS } from "@/lib/metrics/leaderboard";
import { settingsBase } from "@/lib/services/settings";
import { saveRulesAction } from "./actions";

const ORIGIN_LABEL: Record<(typeof RULE_GROUPS)[number]["origin"], string> = {
  specification: "From specification",
  management: "Management decision",
  developer_default: "Developer default",
};

type FieldKey = keyof typeof RULE_FIELDS;

function Field({ k, rules }: { k: FieldKey; rules: BusinessRules }) {
  const meta = RULE_FIELDS[k];
  const name = `rule:${k}`;
  const value = rules[k];
  const label = <span className="text-[12px] font-medium text-ink-2">{meta.label}</span>;
  const help = meta.help ? <span className="block text-[12px] text-ink-3">{meta.help}</span> : null;

  switch (meta.type) {
    case "bool":
      return (
        <label className="block space-y-1">
          {label}
          <NativeSelect name={name} defaultValue={value ? "true" : "false"} className="max-w-32">
            <option value="true">Yes</option>
            <option value="false">No</option>
          </NativeSelect>
          {help}
        </label>
      );
    case "int":
    case "number":
      return (
        <label className="block space-y-1">
          {label}
          <Input type="number" name={name} defaultValue={String(value)} step={meta.type === "int" ? 1 : "any"} min={0} className="max-w-40" />
          {help}
        </label>
      );
    case "time":
    case "date":
      return (
        <label className="block space-y-1">
          {label}
          <Input type={meta.type} name={name} defaultValue={String(value)} className="max-w-44" />
          {help}
        </label>
      );
    case "weekday":
      return (
        <label className="block space-y-1">
          {label}
          <NativeSelect name={name} defaultValue={String(value)} className="max-w-44">
            {WEEKDAY_NAMES.map((d, i) => (
              <option key={d} value={i + 1}>
                {d}
              </option>
            ))}
          </NativeSelect>
          {help}
        </label>
      );
    case "weekdays":
      return (
        <fieldset className="space-y-1">
          <legend className="text-[12px] font-medium text-ink-2">{meta.label}</legend>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {WEEKDAY_NAMES.map((d, i) => (
              <label key={d} className="flex items-center gap-1.5 text-[13px]">
                <input type="checkbox" name={name} value={i + 1} defaultChecked={(value as number[]).includes(i + 1)} className="size-4 accent-navy" />
                {d.slice(0, 3)}
              </label>
            ))}
          </div>
          {help}
        </fieldset>
      );
    case "dates":
    case "strings":
      return (
        <label className="block space-y-1">
          {label}
          <Textarea name={name} defaultValue={(value as string[]).join("\n")} rows={Math.min(8, Math.max(3, (value as string[]).length + 1))} className="max-w-md font-mono text-[12px]" />
          {help}
        </label>
      );
    case "amount_basis":
      return (
        <label className="block space-y-1">
          {label}
          <NativeSelect name={name} defaultValue={String(value)} className="max-w-64">
            <option value="latest_revision">Latest revision</option>
            <option value="first_revision">First revision</option>
            <option value="largest_revision">Largest revision</option>
          </NativeSelect>
          {help}
        </label>
      );
    case "leaderboards":
      return (
        <fieldset className="space-y-1">
          <legend className="text-[12px] font-medium text-ink-2">{meta.label}</legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {LEADERBOARDS.filter((l) => PAGE_EXTRA_BOARDS.includes(l.key)).map((l) => (
              <label key={l.key} className="flex items-center gap-1.5 text-[13px]">
                <input type="checkbox" name={name} value={l.key} defaultChecked={(value as string[]).includes(l.key)} className="size-4 accent-navy" />
                {l.label}
              </label>
            ))}
          </div>
          <p className="text-[11px] text-ink-3">
            The overall score and the eight category boards are always shown (a rep sees only their own line). Dollar boards are in Reports, for management.
          </p>
          {help}
        </fieldset>
      );
    case "milestones": {
      const rows = [...rules.followUpMilestones];
      const blanks = Math.max(1, Math.min(2, 8 - rows.length));
      return (
        <fieldset className="space-y-2">
          <legend className="text-[12px] font-medium text-ink-2">{meta.label}</legend>
          {help}
          <div className="overflow-x-auto">
            <table className="text-[13px]">
              <thead>
                <tr className="text-left text-[12px] text-ink-3">
                  <th className="pr-2 font-medium">Short key</th>
                  <th className="pr-2 font-medium">Label</th>
                  <th className="pr-2 font-medium">Counting</th>
                  <th className="pr-2 font-medium">From day</th>
                  <th className="pr-2 font-medium">To day</th>
                </tr>
              </thead>
              <tbody>
                {[...rows, ...Array.from({ length: blanks }, () => null)].map((m, i) => (
                  <tr key={i}>
                    <td className="py-1 pr-2">
                      <Input name={`ms:${i}:key`} defaultValue={m?.key ?? ""} placeholder={m ? "" : "new"} className="h-8 w-24 font-mono text-[12px]" aria-label={`Window ${i + 1} key`} />
                    </td>
                    <td className="py-1 pr-2">
                      <Input name={`ms:${i}:label`} defaultValue={m?.label ?? ""} className="h-8 w-56" aria-label={`Window ${i + 1} label`} />
                    </td>
                    <td className="py-1 pr-2">
                      <NativeSelect name={`ms:${i}:basis`} defaultValue={m?.basis ?? "calendar_days"} className="h-8 w-40" aria-label={`Window ${i + 1} counting`}>
                        <option value="business_days">Business days</option>
                        <option value="calendar_days">Calendar days</option>
                      </NativeSelect>
                    </td>
                    <td className="py-1 pr-2">
                      <Input type="number" min={0} name={`ms:${i}:start`} defaultValue={m ? String(m.startOffset) : ""} className="h-8 w-20" aria-label={`Window ${i + 1} from day`} />
                    </td>
                    <td className="py-1 pr-2">
                      <Input type="number" min={0} name={`ms:${i}:end`} defaultValue={m ? String(m.endOffset) : ""} className="h-8 w-20" aria-label={`Window ${i + 1} to day`} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <span className="block text-[12px] text-ink-3">Clear a row&apos;s key to remove it. Fill in the blank row to add a window.</span>
        </fieldset>
      );
    }
    default:
      return (
        <label className="block space-y-1">
          {label}
          <Input name={name} defaultValue={String(value)} className="max-w-sm" />
          {help}
        </label>
      );
  }
}

export async function RulesTab({ viewer }: { viewer: Viewer }) {
  const w = await settingsBase(viewer);
  const admin = canManageGoals(viewer);
  const rules = w.rules;
  const confirmed = new Set(rules.confirmedRules);
  const open = RULE_GROUPS.filter((g) => !confirmed.has(g.key)).length;

  return (
    <form action={saveRulesAction} className="space-y-5">
      <Notice tone={open ? "warning" : "info"}>
        {open
          ? `${open} of ${RULE_GROUPS.length} rule groups are still developer defaults or unconfirmed. Review each one and tick "Management has confirmed this" when it matches how Horizon works.`
          : "Every rule group has been confirmed by management."}{" "}
        Changes apply to every page and report immediately, including past periods.
      </Notice>
      <fieldset disabled={!admin} className="space-y-5">
        {RULE_GROUPS.map((g) => (
          <Card key={g.key}>
            <CardHeader>
              <div className="space-y-1">
                <CardTitle>{g.label}</CardTitle>
                <CardDescription>{g.note}</CardDescription>
              </div>
              <div className="flex shrink-0 flex-wrap justify-end gap-1">
                <Badge variant={g.origin === "developer_default" ? "outline" : "info"}>{ORIGIN_LABEL[g.origin]}</Badge>
                <Badge variant={confirmed.has(g.key) ? "good" : "warning"}>{confirmed.has(g.key) ? "Confirmed" : "Unconfirmed"}</Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                {g.fields
                  .filter((f): f is FieldKey => f in RULE_FIELDS)
                  .map((f) => (
                    <div key={f} className={RULE_FIELDS[f].type === "milestones" || RULE_FIELDS[f].type === "leaderboards" ? "md:col-span-2" : ""}>
                      <Field k={f} rules={rules} />
                    </div>
                  ))}
              </div>
              <label className="flex items-center gap-2 border-t border-line pt-3 text-[13px] font-medium">
                <input type="checkbox" name={`confirm:${g.key}`} defaultChecked={confirmed.has(g.key)} className="size-4 accent-navy" />
                Management has confirmed this
              </label>
            </CardContent>
          </Card>
        ))}
      </fieldset>
      {admin ? (
        <div className="sticky bottom-0 -mx-1 border-t border-line bg-page/95 px-1 py-3 backdrop-blur">
          <Button type="submit">Save business rules</Button>
        </div>
      ) : (
        <Notice>Only administrators can change business rules.</Notice>
      )}
    </form>
  );
}
