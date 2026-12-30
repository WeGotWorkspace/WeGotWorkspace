import { useRef, useState, type ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

export type TruncatedLabelProps = {
  className?: string;
  children: ReactNode;
  /** Where the tooltip opens; sidebar rows use `right`, into the content. */
  side?: "top" | "right" | "bottom" | "left";
};

function isTruncated(element: HTMLElement | null): boolean {
  return Boolean(element && element.scrollWidth > element.clientWidth + 1);
}

/**
 * A one-line label that shows its full text in a tooltip on hover, only while it is
 * cut off (ellipsis). Sidebar rows use it, so a long name stays readable.
 */
export function TruncatedLabel({ className, children, side = "right" }: TruncatedLabelProps) {
  const ref = useRef<HTMLSpanElement>(null);
  // Measured when the pointer or focus arrives. The tooltip content (and with it the Radix
  // root) only mounts while the label is cut off, so a label that fits never asks the
  // app's shared provider to open, which would skip the delay of the next tooltip.
  const [truncated, setTruncated] = useState(false);
  const measure = () => setTruncated(isTruncated(ref.current));
  return (
    // The app's provider serves every label (a tooltip brings one where there is none);
    // the label keeps its own, longer delay.
    <Tooltip delayDuration={500}>
      <TooltipTrigger asChild onPointerEnter={measure} onFocus={measure}>
        <span ref={ref} className={className}>
          {children}
        </span>
      </TooltipTrigger>
      {truncated ? <TooltipContent side={side}>{children}</TooltipContent> : null}
    </Tooltip>
  );
}
