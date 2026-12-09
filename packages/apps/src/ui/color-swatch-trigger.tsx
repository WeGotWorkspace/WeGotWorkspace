import * as React from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { controlSizeClassName, type ControlSize } from "@/ui/control-size";
import "./input.css";
import "./color-swatch-trigger.css";

export type ColorSwatchTriggerProps = React.ComponentPropsWithoutRef<"button"> & {
  color?: string;
  label: string;
  /** Hide the color dot (action rows such as “New calendar”). Default true. */
  showSwatch?: boolean;
  /** Replaces the color dot; keeps the unlabeled mark + chevron layout. */
  icon?: React.ReactNode;
  /** Height, padding, and font-size. Default `md` — matches SelectTrigger / Input. */
  size?: ControlSize;
};

/**
 * The color or collection dropdown: a dot + chevron, ghost like every dropdown in the
 * suite (no fill or border, the ink wash on hover and while open).
 */
export const ColorSwatchTrigger = React.forwardRef<HTMLButtonElement, ColorSwatchTriggerProps>(
  function ColorSwatchTrigger(
    {
      color,
      label,
      showSwatch = true,
      icon,
      className,
      type = "button",
      size = "md",
      children,
      ...props
    },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          "control-surface color-swatch-trigger",
          controlSizeClassName("control-surface", size),
          children ? "color-swatch-trigger--labeled" : null,
          className,
        )}
        aria-label={label}
        {...props}
      >
        {icon != null ? (
          <span className="color-swatch-trigger__icon" aria-hidden>
            {icon}
          </span>
        ) : showSwatch ? (
          <span
            className={cn(
              "color-swatch-trigger__dot",
              // An empty string is "no colour" (a cell fill can be none): the same ring
              // with a hairline diagonal as the picker's clear swatch.
              color === "" && "color-swatch-trigger__dot--none",
            )}
            style={{ backgroundColor: color || "transparent" }}
            aria-hidden
          />
        ) : null}
        {children ? <span className="color-swatch-trigger__caption">{children}</span> : null}
        <ChevronDown className="color-swatch-trigger__chevron" aria-hidden />
      </button>
    );
  },
);

ColorSwatchTrigger.displayName = "ColorSwatchTrigger";
