import type { ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

/**
 * The tooltip every format-bar control shows on hover. A disabled button gets no pointer
 * events, so it hovers through a wrapper and still says what it is ("Wrap text (comes
 * later)", "Decimals" on a text column).
 */
export function FormatBarTooltip({
  label,
  disabled = false,
  children,
}: {
  label: string;
  disabled?: boolean;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {disabled ? <span className="format-bar__disabled-tip">{children}</span> : children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
