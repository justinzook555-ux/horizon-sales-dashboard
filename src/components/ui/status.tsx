import { AlertTriangle, CheckCircle2, MinusCircle, XCircle } from "lucide-react";
import type { StatusLevel } from "@/lib/metrics/targets";
import { cn } from "@/lib/utils";

/**
 * Performance status is always shown as icon + text + color, never color
 * alone, so it reads in print, for colorblind users and in grayscale.
 */
const STYLES: Record<StatusLevel, { icon: typeof CheckCircle2; cls: string; iconCls: string; text: string }> = {
  good: { icon: CheckCircle2, cls: "bg-good-wash text-good-ink", iconCls: "text-good", text: "On target" },
  warning: { icon: AlertTriangle, cls: "bg-warn-wash text-warn-ink", iconCls: "text-[#c98a00]", text: "Near target" },
  critical: { icon: XCircle, cls: "bg-bad-wash text-bad-ink", iconCls: "text-bad", text: "Below target" },
  none: { icon: MinusCircle, cls: "bg-none-wash text-none-ink", iconCls: "text-none", text: "No target" },
};

export function StatusPill({ status, label, className }: { status: StatusLevel; label?: string; className?: string }) {
  const s = STYLES[status];
  const Icon = s.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap", s.cls, className)}>
      <Icon className={cn("size-3.5", s.iconCls)} aria-hidden />
      {label ?? s.text}
    </span>
  );
}

/** Icon-only marker for dense tables; the label is in the accessible name and hover title. */
export function StatusIcon({ status, label }: { status: StatusLevel; label?: string }) {
  if (status === "none") return null;
  const s = STYLES[status];
  const Icon = s.icon;
  const text = label ?? s.text;
  return (
    <span title={text} aria-label={text} role="img" className="inline-flex">
      <Icon className={cn("size-3.5", s.iconCls)} aria-hidden />
    </span>
  );
}
