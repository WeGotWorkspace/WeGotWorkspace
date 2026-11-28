import type { ReactNode } from "react";
import { IconButton } from "@/button/src/button";
import { cn } from "@/lib/utils";
import type { ControlSize } from "@/ui/control-size";
import { FormatBarTooltip } from "./format-bar-tooltip";
import "./format-bar.css";

/**
 * The suite format pill: the Docs editor's floating toolbar look (frost chrome, `lg`
 * outline icon buttons, hairline separators) without the rich-text commands. Docs'
 * `TextEditorFormatBar` keeps its own frame for now and shares the button below;
 * Sheets builds its bar from these pieces.
 */
export type FormatBarProps = {
  /** Accessible name of the toolbar (e.g. "Formatting"). */
  label: string;
  /** Control size for the buttons inside. Defaults to `lg`, the Docs pill. */
  size?: ControlSize;
  children: ReactNode;
  /** Trailing cluster after the controls (e.g. a print or more button). */
  end?: ReactNode;
  className?: string;
};

export function FormatBar({ label, size = "lg", children, end, className }: FormatBarProps) {
  return (
    <div role="toolbar" aria-label={label} className={cn("format-bar", className)} data-size={size}>
      <div className="format-bar__controls">{children}</div>
      {end ? <div className="format-bar__end">{end}</div> : null}
    </div>
  );
}

/** Hairline between groups of a format bar. */
export function FormatBarSeparator() {
  return <div className="format-bar__sep" aria-hidden />;
}

export type FormatBarIconButtonProps = {
  label: string;
  onClick: () => void;
  active?: boolean;
  /**
   * A toggle (bold, an alignment) always reports `aria-pressed`, off included. Without it
   * the button is pressed only while `active` (the Docs bar's behaviour).
   */
  toggle?: boolean;
  disabled?: boolean;
  icon: ReactNode;
  size: ControlSize;
};

/** One format command: an outline icon button, pressed while its mark is on. */
export function FormatBarIconButton({
  label,
  onClick,
  active,
  toggle = false,
  disabled,
  icon,
  size,
}: FormatBarIconButtonProps) {
  const button = (
    <IconButton
      label={label}
      icon={icon}
      onClick={onClick}
      active={active}
      disabled={disabled}
      size={size}
      variant="outline"
      showTooltip={!disabled}
      aria-pressed={toggle ? Boolean(active) : active || undefined}
    />
  );
  return disabled ? (
    <FormatBarTooltip label={label} disabled>
      {button}
    </FormatBarTooltip>
  ) : (
    button
  );
}
