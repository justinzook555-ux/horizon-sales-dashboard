import type { CircleColor } from "@/lib/metrics/board";
import type { ScoreColor } from "@/lib/metrics/scorecard";
import { cn } from "@/lib/utils";

/**
 * The scoreboard circle: solid green (target met, +1 point), solid red
 * (missed, 0 points) or light gray (not counted). Nothing is drawn inside.
 * The green and red are set apart in lightness so they still read for
 * red-green colorblind viewers; the legend and hover text give the words.
 */
export const CIRCLE_STYLE: Record<CircleColor, { bg: string; label: string }> = {
  green: { bg: "bg-met", label: "Target met (+1)" },
  red: { bg: "bg-missed", label: "Target missed (0)" },
  gray: { bg: "bg-[#e4e7ec]", label: "Not counted" },
};

const SIZES = {
  sm: "size-5",
  md: "size-8",
  tv: "size-9",
  lg: "size-10",
  xl: "size-12",
} as const;

export type CircleSize = keyof typeof SIZES;

export function Circle({ color, size = "md", className, label }: { color: CircleColor; size?: CircleSize; className?: string; label?: string }) {
  return (
    <span
      className={cn("inline-block shrink-0 rounded-full", CIRCLE_STYLE[color].bg, SIZES[size], className)}
      role={label ? "img" : undefined}
      aria-label={label}
      title={label}
      aria-hidden={label ? undefined : true}
    />
  );
}

/** The one legend for every page with circles. */
export function CircleLegend({ className, size = "sm" }: { className?: string; size?: CircleSize }) {
  return (
    <ul className={cn("flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13px] font-medium text-ink-2", className)} aria-label="Legend">
      {(["green", "red", "gray"] as const).map((c) => (
        <li key={c} className="inline-flex items-center gap-1.5">
          <Circle color={c} size={size} />
          {CIRCLE_STYLE[c].label}
        </li>
      ))}
    </ul>
  );
}

/** Text color for a score in the approved bands (green ≥ 80%, yellow ≥ 70%, red below). */
export const SCORE_INK: Record<ScoreColor, string> = {
  green: "text-good-ink",
  yellow: "text-[#b06f00]",
  red: "text-bad-ink",
  gray: "text-ink-3",
};

export const SCORE_FILL: Record<ScoreColor, string> = {
  green: "bg-good",
  yellow: "bg-warn",
  red: "bg-bad",
  gray: "bg-none",
};
