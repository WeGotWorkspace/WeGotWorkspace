import { useState, type ReactNode } from "react";
import { SegmentedControl, type SegmentedControlOption } from "@/segmented-control/src/segmented-control";
import type { ControlSize } from "@/ui/control-size";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { FormatBarMenuButton } from "./format-bar-menu-button";
import "./format-bar-segments-menu.css";

export type FormatBarSegmentsSection<T extends string = string> = {
  id: string;
  /** Visible heading above the segments; also the group's accessible name. */
  label: string;
  /** Selected segment, or null for a row of actions (such as − / +). */
  value: T | null;
  options: SegmentedControlOption<T>[];
  onChange: (value: T) => void;
  /** Segments that close the menu when picked (one that opens a dialog, say). */
  dismissOn?: readonly T[];
};

export type FormatBarSegmentsMenuProps = {
  label: string;
  icon: ReactNode;
  /** Pressed look on the trigger (the setting is on). */
  active?: boolean;
  disabled?: boolean;
  size?: ControlSize;
  // Sections differ in their value type; each one is checked where it is written.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sections: FormatBarSegmentsSection<any>[];
};

/**
 * A format-bar button that opens a small panel of segmented controls: for settings with
 * a few common values plus "Custom…", where a menu of radio items would be long.
 */
export function FormatBarSegmentsMenu({
  label,
  icon,
  active = false,
  disabled,
  size,
  sections,
}: FormatBarSegmentsMenuProps) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <FormatBarMenuButton
          label={label}
          icon={icon}
          size={size}
          active={active}
          disabled={disabled}
        />
      </PopoverTrigger>
      <PopoverContent frost align="start" className="format-bar-segments-menu" aria-label={label}>
        {sections.map((section) => {
          return (
            <div key={section.id} className="format-bar-segments-menu__section">
              <span className="format-bar-segments-menu__label" aria-hidden>
                {section.label}
              </span>
              <SegmentedControl
                size="sm"
                aria-label={section.label}
                value={section.value}
                options={section.options}
                showTooltip={false}
                onChange={(value: string) => {
                  if (section.dismissOn?.includes(value)) setOpen(false);
                  section.onChange(value);
                }}
              />
            </div>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
