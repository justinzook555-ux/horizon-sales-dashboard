import type { StatusLevel } from "@/lib/metrics/targets";
import { cn } from "@/lib/utils";

/**
 * Performance status is always shown as a word on a colored tag, never color
 * alone, so it reads in print, for colorblind users and in grayscale.
 */
const STYLES: Record<StatusLevel, { cls: string; dot: string; text: string }> = {
  good: { cls: "bg-good-wash text-good-ink", dot: "bg-met", text: "On target" },
  warning: { cls: "bg-warn-wash text-warn-ink", dot: "bg-warn", text: "Near target" },
  critical: { cls: "bg-bad-wash text-bad-ink", dot: "bg-missed", text: "Below target" },
  none: { cls: "bg-none-wash text-none-ink", dot: "bg-none", text: "No target" },
};

export function StatusPill({ status, label, className }: { status: StatusLevel; label?: string; className?: string }) {
  const s = STYLES[status];
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap", s.cls, className)}>
      {label ?? s.text}
    </span>
  );
}

/** Dot-only marker for dense tables; the label is in the accessible name and hover title. */
export function StatusIcon({ status, label }: { status: StatusLevel; label?: string }) {
  if (status === "none") return null;
  const s = STYLES[status];
  const text = label ?? s.text;
  return <span title={text} aria-label={text} role="img" className={cn("inline-block size-3 rounded-full", s.dot)} />;
}
