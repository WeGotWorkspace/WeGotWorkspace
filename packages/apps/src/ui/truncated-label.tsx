import { useRef, useState, type ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/ui/tooltip";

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
  const [open, setOpen] = useState(false);
  return (
    // Own provider: the label also renders outside an app shell (stories, dialogs).
    <TooltipProvider delayDuration={500}>
      <Tooltip open={open} onOpenChange={(next) => setOpen(next && isTruncated(ref.current))}>
        <TooltipTrigger asChild>
          <span ref={ref} className={className}>
            {children}
          </span>
        </TooltipTrigger>
        <TooltipContent side={side}>{children}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
