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
  /**
   * The bar on top floats as a bare pill over the sheet, which scrolls under it and fades out
   * behind its buttons (`.editor-floating-bar` in text-editor.css). `wide`: from md only, a band
   * below (Docs); `true`: always (Mail's compose). The host's sheet scrolls and leaves room at
   * its top for the pill.
   */
  floating?: boolean | "wide";
  /**
   * The document's fonts (Docs): a dialog the bar opens from an entry at the bottom of its
   * Text menu. The bar owns whether it is open.
   */
  fontsDialog?: (props: { open: boolean; onOpenChange: (open: boolean) => void }) => ReactNode;
  /** Controls at the far end of the bar on top; never on a floating bar. */
  trailing?: ReactNode;
  /** Controls in the bar after its last group, behind a separator (Mail's Attach). */
  after?: ReactNode;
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
  floating: boolean | "wide";
  fontsDialog?: TextEditorFormatBarConfig["fontsDialog"];
  trailing?: ReactNode;
  after?: ReactNode;
} | null {
  if (formatBar === false) return null;
  const config = typeof formatBar === "object" ? formatBar : {};
  return {
    groups: new Set(config.groups ?? TEXT_EDITOR_FORMAT_BAR_FULL),
    showPrint: config.showPrint ?? true,
    size: config.size ?? "md",
    className: config.className,
    placement: config.placement ?? "top",
    floating: config.floating ?? false,
    fontsDialog: config.fontsDialog,
    trailing: config.trailing,
    after: config.after,
  };
}
