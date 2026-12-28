import * as React from "react";

import { cn } from "@/lib/utils";

const BADGE_BASE =
  "badge inline-flex items-center rounded-[length:var(--control-radius-pill)] border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2";

const BADGE_VARIANT = {
  default: "border-transparent bg-primary text-primary-foreground shadow hover:bg-primary/80",
  secondary: "border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/80",
  destructive:
    "border-transparent bg-destructive text-destructive-foreground shadow hover:bg-destructive/80",
  outline: "text-foreground",
} as const;

type BadgeVariant = keyof typeof BADGE_VARIANT;

/** `null` drops the variant classes; omitted or `undefined` uses `default`. */
function badgeVariants({ variant = "default" }: { variant?: BadgeVariant | null } = {}): string {
  return variant === null ? BADGE_BASE : `${BADGE_BASE} ${BADGE_VARIANT[variant]}`;
}

export interface BadgeProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: BadgeVariant | null;
}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
