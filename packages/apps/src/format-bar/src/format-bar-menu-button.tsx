import { forwardRef, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Button, type ButtonProps } from "@/button/src/button";
import { ICON_BUTTON_ACTIVE_CLASSNAME } from "@/button/src/button.shared";
import { cn } from "@/lib/utils";
import { FormatBarTooltip } from "./format-bar-tooltip";

export type FormatBarMenuButtonProps = Omit<ButtonProps, "icon" | "trailingIcon" | "label"> & {
  /** Accessible name and tooltip; the button itself shows only the icon and chevron. */
  label: string;
  icon?: ReactNode;
  /** The setting's current value as text (heading level, image width), instead of or beside an icon. */
  text?: string;
  /** The setting behind the menu is on (same look as a pressed format-bar toggle). */
  active?: boolean;
};

/** A format-bar trigger for a dropdown: icon and/or value text plus the usual chevron, with a tooltip. */
export const FormatBarMenuButton = forwardRef<HTMLButtonElement, FormatBarMenuButtonProps>(
  function FormatBarMenuButton({ label, icon, text, active = false, className, ...props }, ref) {
    return (
      <FormatBarTooltip label={label} disabled={Boolean(props.disabled)}>
        <Button
          ref={ref}
          variant="outline"
          aria-label={label}
          icon={icon}
          label={text}
          trailingIcon={<ChevronDown aria-hidden />}
          className={cn(
            "format-bar-menu-button",
            active && ICON_BUTTON_ACTIVE_CLASSNAME,
            className,
          )}
          {...props}
        />
      </FormatBarTooltip>
    );
  },
);
