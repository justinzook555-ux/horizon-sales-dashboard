import { AlertTriangle, CheckCircle2, MinusCircle, XCircle } from "lucide-react";
import type { ScoreColor } from "@/lib/metrics/scorecard";
import { cn } from "@/lib/utils";

/**
 * One look for scorecard status everywhere. A category is pass or fail:
 * green ✓ = target met (1 point), red ✗ = missed (0 points), gray = not
 * counted (with the reason). Yellow only tints an overall score in the
 * "Needs improvement" band. Always paired with an icon or a word, never color alone.
 */
export const SCORE_STYLE: Record<ScoreColor, { cell: string; bar: string; ink: string; icon: typeof CheckCircle2; iconCls: string; label: string }> = {
  green: { cell: "bg-good-wash text-good-ink", bar: "bg-good", ink: "text-good-ink", icon: CheckCircle2, iconCls: "text-good", label: "Met target (1 point)" },
  yellow: { cell: "bg-warn-wash text-warn-ink", bar: "bg-warn", ink: "text-warn-ink", icon: AlertTriangle, iconCls: "text-[#c98a00]", label: "Needs improvement" },
  red: { cell: "bg-bad-wash text-bad-ink", bar: "bg-bad", ink: "text-bad-ink", icon: XCircle, iconCls: "text-bad", label: "Missed target (0 points)" },
  gray: { cell: "bg-none-wash text-none-ink", bar: "bg-none", ink: "text-none-ink", icon: MinusCircle, iconCls: "text-none", label: "Not counted" },
};

export function ScoreMark({ color, label, className }: { color: ScoreColor; label?: string; className?: string }) {
  const s = SCORE_STYLE[color];
  const Icon = s.icon;
  const text = label ?? s.label;
  return (
    <span title={text} aria-label={text} role="img" className={cn("inline-flex shrink-0", className)}>
      <Icon className={cn("size-3.5", s.iconCls)} aria-hidden />
    </span>
  );
}

export function ScorePill({ color, children, className }: { color: ScoreColor; children: React.ReactNode; className?: string }) {
  const s = SCORE_STYLE[color];
  const Icon = s.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap", s.cell, className)}>
      <Icon className={cn("size-3.5", s.iconCls)} aria-hidden />
      {children}
    </span>
  );
}

/** Thin progress bar to target; full width means target reached. */
export function TargetBar({ attainment, color, className }: { attainment: number | null; color: ScoreColor; className?: string }) {
  const w = attainment === null ? 0 : Math.max(2, Math.min(1, attainment) * 100);
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-[#eceef2]", className)} aria-hidden>
      <div className={cn("h-full rounded-full", SCORE_STYLE[color].bar)} style={{ width: `${w}%` }} />
    </div>
  );
}

/** Legend shown once per page. */
export function ScoreLegend() {
  const items: { color: ScoreColor; text: string }[] = [
    { color: "green", text: "Met target: 1 point" },
    { color: "red", text: "Missed: 0 points" },
    { color: "gray", text: "Not counted (not verified, no approved target or missing data)" },
  ];
  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-3">
      {items.map((i) => (
        <li key={i.color} className="inline-flex items-center gap-1">
          <ScoreMark color={i.color} label={i.text} />
          {i.text}
        </li>
      ))}
    </ul>
  );
}
