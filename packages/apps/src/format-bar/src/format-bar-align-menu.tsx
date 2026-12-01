import { AlignCenter, AlignJustify, AlignLeft, AlignRight } from "lucide-react";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { FormatBarMenuButton, type FormatBarMenuButtonProps } from "./format-bar-menu-button";

export type FormatBarAlign = "left" | "center" | "right" | "justify";

export type FormatBarAlignLabels = {
  /** Accessible name and tooltip of the trigger. */
  menu: string;
  left: string;
  center: string;
  right: string;
  justify?: string;
  /** The "not set" row (Sheets: the cell follows its type); only with `auto`. */
  auto?: string;
};

export const FORMAT_BAR_ALIGN_LABELS: FormatBarAlignLabels = {
  menu: "Alignment",
  left: "Left",
  center: "Center",
  right: "Right",
  justify: "Justify",
};

const ICONS = {
  left: AlignLeft,
  center: AlignCenter,
  right: AlignRight,
  justify: AlignJustify,
} as const;

export type FormatBarAlignMenuProps<A extends FormatBarAlign = FormatBarAlign> = {
  /** What is set; undefined when nothing is (the default shows as picked, or "auto"). */
  value: A | undefined;
  /** What an unset value means, for the icon and the picked row; default left. */
  fallback?: A;
  onChange: (value: A | undefined) => void;
  labels?: FormatBarAlignLabels;
  /** A first row that clears the choice (Sheets). Without it, the fallback row is picked. */
  auto?: boolean;
  /** A Justify row (text, not cells). */
  justify?: boolean;
  size?: FormatBarMenuButtonProps["size"];
  disabled?: boolean;
};

/**
 * Alignment as a format-bar dropdown: the trigger shows the alignment in force, the menu
 * lists the choices. Shared by Sheets (cells) and Docs (paragraphs).
 */
export function FormatBarAlignMenu<A extends FormatBarAlign = FormatBarAlign>({
  value,
  fallback,
  onChange,
  labels = FORMAT_BAR_ALIGN_LABELS,
  auto = false,
  justify = false,
  size,
  disabled,
}: FormatBarAlignMenuProps<A>) {
  const shown: FormatBarAlign = value ?? fallback ?? "left";
  const Icon = ICONS[shown];
  const choices: FormatBarAlign[] = justify
    ? ["left", "center", "right", "justify"]
    : ["left", "center", "right"];
  const items: DropdownMenuEntry[] = [
    ...(auto && labels.auto
      ? ([
          {
            id: "auto",
            label: labels.auto,
            checked: value === undefined,
            onClick: () => onChange(undefined),
          },
          { type: "separator", id: "align-sep" },
        ] as DropdownMenuEntry[])
      : []),
    ...choices.map((choice) => {
      const ChoiceIcon = ICONS[choice];
      return {
        id: choice,
        label: labels[choice] ?? choice,
        icon: <ChoiceIcon aria-hidden />,
        checked: auto ? value === choice : shown === choice,
        onClick: () => onChange(choice as A),
      };
    }),
  ];

  return (
    <DropdownMenu
      disabled={disabled}
      items={items}
      trigger={
        <FormatBarMenuButton
          size={size}
          label={labels.menu}
          icon={<Icon aria-hidden />}
          active={auto ? value !== undefined : value !== undefined && value !== fallback}
          disabled={disabled}
        />
      }
    />
  );
}
