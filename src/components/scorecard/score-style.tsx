import type { ScoreColor } from "@/lib/metrics/scorecard";
import { cn } from "@/lib/utils";
import { Circle, CircleLegend } from "@/components/scoreboard/circle";

/**
 * One look for scorecard status everywhere. A category is pass or fail:
 * solid green = target met (1 point), solid red = missed (0 points), gray =
 * not counted (with the reason). Yellow only tints an overall score in the
 * "Needs improvement" band. Tags carry a word; circles are explained by the
 * legend and their hover text.
 */
export const SCORE_STYLE: Record<ScoreColor, { cell: string; bar: string; ink: string; label: string }> = {
  green: { cell: "bg-good-wash text-good-ink", bar: "bg-good", ink: "text-good-ink", label: "Met target (1 point)" },
  yellow: { cell: "bg-warn-wash text-warn-ink", bar: "bg-warn", ink: "text-warn-ink", label: "Needs improvement" },
  red: { cell: "bg-bad-wash text-bad-ink", bar: "bg-bad", ink: "text-bad-ink", label: "Missed target (0 points)" },
  gray: { cell: "bg-none-wash text-none-ink", bar: "bg-none", ink: "text-none-ink", label: "Not counted" },
};

/** The scoreboard circle at small size (yellow, used only for an overall score band, is a plain yellow dot). */
export function ScoreMark({ color, label, className }: { color: ScoreColor; label?: string; className?: string }) {
  const text = label ?? SCORE_STYLE[color].label;
  if (color === "yellow") {
    return <span title={text} aria-label={text} role="img" className={cn("inline-block size-3.5 shrink-0 rounded-full bg-warn", className)} />;
  }
  return (
    <span className={cn("inline-flex shrink-0", className)}>
      <Circle color={color} size="sm" label={text} />
    </span>
  );
}

export function ScorePill({ color, children, className }: { color: ScoreColor; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap", SCORE_STYLE[color].cell, className)}>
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

/** Legend shown once per page: the same one as the scoreboard. */
export function ScoreLegend() {
  return <CircleLegend className="text-[12px]" />;
}
