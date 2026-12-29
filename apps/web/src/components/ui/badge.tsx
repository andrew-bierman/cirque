import { cn } from "@/lib/utils";
import type { HTMLAttributes } from "react";

export type BadgeVariant =
  | "default"
  | "secondary"
  | "outline"
  | "glacier"
  | "alpine"
  | "amber"
  | "rose";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

const VARIANT_CLASSES: Record<BadgeVariant, string> = {
  default: "bg-ink text-surface border-transparent",
  secondary: "bg-surface-subtle text-ink-secondary border-border",
  outline: "bg-transparent text-ink-secondary border-border-strong",
  glacier: "bg-glacier-soft text-glacier border-glacier/20",
  alpine: "bg-alpine/12 text-alpine border-alpine/25",
  amber: "bg-amber/12 text-amber-ink border-amber/25",
  rose: "bg-rose/12 text-rose-ink border-rose/25",
};

export function Badge({ className, variant = "secondary", ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-tight whitespace-nowrap",
        VARIANT_CLASSES[variant],
        className,
      )}
      {...props}
    />
  );
}
