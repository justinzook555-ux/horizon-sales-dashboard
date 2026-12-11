import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium leading-none whitespace-nowrap", {
  variants: {
    variant: {
      neutral: "bg-none-wash text-none-ink",
      good: "bg-good-wash text-good-ink",
      warning: "bg-warn-wash text-warn-ink",
      critical: "bg-bad-wash text-bad-ink",
      brand: "bg-brand-wash text-brand-ink",
      info: "bg-[#e8f1fc] text-[#1757ac]",
      outline: "border border-line-strong text-ink-2",
    },
  },
  defaultVariants: { variant: "neutral" },
});

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
