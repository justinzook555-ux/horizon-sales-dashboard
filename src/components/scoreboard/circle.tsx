import { Check, X } from "lucide-react";
import type { CircleColor } from "@/lib/metrics/board";
import type { ScoreColor } from "@/lib/metrics/scorecard";
import { cn } from "@/lib/utils";

/**
 * The scoreboard circle: green with a white check (target met, +1 point),
 * red with a white X (missed, 0 points), or plain light gray (not counted).
 * The shape inside carries the meaning as well as the color, and the green
 * and red are set apart in lightness, so they still read for red-green
 * colorblind viewers; the legend and hover text give the words.
 */
export const CIRCLE_STYLE: Record<CircleColor, { bg: string; icon: typeof Check | null; label: string }> = {
  green: { bg: "bg-met", icon: Check, label: "Target met (+1)" },
  red: { bg: "bg-missed", icon: X, label: "Target missed (0)" },
  gray: { bg: "bg-[#e4e7ec]", icon: null, label: "Not counted" },
};

const SIZES = {
  sm: { box: "size-5", icon: "size-3", stroke: 3.5 },
  md: { box: "size-8", icon: "size-[18px]", stroke: 3.25 },
  lg: { box: "size-10", icon: "size-[22px]", stroke: 3.25 },
  xl: { box: "size-12", icon: "size-7", stroke: 3 },
} as const;

export type CircleSize = keyof typeof SIZES;

export function Circle({ color, size = "md", className, label }: { color: CircleColor; size?: CircleSize; className?: string; label?: string }) {
  const s = CIRCLE_STYLE[color];
  const z = SIZES[size];
  const Icon = s.icon;
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full", s.bg, z.box, className)}
      role={label ? "img" : undefined}
      aria-label={label}
      title={label}
      aria-hidden={label ? undefined : true}
    >
      {Icon && <Icon className={cn(z.icon, "text-white")} strokeWidth={z.stroke} aria-hidden />}
    </span>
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
