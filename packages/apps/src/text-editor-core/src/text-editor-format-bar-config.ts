import type { ReactNode } from "react";
export const TEXT_EDITOR_FORMAT_BAR_GROUPS = [
  "history",
  "heading",
  "marksBasic",
  "marksExtra",
  "blocksBasic",
  "blocksExtra",
  "link",
  /** Paragraph alignment (Docs); not in the full set. */
  "align",
] as const;

export type TextEditorFormatBarGroup = (typeof TEXT_EDITOR_FORMAT_BAR_GROUPS)[number];

/** Control size for every button in the bar (Docs uses `lg`; compact hosts keep `md`). */
export type TextEditorFormatBarSize = "md" | "lg";

export type TextEditorFormatBarConfig = {
  /** Toolbar sections to show. Defaults to all groups. */
  groups?: readonly TextEditorFormatBarGroup[];
  /** Show a print action that calls `window.print()`. */
  showPrint?: boolean;
  size?: TextEditorFormatBarSize;
  className?: string;
  /**
   * `top` (default): the bar above the page. `selection`: it floats over selected text,
   * on devices with a hovering pointer; touch keeps the bar on top.
   */
  placement?: "top" | "selection";
  /** A control for the document's font, shown after the heading menu (Docs). */
  fontControl?: (size: TextEditorFormatBarSize) => ReactNode;
};

/** Full toolbar. */
export const TEXT_EDITOR_FORMAT_BAR_FULL: TextEditorFormatBarGroup[] = [
  "history",
  "heading",
  "marksBasic",
  "marksExtra",
  "blocksBasic",
  "blocksExtra",
  "link",
];

export function resolveTextEditorFormatBarConfig(formatBar?: boolean | TextEditorFormatBarConfig): {
  groups: Set<TextEditorFormatBarGroup>;
  showPrint: boolean;
  size: TextEditorFormatBarSize;
  className?: string;
  placement: "top" | "selection";
  fontControl?: (size: TextEditorFormatBarSize) => ReactNode;
} | null {
  if (formatBar === false) return null;
  const config = typeof formatBar === "object" ? formatBar : {};
  return {
    groups: new Set(config.groups ?? TEXT_EDITOR_FORMAT_BAR_FULL),
    showPrint: config.showPrint ?? true,
    size: config.size ?? "md",
    className: config.className,
    placement: config.placement ?? "top",
    fontControl: config.fontControl,
  };
}
